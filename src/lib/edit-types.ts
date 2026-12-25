export type SfxId =
  | "boom"
  | "whoosh"
  | "bass"
  | "scratch"
  | "ding"
  | "riser"
  | "pop"
  | "sparkle"
  | "horn"
  | "cash"
  | "slap";

export type StyleId = "punch" | "meme" | "story" | "chaos";

export type EnergySample = { t: number; delta: number };

export type AdRole = "hook" | "vibe" | "perks" | "join";

export type AdBoard = {
  role: AdRole;
  kicker: string;
  title: string;
  lines: string[];
  footer: string;
};

export type Clip = {
  id: string;
  name: string;
  url: string;
  duration: number;
  width: number;
  height: number;
  samples: EnergySample[];
  poster: string;
  board?: AdBoard;
  backdrop?: boolean;
};

export type Segment = {
  id: string;
  clipId: string;
  in: number;
  out: number;
  energy: number;
  sfx: SfxId | null;
  caption: string | null;
  captionCustom?: boolean;
  punch: boolean;
};

export type EditPlan = {
  segments: Segment[];
};

export type LaidSegment = {
  seg: Segment;
  start: number;
  end: number;
  dur: number;
};

export type Mix = {
  orig: number;
  sfx: number;
  rate: number;
  captions: boolean;
  punches: boolean;
  bed: number;
  signal: boolean;
};

export type Touch = {
  sfx: Record<string, SfxId | null>;
  caption: Record<string, string>;
  drop: string[];
  trim: Record<string, { in: number; out: number }>;
};

export const emptyTouch = (): Touch => ({ sfx: {}, caption: {}, drop: [], trim: {} });
