import type { SfxId } from "@/lib/edit-types";

export const SFX_ORDER: SfxId[] = [
  "boom",
  "whoosh",
  "bass",
  "scratch",
  "ding",
  "riser",
  "pop",
  "sparkle",
  "horn",
  "cash",
  "slap",
];

export const SFX_LABEL: Record<SfxId, string> = {
  boom: "Vine boom",
  whoosh: "Whoosh",
  bass: "Bass hit",
  scratch: "Record stop",
  ding: "Ding",
  riser: "Riser",
  pop: "Pop",
  sparkle: "Sparkle",
  horn: "Airhorn",
  cash: "Ka-ching",
  slap: "Slap",
};

export const SFX_SHORT: Record<SfxId, string> = {
  boom: "BOOM",
  whoosh: "WHOOSH",
  bass: "BASS",
  scratch: "STOP",
  ding: "DING",
  riser: "RISER",
  pop: "POP",
  sparkle: "SPARK",
  horn: "HORN",
  cash: "CASH",
  slap: "SLAP",
};

const CAPTIONS: Record<SfxId, string[]> = {
  boom: ["BOOM.", "WAIT.", "NAH."],
  whoosh: ["LOOK.", "WATCH."],
  bass: ["HEAVY.", "DROP."],
  scratch: ["HOLD UP.", "PAUSE."],
  ding: ["YEP.", "FACTS."],
  riser: ["WAIT FOR IT", "STAY."],
  pop: ["OKAY?", "HMM."],
  sparkle: ["CLEAN.", "THERE."],
  horn: ["HELLO?", "AYE."],
  cash: ["PAID.", "GOT IT."],
  slap: ["STOP.", "CHILL."],
};

export function captionFor(sfx: SfxId, pick: number): string {
  const bank = CAPTIONS[sfx];
  const index = Math.abs(Math.floor(pick)) % bank.length;
  return bank[index] ?? bank[0];
}

export function isPunchSfx(sfx: SfxId | null): boolean {
  return sfx === "boom" || sfx === "bass" || sfx === "slap" || sfx === "horn" || sfx === "scratch";
}

let noiseBuffer: AudioBuffer | null = null;

function noise(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const length = ctx.sampleRate * 2;
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  noiseBuffer = buffer;
  return buffer;
}

function envGain(ctx: AudioContext, when: number, peak: number, attack: number, release: number) {
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), when + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + attack + release);
  return gain;
}

export function startMusicBed(
  ctx: AudioContext,
  when: number,
  seconds: number,
  destination: AudioNode,
  level: number,
  ducks: { at: number; dur: number }[],
): { sources: AudioScheduledSourceNode[]; bus: GainNode | null } {
  if (level <= 0.001 || seconds < 0.25) return { sources: [], bus: null };
  const bus = ctx.createGain();
  const loud = Math.max(0.0002, Math.min(0.4, level));
  bus.gain.setValueAtTime(loud, when);
  const ordered = [...ducks].sort((a, b) => a.at - b.at);
  let cursor = when;
  for (const duck of ordered) {
    const at = Math.max(when, duck.at);
    if (at > when + seconds - 0.12) continue;
    const anchor = Math.max(cursor + 0.02, at);
    const hold = anchor + 0.05;
    const up = Math.min(when + seconds, Math.max(hold + 0.12, at + Math.max(0.28, Math.min(0.7, duck.dur))));
    if (up <= hold + 0.04) continue;
    bus.gain.setValueAtTime(loud, anchor);
    bus.gain.linearRampToValueAtTime(loud * 0.22, hold);
    bus.gain.linearRampToValueAtTime(loud, up);
    cursor = up;
  }
  bus.connect(destination);
  const nodes: AudioScheduledSourceNode[] = [];
  const step = 0.5;
  const hat = noise(ctx);
  for (let t = 0; t < seconds; t += step) {
    const time = when + t;
    if (time < ctx.currentTime - 0.05) continue;
    const downbeat = Math.round(t / step) % 2 === 0;
    if (downbeat) {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(51, time);
      osc.frequency.exponentialRampToValueAtTime(40, time + 0.14);
      const gain = envGain(ctx, time, 0.34, 0.006, 0.16);
      osc.connect(gain);
      gain.connect(bus);
      osc.start(time);
      osc.stop(time + 0.22);
      nodes.push(osc);
    } else {
      const src = ctx.createBufferSource();
      src.buffer = hat;
      const filter = ctx.createBiquadFilter();
      filter.type = "highpass";
      filter.frequency.value = 4800;
      const gain = envGain(ctx, time, 0.07, 0.001, 0.04);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(bus);
      src.start(time);
      src.stop(time + 0.07);
      nodes.push(src);
    }
  }
  return { sources: nodes, bus };
}

export function triggerSfx(
  ctx: AudioContext,
  id: SfxId,
  when: number,
  destination: AudioNode,
  amount = 1,
): AudioScheduledSourceNode[] {
  const peak = Math.max(0, Math.min(1.2, amount));
  if (peak <= 0.001) return [];
  switch (id) {
    case "boom":
      return vineBoom(ctx, when, destination, peak);
    case "whoosh":
      return whoosh(ctx, when, destination, peak);
    case "bass":
      return bass(ctx, when, destination, peak);
    case "scratch":
      return scratch(ctx, when, destination, peak);
    case "ding":
      return ding(ctx, when, destination, peak, 988);
    case "riser":
      return riser(ctx, when, destination, peak);
    case "pop":
      return pop(ctx, when, destination, peak);
    case "sparkle":
      return sparkle(ctx, when, destination, peak);
    case "horn":
      return horn(ctx, when, destination, peak);
    case "cash":
      return cash(ctx, when, destination, peak);
    case "slap":
      return slap(ctx, when, destination, peak);
    default:
      return [];
  }
}

function vineBoom(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const nodes: AudioScheduledSourceNode[] = [];
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(148, when);
  osc.frequency.exponentialRampToValueAtTime(36, when + 0.46);
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(420, when);
  filter.frequency.exponentialRampToValueAtTime(140, when + 0.5);
  const gain = envGain(ctx, when, 0.85 * amt, 0.012, 0.78);
  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  osc.start(when);
  osc.stop(when + 0.9);
  nodes.push(osc);

  const sub = ctx.createOscillator();
  sub.type = "sine";
  sub.frequency.setValueAtTime(62, when);
  sub.frequency.exponentialRampToValueAtTime(28, when + 0.5);
  const subGain = envGain(ctx, when, 0.7 * amt, 0.02, 0.62);
  sub.connect(subGain);
  subGain.connect(dest);
  sub.start(when);
  sub.stop(when + 0.72);
  nodes.push(sub);

  const src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  const band = ctx.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = 160;
  band.Q.value = 0.7;
  const nGain = envGain(ctx, when, 0.42 * amt, 0.004, 0.07);
  src.connect(band);
  band.connect(nGain);
  nGain.connect(dest);
  src.start(when);
  src.stop(when + 0.12);
  nodes.push(src);
  return nodes;
}

function whoosh(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  const band = ctx.createBiquadFilter();
  band.type = "bandpass";
  band.Q.value = 0.85;
  band.frequency.setValueAtTime(280, when);
  band.frequency.exponentialRampToValueAtTime(3200, when + 0.16);
  band.frequency.exponentialRampToValueAtTime(700, when + 0.32);
  const gain = envGain(ctx, when, 0.34 * amt, 0.02, 0.28);
  src.connect(band);
  band.connect(gain);
  gain.connect(dest);
  src.start(when, Math.random() * 0.4);
  src.stop(when + 0.36);
  return [src];
}

function bass(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(78, when);
  osc.frequency.exponentialRampToValueAtTime(42, when + 0.18);
  const gain = envGain(ctx, when, 0.8 * amt, 0.008, 0.22);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(when);
  osc.stop(when + 0.28);
  const click = ctx.createOscillator();
  click.type = "square";
  click.frequency.value = 180;
  const clickGain = envGain(ctx, when, 0.12 * amt, 0.002, 0.03);
  click.connect(clickGain);
  clickGain.connect(dest);
  click.start(when);
  click.stop(when + 0.04);
  return [osc, click];
}

function scratch(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const osc = ctx.createOscillator();
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(640, when);
  osc.frequency.exponentialRampToValueAtTime(70, when + 0.22);
  const filter = ctx.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = 180;
  const gain = envGain(ctx, when, 0.18 * amt, 0.005, 0.22);
  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  osc.start(when);
  osc.stop(when + 0.26);
  const src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  const nGain = envGain(ctx, when, 0.16 * amt, 0.004, 0.12);
  src.connect(nGain);
  nGain.connect(dest);
  src.start(when);
  src.stop(when + 0.16);
  return [osc, src];
}

function ding(ctx: AudioContext, when: number, dest: AudioNode, amt: number, freq: number) {
  const nodes: AudioScheduledSourceNode[] = [];
  for (const [f, level] of [
    [freq, 0.22],
    [freq * 1.5, 0.08],
  ] as const) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = f;
    const gain = envGain(ctx, when, level * amt, 0.004, 0.38);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(when);
    osc.stop(when + 0.45);
    nodes.push(osc);
  }
  return nodes;
}

function riser(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.setValueAtTime(180, when);
  filter.frequency.exponentialRampToValueAtTime(5200, when + 0.55);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(0.28 * amt, when + 0.5);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.62);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  src.start(when);
  src.stop(when + 0.64);
  return [src];
}

function pop(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(540, when);
  osc.frequency.exponentialRampToValueAtTime(220, when + 0.08);
  const gain = envGain(ctx, when, 0.28 * amt, 0.003, 0.07);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(when);
  osc.stop(when + 0.1);
  return [osc];
}

function sparkle(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const notes = [1244, 1661, 2093, 2637];
  return notes.map((freq, index) => {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = freq;
    const start = when + index * 0.045;
    const gain = envGain(ctx, start, 0.12 * amt, 0.003, 0.12);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(start);
    osc.stop(start + 0.16);
    return osc;
  });
}

function horn(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const shaper = ctx.createWaveShaper();
  const curve = new Float32Array(256);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / 255) * 2 - 1;
    curve[i] = ((1 + 8) * x) / (1 + 8 * Math.abs(x));
  }
  shaper.curve = curve;
  const mix = ctx.createGain();
  mix.gain.value = 0.22 * amt;
  shaper.connect(mix);
  mix.connect(dest);
  return [523, 659, 784].map((freq) => {
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.value = freq;
    const gain = envGain(ctx, when, 0.5, 0.01, 0.32);
    osc.connect(gain);
    gain.connect(shaper);
    osc.start(when);
    osc.stop(when + 0.4);
    return osc;
  });
}

function cash(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  return [
    ...ding(ctx, when, dest, amt * 0.85, 1568),
    ...ding(ctx, when + 0.09, dest, amt * 0.7, 2093),
  ];
}

function slap(ctx: AudioContext, when: number, dest: AudioNode, amt: number) {
  const src = ctx.createBufferSource();
  src.buffer = noise(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = "highpass";
  filter.frequency.value = 900;
  const gain = envGain(ctx, when, 0.38 * amt, 0.002, 0.05);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  src.start(when);
  src.stop(when + 0.08);
  const thump = ctx.createOscillator();
  thump.type = "sine";
  thump.frequency.setValueAtTime(110, when);
  thump.frequency.exponentialRampToValueAtTime(50, when + 0.1);
  const thumpGain = envGain(ctx, when, 0.45 * amt, 0.004, 0.1);
  thump.connect(thumpGain);
  thumpGain.connect(dest);
  thump.start(when);
  thump.stop(when + 0.14);
  return [src, thump];
}
