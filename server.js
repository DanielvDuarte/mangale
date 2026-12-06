// MangáLê — backend
// Catálogo e metadados vêm do MangaDex (api.mangadex.org), filtrando pt-br. Os capítulos vêm da
// fonte que tiver MAIS capítulos (MangaDex, Taiyō…) — veja sources/index.js.
// Resolve CORS e referer das imagens ao fazer proxy delas pelo próprio servidor.
//
// Node 18+ (usa fetch nativo). Sem chave de API.

import express from "express";
import rateLimit from "express-rate-limit";
import path from "path";
import { fileURLToPath } from "url";
import { ttlCache, byteLru } from "./lib/cache.js";
import { timingSafeEqual } from "crypto";
import { http, RATINGS, RATINGS_ADULT, relayConfigured, relayKey, setRelayUrl } from "./lib/config.js";
import { renderPdfPage, pdfAvailable } from "./lib/pdf.js";
import { relayPdfPage, relayJson } from "./lib/relayPdf.js";
import { driveConfigured } from "./lib/drive.js";
import { obraDoDrive } from "./lib/driveCatalog.js";
import { exigirDono } from "./lib/firebaseAuth.js";
import { traduzir, limparResumo, encurtar } from "./lib/translate.js";
import { md, qs } from "./sources/mangadex.js";
import { pickChapters, findReferences, refreshManga, sourceForChapter } from "./sources/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
app.set("trust proxy", 1); // atrás do proxy do Render/HF: o IP real do visitante vem no X-Forwarded-For
app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"] })); // "/privacidade" abre privacidade.html

/* ------------------------- limites e cache ------------------------- */

const tooMany = { error: "Muitas requisições. Aguarde um instante e tente de novo." };
const limiter = (limit) => rateLimit({ windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false, message: tooMany });

// API (busca/detalhe/capítulo): generoso para uso normal, barra abuso.
const apiLimiter = limiter(120);
const FREE_PATHS = new Set(["/image", "/pdfpage", "/health"]); // têm limite próprio (ou nenhum)
app.use("/api", (req, res, next) => (FREE_PATHS.has(req.path) ? next() : apiLimiter(req, res, next)));
// Imagens: um capítulo longo carrega dezenas de páginas de uma vez, então o limite é bem maior.
app.use(["/api/image", "/api/pdfpage"], limiter(1500));

const searchCache = ttlCache({ ttlMs: 10 * 60_000 });
const detailCache = ttlCache({ ttlMs: 15 * 60_000 });
const pagesCache = ttlCache({ ttlMs: 10 * 60_000 }); // as URLs do MangaDex "at-home" expiram; não passar disso
const imageCache = byteLru(80 * 1024 * 1024);

const ID_RE = /^[0-9a-f-]{36}$/i;
const lastRefresh = new Map(); // id da obra -> quando foi atualizada à força pela última vez

/* ------------------------- helpers ------------------------- */

// categorias do menu -> idiomas originais no MangaDex
// Gêneros do menu (nome no MangaDex -> rótulo em português). Os ids são buscados no MangaDex e ficam em cache.
const TAG_PT = {
  "Isekai": "Isekai", "Action": "Ação", "Adventure": "Aventura", "Fantasy": "Fantasia", "Romance": "Romance",
  "Comedy": "Comédia", "Drama": "Drama", "Horror": "Terror", "Sci-Fi": "Ficção científica", "Slice of Life": "Cotidiano",
  "School Life": "Escolar", "Supernatural": "Sobrenatural", "Mystery": "Mistério", "Psychological": "Psicológico",
  "Thriller": "Suspense", "Tragedy": "Tragédia", "Martial Arts": "Artes marciais", "Sports": "Esportes",
  "Reincarnation": "Reencarnação", "Villainess": "Vilã", "Magic": "Magia", "Monsters": "Monstros", "Harem": "Harém",
  "Ecchi": "Ecchi", "Survival": "Sobrevivência", "Post-Apocalyptic": "Pós-apocalíptico", "Video Games": "Games",
  "Medieval": "Medieval", "Historical": "Histórico", "Cooking": "Culinária", "Music": "Música", "Mecha": "Mecha",
  "Superhero": "Super-herói", "Time Travel": "Viagem no tempo", "Crime": "Crime", "Military": "Militar",
  "Boys' Love": "Boys' Love", "Girls' Love": "Girls' Love",
};
const tagsCache = ttlCache({ ttlMs: 24 * 3600_000 });
app.get("/api/tags", async (_req, res) => {
  try {
    const tags = await tagsCache.get("tags", async () => {
      const j = await md("/manga/tag");
      const byName = new Map((j.data || []).map((t) => [t.attributes?.name?.en, t.id]));
      return Object.entries(TAG_PT).filter(([en]) => byName.has(en)).map(([en, pt]) => ({ id: byName.get(en), name: pt }));
    });
    res.json({ tags });
  } catch (e) { res.status(502).json({ error: e.message }); }
});

const CATEGORY_LANGS = { manga: ["ja"], manhwa: ["ko"], manhua: ["zh", "zh-hk"] };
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

// Nomes dos gêneros em português (os do menu + outros que aparecem nas etiquetas da obra).
const TAG_EXTRA = {
  "Gore": "Gore", "Full Color": "Colorido", "Long Strip": "Webtoon", "Web Comic": "Webcomic", "Adaptation": "Adaptação",
  "Official Colored": "Colorido oficial", "Award Winning": "Premiado", "Anthology": "Antologia", "Demons": "Demônios",
  "Ghosts": "Fantasmas", "Vampires": "Vampiros", "Zombies": "Zumbis", "Genderswap": "Troca de gênero",
  "Magical Girls": "Garotas mágicas", "Philosophical": "Filosófico", "Police": "Polícia", "Aliens": "Alienígenas",
  "Animals": "Animais", "Delinquents": "Delinquentes", "Mafia": "Máfia", "Office Workers": "Trabalho de escritório",
  "Reverse Harem": "Harém reverso", "Virtual Reality": "Realidade virtual", "Traditional Games": "Jogos tradicionais",
  "Gyaru": "Gyaru", "Loli": "Loli", "Doujinshi": "Doujinshi", "4-Koma": "4-Koma", "Oneshot": "Capítulo único",
  "Self-Published": "Independente", "Survival": "Sobrevivência", "Wuxia": "Wuxia", "Ninja": "Ninja", "Samurai": "Samurai",
  "Crossdressing": "Crossdressing", "Cooking": "Culinária", "Fan Colored": "Colorido por fãs", "Incest": "Incesto",
};
const tagPt = (en) => TAG_PT[en] || TAG_EXTRA[en] || en;

function normalizeManga(item) {
  const a = item.attributes || {};
  const titleMain = a.title?.en || Object.values(a.title || {})[0] || "Sem título";
  const native = firstAlt(a.altTitles, ["ja", "ko", "zh", "zh-hk"]);
  const roman = firstAlt(a.altTitles, ["ja-ro", "ko-ro", "zh-ro"]);
  const en = a.title?.en || firstAlt(a.altTitles, ["en"]);
  const pt = firstAlt(a.altTitles, ["pt-br", "pt"]);
  // Título principal em português (como o pessoal procura); sem tradução, o inglês. Embaixo ficam o inglês e o original.
  const principal = pt || en || titleMain;
  const norm = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const titleEn = en && norm(en) !== norm(principal) ? en : null;
  const orig = native || roman || titleMain;
  const titleOriginal = norm(orig) !== norm(principal) && norm(orig) !== norm(titleEn) ? orig : (roman && norm(roman) !== norm(principal) && norm(roman) !== norm(titleEn) ? roman : "");
  const original = titleOriginal;
  const cover = (item.relationships || []).find((r) => r.type === "cover_art");
  const coverFile = cover?.attributes?.fileName;
  const coverUrl = coverFile
    ? `/api/image?url=${encodeURIComponent(`https://uploads.mangadex.org/covers/${item.id}/${coverFile}.512.jpg`)}`
    : null;
  const lang = a.originalLanguage;
  const descPt = a.description?.["pt-br"] || a.description?.pt || "";
  const descOutro = a.description?.en || Object.values(a.description || {})[0] || "";
  return {
    id: item.id,
    titlePt: principal,
    titleEn,
    titleOriginal: original,
    type: TYPE_BY_LANG[lang] || "HQ",
    mode: readingMode(lang),
    year: a.year || null,
    status: a.status || null,
    cover: coverUrl,
    tags: (a.tags || []).map((t) => t.attributes?.name?.en).filter(Boolean).map(tagPt).slice(0, 8),
    description: limparResumo(descPt || descOutro),
    descTraduzir: !descPt && !!descOutro, // resumo só existe em outro idioma: o servidor traduz antes de enviar
  };
}

// Resumo em português: traduz (com cache) o que só existe em inglês.
async function resumoPt(m, max) {
  let d = m.description;
  if (d && m.descTraduzir) d = await traduzir(max ? encurtar(d, max * 2) : d);
  return max ? encurtar(d, max) : d;
}

// Todos os títulos conhecidos da obra, os mais úteis para achar em outra fonte primeiro
// (inglês, romanizado, português). Usado para casar a mesma obra entre fontes.
function allTitles(item) {
  const a = item.attributes || {};
  const alt = a.altTitles || [];
  const pick = (...langs) => alt.flatMap((t) => langs.map((l) => t[l]).filter(Boolean));
  const list = [
    a.title?.en, ...pick("en"), ...pick("ja-ro", "ko-ro", "zh-ro"), ...pick("pt-br", "pt"),
    ...Object.values(a.title || {}), ...alt.flatMap((t) => Object.values(t)),
  ];
  return [...new Set(list.filter(Boolean))].slice(0, 40);
}

/* ------------------------- rotas ------------------------- */

// Tela principal: faixas "Últimas atualizações" (capítulos novos em pt-br), "Em alta na semana" e "Mais bem avaliados".
// O MangaDex não informa leituras (views): "em alta" = as mais seguidas entre as que tiveram atualização nos últimos 7 dias.
const homeCache = ttlCache({ ttlMs: 5 * 60_000 });
app.get("/api/home", async (_req, res) => {
  try {
    const out = await homeCache.get("home", async () => {
      const base = { availableTranslatedLanguage: ["pt-br"], hasAvailableChapters: "true", includes: ["cover_art"], contentRating: RATINGS, limit: 16 };
      const slim = (m) => { m.description = ""; delete m.descTraduzir; return m; };

      // últimas atualizações: capítulos mais recentes em pt-br, 1 por obra (com número e data do capítulo)
      const updates = (async () => {
        const j = await md(`/chapter?${qs({ translatedLanguage: ["pt-br"], "order[readableAt]": "desc", limit: 100, includes: ["manga"], contentRating: RATINGS })}`);
        const latest = new Map();
        for (const ch of j.data || []) {
          const at = ch.attributes || {};
          if ((at.pages || 0) < 1 && at.externalUrl) continue;
          const mid = (ch.relationships || []).find((r) => r.type === "manga")?.id;
          if (mid && !latest.has(mid) && latest.size < 16) latest.set(mid, { chapter: at.chapter ?? "—", date: at.readableAt || at.publishAt || null });
        }
        if (!latest.size) return [];
        const mj = await md(`/manga?${qs({ ids: [...latest.keys()], limit: 16, includes: ["cover_art"], contentRating: RATINGS })}`);
        const byId = new Map((mj.data || []).map((it) => [it.id, normalizeManga(it)]));
        return [...latest].filter(([id]) => byId.has(id)).map(([id, ch]) => ({ ...slim(byId.get(id)), latestChapter: ch.chapter, latestDate: ch.date }));
      })();
      const list = async (order) => ((await md(`/manga?${qs({ ...base, ...order })}`)).data || []).map(normalizeManga).map(slim);

      const since = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 19);
      const [upd, trending, rated] = await Promise.all([updates, list({ "order[followedCount]": "desc", updatedAtSince: since }), list({ "order[rating]": "desc" })]);
      return { updates: upd, trending, rated };
    });
    res.json(out);
  } catch (e) { res.status(502).json({ error: e.message }); }
});

// Busca. Sem "q" => populares em pt-br.
app.get("/api/search", async (req, res) => {
  try {
    const q = (req.query.q || "").toString().trim().slice(0, 200);
    const offset = Math.min(10_000, Math.max(0, parseInt(req.query.offset, 10) || 0));
    const langs = CATEGORY_LANGS[String(req.query.cat || "").toLowerCase()]; // categoria: manga | manhwa | manhua
    const tag = ID_RE.test(String(req.query.tag || "")) ? String(req.query.tag) : null; // gênero (id de tag do MangaDex)
    const adult = req.query.adult === "1";                                               // busca +18 (o app pede confirmação)
    const out = await searchCache.get(`${q.toLowerCase()}|${offset}|${langs || ""}|${tag || ""}|${adult ? 1 : 0}`, async () => {
      const query = qs({
        title: q || undefined,
        limit: 24,
        offset,
        availableTranslatedLanguage: ["pt-br"],
        originalLanguage: langs,
        includedTags: tag ? [tag] : undefined,
        includes: ["cover_art"],
        contentRating: adult ? RATINGS_ADULT : RATINGS,
        ...(q ? { "order[relevance]": "desc" } : { "order[followedCount]": "desc" }),
      });
      const j = await md(`/manga?${query}`);
      const results = (j.data || []).map(normalizeManga);
      // Só as primeiras obras levam resumo (alimenta o carrossel de destaque), já em português e curto.
      await Promise.all(results.map(async (m, i) => { m.description = i < 5 && offset === 0 ? await resumoPt(m, 300) : ""; delete m.descTraduzir; }));
      return { results, total: j.total || 0 };
    });
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Detalhes + capítulos em pt-br (da fonte com mais capítulos; ?source=<id> força uma).
app.get("/api/manga/:id", async (req, res) => {
  try {
    const id = req.params.id;
    if (!ID_RE.test(id)) return res.status(400).json({ error: "id inválido" });
    const force = (req.query.source || "").toString() || undefined;

    // "Atualizar": ignora o cache desta obra (no máx. 1 vez a cada 20 s, para ninguém sobrecarregar as fontes)
    if (req.query.refresh === "1" && Date.now() - (lastRefresh.get(id) || 0) > 20_000) {
      lastRefresh.set(id, Date.now());
      if (lastRefresh.size > 500) lastRefresh.delete(lastRefresh.keys().next().value);
      await refreshManga(id);
      detailCache.del(id);
    }

    const detail = await detailCache.get(id, () => md(`/manga/${id}?${qs({ includes: ["cover_art", "author", "artist"] })}`));
    const manga = normalizeManga(detail.data);
    const author = (detail.data.relationships || []).find((r) => r.type === "author");
    manga.author = author?.attributes?.name || null;
    manga.description = await resumoPt(manga);
    delete manga.descTraduzir;

    const titles = allTitles(detail.data);
    const [picked, references] = await Promise.all([
      pickChapters({ mangaId: id, titles, force }),
      findReferences(id, titles),
    ]);
    manga.chapters = picked.chapters;
    manga.source = picked.source;
    manga.sources = picked.sources;
    manga.unavailable = picked.unavailable;
    manga.latest = picked.latest;
    manga.gaps = picked.gaps;
    manga.references = references; // sites só para comparar atualização

    // Estado do Drive para esta obra (botão "Guardar tudo no Drive"): quantos capítulos do MangaDash já estão lá
    const mdSrc = picked.sources.find((s) => s.id === "mangadash");
    const guardadosNoDrive = mdSrc && driveConfigured() ? (await obraDoDrive(mdSrc.ref))?.capitulos?.length || 0 : 0;
    manga.drive = {
      ativo: driveConfigured() && !!mdSrc,
      slug: mdSrc?.ref ?? null,
      total: mdSrc?.offline ? null : mdSrc?.count ?? 0, // null = não dá para saber agora (site/PC fora do ar)
      guardados: guardadosNoDrive,
      offline: !!mdSrc?.offline,
    };
    res.json(manga);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Páginas de um capítulo (URLs já apontando para o proxy de imagem).
app.get("/api/chapter/:id", async (req, res) => {
  try {
    const id = req.params.id;
    if (!/^[\w:.-]{1,200}$/.test(id)) return res.status(400).json({ error: "id inválido" });
    if (req.query.refresh === "1") pagesCache.del(id); // botão "Tentar de novo" do leitor
    const { source, ref } = sourceForChapter(id);
    const pages = await pagesCache.get(id, () => source.pages(ref));
    res.json({ pages });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Proxy de imagem (capas e páginas). Só domínios das fontes conhecidas.
const IMAGE_HOSTS = [
  /^https:\/\/[a-z0-9.-]+\.mangadex\.(org|network)\//i,
  /^https:\/\/cdn\.taiyo\.moe\//i,
  /^https:\/\/stcdn\.manhwato\.com\//i,
  /^https:\/\/cdn\.asurascans\.com\//i,
];
// Alguns CDNs de imagem recusam sem Referer/User-Agent de navegador.
const IMG_REFERER = [[/manhwato\.com/i, "https://manhwato.com/"], [/asurascans\.com/i, "https://asurascans.com/"]];
function imgHeaders(url) {
  const ref = (IMG_REFERER.find(([re]) => re.test(url)) || [])[1];
  return ref ? { headers: { Referer: ref, "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" } } : undefined;
}
app.get("/api/image", async (req, res) => {
  const url = (req.query.url || "").toString();
  if (!url || !IMAGE_HOSTS.some((re) => re.test(url))) return res.status(400).send("url inválida");
  try {
    let img = imageCache.get(url);
    if (!img) {
      const r = await http(url, imgHeaders(url));
      if (!r.ok) return res.status(r.status).end();
      img = { type: r.headers.get("content-type") || "image/jpeg", buf: Buffer.from(await r.arrayBuffer()) };
      imageCache.set(url, img);
    }
    res.set("Content-Type", img.type);
    res.set("Cache-Control", "public, max-age=86400");
    res.send(img.buf);
  } catch (e) {
    res.status(502).send("erro no proxy de imagem");
  }
});

// Página de um capítulo em PDF, convertida em JPEG (fontes que entregam PDF). Só PDFs conhecidos.
const PDF_HOSTS = [/^https:\/\/leitor\.mangadash\.net\/storage\/.+\.pdf$/i];
app.get("/api/pdfpage", async (req, res) => {
  const url = (req.query.url || "").toString();
  const p = parseInt(req.query.p, 10);
  if (!PDF_HOSTS.some((re) => re.test(url)) || !(p >= 1 && p <= 2000)) return res.status(400).send("parâmetros inválidos");
  try {
    const key = `pdf:${url}#${p}`;
    let img = imageCache.get(key);
    if (!img) {
      // com relay, a página já vem convertida (e guardada em disco) de lá; senão converte aqui mesmo
      img = { type: "image/jpeg", buf: (await relayPdfPage(url, p)) ?? (await renderPdfPage(url, p)) };
      imageCache.set(key, img);
    }
    res.set("Content-Type", img.type);
    res.set("Cache-Control", "public, max-age=86400");
    res.send(img.buf);
  } catch (e) {
    console.warn("[pdfpage]", e.message);
    res.status(502).send("erro ao converter a página do PDF");
  }
});

// "Guardar tudo no Drive": só o DONO (conta Google logada no app) pode mandar o relay guardar uma obra inteira.
// O servidor confere o token de login e repassa o pedido ao relay, que faz o trabalho pesado em casa.
const SLUG_RE = /^[a-z0-9-]{1,80}$/;
const driveLimiter = limiter(30);
async function pedidoDoDono(req, res) {
  const u = await exigirDono(req, res);
  if (!u) return null;
  if (!driveConfigured()) { res.status(503).json({ error: "O Drive não está configurado neste servidor." }); return null; }
  const slug = String(req.body?.slug || req.query.slug || "").toLowerCase();
  if (!SLUG_RE.test(slug)) { res.status(400).json({ error: "obra inválida" }); return null; }
  return slug;
}
const semRelay = (res) => res.status(503).json({ error: "O PC com o relay precisa estar ligado para guardar capítulos novos." });

app.post("/api/drive/sync", driveLimiter, express.json({ limit: "2kb" }), async (req, res) => {
  const slug = await pedidoDoDono(req, res); if (!slug) return;
  const r = await relayJson(`/drive/sync?slug=${slug}`);
  if (!r) return semRelay(res);
  res.status(r.status === 202 ? 200 : r.status).json(r.json);
});
app.post("/api/drive/parar", driveLimiter, express.json({ limit: "2kb" }), async (req, res) => {
  const slug = await pedidoDoDono(req, res); if (!slug) return;
  const r = await relayJson(`/drive/parar?slug=${slug}`);
  if (!r) return semRelay(res);
  res.status(r.status).json(r.json);
});
app.get("/api/drive/progresso", driveLimiter, async (req, res) => {
  const slug = await pedidoDoDono(req, res); if (!slug) return;
  const guardados = (await obraDoDrive(slug, { fresco: true }))?.capitulos?.length || 0; // direto do Drive: vale mesmo com o PC desligado
  const r = await relayJson(`/drive/progresso?slug=${slug}`, 8000);
  res.json({ relayOnline: !!r, ...(r?.json || {}), guardados: Math.max(guardados, r?.json?.guardados || 0) });
});

// O relay (no PC de casa) avisa aqui a URL atual do túnel, a cada minuto. Assim a URL rápida do Cloudflare,
// que muda a cada início, não precisa ser copiada para o painel do Render. Protegido pela mesma chave
// do relay (BR_RELAY_KEY); só aceita https em hosts de túnel conhecidos e só se o relay responder "ok".
const RELAY_HOSTS = (process.env.BR_RELAY_HOSTS || "trycloudflare.com,ts.net").split(",").map((s) => s.trim()).filter(Boolean);
app.post("/api/relay-url", limiter(20), express.json({ limit: "2kb" }), async (req, res) => {
  const key = relayKey(), sent = String(req.get("x-relay-key") || "");
  const a = Buffer.from(sent), b = Buffer.from(key);
  if (!key || a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).json({ error: "chave inválida" });

  let u;
  try { u = new URL(req.body?.url); } catch { return res.status(400).json({ error: "url inválida" }); }
  if (u.protocol !== "https:" || !RELAY_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
    return res.status(400).json({ error: "host não permitido" });
  }
  try { // só adota a URL se o relay realmente responder nela
    const r = await fetch(`${u.origin}/health`, { signal: AbortSignal.timeout(8000) });
    if ((await r.text()).trim() !== "ok") throw new Error("resposta inesperada");
  } catch (e) { return res.status(502).json({ error: `o relay não respondeu em ${u.host}: ${e.message}` }); }

  setRelayUrl(u.origin);
  console.log(`[relay] URL do relay atualizada: ${u.host}`);
  res.json({ ok: true });
});

// `pdf` diz se o conversor de PDF carregou; `relay` diz se há um relay no Brasil configurado (sem ele, fontes em PDF como o MangaDash ficam de fora).
app.get("/api/health", (_req, res) => res.json({ ok: true, pdf: pdfAvailable(), relay: relayConfigured(), drive: driveConfigured() }));

app.listen(PORT, () => console.log(`MangáLê rodando em http://localhost:${PORT}`));
