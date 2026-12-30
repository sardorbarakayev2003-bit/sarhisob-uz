function extractText(data) {
  if (!data || typeof data !== "object") return "";

  if (Array.isArray(data.outputs)) {
    const parts = [];
    for (const item of data.outputs) {
      if (!item || item.type === "thought" || item.thought === true) continue;
      if (typeof item === "string") {
        parts.push(item);
      } else if (typeof item.text === "string" && item.text.trim()) {
        parts.push(item.text);
      } else if (typeof item.content === "string" && item.content.trim()) {
        parts.push(item.content);
      } else if (Array.isArray(item.content)) {
        for (const p of item.content) {
          if (p && !p.thought && typeof p.text === "string") parts.push(p.text);
        }
      } else if (Array.isArray(item.parts)) {
        for (const p of item.parts) {
          if (p && !p.thought && typeof p.text === "string") parts.push(p.text);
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
      ?.filter((p) => p && !p.thought && typeof p.text === "string")
      .map((p) => p.text)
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

let cachedFlashModels = null;
let cachedAt = 0;

async function discoverFlashModels(apiKey) {
  if (cachedFlashModels && Date.now() - cachedAt < 10 * 60 * 1000) {
    return cachedFlashModels;
  }
  try {
    const res = await fetchWithTimeout(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100",
      { headers: { "x-goog-api-key": apiKey } },
      5000
    );
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    const list = Array.isArray(data.models) ? data.models : [];

    const excluded = /(embedding|tts|image|audio|video|veo|imagen|aqa|robotics|computer|live|transcribe|1\.0|1\.5|2\.0|^gemini-2\.5-flash$)/i;

    const candidates = list
      .filter((m) => {
        const name = String(m.name || "").replace(/^models\//, "");
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        return methods.includes("generateContent") && /flash/i.test(name) && !excluded.test(name);
      })
      .map((m) => String(m.name || "").replace(/^models\//, ""));

    candidates.sort((a, b) => {
      const score = (s) => {
        let v = 0;
        if (/gemini-4/i.test(s)) v += 40;
        else if (/gemini-3/i.test(s)) v += 30;
        else if (/gemini-2\.5/i.test(s)) v += 20;
        if (/flash-lite/i.test(s)) v += 2;
        else if (/flash/i.test(s)) v += 5;
        if (/preview|exp/i.test(s)) v -= 1;
        return v;
      };
      return score(b) - score(a);
    });

    cachedFlashModels = candidates.slice(0, 3);
    cachedAt = Date.now();
    return cachedFlashModels;
  } catch (_) {
    return [];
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

    const attempts = [];
    const customModel = (process.env.GEMINI_MODEL || "").trim();

    if (customModel) {
      attempts.push({
        name: `interactions:${customModel}`,
        url: "https://generativelanguage.googleapis.com/v1beta/interactions",
        payload: { model: customModel, input },
        timeoutMs: 25000
      });
    }

    const flashModels = await discoverFlashModels(apiKey);
    for (const m of flashModels) {
      attempts.push({
        name: `generateContent:${m}`,
        url: `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`,
        payload: {
          contents: [{ parts: [{ text: input }] }],
          ...(jsonMode ? { generationConfig: { responseMimeType: "application/json" } } : {})
        },
        timeoutMs: 15000
      });
    }

    attempts.push(
      {
        name: "interactions:gemini-4-hydrogen-low",
        url: "https://generativelanguage.googleapis.com/v1beta/interactions",
        payload: {
          model: "gemini-4-hydrogen",
          input,
          generation_config: { thinking_level: "low" }
        },
        timeoutMs: 20000
      },
      {
        name: "interactions:gemini-4-hydrogen",
        url: "https://generativelanguage.googleapis.com/v1beta/interactions",
        payload: { model: "gemini-4-hydrogen", input },
        timeoutMs: 50000
      }
    );

    const deadline = Date.now() + 55000;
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
            console.log(`[OK] ${attempt.name}`);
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
