import type { Clip, EditPlan, LaidSegment, Segment, SfxId, StyleId, Touch } from "@/lib/edit-types";
import { captionFor, isPunchSfx } from "@/lib/sfx";

const STYLE_FEEL: Record<StyleId, { hold: number; loose: number; tight: number; budget: number }> = {
  punch: { hold: 1.35, loose: 0.72, tight: 0.4, budget: 40 },
  meme: { hold: 2.15, loose: 0.8, tight: 0.5, budget: 48 },
  story: { hold: 2.7, loose: 0.86, tight: 0.58, budget: 55 },
  chaos: { hold: 0.48, loose: 0.5, tight: 0.22, budget: 22 },
};

const PATTERNS: Record<StyleId, SfxId[]> = {
  punch: ["whoosh", "boom", "pop", "bass", "boom", "sparkle", "slap", "ding"],
  meme: ["boom", "scratch", "boom", "boom", "ding", "cash"],
  story: ["whoosh", "bass", "riser", "boom", "ding"],
  chaos: ["pop", "boom", "slap", "whoosh", "horn", "pop", "sparkle", "boom"],
};

const CAPTION_ON = new Set<SfxId>(["boom", "scratch", "horn", "riser", "slap", "cash"]);

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function averageEnergy(clip: Clip) {
  if (!clip.samples.length) return 0;
  let total = 0;
  for (const sample of clip.samples) total += sample.delta;
  return total / clip.samples.length;
}

function energyNear(clip: Clip, time: number) {
  let best = 0;
  let dist = Infinity;
  for (const sample of clip.samples) {
    const d = Math.abs(sample.t - time);
    if (d < dist) {
      dist = d;
      best = sample.delta;
    }
  }
  return best;
}

function bestWindow(clip: Clip, length: number) {
  if (clip.duration <= length + 0.05) return { start: 0, end: clip.duration };
  const maxStart = Math.max(0, clip.duration - length);
  let bestStart = 0;
  let bestScore = -1;
  const step = Math.max(0.3, maxStart / 28);
  for (let start = 0; start <= maxStart + 0.001; start += step) {
    const end = start + length;
    let energy = 0;
    for (const sample of clip.samples) {
      if (sample.t >= start && sample.t < end) energy += sample.delta;
    }
    const score = energy * (1 - (start / clip.duration) * 0.18);
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }
  return { start: bestStart, end: Math.min(clip.duration, bestStart + length) };
}

function allocate(clips: Clip[], budget: number) {
  if (clips.length === 1) {
    const only = clips[0];
    if (!only) return [];
    const window = bestWindow(only, Math.min(budget, only.duration));
    return [{ clip: only, ...window }];
  }
  const weights = clips.map((clip) => averageEnergy(clip) + 0.25);
  const sum = weights.reduce((total, weight) => total + weight, 0) || 1;
  const wanted = clips.map((clip, index) =>
    Math.min(clip.duration, Math.max(Math.min(2.2, clip.duration), budget * ((weights[index] ?? 0) / sum))),
  );
  const wantedSum = wanted.reduce((total, value) => total + value, 0) || 1;
  const scale = Math.min(1, budget / wantedSum);
  return clips.map((clip, index) => {
    const len = Math.min(clip.duration, Math.max(Math.min(1.2, clip.duration), (wanted[index] ?? 0) * scale));
    const window = bestWindow(clip, len);
    return { clip, ...window };
  });
}

function median(values: number[]) {
  if (!values.length) return 0;
  const copy = [...values].sort((a, b) => a - b);
  const mid = Math.floor(copy.length / 2);
  return copy.length % 2 ? (copy[mid] ?? 0) : ((copy[mid - 1] ?? 0) + (copy[mid] ?? 0)) / 2;
}

function samplesIn(clip: Clip, start: number, end: number) {
  const raw = clip.samples
    .filter((sample) => sample.t >= start - 0.04 && sample.t <= end + 0.04)
    .slice()
    .sort((a, b) => a.t - b.t);
  const deduped: { t: number; delta: number }[] = [];
  for (const sample of raw) {
    const last = deduped[deduped.length - 1];
    if (last && sample.t - last.t < 0.06) {
      if (sample.delta > last.delta) deduped[deduped.length - 1] = { t: sample.t, delta: sample.delta };
    } else {
      deduped.push({ t: sample.t, delta: sample.delta });
    }
  }
  if (deduped.length < 3) return deduped;
  return deduped.map((sample, index) => {
    const prev = deduped[Math.max(0, index - 1)]?.delta ?? sample.delta;
    const next = deduped[Math.min(deduped.length - 1, index + 1)]?.delta ?? sample.delta;
    return { t: sample.t, delta: prev * 0.22 + sample.delta * 0.56 + next * 0.22 };
  });
}

function trimEdges(samples: { t: number; delta: number }[], start: number, end: number) {
  if (end - start < 3.2 || samples.length < 6) return { start, end };
  const body = samples.filter((sample) => sample.t >= start && sample.t <= end);
  const med = median(body.map((sample) => sample.delta));
  const loud = Math.max(med * 1.85, med + 8);
  const first = body.find((sample) => sample.delta >= loud);
  const last = [...body].reverse().find((sample) => sample.delta >= loud);
  let nextStart = start;
  let nextEnd = end;
  if (first && first.t - start > 0.85) nextStart = Math.max(start, first.t - 0.25);
  if (last && end - last.t > 0.85) nextEnd = Math.min(end, last.t + 0.35);
  if (nextEnd - nextStart < 1.4) return { start, end };
  if (end - start - (nextEnd - nextStart) > (end - start) * 0.28) return { start, end };
  return { start: nextStart, end: nextEnd };
}

function momentCuts(clip: Clip, start: number, end: number, hold: number, barRatio: number) {
  const samples = samplesIn(clip, start, end);
  const span = end - start;
  if (span < hold * 1.15 || samples.length < 4) return [] as number[];
  const peaks: { t: number; delta: number; pop: number }[] = [];
  for (let index = 1; index < samples.length - 1; index++) {
    const cur = samples[index];
    const prev = samples[index - 1];
    const next = samples[index + 1];
    if (!cur || !prev || !next) continue;
    if (cur.delta < prev.delta || cur.delta < next.delta) continue;
    if (cur.delta - prev.delta < 0.35 && cur.delta - next.delta < 0.35) continue;
    const around: number[] = [];
    for (let neighbor = Math.max(0, index - 4); neighbor <= Math.min(samples.length - 1, index + 4); neighbor++) {
      if (neighbor !== index) around.push(samples[neighbor]?.delta ?? 0);
    }
    const pop = cur.delta - median(around);
    if (pop > 0.8) peaks.push({ t: cur.t, delta: cur.delta, pop });
  }
  if (!peaks.length) return [];
  const top = peaks.reduce((best, peak) => Math.max(best, peak.pop), 0);
  const floor = Math.max(3.2, top * barRatio);
  const eligible = peaks
    .filter((peak) => peak.pop >= floor && peak.t > start + hold * 0.55 && peak.t < end - 0.28)
    .sort((a, b) => a.t - b.t);
  const kept: { t: number; pop: number }[] = [];
  for (const peak of eligible) {
    const last = kept[kept.length - 1];
    if (!last || peak.t - last.t >= hold) {
      kept.push(peak);
      continue;
    }
    if (peak.pop > last.pop) {
      const before = kept[kept.length - 2];
      if (!before || peak.t - before.t >= hold) kept[kept.length - 1] = peak;
    }
  }
  return kept.map((peak) => peak.t);
}

function spansFromCuts(clip: Clip, start: number, end: number, cuts: number[], hold: number) {
  const points = [...cuts, end];
  const spans: { in: number; out: number; energy: number }[] = [];
  let cursor = start;
  for (const point of points) {
    const at = Math.min(end, point);
    if (at - cursor < 0.18) continue;
    spans.push({ in: cursor, out: at, energy: energyNear(clip, cursor) });
    cursor = at;
  }
  if (cursor < end - 0.12) {
    spans.push({ in: cursor, out: end, energy: energyNear(clip, cursor) });
  }
  if (spans.length >= 2) {
    const tail = spans[spans.length - 1];
    const prev = spans[spans.length - 2];
    if (tail && prev && tail.out - tail.in < hold * 0.42) {
      prev.out = tail.out;
      spans.pop();
    }
  }
  if (!spans.length && end - start > 0.12) {
    spans.push({ in: start, out: end, energy: energyNear(clip, start) });
  }
  return spans.filter((span) => span.out - span.in >= 0.12);
}

export function buildPlan(clips: Clip[], style: StyleId, intensity: number, seed: number): EditPlan {
  const usable = clips.filter((clip) => !clip.backdrop);
  const source = usable.length ? usable : clips;
  const cfg = STYLE_FEEL[style];
  const tight = Math.max(0, Math.min(1, intensity));
  const hold = lerp(cfg.hold * 1.4, cfg.hold * 0.82, tight);
  const bar = lerp(cfg.loose, cfg.tight, tight);
  const windows = allocate(source, cfg.budget);
  const raw: { clipId: string; in: number; out: number; energy: number }[] = [];
  for (const window of windows) {
    const edges = trimEdges(samplesIn(window.clip, window.start, window.end), window.start, window.end);
    const cuts = momentCuts(window.clip, edges.start, edges.end, hold, bar);
    raw.push(
      ...spansFromCuts(window.clip, edges.start, edges.end, cuts, hold).map((span) => ({
        clipId: window.clip.id,
        ...span,
      })),
    );
  }
  const rand = mulberry32(seed || 1);
  const pattern = PATTERNS[style];
  const offset = Math.floor(rand() * pattern.length);
  const sfx: (SfxId | null)[] = raw.map((_, index) =>
    index === 0 ? (style === "chaos" ? "pop" : "whoosh") : (pattern[(index + offset) % pattern.length] ?? "pop"),
  );
  if (raw.length === 1) {
    sfx[0] = style === "meme" || style === "chaos" ? "boom" : "whoosh";
  } else if (style === "story") {
    sfx[0] = "whoosh";
    sfx[raw.length - 1] = "boom";
    if (raw.length >= 3) sfx[raw.length - 2] = "riser";
  } else {
    let hot = 1;
    for (let index = 1; index < raw.length; index++) {
      if ((raw[index]?.energy ?? -1) > (raw[hot]?.energy ?? -1)) hot = index;
    }
    sfx[hot] = "boom";
    if (raw[0] && (raw[0].out - raw[0].in) > 1.1) sfx[0] = "riser";
  }
  const segments: Segment[] = raw.map((span, index) => {
    const hit = sfx[index] ?? null;
    const showCaption = hit !== null && CAPTION_ON.has(hit);
    return {
      id: `seg-${index}`,
      clipId: span.clipId,
      in: span.in,
      out: span.out,
      energy: span.energy,
      sfx: hit,
      caption: showCaption && hit ? captionFor(hit, Math.floor(rand() * 8) + index) : null,
      captionCustom: false,
      punch: isPunchSfx(hit),
    };
  });
  return { segments };
}

export function applyTouch(plan: EditPlan, clips: Clip[], touch: Touch | null | undefined): EditPlan {
  const dropped = new Set(Array.isArray(touch?.drop) ? touch.drop : []);
  const trims = touch?.trim ?? {};
  const sfxMap = touch?.sfx ?? {};
  const captions = touch?.caption ?? {};
  const segments = plan.segments.flatMap((segment) => {
    if (dropped.has(segment.id)) return [];
    const clip = clips.find((item) => item.id === segment.clipId);
    const limit = Math.max(segment.out, clip?.duration ?? segment.out);
    const trim = trims[segment.id];
    let inn = trim?.in ?? segment.in;
    let out = trim?.out ?? segment.out;
    if (!Number.isFinite(inn)) inn = segment.in;
    if (!Number.isFinite(out)) out = segment.out;
    inn = Math.max(0, Math.min(inn, limit - 0.2));
    out = Math.max(inn + 0.2, Math.min(out, limit));
    const sfxOver = Object.prototype.hasOwnProperty.call(sfxMap, segment.id);
    const sfx = sfxOver ? (sfxMap[segment.id] ?? null) : segment.sfx;
    const custom = Object.prototype.hasOwnProperty.call(captions, segment.id);
    const caption = custom
      ? captions[segment.id]?.trim() || null
      : sfxOver
        ? sfx && CAPTION_ON.has(sfx)
          ? captionFor(sfx, segment.id.length)
          : null
        : segment.caption;
    const next: Segment = {
      ...segment,
      in: inn,
      out,
      sfx,
      caption,
      captionCustom: custom && Boolean(caption),
      punch: isPunchSfx(sfx),
    };
    return [next];
  });
  return { segments };
}

export function laidSegments(plan: EditPlan, rate: number): LaidSegment[] {
  const speed = Math.max(0.5, rate);
  let cursor = 0;
  return plan.segments.map((seg) => {
    const dur = Math.max(0.08, (seg.out - seg.in) / speed);
    const start = cursor;
    cursor += dur;
    return { seg, start, end: cursor, dur };
  });
}

export function timelineDuration(plan: EditPlan, rate: number) {
  const laid = laidSegments(plan, rate);
  return laid.length ? laid[laid.length - 1]!.end : 0;
}

export function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const rounded = Math.floor(seconds + 0.001);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatCut(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0.0s";
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  return formatTime(seconds);
}
