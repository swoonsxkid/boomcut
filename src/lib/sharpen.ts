import { createServerFn } from "@tanstack/react-start";

export const sharpenAd = createServerFn({ method: "POST" })
  .validator((input: { server: string; hook: string; line: string; perks: string[] }) => ({
    server: String(input.server ?? "").replace(/\s+/g, " ").trim().slice(0, 40),
    hook: String(input.hook ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
    line: String(input.line ?? "").replace(/\s+/g, " ").trim().slice(0, 140),
    perks: (Array.isArray(input.perks) ? input.perks : []).slice(0, 3).map((perk) => String(perk).replace(/\s+/g, " ").trim().slice(0, 60)),
  }))
  .handler(async ({ data }) => {
    const apiKey = process.env.XAI_API_KEY;
    if (!apiKey) return { ok: false as const, error: "Sharpen isn't available right now." };
    const res = await fetch("https://api.x.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "grok-4.5",
        max_tokens: 220,
        temperature: 0.7,
        messages: [
          {
            role: "system",
            content:
              "Rewrite Discord ad copy for a vertical video. Reply with JSON only, no markdown: {\"hook\":\"\",\"line\":\"\",\"perks\":[\"\",\"\",\"\"]}. Hook is 2 to 5 shouted words. Line is one sentence under 90 characters. Each perk is under 42 characters. No hashtags, no quotes around the whole reply.",
          },
          { role: "user", content: JSON.stringify(data) },
        ],
      }),
    });
    if (!res.ok) return { ok: false as const, error: "Couldn't sharpen that copy." };
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = body.choices?.[0]?.message?.content ?? "";
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) return { ok: false as const, error: "That rewrite came back empty." };
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1)) as { hook?: string; line?: string; perks?: string[] };
      const hook = String(parsed.hook ?? "").replace(/\s+/g, " ").trim().slice(0, 42);
      const line = String(parsed.line ?? "").replace(/\s+/g, " ").trim().slice(0, 90);
      const perks = (Array.isArray(parsed.perks) ? parsed.perks : []).slice(0, 3).map((perk) => String(perk).replace(/\s+/g, " ").trim().slice(0, 42));
      while (perks.length < 3) perks.push("");
      if (!hook || !line) return { ok: false as const, error: "That rewrite came back empty." };
      return { ok: true as const, hook, line, perks: [perks[0] ?? "", perks[1] ?? "", perks[2] ?? ""] as [string, string, string] };
    } catch {
      return { ok: false as const, error: "Couldn't read that rewrite." };
    }
  });
