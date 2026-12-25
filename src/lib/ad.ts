import { PALETTE } from "@/lib/draw";
import type { AdBoard, Clip } from "@/lib/edit-types";

export type AdDraft = {
  server: string;
  invite: string;
  hook: string;
  line: string;
  perks: [string, string, string];
};

export const AD_PRESETS: { id: string; name: string; draft: AdDraft }[] = [
  {
    id: "late",
    name: "Late night",
    draft: {
      server: "THE NIGHT SHIFT",
      invite: "nightshift",
      hook: "STILL UP?",
      line: "Voice on. Cameras off. Nobody makes it weird.",
      perks: ["People in VC after midnight", "No tryout, just pull up", "The jokes stay in here"],
    },
  },
  {
    id: "game",
    name: "Gaming",
    draft: {
      server: "STACK CHECK",
      invite: "stackcheck",
      hook: "NEED A SQUAD?",
      line: "Ranked with people who don't leave mid-game.",
      perks: ["Mics that actually work", "No rage-quit mid round", "Clips stay in the server"],
    },
  },
  {
    id: "group",
    name: "The group",
    draft: {
      server: "THE GROUP",
      invite: "thegroup",
      hook: "GROUP CHAT MOVED",
      line: "Same people. A better place to talk.",
      perks: ["One server, not forty chats", "Voice when you want it", "You're already invited"],
    },
  },
];

export type AdVariant = "late" | "hype" | "chill";

export const AD_VARIANTS: { id: AdVariant; name: string; style: "story" | "punch" | "meme"; intensity: number }[] = [
  { id: "late", name: "Late night", style: "story", intensity: 0.22 },
  { id: "hype", name: "Hype", style: "punch", intensity: 0.58 },
  { id: "chill", name: "Chill", style: "meme", intensity: 0.16 },
];

export function voiceLine(draft: AdDraft) {
  const invite = cleanInvite(draft.invite);
  const where = invite ? `discord.gg slash ${invite}` : "the link in bio";
  const server = draft.server.trim() || "the server";
  const hook = draft.hook.trim() || "Pull up";
  const line = draft.line.trim();
  return `${hook}. ${line} Join ${server}. ${where}.`.replace(/\s+/g, " ").trim().slice(0, 180);
}

export function cleanInvite(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const match = trimmed.match(/(?:discord\.gg\/|discord\.com\/invite\/)([A-Za-z0-9-]+)/i);
  const code = (match?.[1] ?? trimmed).replace(/^https?:\/\//i, "");
  return code.replace(/[^\w-]/g, "").slice(0, 32);
}

function clipText(value: string, max: number) {
  return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number) {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let fit = true;
  for (let index = 0; index < words.length; index++) {
    const word = words[index] ?? "";
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
      continue;
    }
    if (!current) {
      lines.push(word);
      fit = false;
    } else {
      lines.push(current);
      current = word;
    }
    if (lines.length === maxLines && (current || index < words.length - 1)) {
      fit = false;
      current = "";
      break;
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) return { lines: lines.slice(0, maxLines), fit: false };
  if (lines.some((line) => ctx.measureText(line).width > maxWidth + 1)) fit = false;
  return { lines, fit };
}

function drawDisplay(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  startSize: number,
  maxLines: number,
  color: string,
) {
  const upper = text.toUpperCase();
  let size = Math.round(startSize);
  let lines = [upper];
  while (size > 34) {
    ctx.font = `400 ${size}px Anton, Impact, sans-serif`;
    const wrapped = wrapLines(ctx, upper, maxWidth, maxLines);
    lines = wrapped.lines.length ? wrapped.lines : [upper];
    if (wrapped.fit) break;
    size -= 4;
  }
  ctx.font = `400 ${size}px Anton, Impact, sans-serif`;
  ctx.fillStyle = color;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const leading = size * 1.05;
  lines.forEach((line, index) => {
    ctx.fillText(line, x, y + index * leading);
  });
  return y + lines.length * leading;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fill();
}

export function paintAdFrame(
  ctx: CanvasRenderingContext2D,
  board: AdBoard,
  time: number,
  width: number,
  height: number,
  overVideo = false,
) {
  const t = Math.max(0, time);
  const pad = width * 0.08;
  const maxW = width - pad * 2;
  if (overVideo) {
    const shade = ctx.createLinearGradient(0, 0, 0, height);
    shade.addColorStop(0, "rgba(10, 10, 12, 0.62)");
    shade.addColorStop(0.42, "rgba(10, 10, 12, 0.28)");
    shade.addColorStop(1, "rgba(10, 10, 12, 0.74)");
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.fillStyle = PALETTE.bg;
    ctx.fillRect(0, 0, width, height);
  }
  ctx.fillStyle = PALETTE.primary;
  const bar = Math.min(1, 0.42 + Math.min(1, t / 0.45) * 0.58);
  ctx.fillRect(0, 0, width * bar, Math.max(10, height * 0.014));

  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = PALETTE.primary;
  ctx.font = `700 ${Math.round(width * 0.034)}px Outfit, sans-serif`;
  ctx.fillText(board.kicker.toUpperCase().slice(0, 28), pad, height * 0.14);

  if (board.role === "hook") {
    const bottom = drawDisplay(ctx, board.title, pad, height * 0.24, maxW, width * 0.16, 4, PALETTE.fg);
    ctx.fillStyle = PALETTE.primary;
    ctx.fillRect(pad, bottom + height * 0.03, maxW * Math.min(1, 0.35 + t / 0.5), Math.max(8, height * 0.012));
    ctx.fillStyle = PALETTE.muted;
    ctx.font = `600 ${Math.round(width * 0.04)}px Outfit, sans-serif`;
    ctx.textBaseline = "top";
    ctx.fillText(board.footer.slice(0, 28), pad, bottom + height * 0.07);
    return;
  }

  if (board.role === "vibe") {
    const bottom = drawDisplay(ctx, board.title, pad, height * 0.22, maxW, width * 0.13, 3, PALETTE.fg);
    ctx.fillStyle = PALETTE.fg;
    ctx.font = `500 ${Math.round(width * 0.048)}px Outfit, sans-serif`;
    ctx.textBaseline = "top";
    const body = wrapLines(ctx, board.lines[0] ?? "", maxW, 4);
    body.lines.forEach((line, index) => {
      ctx.fillText(line, pad, bottom + height * 0.04 + index * width * 0.07);
    });
    return;
  }

  if (board.role === "perks") {
    drawDisplay(ctx, board.title, pad, height * 0.2, maxW, width * 0.12, 2, PALETTE.fg);
    board.lines.slice(0, 3).forEach((line, index) => {
      if (!line) return;
      const y = height * (0.42 + index * 0.14);
      const slip = Math.max(0, 1 - t / 0.45) * (index + 1) * width * 0.012;
      ctx.fillStyle = PALETTE.primary;
      ctx.fillRect(pad, y + slip, width * 0.045, width * 0.045);
      ctx.fillStyle = PALETTE.fg;
      ctx.font = `600 ${Math.round(width * 0.042)}px Outfit, sans-serif`;
      ctx.textBaseline = "middle";
      const wrapped = wrapLines(ctx, line, maxW - width * 0.09, 2);
      wrapped.lines.forEach((row, rowIndex) => {
        ctx.fillText(row, pad + width * 0.08, y + slip + width * 0.022 + rowIndex * width * 0.05);
      });
    });
    return;
  }

  drawDisplay(ctx, board.title, pad, height * 0.2, maxW, width * 0.16, 2, PALETTE.fg);
  const cardY = height * 0.46;
  const cardH = height * 0.18;
  const pop = 1 + Math.max(0, 0.035 * (1 - Math.min(1, t / 0.4)));
  ctx.save();
  ctx.translate(width / 2, cardY + cardH / 2);
  ctx.scale(pop, pop);
  ctx.translate(-width / 2, -(cardY + cardH / 2));
  ctx.fillStyle = PALETTE.primary;
  roundRect(ctx, pad, cardY, maxW, cardH, width * 0.04);
  ctx.fillStyle = PALETTE.ink;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const invite = board.lines[0] || "LINK IN BIO";
  let inviteSize = Math.round(width * 0.05);
  ctx.font = `700 ${inviteSize}px Outfit, sans-serif`;
  while (inviteSize > 22 && ctx.measureText(invite).width > maxW * 0.84) {
    inviteSize -= 2;
    ctx.font = `700 ${inviteSize}px Outfit, sans-serif`;
  }
  ctx.fillText(invite, width / 2, cardY + cardH / 2);
  ctx.restore();
  ctx.fillStyle = PALETTE.muted;
  ctx.font = `600 ${Math.round(width * 0.04)}px Outfit, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(board.footer.slice(0, 32), pad, height * 0.72);
}

function boardClip(board: AdBoard, name: string, duration: number): Clip {
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 1280;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't draw the ad.");
  paintAdFrame(ctx, board, 0.7, canvas.width, canvas.height);
  const samples = [];
  const level = board.role === "join" ? 14 : board.role === "hook" ? 3 : 6;
  for (let t = 0; t < duration; t += 0.25) samples.push({ t, delta: level });
  return {
    id: crypto.randomUUID(),
    name,
    url: "",
    duration,
    width: 720,
    height: 1280,
    samples,
    poster: canvas.toDataURL("image/jpeg", 0.72),
    board,
  };
}

export async function buildDiscordAd(draft: AdDraft): Promise<Clip[]> {
  await document.fonts?.load?.("64px Anton");
  await document.fonts?.ready;
  const server = clipText(draft.server, 28) || "YOUR SERVER";
  const invite = cleanInvite(draft.invite);
  const hook = clipText(draft.hook, 42) || "PULL UP";
  const line = clipText(draft.line, 90) || "Tell them why they should join.";
  const perks = draft.perks.map((perk) => clipText(perk, 42)).filter(Boolean);
  const shown = (perks.length ? perks : ["Say what they get"]).slice(0, 3);
  const link = invite ? `discord.gg/${invite}` : "Link in bio";
  const boards: { name: string; duration: number; board: AdBoard }[] = [
    {
      name: "Hook",
      duration: 2.35,
      board: { role: "hook", kicker: "Discord", title: hook, lines: [], footer: server },
    },
    {
      name: "Vibe",
      duration: 2.7,
      board: { role: "vibe", kicker: "The server", title: server, lines: [line], footer: "" },
    },
    {
      name: "Perks",
      duration: 3.15,
      board: { role: "perks", kicker: "Why it's up", title: "WHAT YOU GET", lines: shown, footer: "" },
    },
    {
      name: "Invite",
      duration: 2.8,
      board: { role: "join", kicker: "You're in", title: "JOIN", lines: [link], footer: server },
    },
  ];
  return boards.map((item) => boardClip(item.board, item.name, item.duration));
}