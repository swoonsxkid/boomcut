import type { AdDraft, AdVariant } from "@/lib/ad";
import type { AdBoard, Clip, StyleId, Touch } from "@/lib/edit-types";
import { emptyTouch } from "@/lib/edit-types";

const META_KEY = "boomcut-meta";
const DB_NAME = "boomcut";

export type { AdVariant };

export type ClipMeta = {
  id: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  samples: Clip["samples"];
  poster: string;
  backdrop?: boolean;
  board?: AdBoard;
};

export type ProjectMeta = {
  style: StyleId;
  intensity: number;
  seed: number;
  variant: AdVariant;
  bed: number;
  signal: boolean;
  ad: AdDraft | null;
  touch: Touch;
  voice: string | null;
  voiceText: string | null;
  coverTime: number | null;
  files: ClipMeta[];
};

export function readMeta(): ProjectMeta | null {
  try {
    const raw = localStorage.getItem(META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProjectMeta;
    if (!parsed || typeof parsed !== "object") return null;
    const touch = parsed.touch ?? emptyTouch();
    parsed.touch = {
      sfx: touch.sfx ?? {},
      caption: touch.caption ?? {},
      drop: Array.isArray(touch.drop) ? touch.drop : [],
      trim: touch.trim ?? {},
    };
    parsed.files = Array.isArray(parsed.files) ? parsed.files : [];
    parsed.bed = Number.isFinite(parsed.bed) ? parsed.bed : 0;
    parsed.signal = Boolean(parsed.signal);
    return parsed;
  } catch {
    return null;
  }
}

export function writeMeta(meta: ProjectMeta) {
  try {
    const json = JSON.stringify(meta);
    if (json.length > 1_800_000) {
      const slim = {
        ...meta,
        voice: null,
        files: meta.files.map((file) => ({ ...file, poster: "" })),
      };
      localStorage.setItem(META_KEY, JSON.stringify(slim));
      return;
    }
    localStorage.setItem(META_KEY, json);
  } catch {
    /* storage full or blocked */
  }
}

function openDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function storeClipFile(id: string, blob: Blob) {
  if (blob.size > 28_000_000) return;
  const buffer = await blob.arrayBuffer();
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").put({ type: blob.type || "video/mp4", buffer }, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function forgetClipFile(id: string) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("files", "readwrite");
    tx.objectStore("files").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadClipFile(id: string): Promise<Blob | null> {
  const db = await openDb();
  const record = await new Promise<{ type: string; buffer: ArrayBuffer } | undefined>((resolve, reject) => {
    const tx = db.transaction("files", "readonly");
    const request = tx.objectStore("files").get(id);
    request.onsuccess = () => resolve(request.result as { type: string; buffer: ArrayBuffer } | undefined);
    request.onerror = () => reject(request.error);
  });
  db.close();
  if (!record?.buffer) return null;
  return new Blob([record.buffer], { type: record.type || "video/mp4" });
}
