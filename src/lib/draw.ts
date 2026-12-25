export const PALETTE = {
  bg: "#0a0a0c",
  fg: "#f6f3ec",
  muted: "#9c978e",
  primary: "#e4ff3a",
  ink: "#14160a",
};

export function coverSource(vw: number, vh: number, zoom: number) {
  const target = 9 / 16;
  const src = vw / Math.max(1, vh);
  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;
  if (src > target) {
    sh = vh;
    sw = vh * target;
    sx = (vw - sw) / 2;
    sy = 0;
  } else {
    sw = vw;
    sh = vw / target;
    sx = 0;
    sy = (vh - sh) / 2;
  }
  const z = Math.max(1, zoom);
  const cw = sw / z;
  const ch = sh / z;
  sx += (sw - cw) / 2;
  sy += (sh - ch) / 2;
  return { sx, sy, sw: cw, sh: ch };
}

export function drawCover(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  vw: number,
  vh: number,
  width: number,
  height: number,
  zoom: number,
): boolean {
  if (vw < 2 || vh < 2) return false;
  const rect = coverSource(vw, vh, zoom);
  if (rect.sw < 1 || rect.sh < 1) return false;
  try {
    ctx.drawImage(source, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, width, height);
    return true;
  } catch {
    return false;
  }
}

export function drawCaption(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
) {
  const upper = text.toUpperCase();
  let size = Math.round(width * 0.13);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  do {
    ctx.font = `400 ${size}px Anton, Impact, sans-serif`;
    if (ctx.measureText(upper).width <= width * 0.86) break;
    size -= 4;
  } while (size > 32);
  const y = height * 0.64;
  ctx.lineWidth = Math.max(8, size * 0.16);
  ctx.strokeStyle = PALETTE.bg;
  ctx.strokeText(upper, width / 2, y);
  ctx.fillStyle = PALETTE.fg;
  ctx.fillText(upper, width / 2, y);
}

export function paintSignal(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number,
  label: string,
  hot: boolean,
) {
  const pad = width * 0.055;
  const arm = width * 0.075;
  const secs = Math.max(0, time);
  const clock = `${Math.floor(secs / 60)}:${Math.floor(secs % 60).toString().padStart(2, "0")}.${Math.floor((secs % 1) * 10)}`;
  ctx.save();
  ctx.strokeStyle = PALETTE.primary;
  ctx.fillStyle = PALETTE.primary;
  ctx.lineWidth = Math.max(3, width * 0.007);
  ctx.lineJoin = "miter";
  const corners: [number, number, number, number][] = [
    [pad, pad, 1, 1],
    [width - pad, pad, -1, 1],
    [pad, height - pad, 1, -1],
    [width - pad, height - pad, -1, -1],
  ];
  for (const [x, y, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x, y + dy * arm);
    ctx.lineTo(x, y);
    ctx.lineTo(x + dx * arm, y);
    ctx.stroke();
  }
  const scan = (height * 0.16 + (secs * 140) % (height * 0.68));
  ctx.globalAlpha = 0.28;
  ctx.fillRect(pad, scan, width - pad * 2, Math.max(2, height * 0.003));
  ctx.globalAlpha = 1;
  ctx.font = `600 ${Math.round(width * 0.028)}px Outfit, ui-sans-serif, sans-serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText(`${clock}  ${label}`.slice(0, 22), width - pad, pad * 0.35);
  if (hot) {
    const lock = 0.18 + 0.04 * Math.sin(secs * 18);
    ctx.globalAlpha = 0.95;
    ctx.strokeRect(width * (0.5 - lock), height * 0.3, width * lock * 2, height * 0.22);
    ctx.globalAlpha = 0.55;
    ctx.fillRect(width * 0.5 - width * 0.04, height * 0.41, width * 0.08, Math.max(3, height * 0.004));
  }
  ctx.restore();
}

export function paintMark(ctx: CanvasRenderingContext2D, width: number, height: number) {
  ctx.fillStyle = PALETTE.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = PALETTE.primary;
  ctx.fillRect(width * 0.22, height * 0.48, width * 0.56, Math.max(6, height * 0.008));
  ctx.fillStyle = PALETTE.fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `400 ${Math.round(width * 0.11)}px Anton, Impact, sans-serif`;
  ctx.fillText("BOOMCUT", width / 2, height * 0.42);
  ctx.fillStyle = PALETTE.muted;
  ctx.font = `600 ${Math.round(width * 0.038)}px Outfit, sans-serif`;
  ctx.fillText("DROP A CLIP", width / 2, height * 0.56);
}
