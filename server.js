// MangáLê — backend
// Proxy enxuto para a API pública do MangaDex (api.mangadex.org), filtrando pt-br.
// Resolve CORS e referer das imagens ao fazer proxy delas pelo próprio servidor.
//
// Node 18+ (usa fetch nativo). Sem chave de API.

import express from "express";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = process.env.PORT || 3000;
const MD = "https://api.mangadex.org";
// O MangaDex pede um User-Agent descritivo. Troque pelo seu contato/projeto se quiser.
const UA = process.env.MD_USER_AGENT || "MangaLe/1.0 (leitor pessoal; contato: suportelincego@gmail.com)";

// Classificações incluídas nas buscas/feeds. Remova "erotica" se quiser algo mais restrito.
const RATINGS = ["safe", "suggestive", "erotica"];

const app = express();
app.use(express.static(path.join(__dirname, "public")));

/* ------------------------- helpers ------------------------- */

// Monta querystring suportando arrays no padrão do MangaDex: campo[]=a&campo[]=b
function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) v.forEach((item) => p.append(`${k}[]`, item));
    else p.append(k, v);
  }
  return p.toString();
}

async function md(pathAndQuery) {
  const r = await fetch(`${MD}${pathAndQuery}`, { headers: { "User-Agent": UA } });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw new Error(`MangaDex ${r.status}: ${body.slice(0, 200)}`);
  }
  return r.json();
}

const TYPE_BY_LANG = { ja: "Mangá", ko: "Manhwa", zh: "Manhua", "zh-hk": "Manhua" };
function readingMode(lang) {
  if (lang === "ja") return "paged-rtl";        // mangá: página a página, direita→esquerda
  if (lang === "ko" || (lang || "").startsWith("zh")) return "vertical"; // webtoon: rolagem
  return "paged-ltr";
}

function firstAlt(altTitles, langs) {
  for (const a of altTitles || []) {
    for (const l of langs) if (a[l]) return a[l];
  }
  return null;
}

function normalizeManga(item) {
  const a = item.attributes || {};
  const titleMain = a.title?.en || Object.values(a.title || {})[0] || "Sem título";
  const original = firstAlt(a.altTitles, ["ja", "ja-ro", "ko", "ko-ro", "zh", "zh-hk", "zh-ro"]) || titleMain;
  const pt = firstAlt(a.altTitles, ["pt-br", "pt"]);
  const cover = (item.relationships || []).find((r) => r.type === "cover_art");
  const coverFile = cover?.attributes?.fileName;
  const coverUrl = coverFile
    ? `/api/image?url=${encodeURIComponent(`https://uploads.mangadex.org/covers/${item.id}/${coverFile}.512.jpg`)}`
    : null;
  const lang = a.originalLanguage;
  return {
    id: item.id,
    titlePt: pt || titleMain,
    titleOriginal: original,
    type: TYPE_BY_LANG[lang] || "HQ",
    mode: readingMode(lang),
    year: a.year || null,
    status: a.status || null,
    cover: coverUrl,
    tags: (a.tags || []).map((t) => t.attributes?.name?.en).filter(Boolean).slice(0, 6),
    description: a.description?.["pt-br"] || a.description?.pt || a.description?.en || "",
  };
}

/* ------------------------- rotas ------------------------- */

// Busca. Sem "q" => populares em pt-br.
app.get("/api/search", async (req, res) => {
  try {
    const q = (req.query.q || "").trim();
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const query = qs({
      title: q || undefined,
      limit: 24,
      offset,
      availableTranslatedLanguage: ["pt-br"],
      includes: ["cover_art"],
      contentRating: RATINGS,
      ...(q ? { "order[relevance]": "desc" } : { "order[followedCount]": "desc" }),
    });
    const j = await md(`/manga?${query}`);
    res.json({ results: (j.data || []).map(normalizeManga), total: j.total || 0 });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Detalhes + capítulos em pt-br (deduplicados por número).
app.get("/api/manga/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const detail = await md(`/manga/${id}?${qs({ includes: ["cover_art", "author", "artist"] })}`);
    const manga = normalizeManga(detail.data);

    const author = (detail.data.relationships || []).find((r) => r.type === "author");
    manga.author = author?.attributes?.name || null;

    // feed de capítulos (paginado)
    const seen = new Map();
    let offset = 0;
    const limit = 100;
    for (let guard = 0; guard < 25; guard++) {
      const feed = await md(
        `/manga/${id}/feed?${qs({
          translatedLanguage: ["pt-br"],
          "order[chapter]": "asc",
          limit,
          offset,
          contentRating: RATINGS,
          includes: ["scanlation_group"],
        })}`
      );
      for (const ch of feed.data || []) {
        const at = ch.attributes || {};
        const num = at.chapter ?? "—";
        if (seen.has(num)) continue; // mantém a 1ª tradução encontrada
        if ((at.pages || 0) < 1 && at.externalUrl) continue; // pula capítulo externo (sem páginas)
        seen.set(num, {
          id: ch.id,
          number: num,
          title: at.title || "",
          pages: at.pages || 0,
          group: (ch.relationships || []).find((r) => r.type === "scanlation_group")?.attributes?.name || "",
        });
      }
      offset += limit;
      if (offset >= (feed.total || 0)) break;
    }
    manga.chapters = [...seen.values()];
    res.json(manga);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Páginas de um capítulo (URLs já apontando para o proxy de imagem).
app.get("/api/chapter/:id", async (req, res) => {
  try {
    const j = await md(`/at-home/server/${req.params.id}`);
    const { baseUrl, chapter } = j;
    const files = chapter.data || [];
    const pages = files.map(
      (f) => `/api/image?url=${encodeURIComponent(`${baseUrl}/data/${chapter.hash}/${f}`)}`
    );
    res.json({ pages });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Proxy de imagem (capas e páginas). Só domínios do MangaDex.
app.get("/api/image", async (req, res) => {
  const url = req.query.url;
  if (!url || !/^https:\/\/[a-z0-9.-]+\.mangadex\.(org|network)\//i.test(url)) {
    return res.status(400).send("url inválida");
  }
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (!r.ok) return res.status(r.status).end();
    res.set("Content-Type", r.headers.get("content-type") || "image/jpeg");
    res.set("Cache-Control", "public, max-age=86400");
    res.send(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.status(502).send("erro no proxy de imagem");
  }
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => console.log(`MangáLê rodando em http://localhost:${PORT}`));
