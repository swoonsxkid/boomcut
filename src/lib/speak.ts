import { createServerFn } from "@tanstack/react-start";

export const speakLine = createServerFn({ method: "POST" })
  .validator((input: { text: string }) => {
    const text = input.text.replace(/\s+/g, " ").trim().slice(0, 180);
    return { text };
  })
  .handler(async ({ data }) => {
    if (data.text.length < 2) return { ok: false as const, error: "Nothing to say." };
    const apiKey = process.env.XAI_API_KEY;
    if (!apiKey) return { ok: false as const, error: "Voice isn't available right now." };
    const res = await fetch("https://api.x.ai/v1/tts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ text: data.text, voice_id: "eve", language: "en" }),
    });
    if (!res.ok) return { ok: false as const, error: "Couldn't say that line." };
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength < 200 || bytes.byteLength > 1_500_000) {
      return { ok: false as const, error: "That voice line came back empty." };
    }
    let binary = "";
    const step = 0x8000;
    for (let index = 0; index < bytes.length; index += step) {
      binary += String.fromCharCode(...bytes.subarray(index, index + step));
    }
    return { ok: true as const, audio: btoa(binary) };
  });
