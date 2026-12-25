import type { Clip, EnergySample } from "@/lib/edit-types";
import { drawCover } from "@/lib/draw";

const MAX_BYTES = 220 * 1024 * 1024;

function withTimeout(ms: number, run: (done: () => void) => void) {
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    run(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}

export function seekMedia(video: HTMLVideoElement, time: number) {
  const target = Math.max(0, time);
  if (Math.abs(video.currentTime - target) < 0.04 && video.readyState >= 2) {
    return Promise.resolve();
  }
  return withTimeout(2500, (done) => {
    const finish = () => {
      video.removeEventListener("seeked", finish);
      done();
    };
    video.addEventListener("seeked", finish);
    try {
      video.currentTime = target;
    } catch {
      finish();
    }
  });
}

async function loadVideo(file: File) {
  if (file.size > MAX_BYTES) {
    throw new Error("That clip is too heavy for the browser. Trim it under a few minutes.");
  }
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  video.src = url;
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;left:-9999px;width:8px;height:8px;opacity:0;pointer-events:none";
  host.appendChild(video);
  document.body.appendChild(host);
  const failed = new Promise<never>((_, reject) => {
    video.addEventListener(
      "error",
      () => reject(new Error("This browser couldn't play that file. Try an mp4.")),
      { once: true },
    );
  });
  await Promise.race([
    withTimeout(8000, (done) => {
      if (video.readyState >= 1) done();
      else video.addEventListener("loadedmetadata", () => done(), { once: true });
    }),
    failed,
  ]);
  return {
    url,
    video,
    cleanup: () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
      host.remove();
    },
  };
}

function sampleDelta(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  prev: Uint8ClampedArray | null,
) {
  ctx.drawImage(video, 0, 0, 32, 32);
  const frame = ctx.getImageData(0, 0, 32, 32).data;
  let delta = 0;
  if (prev) {
    const pixels = frame.length / 16;
    for (let i = 0; i < frame.length; i += 16) {
      delta += Math.abs(frame[i]! - prev[i]!) + Math.abs(frame[i + 1]! - prev[i + 1]!) + Math.abs(frame[i + 2]! - prev[i + 2]!);
    }
    delta /= Math.max(1, pixels) * 3;
  }
  return { delta, frame: new Uint8ClampedArray(frame) };
}

export async function analyzeFile(
  file: File,
  onProgress: (progress: number) => void,
  shouldCancel: () => boolean,
): Promise<Clip> {
  const loaded = await loadVideo(file);
  try {
    const duration = loaded.video.duration;
    if (!Number.isFinite(duration) || duration <= 0.2) {
      throw new Error("That clip has no usable length.");
    }
    const width = loaded.video.videoWidth || 720;
    const height = loaded.video.videoHeight || 1280;
    const tiny = document.createElement("canvas");
    tiny.width = 32;
    tiny.height = 32;
    const tinyCtx = tiny.getContext("2d", { willReadFrequently: true });
    if (!tinyCtx) throw new Error("Couldn't read frames from that clip.");
    const posterCanvas = document.createElement("canvas");
    posterCanvas.width = 180;
    posterCanvas.height = 320;
    const posterCtx = posterCanvas.getContext("2d");
    const samples: EnergySample[] = [];
    let prev: Uint8ClampedArray | null = null;
    let poster = "";
    let posterScore = -1;

    const take = (time: number) => {
      if (!tinyCtx) return;
      const { delta, frame } = sampleDelta(tinyCtx, loaded.video, prev);
      prev = frame;
      samples.push({ t: time, delta });
      if (posterCtx && delta >= posterScore) {
        posterScore = delta;
        posterCtx.fillStyle = "#0a0a0c";
        posterCtx.fillRect(0, 0, 180, 320);
        drawCover(posterCtx, loaded.video, width, height, 180, 320, 1);
        poster = posterCanvas.toDataURL("image/jpeg", 0.72);
      }
    };

    if (duration <= 48) {
      loaded.video.playbackRate = 4;
      const played = await loaded.video.play().then(() => true).catch(() => false);
      if (!played) {
        await sampleBySeek();
      } else {
        let last = -1;
        let movedAt = performance.now();
        let seen = 0;
        await new Promise<void>((resolve) => {
          const step = () => {
            if (shouldCancel()) {
              resolve();
              return;
            }
            const time = loaded.video.currentTime;
            if (time > seen + 0.01) {
              seen = time;
              movedAt = performance.now();
            } else if (performance.now() - movedAt > 1800 && samples.length < 4) {
              void sampleBySeek().then(resolve);
              return;
            }
            if (loaded.video.ended || time >= duration - 0.08) {
              resolve();
              return;
            }
            if (time - last >= 0.22) {
              last = time;
              take(time);
              onProgress(Math.min(1, time / duration));
            }
            requestAnimationFrame(step);
          };
          step();
        });
        loaded.video.pause();
      }
    } else {
      await sampleBySeek();
    }

    async function sampleBySeek() {
      const steps = 36;
      for (let i = 0; i <= steps; i++) {
        if (shouldCancel()) return;
        const time = Math.min(duration - 0.05, (duration * i) / steps);
        await seekMedia(loaded.video, time);
        take(time);
        onProgress(i / steps);
      }
    }

    if (!samples.length) {
      await seekMedia(loaded.video, 0.1);
      take(0.1);
    }
    if (!poster && posterCtx) {
      posterCtx.fillStyle = "#141417";
      posterCtx.fillRect(0, 0, 180, 320);
      poster = posterCanvas.toDataURL("image/jpeg", 0.7);
    }
    onProgress(1);
    return {
      id: crypto.randomUUID(),
      name: file.name.replace(/\.[^.]+$/, "") || "Clip",
      url: loaded.url,
      duration,
      width,
      height,
      samples,
      poster,
    };
  } catch (error) {
    URL.revokeObjectURL(loaded.url);
    throw error;
  } finally {
    loaded.cleanup();
  }
}
