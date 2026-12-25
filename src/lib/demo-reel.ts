import { PALETTE } from "@/lib/draw";

type Paint = (ctx: CanvasRenderingContext2D, time: number, width: number, height: number) => void;

function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  y: number,
  color: string,
  width: number,
) {
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `400 ${Math.round(width * 0.16)}px Anton, Impact, sans-serif`;
  ctx.fillText(text, width / 2, y);
}

const paintHook: Paint = (ctx, time, width, height) => {
  if (time < 1.15) {
    ctx.fillStyle = PALETTE.bg;
    ctx.fillRect(0, 0, width, height);
    const radius = 30 + Math.min(1, time / 0.28) * width * 0.22;
    ctx.fillStyle = PALETTE.primary;
    ctx.beginPath();
    ctx.arc(width / 2, height * 0.4, radius, 0, Math.PI * 2);
    ctx.fill();
    label(ctx, "HOOK", height * 0.68, PALETTE.fg, width);
  } else if (time < 2.35) {
    ctx.fillStyle = "#141417";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = PALETTE.primary;
    const bar = Math.min(1, (time - 1.15) / 0.35);
    ctx.fillRect(width * 0.12, height * 0.5, width * 0.76 * bar, 16);
    label(ctx, "WAIT", height * 0.36, PALETTE.fg, width);
  } else {
    ctx.fillStyle = PALETTE.primary;
    ctx.fillRect(0, 0, width, height);
    label(ctx, "NOW", height * 0.46, PALETTE.ink, width);
  }
};

const paintTurn: Paint = (ctx, time, width, height) => {
  ctx.fillStyle = PALETTE.bg;
  ctx.fillRect(0, 0, width, height);
  if (time < 1.3) {
    ctx.fillStyle = PALETTE.fg;
    const y = height * (0.2 + Math.min(1, time / 0.4) * 0.15);
    ctx.fillRect(width * 0.14, y, width * 0.72, height * 0.18);
    label(ctx, "TURN", height * 0.62, PALETTE.primary, width);
  } else if (time < 2.6) {
    const bars = 5;
    for (let i = 0; i < bars; i++) {
      const grow = Math.min(1, Math.max(0, (time - 1.3 - i * 0.08) / 0.45));
      ctx.fillStyle = i % 2 === 0 ? PALETTE.primary : PALETTE.fg;
      const h = height * 0.08 * (i + 2) * grow;
      const x = width * (0.16 + i * 0.14);
      ctx.fillRect(x, height * 0.62 - h, width * 0.1, h);
    }
  } else {
    ctx.strokeStyle = PALETTE.primary;
    ctx.lineWidth = 14;
    const r = width * (0.12 + ((time - 2.6) / 1.3) * 0.22);
    ctx.beginPath();
    ctx.arc(width / 2, height * 0.46, r, 0, Math.PI * 2);
    ctx.stroke();
    label(ctx, "LOOK", height * 0.72, PALETTE.fg, width);
  }
};

const paintPayoff: Paint = (ctx, time, width, height) => {
  if (time < 1.2) {
    ctx.fillStyle = PALETTE.bg;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = PALETTE.primary;
    const s = 8 + time * 18;
    ctx.fillRect(width / 2 - s / 2, height / 2 - s / 2, s, s);
  } else if (time < 2.45) {
    ctx.fillStyle = time % 0.18 < 0.06 ? PALETTE.fg : PALETTE.primary;
    ctx.fillRect(0, 0, width, height);
    label(ctx, "BOOM", height * 0.48, time % 0.18 < 0.06 ? PALETTE.bg : PALETTE.ink, width);
  } else {
    ctx.fillStyle = PALETTE.bg;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = PALETTE.primary;
    ctx.fillRect(0, height * 0.78, width, height * 0.22);
    label(ctx, "CUT", height * 0.4, PALETTE.fg, width);
  }
};

function pickMime() {
  if (typeof MediaRecorder === "undefined") return "";
  const types = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm", "video/mp4"];
  return types.find((type) => MediaRecorder.isTypeSupported(type)) ?? "";
}

function recordClip(name: string, seconds: number, paint: Paint): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = 540;
  canvas.height = 960;
  const ctx = canvas.getContext("2d");
  if (!ctx || typeof canvas.captureStream !== "function" || typeof MediaRecorder === "undefined") {
    return Promise.reject(new Error("Demo reel needs a browser that can record. Add a clip from your camera roll instead."));
  }
  const stream = canvas.captureStream(30);
  const audio = new AudioContext();
  const dest = audio.createMediaStreamDestination();
  const bed = audio.createOscillator();
  const bedGain = audio.createGain();
  bed.type = "triangle";
  bed.frequency.value = 146;
  bedGain.gain.value = 0.03;
  bed.connect(bedGain);
  bedGain.connect(dest);
  bed.start();
  const hits = [0.15, 1.15, 2.35];
  for (const hit of hits) {
    if (hit >= seconds) continue;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "square";
    osc.frequency.value = 320;
    const when = audio.currentTime + hit;
    gain.gain.setValueAtTime(0.05, when);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.07);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(when);
    osc.stop(when + 0.08);
  }
  const track = dest.stream.getAudioTracks()[0];
  if (track) stream.addTrack(track);
  const mime = pickMime();
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  return new Promise((resolve, reject) => {
    const kill = window.setTimeout(() => rec.stop(), (seconds + 2) * 1000);
    rec.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    rec.onerror = () => {
      window.clearTimeout(kill);
      bed.stop();
      void audio.close();
      reject(new Error("Couldn't build the demo reel."));
    };
    rec.onstop = () => {
      window.clearTimeout(kill);
      try {
        bed.stop();
      } catch {
        /* already stopped */
      }
      void audio.close();
      const type = rec.mimeType || mime || "video/webm";
      const blob = new Blob(chunks, { type });
      const ext = type.includes("mp4") ? "mp4" : "webm";
      resolve(new File([blob], `${name}.${ext}`, { type }));
    };
    paint(ctx, 0, canvas.width, canvas.height);
    rec.start();
    const started = performance.now();
    const frame = () => {
      const time = (performance.now() - started) / 1000;
      paint(ctx, Math.min(seconds, time), canvas.width, canvas.height);
      if (time >= seconds) {
        rec.stop();
        return;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

export async function makeDemoClips(onProgress: (progress: number) => void) {
  const specs: { name: string; seconds: number; paint: Paint }[] = [
    { name: "Hook", seconds: 3.5, paint: paintHook },
    { name: "Turn", seconds: 3.9, paint: paintTurn },
    { name: "Payoff", seconds: 3.5, paint: paintPayoff },
  ];
  const files: File[] = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    if (!spec) continue;
    onProgress(i / specs.length);
    files.push(await recordClip(spec.name, spec.seconds, spec.paint));
  }
  onProgress(1);
  return files;
}
