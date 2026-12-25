import { useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";
import {
  AudioLines,
  Captions,
  ChevronLeft,
  Clapperboard,
  Download,
  Gauge,
  Image,
  Layers,
  LoaderCircle,
  Megaphone,
  Mic,
  Pause,
  Play,
  Plus,
  Scissors,
  ScanLine,
  Sparkles,
  Timer,
  Trash2,
  Volume2,
  X,
  Zap,
} from "lucide-react";
import { AD_PRESETS, AD_VARIANTS, buildDiscordAd, voiceLine, type AdDraft, type AdVariant } from "@/lib/ad";
import { analyzeFile } from "@/lib/analyze";
import { makeDemoClips } from "@/lib/demo-reel";
import type { Clip, Mix, SfxId, StyleId, Touch } from "@/lib/edit-types";
import { emptyTouch } from "@/lib/edit-types";
import { applyTouch, buildPlan, formatCut, formatTime, laidSegments, timelineDuration } from "@/lib/edit-plan";
import { EditEngine } from "@/lib/engine";
import { forgetClipFile, loadClipFile, readMeta, storeClipFile, writeMeta, type ClipMeta } from "@/lib/project-store";
import { extensionFor, saveVideo } from "@/lib/save-video";
import { speakLine } from "@/lib/speak";
import { sharpenAd } from "@/lib/sharpen";
import { SFX_LABEL, SFX_ORDER, SFX_SHORT } from "@/lib/sfx";

const STYLES: { id: StyleId; name: string; blurb: string; icon: typeof Zap }[] = [
  { id: "punch", name: "Punch", blurb: "Hold, then hit the moment.", icon: Zap },
  { id: "meme", name: "Meme hold", blurb: "Sit on it. Boom on the turn.", icon: Timer },
  { id: "story", name: "Story", blurb: "Only the beats that matter.", icon: Layers },
  { id: "chaos", name: "Chaos", blurb: "A cut on every real twitch.", icon: Scissors },
];

const RATES = [1, 1.15, 1.25] as const;

type Job = { name: string; progress: number; error?: string };

function releaseClip(clip: Clip) {
  if (clip.url.startsWith("blob:")) URL.revokeObjectURL(clip.url);
}

function copyDraft(draft: AdDraft): AdDraft {
  return { ...draft, perks: [draft.perks[0], draft.perks[1], draft.perks[2]] };
}

function bytesFromB64(audio: string) {
  const binary = atob(audio);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

function energyBars(clip: Clip | undefined, start: number, end: number) {
  const count = 12;
  const bars: number[] = [];
  for (let index = 0; index < count; index++) {
    const at = start + ((end - start) * index) / Math.max(1, count - 1);
    let best = 0;
    let dist = Infinity;
    for (const sample of clip?.samples ?? []) {
      const gap = Math.abs(sample.t - at);
      if (gap < dist) {
        dist = gap;
        best = sample.delta;
      }
    }
    bars.push(Math.max(0.18, Math.min(1, best / 16)));
  }
  return bars;
}

function toMeta(clip: Clip): ClipMeta {
  return {
    id: clip.id,
    name: clip.name,
    duration: clip.duration,
    width: clip.width,
    height: clip.height,
    samples: clip.samples,
    poster: clip.poster,
    backdrop: clip.backdrop,
    board: clip.board,
  };
}

export function Studio() {
  const [phase, setPhase] = useState<"intake" | "scan" | "bay" | "ad">("intake");
  const [clips, setClips] = useState<Clip[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [style, setStyle] = useState<StyleId>("punch");
  const [intensity, setIntensity] = useState(0.35);
  const [seed, setSeed] = useState(1);
  const [touch, setTouch] = useState<Touch>(() => emptyTouch());
  const [captions, setCaptions] = useState(true);
  const [punches, setPunches] = useState(true);
  const [sfxOn, setSfxOn] = useState(true);
  const [orig, setOrig] = useState(0.72);
  const [sfxVol, setSfxVol] = useState(0.92);
  const [bed, setBed] = useState(0);
  const [signal, setSignal] = useState(false);
  const [rate, setRate] = useState<(typeof RATES)[number]>(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [banner, setBanner] = useState("");
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);
  const [ad, setAd] = useState<AdDraft>(() => copyDraft(AD_PRESETS[0]!.draft));
  const [variant, setVariant] = useState<AdVariant>("late");
  const [makingAd, setMakingAd] = useState(false);
  const [sharpening, setSharpening] = useState(false);
  const [readingFootage, setReadingFootage] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [voiceB64, setVoiceB64] = useState<string | null>(null);
  const [voiceText, setVoiceText] = useState<string | null>(null);
  const [hasProject, setHasProject] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const footageRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<EditEngine | null>(null);
  const clipsRef = useRef(clips);
  const planRef = useRef<ReturnType<typeof applyTouch> | null>(null);
  const mixRef = useRef<Mix>({ orig: 0.72, sfx: 0.92, rate: 1, captions: true, punches: true, bed: 0, signal: false });
  const abortRef = useRef(false);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const keepTouch = useRef(false);
  const trimDrag = useRef(false);
  const hydrated = useRef(false);
  const blobsRef = useRef(new Map<string, Blob>());

  const recipe = useMemo(
    () => (clips.length ? buildPlan(clips, style, intensity, seed) : null),
    [clips, style, intensity, seed],
  );
  const plan = useMemo(() => (recipe ? applyTouch(recipe, clips, touch) : null), [recipe, clips, touch]);
  const duration = plan ? timelineDuration(plan, rate) : 0;
  const laid = plan ? laidSegments(plan, rate) : [];
  const selected = plan?.segments.find((segment) => segment.id === selectedId) ?? null;
  const adCut = clips.some((clip) => clip.board);
  const backdrop = clips.find((clip) => clip.backdrop) ?? null;

  clipsRef.current = clips;
  planRef.current = plan;
  mixRef.current = { orig, sfx: sfxOn ? sfxVol : 0, rate, captions, punches, bed, signal };

  useEffect(() => {
    if (keepTouch.current) keepTouch.current = false;
    else {
      setTouch((current) => {
        const blank =
          !current.drop.length &&
          !Object.keys(current.sfx).length &&
          !Object.keys(current.caption).length &&
          !Object.keys(current.trim).length;
        return blank ? current : emptyTouch();
      });
    }
    const first = recipe?.segments.find((segment) => segment.sfx === "boom") ?? recipe?.segments[0];
    setSelectedId(first?.id ?? null);
  }, [recipe]);

  useEffect(() => {
    if (!plan?.segments.length) return;
    if (selectedId && plan.segments.some((segment) => segment.id === selectedId)) return;
    const next = plan.segments.find((segment) => segment.sfx === "boom") ?? plan.segments[0];
    setSelectedId(next?.id ?? null);
  }, [plan, selectedId]);

  useEffect(() => {
    if (phase !== "bay") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const engine = new EditEngine(canvas);
    engineRef.current = engine;
    if (clipsRef.current.length) engine.setClips(clipsRef.current);
    if (planRef.current) engine.setPlan(planRef.current);
    engine.setMix(mixRef.current);
    const unsubscribe = engine.subscribe(() => {
      setTime(engine.time);
      setPlaying(engine.isPlaying);
    });
    return () => {
      unsubscribe();
      engine.destroy();
      engineRef.current = null;
    };
  }, [phase]);

  useEffect(() => {
    engineRef.current?.setClips(clips);
  }, [clips]);

  useEffect(() => {
    if (plan) engineRef.current?.setPlan(plan);
  }, [plan]);

  useEffect(() => {
    engineRef.current?.setMix(mixRef.current);
  }, [orig, sfxVol, sfxOn, rate, captions, punches, bed, signal]);

  useEffect(() => {
    if (phase !== "bay" || !voiceB64) return;
    const engine = engineRef.current;
    if (!engine) return;
    void engine.loadVoice(bytesFromB64(voiceB64));
  }, [phase, voiceB64]);

  useEffect(() => {
    const block = (event: TouchEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".app-scroll, .bay-scroll, .shot-row, input, textarea, summary")) return;
      if (event.cancelable) event.preventDefault();
    };
    document.addEventListener("touchmove", block, { passive: false });
    return () => document.removeEventListener("touchmove", block);
  }, []);

  useEffect(() => {
    const meta = readMeta();
    setHasProject(Boolean(meta && (meta.files.length || meta.ad)));
    hydrated.current = true;
  }, []);

  useEffect(() => {
    if (!hydrated.current || !clips.length) return;
    const handle = window.setTimeout(() => {
      writeMeta({
        style,
        intensity,
        seed,
        variant,
        bed,
        signal,
        ad: clips.some((clip) => clip.board) ? ad : null,
        touch,
        voice: voiceB64,
        voiceText,
        coverTime: null,
        files: clips.map(toMeta),
      });
      setHasProject(true);
    }, 350);
    return () => window.clearTimeout(handle);
  }, [clips, style, intensity, seed, variant, bed, signal, ad, touch, voiceB64, voiceText]);

  useEffect(() => {
    return () => {
      for (const clip of clipsRef.current) releaseClip(clip);
    };
  }, []);

  useEffect(() => {
    if (!playing) return;
    const scroller = scrollerRef.current;
    const head = headRef.current;
    if (!scroller || !head) return;
    const left = head.offsetLeft;
    const view = scroller.clientWidth;
    const start = scroller.scrollLeft;
    if (left < start + 20 || left > start + view - 28) {
      scroller.scrollLeft = Math.max(0, left - view * 0.35);
    }
  }, [time, playing]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (phase !== "bay" || exporting) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (event.code !== "Space") return;
      event.preventDefault();
      const engine = engineRef.current;
      if (!engine) return;
      if (engine.isPlaying) engine.pause();
      else void engine.play();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, exporting]);

  async function ingest(files: File[], mode: "replace" | "append") {
    const list = files.filter((file) => file.type.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(file.name)).slice(0, 6);
    if (!list.length) {
      setBanner("Those files don't look like video.");
      return;
    }
    abortRef.current = false;
    setBanner("");
    setPhase("scan");
    setJobs(list.map((file) => ({ name: file.name, progress: 0 })));
    const found: Clip[] = [];
    for (let index = 0; index < list.length; index++) {
      if (abortRef.current) break;
      const file = list[index];
      if (!file) continue;
      try {
        const clip = await analyzeFile(
          file,
          (progress) => {
            setJobs((current) => current.map((job, jobIndex) => (jobIndex === index ? { ...job, progress } : job)));
          },
          () => abortRef.current,
        );
        found.push(clip);
        blobsRef.current.set(clip.id, file);
        void storeClipFile(clip.id, file);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Couldn't read that clip.";
        setJobs((current) => current.map((job, jobIndex) => (jobIndex === index ? { ...job, error: message } : job)));
      }
    }
    if (abortRef.current) {
      for (const clip of found) releaseStored(clip);
      setPhase(clipsRef.current.length ? "bay" : "intake");
      return;
    }
    if (!found.length) {
      setBanner("Couldn't read those clips. Try an mp4 from your camera roll.");
      setPhase(clipsRef.current.length ? "bay" : "intake");
      return;
    }
    setClips((current) => {
      const base = mode === "append" ? current : [];
      if (mode === "replace") {
        for (const clip of current) releaseStored(clip);
      }
      return [...base, ...found].slice(0, 6);
    });
    if ((mode === "append" ? clipsRef.current.length : 0) + found.length > 6) {
      setBanner("Keeping the first 6 clips.");
    }
    setPhase("bay");
  }

  async function onDemo() {
    abortRef.current = false;
    setBanner("");
    setPhase("scan");
    setJobs([{ name: "Building a demo reel", progress: 0.08 }]);
    try {
      const files = await makeDemoClips((progress) => {
        setJobs([{ name: "Building a demo reel", progress: 0.08 + progress * 0.35 }]);
      });
      if (abortRef.current) {
        setPhase("intake");
        return;
      }
      await ingest(files, "replace");
    } catch (error) {
      setBanner(error instanceof Error ? error.message : "Demo reel failed.");
      setPhase(clipsRef.current.length ? "bay" : "intake");
    }
  }

  function releaseStored(clip: Clip) {
    releaseClip(clip);
    blobsRef.current.delete(clip.id);
    if (!clip.board) void forgetClipFile(clip.id);
  }

  function removeClip(id: string) {
    setClips((current) => {
      const clip = current.find((item) => item.id === id);
      if (clip) releaseStored(clip);
      return current.filter((item) => item.id !== id);
    });
  }

  function rememberBlob(clip: Clip, blob: Blob) {
    blobsRef.current.set(clip.id, blob);
    void storeClipFile(clip.id, blob);
  }

  function applyVariant(id: AdVariant) {
    const next = AD_VARIANTS.find((item) => item.id === id);
    if (!next) return;
    setVariant(id);
    setStyle(next.style);
    setIntensity(next.intensity);
  }

  async function fetchVoice(draft: AdDraft) {
    const text = voiceLine(draft);
    if (text.length < 2) return;
    if (voiceText === text && voiceB64) return;
    setSpeaking(true);
    try {
      const result = await speakLine({ data: { text } });
      if (!result.ok) {
        setBanner(result.error);
        return;
      }
      setVoiceB64(result.audio);
      setVoiceText(text);
    } catch {
      setBanner("Couldn't say that line. The ad still plays.");
    } finally {
      setSpeaking(false);
    }
  }

  async function onFootage(file: File) {
    setReadingFootage(true);
    setBanner("");
    try {
      const clip = await analyzeFile(file, () => undefined, () => false);
      clip.backdrop = true;
      clip.name = "Footage";
      rememberBlob(clip, file);
      setClips((current) => {
        for (const item of current) {
          if (item.backdrop) releaseStored(item);
        }
        return [...current.filter((item) => !item.backdrop), clip];
      });
    } catch (error) {
      setBanner(error instanceof Error ? error.message : "Couldn't read that footage.");
    } finally {
      setReadingFootage(false);
    }
  }

  async function onSharpen() {
    if (sharpening) return;
    setSharpening(true);
    setBanner("");
    try {
      const result = await sharpenAd({
        data: { server: ad.server, hook: ad.hook, line: ad.line, perks: [ad.perks[0], ad.perks[1], ad.perks[2]] },
      });
      if (!result.ok) {
        setBanner(result.error);
        return;
      }
      setAd((current) => ({
        ...current,
        hook: result.hook || current.hook,
        line: result.line || current.line,
        perks: [
          result.perks[0] || current.perks[0],
          result.perks[1] || current.perks[1],
          result.perks[2] || current.perks[2],
        ],
      }));
    } catch {
      setBanner("Couldn't sharpen that. Your copy is still there.");
    } finally {
      setSharpening(false);
    }
  }

  async function onBuildAd() {
    if (makingAd) return;
    const server = ad.server.trim();
    if (!server) {
      setBanner("Put the server name in first.");
      return;
    }
    setMakingAd(true);
    setBanner("");
    const look = AD_VARIANTS.find((item) => item.id === variant) ?? AD_VARIANTS[0]!;
    try {
      const [next] = await Promise.all([buildDiscordAd({ ...ad, server }), fetchVoice({ ...ad, server })]);
      setClips((current) => {
        const kept = current.filter((clip) => clip.backdrop);
        for (const clip of current) {
          if (!clip.backdrop) releaseStored(clip);
        }
        return [...next, ...kept];
      });
      setStyle(look.style);
      setIntensity(look.intensity);
      setBed(0.5);
      setSignal(true);
      setPhase("bay");
    } catch (error) {
      setBanner(error instanceof Error ? error.message : "Couldn't build that ad.");
    } finally {
      setMakingAd(false);
    }
  }

  async function onSpeak() {
    const text = voiceLine(ad);
    if (voiceB64 && voiceText === text) {
      engineRef.current?.seek(0);
      void engineRef.current?.play();
      return;
    }
    await fetchVoice(ad);
    engineRef.current?.seek(0);
  }

  async function onCover() {
    const blob = await engineRef.current?.coverBlob();
    if (!blob) {
      setBanner("Couldn't grab that frame.");
      return;
    }
    const result = await saveVideo(blob, "boomcut-cover.jpg");
    if (result === "downloaded") setBanner("Saved boomcut-cover.jpg");
    if (result === "shared") setBanner("Cover ready to share.");
  }

  async function openLast() {
    const meta = readMeta();
    if (!meta?.files.length) {
      setBanner("No saved cut on this phone.");
      return;
    }
    keepTouch.current = true;
    const next: Clip[] = [];
    for (const file of meta.files) {
      const blob = file.board ? null : await loadClipFile(file.id);
      const url = blob ? URL.createObjectURL(blob) : "";
      if (blob) blobsRef.current.set(file.id, blob);
      next.push({
        id: file.id,
        name: file.name,
        url,
        duration: file.duration,
        width: file.width,
        height: file.height,
        samples: file.samples,
        poster: file.poster,
        backdrop: file.backdrop,
        board: file.board,
      });
    }
    setStyle(meta.style);
    setIntensity(meta.intensity);
    setSeed(meta.seed);
    setVariant(meta.variant ?? "late");
    setBed(meta.bed ?? 0);
    setSignal(Boolean(meta.signal));
    setTouch(meta.touch ?? emptyTouch());
    setVoiceB64(meta.voice);
    setVoiceText(meta.voiceText);
    if (meta.ad) setAd(copyDraft(meta.ad));
    setClips((current) => {
      for (const clip of current) releaseClip(clip);
      return next;
    });
    setPhase("bay");
  }

  function beginTrim(event: ReactPointerEvent<HTMLSpanElement>, segId: string, edge: "in" | "out") {
    event.stopPropagation();
    event.preventDefault();
    const item = laid.find((entry) => entry.seg.id === segId);
    const clip = clips.find((entry) => entry.id === item?.seg.clipId);
    if (!item || !clip) return;
    const originX = event.clientX;
    const originIn = item.seg.in;
    const originOut = item.seg.out;
    const width = event.currentTarget.parentElement?.clientWidth ?? 80;
    const sourcePerPx = (originOut - originIn) / Math.max(48, width);
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - originX;
      if (Math.abs(dx) > 3) moved = true;
      const delta = dx * sourcePerPx;
      let inn = edge === "in" ? originIn + delta : originIn;
      let out = edge === "out" ? originOut + delta : originOut;
      inn = Math.max(0, Math.min(inn, clip.duration - 0.2));
      out = Math.max(inn + 0.2, Math.min(clip.duration, out));
      setTouch((current) => ({ ...current, trim: { ...current.trim, [segId]: { in: inn, out } } }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (moved) trimDrag.current = true;
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* pointer already gone */
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  function dropShot(id: string) {
    if ((plan?.segments.length ?? 0) <= 1) {
      setBanner("Keep at least one shot.");
      return;
    }
    setTouch((current) => ({ ...current, drop: current.drop.includes(id) ? current.drop : [...current.drop, id] }));
    setBanner("");
  }

  function togglePlay() {
    const engine = engineRef.current;
    if (!engine || exporting) return;
    if (engine.isPlaying) engine.pause();
    else void engine.play();
  }

  async function onExport() {
    const engine = engineRef.current;
    if (!engine || exporting) return;
    setExporting(true);
    setExportPct(0);
    setBanner("");
    try {
      const blob = await engine.exportVideo((progress) => {
        const pct = Math.round(progress * 100);
        setExportPct((current) => (current === pct ? current : pct));
      });
      const ext = extensionFor(blob.type);
      const adCut = clipsRef.current.some((clip) => clip.board);
      const result = await saveVideo(blob, `${adCut ? "discord-ad" : "boomcut"}.${ext}`);
      if (result === "downloaded") setBanner(`Saved ${adCut ? "discord-ad" : "boomcut"}.${ext}`);
      if (result === "shared") setBanner("Ready to share.");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setBanner(error instanceof Error ? error.message : "Export failed.");
    } finally {
      setExporting(false);
    }
  }

  const fileInput = (
    <input
      ref={fileRef}
      className="sr-only"
      type="file"
      accept="video/*"
      multiple
      suppressHydrationWarning
      onChange={(event) => {
        const files = [...(event.target.files ?? [])];
        event.target.value = "";
        if (files.length) void ingest(files, clips.length ? "append" : "replace");
      }}
    />
  );

  if (phase === "scan") {
    return (
      <main className="app-scroll mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-6">
        <Brand />
        <div>
          <h1 className="font-display text-4xl leading-none">Finding the cuts</h1>
          <p className="mt-3 text-muted">Reading motion so a cut only lands when the picture actually changes.</p>
        </div>
        <ul className="flex flex-col gap-4" aria-live="polite">
          {jobs.map((job) => (
            <li key={job.name} className="rounded-2xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="truncate font-medium">{job.name}</p>
                <span className="tabular-nums text-sm text-muted">
                  {job.error ? "Failed" : `${Math.round(job.progress * 100)}%`}
                </span>
              </div>
              <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-2">
                <div className="h-full bg-primary" style={{ width: `${Math.round(job.progress * 100)}%` }} />
              </div>
              {job.error ? <p className="mt-2 text-sm text-fg">{job.error}</p> : null}
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="mt-auto h-12 rounded-full border border-border bg-surface font-semibold"
          onClick={() => {
            abortRef.current = true;
          }}
        >
          Cancel
        </button>
      </main>
    );
  }

  if (phase === "ad") {
    return (
      <main className="app-scroll mx-auto flex w-full max-w-xl flex-col px-4 py-6">
        <button
          type="button"
          className="inline-flex h-11 items-center gap-1 self-start text-sm font-semibold text-muted"
          onClick={() => setPhase(clips.length ? "bay" : "intake")}
        >
          <ChevronLeft className="size-4" />
          Back
        </button>
        <h1 className="mt-4 font-display text-4xl leading-none">Discord ad</h1>
        <p className="mt-3 text-base leading-relaxed text-muted">
          Four beats, three feels. The boom still lands on the join card. A spoken line and a quiet beat sit under the words.
        </p>
        <p className="mt-4 text-xs font-semibold tracking-wide text-muted">FEEL</p>
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {AD_VARIANTS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={variant === item.id}
              className={`h-11 shrink-0 rounded-full px-4 text-sm font-semibold ${
                variant === item.id ? "bg-primary text-primary-ink" : "border border-border bg-surface text-fg"
              }`}
              onClick={() => applyVariant(item.id)}
            >
              {item.name}
            </button>
          ))}
        </div>
        <div className="mt-4 flex gap-2 overflow-x-auto pb-1">
          {AD_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="h-11 shrink-0 rounded-full border border-border bg-surface px-4 text-sm font-semibold"
              onClick={() => {
                setAd(copyDraft(preset.draft));
                setVoiceB64(null);
                setVoiceText(null);
                setBanner("");
              }}
            >
              {preset.name}
            </button>
          ))}
        </div>
        <div className="mt-4 flex flex-col gap-4">
          <Field label="Server name" value={ad.server} onChange={(server) => setAd((current) => ({ ...current, server }))} />
          <Field
            label="Invite"
            value={ad.invite}
            placeholder="discord.gg/your-server"
            onChange={(invite) => setAd((current) => ({ ...current, invite }))}
          />
          <Field label="Hook" value={ad.hook} onChange={(hook) => setAd((current) => ({ ...current, hook }))} />
          <Field
            label="What it is"
            value={ad.line}
            multiline
            onChange={(line) => setAd((current) => ({ ...current, line }))}
          />
          {([0, 1, 2] as const).map((index) => (
            <Field
              key={index}
              label={`Perk ${index + 1}`}
              value={ad.perks[index]}
              onChange={(value) =>
                setAd((current) => {
                  const perks = [current.perks[0], current.perks[1], current.perks[2]] as AdDraft["perks"];
                  perks[index] = value;
                  return { ...current, perks };
                })
              }
            />
          ))}
        </div>
        <input
          ref={footageRef}
          className="sr-only"
          type="file"
          accept="video/*"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void onFootage(file);
          }}
        />
        <button
          type="button"
          className="mt-4 inline-flex h-12 items-center justify-center gap-2 rounded-full border border-border bg-surface px-4 text-sm font-semibold"
          onClick={() => footageRef.current?.click()}
          disabled={readingFootage}
        >
          {readingFootage ? <LoaderCircle className="size-4 animate-spin" /> : <Clapperboard className="size-4 text-primary" />}
          {backdrop ? "Swap the footage behind the words" : "Put footage behind the words"}
        </button>
        {banner ? <p className="mt-4 text-sm text-fg">{banner}</p> : null}
        <div className="mt-6 flex flex-col gap-3">
          <button
            type="button"
            className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-border bg-surface font-semibold"
            onClick={() => void onSharpen()}
            disabled={sharpening || makingAd || speaking}
          >
            {sharpening ? <LoaderCircle className="size-4 animate-spin" /> : <ScanLine className="size-4 text-primary" />}
            {sharpening ? "Sharpening" : "Sharpen the copy"}
          </button>
          <button
            type="button"
            className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-primary font-semibold text-primary-ink"
            onClick={() => void onBuildAd()}
            disabled={makingAd || speaking || sharpening || !ad.server.trim()}
          >
            {makingAd || speaking ? <LoaderCircle className="size-4 animate-spin" /> : <Megaphone className="size-4" />}
            {speaking ? "Saying the line" : makingAd ? "Building" : "Make the ad"}
          </button>
        </div>
      </main>
    );
  }

  if (phase === "intake") {
    return (
      <main className="app-scroll mx-auto flex w-full max-w-3xl flex-col px-4 py-4">
        {fileInput}
        <Brand />
        <h1 className="mt-5 max-w-xl font-display text-4xl leading-none sm:text-5xl">
          Drop the clips. Leave with a cut.
        </h1>
        <p className="mt-4 max-w-xl text-base leading-relaxed text-muted">
          BoomCut holds the shot and only cuts when the picture actually changes. Vine boom, whoosh, and bass land on
          that moment. Or skip the footage and cut a Discord ad from a few lines.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3">
          {STYLES.map((item) => (
            <StyleCard key={item.id} item={item} active={style === item.id} onPick={() => setStyle(item.id)} />
          ))}
        </div>
        {clips.length ? (
          <ul className="mt-6 flex gap-3 overflow-x-auto pb-1">
            {clips.map((clip) => (
              <li key={clip.id} className="w-28 shrink-0">
                <div className="relative overflow-hidden rounded-xl border border-border bg-surface">
                  <img src={clip.poster} alt="" className="aspect-[9/16] w-full object-cover" />
                  <button
                    type="button"
                    className="absolute top-1 right-1 grid size-11 place-items-center rounded-full bg-bg text-fg"
                    aria-label={`Remove ${clip.name}`}
                    onClick={() => removeClip(clip.id)}
                  >
                    <X className="size-4" />
                  </button>
                </div>
                <p className="mt-1 truncate text-xs text-muted">{clip.name}</p>
              </li>
            ))}
          </ul>
        ) : (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="mt-5 flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-surface px-4 py-8 text-center"
          >
            <Clapperboard className="size-8 text-primary" />
            <span className="font-semibold">Add clips from your camera roll</span>
            <span className="max-w-xs text-sm text-muted">One clip or a few. Order is the order of the cut.</span>
          </button>
        )}
        {banner ? <p className="mt-4 text-sm text-fg">{banner}</p> : null}
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <button
            type="button"
            className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-full bg-primary px-5 font-semibold text-primary-ink"
            onClick={() => (clips.length ? setPhase("bay") : fileRef.current?.click())}
          >
            {clips.length ? <Play className="size-4" /> : <Plus className="size-4" />}
            {clips.length ? "Open the cut" : "Add clips"}
          </button>
          <button
            type="button"
            className="inline-flex h-12 flex-1 items-center justify-center gap-2 rounded-full border border-border bg-surface px-5 font-semibold"
            onClick={() => void onDemo()}
          >
            <Sparkles className="size-4 text-primary" />
            Try a demo reel
          </button>
        </div>
        <button
          type="button"
          className="mt-3 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full border border-border bg-surface px-5 font-semibold"
          onClick={() => {
            setBanner("");
            setPhase("ad");
          }}
        >
          <Megaphone className="size-4 text-primary" />
          Make a Discord ad
        </button>
        {hasProject ? (
          <button
            type="button"
            className="mt-3 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full border border-border px-5 font-semibold"
            onClick={() => void openLast()}
          >
            Open the last cut
          </button>
        ) : null}
        {clips.length ? (
          <button
            type="button"
            className="mt-3 inline-flex h-12 items-center justify-center gap-2 rounded-full border border-border px-5 font-semibold"
            onClick={() => fileRef.current?.click()}
          >
            <Plus className="size-4" />
            Add another clip
          </button>
        ) : null}
      </main>
    );
  }

  const widths = laid.map((item) => Math.max(68, Math.round(item.dur * 100)));
  let played = 0;
  let passed = 0;
  for (let index = 0; index < laid.length; index++) {
    const item = laid[index];
    const width = widths[index] ?? 0;
    if (!item) continue;
    if (time >= item.end) {
      played += width;
      passed += 1;
    } else if (time > item.start) {
      played += width * ((time - item.start) / item.dur);
      break;
    } else break;
  }
  played += passed * 4;

  return (
    <main className="app-lock bg-bg text-fg">
      {fileInput}
      <header className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
        <button
          type="button"
          className="grid size-11 place-items-center rounded-full border border-border bg-surface"
          aria-label="Back"
          onClick={() => {
            engineRef.current?.pause();
            setPhase("intake");
          }}
        >
          <ChevronLeft className="size-5" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="font-display text-xl leading-none tracking-wide">BOOMCUT</p>
          <p className="truncate text-sm text-muted">
            {STYLES.find((item) => item.id === style)?.name} ·{" "}
            <span className="tabular-nums">{formatTime(duration)}</span>
            {" · "}
            {plan?.segments.length ?? 0} {(plan?.segments.length ?? 0) === 1 ? "shot" : "shots"}
          </p>
        </div>
        {adCut ? (
          <button
            type="button"
            className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-surface px-4 text-sm font-semibold"
            onClick={() => {
              engineRef.current?.pause();
              setPhase("ad");
            }}
          >
            Edit ad
          </button>
        ) : (
          <button
            type="button"
            className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-surface px-4 text-sm font-semibold"
            onClick={() => fileRef.current?.click()}
          >
            <Plus className="size-4" />
            Add
          </button>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col px-3">
        <div className="stage-slot min-h-0 flex-1">
          <div className="stage-frame relative overflow-hidden rounded-2xl border border-border bg-surface">
            <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
            <button
              type="button"
              className="absolute inset-0 grid place-items-center"
              aria-label={playing ? "Pause" : "Play"}
              onClick={togglePlay}
            >
              {!playing && !exporting ? (
                <span className="grid size-16 place-items-center rounded-full bg-primary text-primary-ink">
                  <Play className="size-7 translate-x-0.5" />
                </span>
              ) : null}
            </button>
            {exporting ? (
              <div className="absolute inset-0 grid place-items-center bg-bg/80 px-6 text-center">
                <div>
                  <LoaderCircle className="mx-auto size-8 animate-spin text-primary" />
                  <p className="mt-3 font-display text-3xl leading-none">{exportPct}%</p>
                  <p className="mt-2 text-sm text-muted">Rendering the cut with the hits baked in.</p>
                  <button
                    type="button"
                    className="mt-4 h-11 rounded-full border border-border px-4 font-semibold"
                    onClick={() => engineRef.current?.cancel()}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div ref={scrollerRef} className="shot-row mt-3 shrink-0 touch-pan-x overflow-x-auto pb-1">
          <div className="relative flex h-16 gap-1" style={{ width: widths.reduce((sum, width) => sum + width, 0) + Math.max(0, widths.length - 1) * 4 }}>
            <div ref={headRef} className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-primary" style={{ left: played }} />
            {laid.map((item, index) => {
              const hot = item.seg.sfx === "boom";
              const active = item.seg.id === selectedId;
              return (
                <div
                  key={item.seg.id}
                  role="button"
                  tabIndex={0}
                  style={{ width: widths[index] }}
                  className={`relative flex h-full shrink-0 flex-col items-start justify-between rounded-lg px-2 py-1.5 text-left ${
                    hot ? "bg-primary text-primary-ink" : "bg-surface-2 text-fg"
                  } ${active ? "ring-2 ring-fg" : ""}`}
                  onClick={() => {
                    if (trimDrag.current) {
                      trimDrag.current = false;
                      return;
                    }
                    setSelectedId(item.seg.id);
                    engineRef.current?.seek(item.start);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    setSelectedId(item.seg.id);
                    engineRef.current?.seek(item.start);
                  }}
                >
                  <span className="pointer-events-none text-xs font-semibold">{item.seg.sfx ? SFX_SHORT[item.seg.sfx] : "DRY"}</span>
                  <span className="pointer-events-none absolute inset-x-1 bottom-1 flex h-2 items-end gap-px">
                    {energyBars(clips.find((clip) => clip.id === item.seg.clipId), item.seg.in, item.seg.out).map((level, bar) => (
                      <span
                        key={bar}
                        className="flex-1 rounded-sm bg-current opacity-60"
                        style={{ height: `${Math.round(level * 100)}%` }}
                      />
                    ))}
                  </span>
                  <span className="pointer-events-none tabular-nums text-xs opacity-80">{formatCut(item.dur)}</span>
                  <span
                    className="trim-handle absolute inset-y-0 left-0 z-10 w-5 cursor-ew-resize"
                    aria-label="Trim in"
                    onPointerDown={(event) => beginTrim(event, item.seg.id, "in")}
                    onClick={(event) => event.stopPropagation()}
                  />
                  <span
                    className="trim-handle absolute inset-y-0 right-0 z-10 w-5 cursor-ew-resize"
                    aria-label="Trim out"
                    onPointerDown={(event) => beginTrim(event, item.seg.id, "out")}
                    onClick={(event) => event.stopPropagation()}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="bay-dock shrink-0 border-t border-border bg-bg">
        <div className="bay-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="grid size-12 place-items-center rounded-full bg-primary text-primary-ink"
            aria-label={playing ? "Pause" : "Play"}
            onClick={togglePlay}
            disabled={exporting}
          >
            {playing ? <Pause className="size-5" /> : <Play className="size-5 translate-x-0.5" />}
          </button>
          <p className="min-w-24 tabular-nums text-sm text-muted">
            {formatTime(Math.min(time, duration))} / {formatTime(duration)}
          </p>
          <div className="ml-auto flex gap-1">
            {RATES.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={rate === value}
                className={`h-11 rounded-full px-3 text-sm font-semibold ${
                  rate === value ? "bg-primary text-primary-ink" : "bg-surface text-fg"
                }`}
                onClick={() => setRate(value)}
              >
                {value === 1 ? "1×" : `${value}×`}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          <IconToggle label="Captions" pressed={captions} onClick={() => setCaptions((value) => !value)}>
            <Captions className="size-4" />
          </IconToggle>
          <IconToggle label="Punch zoom" pressed={punches} onClick={() => setPunches((value) => !value)}>
            <Gauge className="size-4" />
          </IconToggle>
          <IconToggle label="Signal" pressed={signal} onClick={() => setSignal((value) => !value)}>
            <ScanLine className="size-4" />
          </IconToggle>
          <IconToggle label="Hits" pressed={sfxOn} onClick={() => setSfxOn((value) => !value)}>
            <Volume2 className="size-4" />
          </IconToggle>
          <button
            type="button"
            className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-surface px-3 text-sm font-semibold"
            onClick={() => setSeed((value) => value + 1)}
          >
            <Sparkles className="size-4 text-primary" />
            Recut
          </button>
          <button
            type="button"
            className="inline-flex h-11 items-center gap-2 rounded-full border border-border bg-surface px-3 text-sm font-semibold"
            onClick={() => void onCover()}
          >
            <Image className="size-4 text-primary" />
            Cover
          </button>
        </div>

        {adCut ? (
          <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
            {AD_VARIANTS.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={variant === item.id}
                className={`h-11 shrink-0 rounded-full px-4 text-sm font-semibold ${
                  variant === item.id ? "bg-primary text-primary-ink" : "bg-surface text-fg"
                }`}
                onClick={() => applyVariant(item.id)}
              >
                {item.name}
              </button>
            ))}
            <button
              type="button"
              className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full border border-border bg-surface px-3 text-sm font-semibold"
              onClick={() => void onSpeak()}
              disabled={speaking}
            >
              {speaking ? <LoaderCircle className="size-4 animate-spin" /> : <Mic className="size-4 text-primary" />}
              Speak
            </button>
          </div>
        ) : null}

        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          {STYLES.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={style === item.id}
              className={`h-11 shrink-0 rounded-full px-4 text-sm font-semibold ${
                style === item.id ? "bg-primary text-primary-ink" : "bg-surface text-fg"
              }`}
              onClick={() => setStyle(item.id)}
            >
              {item.name}
            </button>
          ))}
        </div>

        <div className="mt-3">
          <p className="text-xs font-semibold tracking-wide text-muted">
            {selected ? "HIT ON THIS CUT" : "TAP A CUT"}
          </p>
          <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
            <SfxChip
              label="Dry"
              active={selected?.sfx === null}
              disabled={!selected}
              onClick={() =>
                selected && setTouch((current) => ({ ...current, sfx: { ...current.sfx, [selected.id]: null } }))
              }
            />
            {SFX_ORDER.map((id) => (
              <SfxChip
                key={id}
                label={SFX_LABEL[id]}
                active={selected?.sfx === id}
                disabled={!selected}
                onClick={() =>
                  selected && setTouch((current) => ({ ...current, sfx: { ...current.sfx, [selected.id]: id } }))
                }
              />
            ))}
          </div>
          {selected ? (
            <div className="mt-3 flex flex-col gap-2">
              <label className="block">
                <span className="text-xs font-semibold tracking-wide text-muted">LINE ON THIS CUT</span>
                <input
                  className="mt-2 h-12 w-full rounded-xl border border-border bg-surface px-3 text-base"
                  value={touch.caption[selected.id] ?? selected.caption ?? ""}
                  placeholder="Type a caption"
                  onChange={(event) => {
                    const value = event.target.value;
                    setTouch((current) => ({ ...current, caption: { ...current.caption, [selected.id]: value } }));
                  }}
                />
              </label>
              <button
                type="button"
                className="inline-flex h-11 items-center justify-center gap-2 self-start rounded-full border border-border px-4 text-sm font-semibold"
                onClick={() => dropShot(selected.id)}
              >
                <Trash2 className="size-4" />
                Drop this shot
              </button>
            </div>
          ) : null}
        </div>

        <details className="mt-3 rounded-2xl border border-border bg-surface px-3 py-2">
          <summary className="cursor-pointer py-2 text-sm font-semibold">Sound mix</summary>
          <div className="flex flex-col gap-2 pb-2">
            <Slider label="Clip audio" value={orig} onChange={setOrig} />
            <Slider label="Hits" value={sfxVol} onChange={setSfxVol} />
            <Slider label="Music bed" value={bed} onChange={setBed} />
            <Slider
              label="Cut sensitivity"
              value={intensity}
              minLabel="Big moments"
              maxLabel="Every move"
              onChange={setIntensity}
            />
            {clips.length ? (
              <ul className="mt-2 flex gap-2 overflow-x-auto">
                {clips.map((clip) => (
                  <li key={clip.id} className="relative w-16 shrink-0">
                    <img src={clip.poster} alt="" className="aspect-[9/16] w-full rounded-lg object-cover" />
                    <button
                      type="button"
                      className="absolute top-0 right-0 grid size-11 place-items-center rounded-full bg-bg text-fg"
                      aria-label={`Remove ${clip.name}`}
                      onClick={() => removeClip(clip.id)}
                    >
                      <X className="size-3" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </details>
        </div>

        <div className="shrink-0 px-3 pt-2">
        {banner ? (
          <p className="pb-2 text-sm text-fg" role="status">
            {banner}
          </p>
        ) : null}

        <button
          type="button"
          className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-primary font-semibold text-primary-ink"
          onClick={() => void onExport()}
          disabled={exporting || !plan}
        >
          <Download className="size-4" />
          {exporting ? `Rendering ${exportPct}%` : "Export vertical cut"}
        </button>
        <p className="mt-2 mb-1 text-center text-xs text-muted">
          Vine boom, whoosh, and the rest are made on the hit, then saved into the file.
        </p>
        </div>
      </div>
    </main>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  multiline,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
}) {
  const className = "mt-2 w-full rounded-xl border border-border bg-surface px-3 text-base text-fg";
  return (
    <label className="block">
      <span className="text-sm font-semibold">{label}</span>
      {multiline ? (
        <textarea
          className={`${className} h-24 py-3`}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          className={`${className} h-12`}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-3">
      <span className="grid size-11 place-items-center rounded-xl bg-primary text-primary-ink">
        <AudioLines className="size-5" />
      </span>
      <div>
        <p className="font-display text-2xl leading-none tracking-wide">BOOMCUT</p>
        <p className="text-sm text-muted">TikTok chop bay</p>
      </div>
    </div>
  );
}

function StyleCard({
  item,
  active,
  onPick,
}: {
  item: (typeof STYLES)[number];
  active: boolean;
  onPick: () => void;
}) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onPick}
      className={`flex min-h-24 flex-col items-start gap-2 rounded-2xl border px-3 py-3 text-left ${
        active ? "border-primary bg-surface-2" : "border-border bg-surface"
      }`}
    >
      <Icon className={`size-5 ${active ? "text-primary" : "text-muted"}`} />
      <span>
        <span className="block font-semibold">{item.name}</span>
        <span className="mt-1 block text-sm text-muted">{item.blurb}</span>
      </span>
    </button>
  );
}

function IconToggle({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`inline-flex h-11 items-center gap-2 rounded-full px-3 text-sm font-semibold ${
        pressed ? "bg-primary text-primary-ink" : "bg-surface text-fg"
      }`}
    >
      {children}
      <span>{label}</span>
    </button>
  );
}

function SfxChip({
  label,
  active,
  disabled,
  onClick,
}: {
  label: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={active}
      onClick={onClick}
      className={`h-11 shrink-0 rounded-full px-3 text-sm font-semibold ${
        active ? "bg-primary text-primary-ink" : "border border-border bg-bg text-fg"
      }`}
    >
      {label}
    </button>
  );
}

function Slider({
  label,
  value,
  onChange,
  minLabel,
  maxLabel,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  minLabel?: string;
  maxLabel?: string;
}) {
  return (
    <label className="block">
      <span className="flex items-center justify-between text-sm">
        <span>{label}</span>
        {minLabel && maxLabel ? (
          <span className="text-muted">{value < 0.45 ? minLabel : value > 0.62 ? maxLabel : "Medium"}</span>
        ) : (
          <span className="tabular-nums text-muted">{Math.round(value * 100)}</span>
        )}
      </span>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={value}
        aria-label={label}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}
