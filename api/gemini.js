function extractText(data) {
  if (!data || typeof data !== "object") return "";

  if (Array.isArray(data.outputs)) {
    const parts = [];
    for (const item of data.outputs) {
      if (!item) continue;
      if (typeof item === "string") {
        parts.push(item);
      } else if (typeof item.text === "string" && item.text.trim()) {
        parts.push(item.text);
      } else if (typeof item.content === "string" && item.content.trim()) {
        parts.push(item.content);
      } else if (Array.isArray(item.content)) {
        for (const p of item.content) {
          if (p && typeof p.text === "string") parts.push(p.text);
        }
      } else if (Array.isArray(item.parts)) {
        for (const p of item.parts) {
          if (p && typeof p.text === "string") parts.push(p.text);
        }
      }
    }
    const joined = parts.join("\n").trim();
    if (joined) return joined;
  }

  if (typeof data.output === "string" && data.output.trim()) return data.output.trim();
  if (data.output && typeof data.output.text === "string" && data.output.text.trim()) return data.output.text.trim();
  if (typeof data.text === "string" && data.text.trim()) return data.text.trim();

  if (Array.isArray(data.candidates)) {
    const text = data.candidates[0]?.content?.parts
      ?.map((p) => (p && typeof p.text === "string" ? p.text : ""))
      .join("")
      .trim();
    if (text) return text;
  }

  return "";
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Faqat POST so'rovi qabul qilinadi." });

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(500).json({ error: "Vercel Environment Variables bo'limida GEMINI_API_KEY sozlanmagan." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const rawPrompt = String(body.prompt || "").trim();
    const jsonMode = Boolean(body.jsonMode);

    if (!rawPrompt) return res.status(400).json({ error: "So'rov matni (prompt) bo'sh." });

    const input = jsonMode
      ? `${rawPrompt}\n\nIMPORTANT: Return ONLY valid raw JSON. Do not include markdown code fences or extra commentary.`
      : rawPrompt;

    const customModel = (process.env.GEMINI_MODEL || "").trim();
    const attempts = [];

    if (customModel) {
      attempts.push({
        name: `interactions:${customModel}`,
        url: "https://generativelanguage.googleapis.com/v1beta/interactions",
        payload: { model: customModel, input },
        timeoutMs: 25000
      });
    }

    attempts.push(
      {
        name: "interactions:gemini-2.5-flash",
        url: "https://generativelanguage.googleapis.com/v1beta/interactions",
        payload: { model: "gemini-2.5-flash", input },
        timeoutMs: 18000
      },
      {
        name: "generateContent:gemini-2.5-flash",
        url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        payload: {
          contents: [{ parts: [{ text: input }] }],
          ...(jsonMode ? { generationConfig: { responseMimeType: "application/json" } } : {})
        },
        timeoutMs: 15000
      },
      {
        name: "interactions:gemini-4-hydrogen-fast",
        url: "https://generativelanguage.googleapis.com/v1beta/interactions",
        payload: {
          model: "gemini-4-hydrogen",
          input,
          generation_config: { thinking_level: "minimal" }
        },
        timeoutMs: 20000
      },
      {
        name: "interactions:gemini-4-hydrogen",
        url: "https://generativelanguage.googleapis.com/v1beta/interactions",
        payload: { model: "gemini-4-hydrogen", input },
        timeoutMs: 25000
      }
    );

    const deadline = Date.now() + 52000;
    let lastError = "Gemini API javob bermadi.";
    let lastStatus = 502;

    for (const attempt of attempts) {
      const remaining = deadline - Date.now();
      if (remaining < 3000) break;

      try {
        const response = await fetchWithTimeout(
          attempt.url,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey
            },
            body: JSON.stringify(attempt.payload)
          },
          Math.min(attempt.timeoutMs, remaining)
        );

        const data = await response.json().catch(() => ({}));

        if (response.ok) {
          let text = extractText(data);
          if (text) {
            if (jsonMode) {
              text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
            }
            return res.status(200).json({ text, modelUsed: attempt.name });
          }
          lastError = "AI bo'sh javob qaytardi.";
          lastStatus = 502;
          console.error(`[${attempt.name}] empty response`);
        } else {
          lastStatus = response.status;
          lastError = data?.error?.message || data?.message || `HTTP ${response.status}`;
          console.error(`[${attempt.name}] HTTP ${response.status}: ${lastError}`);
        }
      } catch (err) {
        const isAbort = err && err.name === "AbortError";
        lastStatus = isAbort ? 504 : 502;
        lastError = isAbort ? `${attempt.name} kutish vaqti tugadi` : (err?.message || "Tarmoq xatosi");
        console.error(`[${attempt.name}] error: ${lastError}`);
      }
    }

    return res.status(lastStatus).json({ error: `AI xatosi: ${lastError}` });
  } catch (err) {
    return res.status(500).json({
      error: "Server xatoligi: " + (err && err.message ? err.message : "Noma'lum xato")
    });
  }
};
