 function extractText(data) {
  if (!data || typeof data !== "object") return "";

  if (Array.isArray(data.outputs)) {
    const parts = [];
    for (const item of data.outputs) {
      if (!item || item.type === "thought" || item.thought === true) continue;
      if (typeof item === "string") parts.push(item);
      else if (typeof item.text === "string" && item.text.trim()) parts.push(item.text);
      else if (typeof item.content === "string" && item.content.trim()) parts.push(item.content);
      else if (Array.isArray(item.content)) {
        for (const p of item.content) {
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

let cachedModels = null;
let cachedAt = 0;

async function discoverFastModels(apiKey) {
  if (cachedModels && Date.now() - cachedAt < 10 * 60 * 1000) return cachedModels;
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
        return methods.includes("generateContent") && /(flash|lite|helium)/i.test(name) && !excluded.test(name);
      })
      .map((m) => String(m.name || "").replace(/^models\//, ""));

    // flash-lite va yangi flash modellarini ustuvor qilish
    candidates.sort((a, b) => {
      const score = (s) => {
        let v = 0;
        if (/lite/i.test(s)) v += 15;
        if (/helium/i.test(s)) v += 25;
        if (/gemini-4/i.test(s)) v += 40;
        else if (/gemini-3/i.test(s)) v += 30;
        else if (/gemini-2\.5/i.test(s)) v += 20;
        if (/preview|exp/i.test(s)) v -= 1;
        return v;
      };
      return score(b) - score(a);
    });

    cachedModels = candidates.slice(0, 4);
    cachedAt = Date.now();
    return cachedModels;
  } catch (_) {
    return [];
  }
}

async function runAttempt(attempt, apiKey, jsonMode) {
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
    attempt.timeoutMs
  );

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data?.error?.message || data?.message || `HTTP ${response.status}`;
    throw new Error(`[${attempt.name}] HTTP ${response.status}: ${msg}`);
  }

  let text = extractText(data);
  if (!text) throw new Error(`[${attempt.name}] bo'sh javob`);
  if (jsonMode) {
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  }
  return { text, modelUsed: attempt.name };
}

module.exports = async function handler(req, res) {
  const ALLOWED_ORIGIN = "https://sarhisob-uz.vercel.app";
const origin = req.headers.origin || "";
if (origin && origin !== ALLOWED_ORIGIN) {
  return res.status(403).json({ error: "Ruxsat berilmagan domen." });
}
res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
res.setHeader("Vary", "Origin");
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

    const fastModels = await discoverFastModels(apiKey);
    const raceAttempts = fastModels.map((m) => ({
      name: `generateContent:${m}`,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`,
      payload: {
        contents: [{ parts: [{ text: input }] }],
        ...(jsonMode ? { generationConfig: { responseMimeType: "application/json" } } : {})
      },
      timeoutMs: 25000
    }));

    // Bir vaqtning o'zida barcha tezkor modellarga so'rov yuborish — eng birinchi javob yutadi
    if (raceAttempts.length > 0) {
      try {
        const winner = await Promise.any(raceAttempts.map((a) => runAttempt(a, apiKey, jsonMode)));
        console.log(`[OK] ${winner.modelUsed}`);
        return res.status(200).json(winner);
      } catch (aggErr) {
        const reasons = (aggErr.errors || []).map((e) => e.message).join(" | ");
        console.error(`[RACE FAILED] ${reasons}`);
      }
    }

    // Zaxira: Interactions API
    try {
      const fallback = await runAttempt(
        {
          name: "interactions:gemini-4-hydrogen",
          url: "https://generativelanguage.googleapis.com/v1beta/interactions",
          payload: { model: "gemini-4-hydrogen", input },
          timeoutMs: 28000
        },
        apiKey,
        jsonMode
      );
      console.log(`[OK] ${fallback.modelUsed}`);
      return res.status(200).json(fallback);
    } catch (err) {
      console.error(err.message);
      return res.status(503).json({
        error: "Google AI serverlari hozir band (503). 1 daqiqadan so'ng qayta urinib ko'ring."
      });
    }
  } catch (err) {
    return res.status(500).json({
      error: "Server xatoligi: " + (err && err.message ? err.message : "Noma'lum xato")
    });
  }
};
