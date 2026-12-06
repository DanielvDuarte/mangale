// Fonte: Manhwato (manhwato.com) — agregador em inglês (manhwa/manga/manhua).
// ATENÇÃO: não tem API; lemos o HTML do site (scraping). Se o layout mudar, esta fonte para de
// achar obras/capítulos e é ignorada. É uma fonte EM INGLÊS, então entra só por escolha do leitor
// (merge:false): fica de fora da lista "Combinadas" em pt-br, para não misturar idiomas.
//
//  - busca:     GET /search?q=...            (cards com link /manhwa/<slug> e title="<Título>")
//  - capítulos: página /manhwa/<slug>        (<li data-ch><a href="/manhwa/<slug>/chapter-<n>-ch<id>">)
//  - páginas:   página do capítulo           (<img src="https://stcdn.manhwato.com/images/manga/.../N.jpg">)

import { http, normTitle } from "../lib/config.js";
import { ttlCache } from "../lib/cache.js";

const BASE = "https://manhwato.com";

// Cabeçalhos de navegador: sites assim costumam recusar User-Agent "estranho".
const H = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: `${BASE}/`,
};

async function getHtml(path) {
  const r = await http(`${BASE}${path}`, { headers: H });
  if (!r.ok) throw new Error(`Manhwato ${r.status}`);
  return r.text();
}

const decode = (s) => String(s || "")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#0*39;/g, "'").replace(/&#x27;/g, "'");

// Converte a data que o site mostra em "aaaa-mm-dd": aceita "Sep 2, 2023" e "3 days ago".
const MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
function parseDate(txt) {
  let m = txt.match(/([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{4})/);
  if (m) { const mo = MONTHS[m[1].toLowerCase()]; if (mo) return `${m[3]}-${String(mo).padStart(2,"0")}-${m[2].padStart(2,"0")}`; }
  m = txt.match(/(\d+)\s+(hour|day|week|month|year)s?\s+ago/i);
  if (m) {
    const mult = { hour:3600e3, day:864e5, week:6048e5, month:2592e6, year:31536e6 }[m[2].toLowerCase()];
    return new Date(Date.now() - Number(m[1]) * mult).toISOString().slice(0, 10);
  }
  return null;
}

// A página da obra traz toda a lista de capítulos: baixa 1 vez e reaproveita.
const pageCache = ttlCache({ ttlMs: 5 * 60_000, max: 50 });
const seriesHtml = (slug) => pageCache.get(slug, () => getHtml(`/manhwa/${slug}`), { stale: false });

// [{ num, tail, date }] — tail = "chapter-<n>-ch<id>" (o trecho final da URL do capítulo).
function parseChapters(html) {
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(/<li[^>]*data-ch="[^"]*"[^>]*>([\s\S]*?)<\/li>/g)) {
    const block = m[1];
    const href = (block.match(/href="(\/manhwa\/[^"]+\/chapter-[^"]+)"/) || [])[1];
    if (!href) continue;
    const num = (href.match(/chapter-([\d.]+)-ch/) || [])[1];
    if (num == null) continue;
    const tail = href.split("/").pop();
    if (seen.has(tail)) continue;
    seen.add(tail);
    const text = block.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    out.push({ num, tail, date: parseDate(text) });
  }
  return out;
}

// Resultados da busca: [{ slug, title }]
function parseSearch(html) {
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(/<a\b[^>]*href="(\/manhwa\/[a-z0-9-]+)"[^>]*>/gi)) {
    const slug = m[1].split("/").pop();
    const title = decode((m[0].match(/title="([^"]+)"/) || [])[1] || "");
    if (!title || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, title });
  }
  return out;
}

export const manhwato = {
  id: "manhwato",
  name: "Manhwato",
  merge: false, // fonte em inglês: só por escolha, fora da lista combinada em pt-br

  forget(slug) { pageCache.del(slug); },

  async find(titles) {
    const wanted = new Set(titles.map(normTitle).filter((t) => t.length >= 3));
    for (const q of titles.slice(0, 3)) {
      const hits = parseSearch(await getHtml(`/search?q=${encodeURIComponent(q)}`));
      const hit = hits.find((h) => wanted.has(normTitle(h.title)));
      if (hit) return { ref: hit.slug, count: parseChapters(await seriesHtml(hit.slug)).length };
    }
    return null;
  },

  async chapters(slug) {
    return parseChapters(await seriesHtml(slug))
      .sort((a, b) => Number(a.num) - Number(b.num))
      .map((c) => ({ id: `manhwato:${slug}:${c.tail}`, number: c.num, title: "", pages: 0, group: "", date: c.date }));
  },

  // id do capítulo = "manhwato:<slug>:<tail>"; aqui chega "<slug>:<tail>".
  async pages(ref) {
    const i = ref.indexOf(":");
    const slug = ref.slice(0, i), tail = ref.slice(i + 1);
    const html = await getHtml(`/manhwa/${slug}/${tail}`);
    const urls = [];
    const seen = new Set();
    for (const m of html.matchAll(/https?:\/\/stcdn\.manhwato\.com\/images\/manga\/[^"'\s<>\\]+?\.(?:webp|jpg|jpeg|png)/gi)) {
      if (seen.has(m[0])) continue;
      seen.add(m[0]);
      urls.push(m[0]);
    }
    if (!urls.length) throw new Error("Manhwato: páginas não encontradas");
    return urls.map((u) => `/api/image?url=${encodeURIComponent(u)}`);
  },
};
