import { seekMedia } from "@/lib/analyze";
import { paintAdFrame } from "@/lib/ad";
import { drawCaption, drawCover, paintMark, paintSignal } from "@/lib/draw";
import type { Clip, EditPlan, Mix } from "@/lib/edit-types";
import { laidSegments } from "@/lib/edit-plan";
import { SFX_SHORT, startMusicBed, triggerSfx } from "@/lib/sfx";
import { ArrayBufferTarget, Muxer } from "mp4-muxer";

const PREVIEW_W = 720;
const PREVIEW_H = 1280;

const DEFAULT_MIX: Mix = {
  orig: 0.72,
  sfx: 0.92,
  rate: 1,
  captions: true,
  punches: true,
  bed: 0,
  signal: false,
};

function pickRecorderMime() {
  if (typeof MediaRecorder === "undefined") return "";
  const types = [
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4",
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];
  return types.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function resample(input: Float32Array, from: number, to: number) {
  if (from === to) return input;
  const outLen = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const x = (i * from) / to;
    const i0 = Math.floor(x);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = x - i0;
    out[i] = (input[i0] ?? 0) * (1 - frac) + (input[i1] ?? 0) * frac;
  }
  return out;
}

export class EditEngine {
  readonly canvas: HTMLCanvasElement;
  private ctx2d: CanvasRenderingContext2D;
  private host: HTMLDivElement;
  private clips = new Map<string, Clip>();
  private order: string[] = [];
  private videos = new Map<string, HTMLVideoElement>();
  private gains = new Map<string, GainNode>();
  private posters = new Map<string, HTMLImageElement>();
  private plan: EditPlan | null = null;
  private mix: Mix = { ...DEFAULT_MIX };
  private audio: AudioContext | null = null;
  private sfxBus: GainNode | null = null;
  private origBus: GainNode | null = null;
  private bedBus: GainNode | null = null;
  private voiceBus: GainNode | null = null;
  private voice: AudioBuffer | null = null;
  private bedGains: GainNode[] = [];
  private compressor: DynamicsCompressorNode | null = null;
  private nodes: AudioScheduledSourceNode[] = [];
  private timeline = 0;
  private origin = 0;
  private playing = false;
  private exporting = false;
  private cancelled = false;
  private activeSeg: string | null = null;
  private seeking = false;
  private raf = 0;
  private lastEmit = 0;
  private listeners = new Set<() => void>();
  private reduced: boolean;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas unavailable");
    this.ctx2d = ctx;
    canvas.width = PREVIEW_W;
    canvas.height = PREVIEW_H;
    this.host = document.createElement("div");
    this.host.setAttribute("aria-hidden", "true");
    this.host.style.cssText =
      "position:fixed;left:0;top:0;width:2px;height:2px;overflow:hidden;pointer-events:none;z-index:-1";
    document.body.appendChild(this.host);
    this.reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    void document.fonts?.load?.("64px Anton");
    void document.fonts?.ready.then(() => {
      if (!this.playing) this.drawCurrent();
    });
    this.drawCurrent();
  }

  get time() {
    return this.timeline;
  }

  get isPlaying() {
    return this.playing;
  }

  get isExporting() {
    return this.exporting;
  }

  duration() {
    if (!this.plan) return 0;
    return laidSegments(this.plan, this.mix.rate).at(-1)?.end ?? 0;
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setClips(clips: Clip[]) {
    const ids = clips.map((clip) => clip.id);
    const same = ids.length === this.order.length && ids.every((id, index) => id === this.order[index]);
    if (same) return;
    const keep = new Set(ids);
    for (const [id, video] of this.videos) {
      if (keep.has(id)) continue;
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
      this.videos.delete(id);
      this.gains.delete(id);
      this.clips.delete(id);
      this.posters.delete(id);
    }
    for (const clip of clips) {
      this.clips.set(clip.id, clip);
      if (!this.posters.has(clip.id) && clip.poster) {
        const image = new Image();
        image.onload = () => {
          if (!this.playing) this.drawCurrent();
        };
        image.src = clip.poster;
        this.posters.set(clip.id, image);
      }
      if (!clip.board && clip.url) this.ensureVideo(clip);
    }
    this.order = ids;
    this.timeline = 0;
    this.activeSeg = null;
    void this.syncVideo(true);
    this.drawCurrent();
    this.emit(true);
  }

  setPlan(plan: EditPlan) {
    const previous = this.plan?.segments.map((segment) => segment.id).join("|");
    const next = plan.segments.map((segment) => segment.id).join("|");
    this.plan = plan;
    if (previous !== next) {
      this.timeline = 0;
      this.activeSeg = null;
      if (this.playing && this.audio) {
        this.origin = this.audio.currentTime;
        this.scheduleSfx();
      }
    } else if (this.playing) {
      this.scheduleSfx();
    }
    void this.syncVideo(true);
    this.drawCurrent();
    this.emit(true);
  }

  setMix(mix: Mix) {
    const previousRate = this.mix.rate;
    const previousBed = this.mix.bed;
    const previousSfx = this.mix.sfx;
    const previousDuration = this.duration();
    const fraction = previousDuration > 0 ? this.timeline / previousDuration : 0;
    this.mix = mix;
    this.applyBuses();
    for (const video of this.videos.values()) video.playbackRate = mix.rate;
    if (previousRate !== mix.rate) {
      this.timeline = fraction * this.duration();
      this.activeSeg = null;
      if (this.playing && this.audio) {
        this.origin = this.audio.currentTime - this.timeline;
        this.scheduleSfx();
      }
      void this.syncVideo(true);
    } else if (this.playing && (previousBed !== mix.bed || previousSfx !== mix.sfx)) {
      this.scheduleSfx();
    }
    this.drawCurrent();
    this.emit(true);
  }

  async loadVoice(bytes: ArrayBuffer | null) {
    if (!bytes) {
      this.voice = null;
      if (this.playing) this.scheduleSfx();
      return;
    }
    this.armAudio();
    if (!this.audio) return;
    const copy = bytes.slice(0);
    try {
      this.voice = await this.audio.decodeAudioData(copy);
    } catch {
      this.voice = null;
    }
    if (this.playing) this.scheduleSfx();
  }

  coverBlob() {
    return new Promise<Blob | null>((resolve) => {
      try {
        this.canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.86);
      } catch {
        resolve(null);
      }
    });
  }

  async play() {
    if (!this.plan?.segments.length || this.exporting) return;
    try {
      this.armAudio();
      if (this.timeline >= this.duration() - 0.05) {
        this.timeline = 0;
        this.activeSeg = null;
      }
      this.playing = true;
      this.origin = (this.audio?.currentTime ?? 0) - this.timeline;
      this.scheduleSfx();
      const item = this.itemAt(this.timeline);
      const video = item ? this.videos.get(item.seg.clipId) : undefined;
      const under = !video ? this.backdropClip() : undefined;
      const playingVideo = video ?? (under ? this.videos.get(under.id) : undefined);
      if (playingVideo) void playingVideo.play().catch(() => undefined);
      this.emit(true);
      this.tick();
    } catch {
      this.playing = false;
      this.stopSfx();
      this.emit(true);
    }
  }

  pause() {
    if (this.exporting) {
      this.cancelled = true;
      return;
    }
    this.playing = false;
    cancelAnimationFrame(this.raf);
    for (const video of this.videos.values()) video.pause();
    this.stopSfx();
    this.emit(true);
  }

  seek(time: number) {
    if (this.exporting) return;
    const dur = this.duration();
    this.timeline = Math.max(0, Math.min(dur, time));
    this.activeSeg = null;
    if (this.playing && this.audio) {
      this.origin = this.audio.currentTime - this.timeline;
      this.scheduleSfx();
    } else {
      this.stopSfx();
    }
    void this.syncVideo(true);
    this.emit(true);
  }

  cancel() {
    this.cancelled = true;
  }

  async exportVideo(onProgress: (progress: number) => void): Promise<Blob> {
    if (!this.plan?.segments.length) throw new Error("Nothing to export yet.");
    this.pause();
    this.timeline = 0;
    this.activeSeg = null;
    this.cancelled = false;
    this.armAudio();
    const first = this.itemAt(0);
    const video = first ? this.videos.get(first.seg.clipId) : undefined;
    if (video) void video.play().catch(() => undefined);
    this.exporting = true;
    try {
      if (this.canRecord()) {
        try {
          return await this.exportRecorder(onProgress);
        } catch (error) {
          if (!this.canWebCodecs() || this.cancelled) throw error;
          this.timeline = 0;
          this.activeSeg = null;
          this.cancelled = false;
        }
      }
      if (this.canWebCodecs()) return await this.exportWebCodecs(onProgress);
      throw new Error(
        "This phone can't save a video file from the browser. Hit play and screen-record — the cut and the sounds still run.",
      );
    } finally {
      this.exporting = false;
      this.playing = false;
      cancelAnimationFrame(this.raf);
      this.stopSfx();
      for (const item of this.videos.values()) item.pause();
      this.drawCurrent();
      this.emit(true);
    }
  }

  destroy() {
    this.cancelled = true;
    this.playing = false;
    this.exporting = false;
    cancelAnimationFrame(this.raf);
    this.stopSfx();
    for (const video of this.videos.values()) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    this.videos.clear();
    void this.audio?.close();
    this.audio = null;
    this.host.remove();
    this.listeners.clear();
  }

  private emit(force: boolean) {
    const now = performance.now();
    if (!force && now - this.lastEmit < 80) return;
    this.lastEmit = now;
    for (const listener of this.listeners) listener();
  }

  private laid() {
    if (!this.plan) return [];
    return laidSegments(this.plan, this.mix.rate);
  }

  private itemAt(time: number) {
    const laid = this.laid();
    if (!laid.length) return undefined;
    const end = laid[laid.length - 1]?.end ?? 0;
    const t = Math.min(Math.max(0, time), Math.max(0, end - 0.0001));
    return laid.find((item) => t >= item.start && t < item.end) ?? laid[laid.length - 1];
  }

  private ensureVideo(clip: Clip) {
    if (this.videos.has(clip.id)) return;
    const video = document.createElement("video");
    video.playsInline = true;
    video.preload = "auto";
    video.muted = false;
    video.setAttribute("playsinline", "");
    const redraw = () => {
      if (!this.playing) void this.syncVideo(true);
      else this.drawCurrent();
    };
    video.addEventListener("loadeddata", redraw);
    video.addEventListener("seeked", () => this.drawCurrent());
    video.src = clip.url;
    this.host.appendChild(video);
    this.videos.set(clip.id, video);
    if (this.audio) this.wire(video, clip.id);
    if (video.readyState >= 2) redraw();
  }

  private armAudio() {
    if (!this.audio) {
      const audio = new AudioContext();
      const sfxBus = audio.createGain();
      const origBus = audio.createGain();
      const bedBus = audio.createGain();
      const voiceBus = audio.createGain();
      const master = audio.createGain();
      const compressor = audio.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.knee.value = 18;
      compressor.ratio.value = 3.4;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.2;
      master.gain.value = 0.95;
      voiceBus.gain.value = 0.9;
      bedBus.gain.value = 1;
      sfxBus.connect(master);
      origBus.connect(master);
      bedBus.connect(master);
      voiceBus.connect(master);
      master.connect(compressor);
      compressor.connect(audio.destination);
      this.audio = audio;
      this.sfxBus = sfxBus;
      this.origBus = origBus;
      this.bedBus = bedBus;
      this.voiceBus = voiceBus;
      this.compressor = compressor;
      this.applyBuses();
      for (const [id, video] of this.videos) this.wire(video, id);
    }
    void this.audio.resume();
  }

  private wire(video: HTMLVideoElement, id: string) {
    if (!this.audio || !this.origBus || this.gains.has(id)) return;
    const source = this.audio.createMediaElementSource(video);
    const gain = this.audio.createGain();
    gain.gain.value = 0;
    source.connect(gain);
    gain.connect(this.origBus);
    this.gains.set(id, gain);
  }

  private applyBuses() {
    if (this.sfxBus) this.sfxBus.gain.value = this.mix.sfx;
    if (this.origBus) this.origBus.gain.value = this.mix.orig;
  }

  private solo(id: string) {
    if (!this.audio) return;
    const now = this.audio.currentTime;
    for (const [clipId, gain] of this.gains) {
      gain.gain.cancelScheduledValues(now);
      if (clipId === id) {
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(1, now + 0.02);
      } else {
        gain.gain.setValueAtTime(0, now);
      }
    }
  }

  private scheduleSfx() {
    this.stopSfx();
    if (!this.audio || !this.plan) return;
    const now = this.audio.currentTime;
    const laid = this.laid();
    if (this.sfxBus && this.mix.sfx > 0.001) {
      for (const item of laid) {
        if (!item.seg.sfx) continue;
        const when = this.origin + item.start;
        if (when < now - 0.03) continue;
        this.nodes.push(...triggerSfx(this.audio, item.seg.sfx, Math.max(now, when), this.sfxBus, 1));
      }
    }
    const end = laid.at(-1)?.end ?? 0;
    const elapsed = Math.max(0, now - this.origin);
    const remain = end - elapsed;
    if (this.bedBus && this.mix.bed > 0.001 && remain > 0.2) {
      const ducks = laid
        .filter((item) => item.seg.sfx)
        .map((item) => ({ at: this.origin + item.start, dur: Math.min(0.7, item.dur) }));
      if (this.voice && this.origin >= now - 0.08) {
        ducks.push({ at: this.origin, dur: Math.min(this.voice.duration, remain) });
      }
      try {
        const bed = startMusicBed(this.audio, Math.max(now, this.origin), remain, this.bedBus, this.mix.bed, ducks);
        this.nodes.push(...bed.sources);
        if (bed.bus) this.bedGains.push(bed.bus);
      } catch {
        /* a bad duck time shouldn't kill the hits */
      }
    }
    if (this.voice && this.voiceBus) {
      const when = this.origin;
      if (when >= now - 0.05) {
        const src = this.audio.createBufferSource();
        src.buffer = this.voice;
        src.connect(this.voiceBus);
        src.start(Math.max(now + 0.02, when));
        this.nodes.push(src);
      }
    }
  }

  private stopSfx() {
    for (const node of this.nodes) {
      try {
        node.stop();
      } catch {
        /* already stopped */
      }
    }
    this.nodes = [];
    for (const bus of this.bedGains) {
      try {
        bus.disconnect();
      } catch {
        /* already gone */
      }
    }
    this.bedGains = [];
  }

  private tick = () => {
    if (!this.playing || !this.audio || this.exporting) return;
    this.timeline = Math.max(0, this.audio.currentTime - this.origin);
    if (this.timeline >= this.duration()) {
      this.timeline = this.duration();
      this.playing = false;
      for (const video of this.videos.values()) video.pause();
      this.stopSfx();
      this.drawCurrent();
      this.emit(true);
      return;
    }
    void this.syncVideo(false);
    this.drawCurrent();
    this.emit(false);
    this.raf = requestAnimationFrame(this.tick);
  };

  private backdropClip() {
    for (const id of this.order) {
      const clip = this.clips.get(id);
      if (clip?.backdrop) return clip;
    }
    return undefined;
  }

  private async syncVideo(force: boolean) {
    if (this.seeking && !force) return;
    const item = this.itemAt(this.timeline);
    if (!item) return;
    const backdrop = this.backdropClip();
    const segmentVideo = this.videos.get(item.seg.clipId);
    const usingBackdrop = !segmentVideo && Boolean(backdrop);
    const videoId = usingBackdrop ? backdrop!.id : item.seg.clipId;
    const video = usingBackdrop ? this.videos.get(backdrop!.id) : segmentVideo;
    if (!video) return;
    const local = usingBackdrop
      ? this.timeline % Math.max(0.2, backdrop!.duration)
      : item.seg.in + (this.timeline - item.start) * this.mix.rate;
    const clamped = usingBackdrop
      ? local
      : Math.min(Math.max(item.seg.in, local), Math.max(item.seg.in, item.seg.out - 0.04));
    const token = usingBackdrop ? `bg:${backdrop!.id}` : item.seg.id;
    const switched = this.activeSeg !== token;
    const drift = Math.abs((video.currentTime || 0) - clamped) > (usingBackdrop ? 0.45 : 0.3);
    if (!switched && !force && !drift) {
      if (video.playbackRate !== (usingBackdrop ? 1 : this.mix.rate)) {
        video.playbackRate = usingBackdrop ? 1 : this.mix.rate;
      }
      if (this.playing && video.paused) void video.play().catch(() => undefined);
      return;
    }
    this.seeking = true;
    this.activeSeg = token;
    this.solo(videoId);
    for (const [id, other] of this.videos) {
      if (id !== videoId) other.pause();
    }
    try {
      const continuous = !switched && Math.abs(video.currentTime - clamped) < 0.08;
      if (!continuous && Math.abs(video.currentTime - clamped) > 0.07) {
        await seekMedia(video, clamped);
      }
      video.playbackRate = usingBackdrop ? 1 : this.mix.rate;
      if (this.playing) await video.play().catch(() => undefined);
      else video.pause();
    } finally {
      this.seeking = false;
      this.drawCurrent();
    }
  }

  private drawCurrent() {
    this.drawTo(this.ctx2d, this.canvas.width, this.canvas.height);
  }

  private drawTo(ctx: CanvasRenderingContext2D, width: number, height: number) {
    const item = this.plan ? this.itemAt(this.timeline) : undefined;
    if (!item) {
      paintMark(ctx, width, height);
      return;
    }
    ctx.fillStyle = "#0a0a0c";
    ctx.fillRect(0, 0, width, height);
    const clip = this.clips.get(item.seg.clipId);
    const into = this.timeline - item.start;
    let zoom = 1;
    if (this.mix.punches && item.seg.punch && !this.reduced) {
      const k = Math.min(1, Math.max(0, into) / 0.22);
      const ease = 1 - (1 - k) ** 3;
      zoom = 1.16 - (1.16 - 1.04) * ease;
    } else if (!this.reduced) {
      const k = item.dur > 0 ? Math.min(1, Math.max(0, into) / item.dur) : 0;
      zoom = 1 + 0.04 * k;
    }
    if (clip?.board) {
      ctx.save();
      if (zoom !== 1) {
        ctx.translate(width / 2, height / 2);
        ctx.scale(zoom, zoom);
        ctx.translate(-width / 2, -height / 2);
      }
      const backdrop = this.backdropClip();
      let under = false;
      if (backdrop) {
        const video = this.videos.get(backdrop.id);
        if (video && video.readyState >= 2) {
          under = drawCover(ctx, video, video.videoWidth, video.videoHeight, width, height, 1);
        }
        if (!under) {
          const poster = this.posters.get(backdrop.id);
          if (poster && poster.complete && poster.naturalWidth) {
            under = drawCover(ctx, poster, poster.naturalWidth, poster.naturalHeight, width, height, 1);
          }
        }
      }
      const local = item.seg.in + Math.max(0, into) * this.mix.rate;
      paintAdFrame(ctx, clip.board, this.reduced ? clip.duration : local, width, height, under);
      ctx.restore();
    } else {
      const video = this.videos.get(item.seg.clipId);
      const painted =
        video && video.readyState >= 2
          ? drawCover(ctx, video, video.videoWidth, video.videoHeight, width, height, zoom)
          : false;
      if (!painted) {
        const poster = this.posters.get(item.seg.clipId);
        if (poster && poster.complete && poster.naturalWidth) {
          drawCover(ctx, poster, poster.naturalWidth, poster.naturalHeight, width, height, zoom);
        }
      }
    }
    if (this.mix.punches && item.seg.punch && into >= 0 && into < 0.07 && !this.reduced) {
      ctx.fillStyle = `rgba(228, 255, 58, ${0.4 * (1 - into / 0.07)})`;
      ctx.fillRect(0, 0, width, height);
    }
    const captionFor = item.seg.captionCustom ? Math.max(0.4, item.dur * 0.96) : Math.min(0.9, item.dur * 0.92);
    if (this.mix.captions && item.seg.caption && (!clip?.board || item.seg.captionCustom) && into >= 0 && into < captionFor) {
      drawCaption(ctx, item.seg.caption, width, height);
    }
    if (this.mix.signal) {
      const label = item.seg.sfx ? SFX_SHORT[item.seg.sfx] : "CUT";
      const hot = Boolean(this.mix.punches && item.seg.punch && into < 0.34);
      paintSignal(ctx, width, height, this.timeline, label, hot);
    }
  }

  private canRecord() {
    return typeof this.canvas.captureStream === "function" && typeof MediaRecorder !== "undefined";
  }

  private canWebCodecs() {
    return typeof VideoEncoder !== "undefined" && typeof AudioEncoder !== "undefined" && typeof VideoFrame !== "undefined";
  }

  private runFromStart(onFrame?: () => void) {
    return new Promise<void>((resolve) => {
      if (!this.audio) {
        resolve();
        return;
      }
      this.timeline = 0;
      this.activeSeg = null;
      this.playing = true;
      this.origin = this.audio.currentTime + 0.06;
      this.scheduleSfx();
      const step = () => {
        if (!this.audio || this.cancelled || !this.playing) {
          this.playing = false;
          resolve();
          return;
        }
        this.timeline = Math.max(0, this.audio.currentTime - this.origin);
        const dur = this.duration();
        if (this.timeline >= dur) {
          this.timeline = dur;
          this.drawCurrent();
          onFrame?.();
          this.playing = false;
          this.emit(true);
          resolve();
          return;
        }
        void this.syncVideo(false);
        this.drawCurrent();
        onFrame?.();
        this.emit(false);
        this.raf = requestAnimationFrame(step);
      };
      this.drawCurrent();
      onFrame?.();
      this.raf = requestAnimationFrame(step);
    });
  }

  private exportRecorder(onProgress: (progress: number) => void) {
    if (!this.audio || !this.compressor) return Promise.reject(new Error("Audio didn't start."));
    const stream = this.canvas.captureStream(30);
    const dest = this.audio.createMediaStreamDestination();
    this.compressor.connect(dest);
    const track = dest.stream.getAudioTracks()[0];
    if (track) stream.addTrack(track);
    const mime = pickRecorderMime();
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(
        stream,
        mime
          ? { mimeType: mime, videoBitsPerSecond: 4_500_000, audioBitsPerSecond: 160_000 }
          : { videoBitsPerSecond: 4_500_000 },
      );
    } catch {
      recorder = new MediaRecorder(stream);
    }
    const chunks: Blob[] = [];
    const stopped = new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onerror = () => reject(new Error("Recording failed."));
      recorder.onstop = () => {
        const type = recorder.mimeType || mime || "video/webm";
        resolve(new Blob(chunks, { type }));
      };
    });
    recorder.start(200);
    return this.runFromStart(() => {
      const dur = this.duration() || 1;
      onProgress(Math.min(1, this.timeline / dur));
    }).then(async () => {
      if (this.cancelled) {
        if (recorder.state !== "inactive") recorder.stop();
        this.compressor?.disconnect(dest);
        throw new DOMException("Export cancelled", "AbortError");
      }
      await new Promise((resolve) => window.setTimeout(resolve, 80));
      if (recorder.state !== "inactive") recorder.stop();
      const blob = await stopped;
      this.compressor?.disconnect(dest);
      if (blob.size < 800) throw new Error("Export came out empty. Try again, or play it and screen-record.");
      onProgress(1);
      return blob;
    });
  }

  private async exportWebCodecs(onProgress: (progress: number) => void): Promise<Blob> {
    if (!this.audio || !this.compressor) throw new Error("Audio didn't start.");
    const width = this.canvas.width;
    const height = this.canvas.height;
    const videoCodecs = ["avc1.42E01F", "avc1.4D401F", "avc1.640028", "avc1.42001f"];
    let videoCodec = "";
    for (const codec of videoCodecs) {
      const supported = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate: 2_800_000,
        framerate: 30,
        hardwareAcceleration: "prefer-hardware",
        avc: { format: "avc" },
      });
      if (supported.supported) {
        videoCodec = codec;
        break;
      }
    }
    if (!videoCodec) throw new Error("This phone can't encode the video.");

    const contextRate = this.audio.sampleRate;
    const audioCandidates: { codec: string; mux: "aac" | "opus"; sampleRate: number }[] = [
      { codec: "mp4a.40.2", mux: "aac", sampleRate: contextRate },
      { codec: "mp4a.40.2", mux: "aac", sampleRate: 48000 },
      { codec: "opus", mux: "opus", sampleRate: 48000 },
    ];
    let audioPick: (typeof audioCandidates)[number] | null = null;
    for (const candidate of audioCandidates) {
      const supported = await AudioEncoder.isConfigSupported({
        codec: candidate.codec,
        sampleRate: candidate.sampleRate,
        numberOfChannels: 2,
        bitrate: 128_000,
      });
      if (supported.supported) {
        audioPick = candidate;
        break;
      }
    }
    if (!audioPick) throw new Error("This phone can't encode the soundtrack.");

    const target = new ArrayBufferTarget();
    const muxer = new Muxer({
      target,
      video: { codec: "avc", width, height, frameRate: 30 },
      audio: { codec: audioPick.mux, numberOfChannels: 2, sampleRate: audioPick.sampleRate },
      fastStart: "in-memory",
      firstTimestampBehavior: "offset",
    });

    let failed: Error | null = null;
    const videoEncoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (error) => {
        failed = error instanceof Error ? error : new Error(String(error));
      },
    });
    videoEncoder.configure({
      codec: videoCodec,
      width,
      height,
      bitrate: 2_800_000,
      framerate: 30,
      hardwareAcceleration: "prefer-hardware",
      avc: { format: "avc" },
      latencyMode: "quality",
    });
    const audioEncoder = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (error) => {
        failed = error instanceof Error ? error : new Error(String(error));
      },
    });
    audioEncoder.configure({
      codec: audioPick.codec,
      sampleRate: audioPick.sampleRate,
      numberOfChannels: 2,
      bitrate: 128_000,
    });

    const processor = this.audio.createScriptProcessor(4096, 2, 2);
    const silent = this.audio.createGain();
    silent.gain.value = 0;
    let audioUs = 0;
    let captureAudio = false;
    processor.onaudioprocess = (event) => {
      if (!captureAudio || failed || audioEncoder.state === "closed") return;
      const input = event.inputBuffer;
      const left = resample(input.getChannelData(0), input.sampleRate, audioPick.sampleRate);
      const right = resample(
        input.numberOfChannels > 1 ? input.getChannelData(1) : input.getChannelData(0),
        input.sampleRate,
        audioPick.sampleRate,
      );
      const frames = left.length;
      const planar = new Float32Array(frames * 2);
      planar.set(left, 0);
      planar.set(right, frames);
      const data = new AudioData({
        format: "f32-planar",
        sampleRate: audioPick.sampleRate,
        numberOfFrames: frames,
        numberOfChannels: 2,
        timestamp: audioUs,
        data: planar,
      });
      audioUs += Math.round((frames / audioPick.sampleRate) * 1_000_000);
      try {
        audioEncoder.encode(data);
      } catch (error) {
        failed = error instanceof Error ? error : new Error(String(error));
      }
      data.close();
    };
    this.compressor.connect(processor);
    processor.connect(silent);
    silent.connect(this.audio.destination);

    let frame = 0;
    const frameDur = 1 / 30;
    const pushFrames = (limit: number) => {
      const dur = this.duration();
      let budget = limit;
      while (budget > 0 && frame * frameDur <= Math.min(this.timeline, dur) + 0.0004) {
        const timestamp = Math.round(frame * frameDur * 1_000_000);
        const videoFrame = new VideoFrame(this.canvas, {
          timestamp,
          duration: Math.round(frameDur * 1_000_000),
        });
        videoEncoder.encode(videoFrame, { keyFrame: frame % 30 === 0 });
        videoFrame.close();
        frame += 1;
        budget -= 1;
        if (videoEncoder.encodeQueueSize > 12) break;
      }
    };

    captureAudio = true;
    try {
      await this.runFromStart(() => {
        pushFrames(4);
        const dur = this.duration() || 1;
        onProgress(Math.min(0.98, this.timeline / dur));
        if (failed) this.cancelled = true;
      });
      if (this.cancelled && !failed) throw new DOMException("Export cancelled", "AbortError");
      if (failed) throw failed;
      const dur = this.duration();
      this.timeline = dur;
      this.drawCurrent();
      while (frame * frameDur <= dur + 0.0004) {
        const timestamp = Math.round(frame * frameDur * 1_000_000);
        const videoFrame = new VideoFrame(this.canvas, {
          timestamp,
          duration: Math.round(frameDur * 1_000_000),
        });
        videoEncoder.encode(videoFrame, { keyFrame: frame % 30 === 0 });
        videoFrame.close();
        frame += 1;
      }
      captureAudio = false;
      await videoEncoder.flush();
      await audioEncoder.flush();
      muxer.finalize();
      videoEncoder.close();
      audioEncoder.close();
      onProgress(1);
      const blob = new Blob([target.buffer], { type: "video/mp4" });
      if (blob.size < 800) throw new Error("Export came out empty.");
      return blob;
    } finally {
      captureAudio = false;
      processor.onaudioprocess = null;
      processor.disconnect();
      silent.disconnect();
      try {
        this.compressor.disconnect(processor);
      } catch {
        /* already gone */
      }
    }
  }
}
