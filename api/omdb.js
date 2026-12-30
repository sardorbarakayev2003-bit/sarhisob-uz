module.exports = async function handler(req, res) {
  const ALLOWED_ORIGIN = "https://sarhisob-uz.vercel.app";
const origin = req.headers.origin || "";
if (origin && origin !== ALLOWED_ORIGIN) {
  return res.status(403).json({ error: "Ruxsat berilmagan domen." });
}
res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Faqat GET so'rovi qabul qilinadi." });

  const apiKey = (process.env.OMDB_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(500).json({ error: "Vercel'da OMDB_API_KEY sozlanmagan." });
  }

  const q = String(req.query.q || "").trim();
  const id = String(req.query.id || "").trim();

  if (!q && !id) {
    return res.status(400).json({ error: "Qidiruv so'zi (q) yoki IMDb ID (id) kerak." });
  }

  try {
    const param = id ? `i=${encodeURIComponent(id)}` : `t=${encodeURIComponent(q)}`;
    const url = `https://www.omdbapi.com/?apikey=${encodeURIComponent(apiKey)}&${param}`;
    const r = await fetch(url);
    const data = await r.json();

    if (data.Response === "True") {
      return res.status(200).json({
        found: true,
        title: data.Title || "",
        year: data.Year || "",
        imdbRating: data.imdbRating && data.imdbRating !== "N/A" ? data.imdbRating : "",
        imdbId: data.imdbID || "",
        director: data.Director && data.Director !== "N/A" ? data.Director : "",
        genre: data.Genre && data.Genre !== "N/A" ? data.Genre : "",
        runtime: data.Runtime && data.Runtime !== "N/A" ? data.Runtime : "",
        poster: data.Poster && data.Poster !== "N/A" ? data.Poster : "",
        type: data.Type || ""
      });
    }

    // Aniq nom bilan topilmasa, qidiruv (s=) orqali eng mos birinchisini olish
    if (!id && q) {
      const searchRes = await fetch(`https://www.omdbapi.com/?apikey=${encodeURIComponent(apiKey)}&s=${encodeURIComponent(q)}`);
      const searchData = await searchRes.json();
      if (searchData.Response === "True" && Array.isArray(searchData.Search) && searchData.Search[0]?.imdbID) {
        const bestId = searchData.Search[0].imdbID;
        const detailRes = await fetch(`https://www.omdbapi.com/?apikey=${encodeURIComponent(apiKey)}&i=${encodeURIComponent(bestId)}`);
        const detail = await detailRes.json();
        if (detail.Response === "True") {
          return res.status(200).json({
            found: true,
            title: detail.Title || "",
            year: detail.Year || "",
            imdbRating: detail.imdbRating && detail.imdbRating !== "N/A" ? detail.imdbRating : "",
            imdbId: detail.imdbID || "",
            director: detail.Director && detail.Director !== "N/A" ? detail.Director : "",
            genre: detail.Genre && detail.Genre !== "N/A" ? detail.Genre : "",
            runtime: detail.Runtime && detail.Runtime !== "N/A" ? detail.Runtime : "",
            poster: detail.Poster && detail.Poster !== "N/A" ? detail.Poster : "",
            type: detail.Type || ""
          });
        }
      }
    }

    return res.status(404).json({ found: false, error: data.Error || "Topilmadi" });
  } catch (err) {
    return res.status(500).json({ error: "OMDb server xatosi: " + (err.message || "Noma'lum xato") });
  }
};
