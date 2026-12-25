export async function saveVideo(blob: Blob, filename: string) {
  const file = new File([blob], filename, { type: blob.type || "video/mp4" });
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (nav.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "BoomCut" });
      return "shared" as const;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled" as const;
    }
  }
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 15_000);
  return "downloaded" as const;
}

export function extensionFor(type: string) {
  return type.includes("mp4") ? "mp4" : "webm";
}
