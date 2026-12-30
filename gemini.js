function extractText(data) {
  if (!data || typeof data !== "object") return "";

  // 1. Interactions API: outputs array (e.g. [{ type: "text", text: "..." }])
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

  // 2. Single output object/string
  if (typeof data.output === "string" && data.output.trim()) {
    return data.output.trim();
  }
  if (data.output && typeof data.output.text === "string" && data.output.text.trim()) {
    return data.output.text.trim();
  }

  // 3. Direct text field
  if (typeof data.text === "string" && data.text.trim()) {
    return data.text.trim();
  }

  // 4. Legacy generateContent candidates fallback
  if (Array.isArray(data.candidates)) {
    const text = data.candidates[0]?.content?.parts
      ?.map((p) => (p && typeof p.text === "string" ? p.text : ""))
      .join("")
      .trim();
    if (text) return text;
  }

  return "";
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Faqat POST so'rovi qabul qilinadi." });
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(500).json({
      error: "Vercel Environment Variables bo'limida GEMINI_API_KEY sozlanmagan."
    });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const rawPrompt = String(body.prompt || "").trim();
    const jsonMode = Boolean(body.jsonMode);

    if (!rawPrompt) {
      return res.status(400).json({ error: "So'rov matni (prompt) bo'sh." });
    }

    const input = jsonMode
      ? `${rawPrompt}\n\nIMPORTANT: Return ONLY valid raw JSON. Do not include markdown code fences or extra commentary.`
      : rawPrompt;

    const model = (process.env.GEMINI_MODEL || "gemini-4-hydrogen").trim();
    const endpoint = "https://generativelanguage.googleapis.com/v1beta/interactions";

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({ model, input })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const msg = data?.error?.message || data?.message || "Gemini API xatoligi yuz berdi.";
      return res.status(response.status).json({ error: msg });
    }

    let text = extractText(data);
    if (!text) {
      return res.status(502).json({ error: "AI javob qaytarmadi." });
    }

    if (jsonMode) {
      text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    }

    return res.status(200).json({ text });
  } catch (err) {
    return res.status(500).json({
      error: "Server xatoligi: " + (err && err.message ? err.message : "Noma'lum xato")
    });
  }
};
