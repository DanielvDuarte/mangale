// Fonte: Asura Scans (asurascans.com) — agregador em inglês, app Next.js.
// ATENÇÃO: não tem API pública; os dados vêm embutidos no HTML (payload do React/RSC), com as
// aspas em entidade (&quot;). Se o site mudar, esta fonte é ignorada. É EM INGLÊS, então entra só
// por escolha do leitor (merge:false): fica fora da lista "Combinadas" em pt-br.
//
//  - busca:     GET /browse?search=...   ("public_url":[0,"/comics/<slug>"] + "title" mais próximo antes)
//  - capítulos: página /comics/<slug>    (objetos de capítulo no payload: number, slug, published_at...)
//  - páginas:   página /comics/<slug>/chapter/<n>  (URLs cdn.asurascans.com/asura-images/chapters/...)

import { http, normTitle } from "../lib/config.js";
import { ttlCache } from "../lib/cache.js";

const BASE = "https://asurascans.com";
const NAME = "Asura Scans";

const H = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: `${BASE}/`,
};

// Baixa o HTML e desfaz as entidades, para ler o payload embutido como texto JSON-ish.
async function getHtml(path) {
  const r = await http(`${BASE}${path}`, { headers: H });
  if (!r.ok) throw new Error(`Asura ${r.status}`);
  return (await r.text()).replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

const pageCache = ttlCache({ ttlMs: 5 * 60_000, max: 50 });
const seriesHtml = (slug) => pageCache.get(slug, () => getHtml(`/comics/${slug}`), { stale: false });

// Cada capítulo é um objeto {...} sem chaves aninhadas no payload (valores no formato [0,x]).
function parseChapters(html) {
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(/\{[^{}]*?"number":\[0,[^{}]*?\}/g)) {
    const o = m[0];
    if (!/"series_slug"/.test(o) || !/"page_count"/.test(o)) continue; // só objetos de capítulo
    if (/"is_premium":\[0,true\]/.test(o)) continue;                   // pula capítulo pago
    const number = (o.match(/"number":\[0,([\d.]+)\]/) || [])[1];
    if (number == null) continue;
    const published = (o.match(/"published_at":\[0,"([^"]+)"\]/) || [])[1] || null;
    const pageCount = Number((o.match(/"page_count":\[0,(\d+)\]/) || [])[1]) || 0;
    if (published && Date.parse(published) > Date.now()) continue;      // acesso antecipado, ainda não liberado
    if (seen.has(String(number))) continue;
    seen.add(String(number));
    out.push({ number, pages: pageCount, date: published ? published.slice(0, 10) : null });
  }
  return out;
}

export const asura = {
  id: "asura",
  name: NAME,
  merge: false, // fonte em inglês: só por escolha, fora da lista combinada em pt-br

  forget(slug) { pageCache.del(slug); },

  async find(titles) {
    const wanted = new Set(titles.map(normTitle).filter((t) => t.length >= 3));
    for (const q of titles.slice(0, 3)) {
      const html = await getHtml(`/browse?search=${encodeURIComponent(q)}`);
      for (const m of html.matchAll(/"public_url":\[0,"\/comics\/([a-z0-9-]+-[0-9a-f]{4,})"\]/g)) {
        const slug = m[1];
        const before = html.slice(Math.max(0, m.index - 3000), m.index);
        const titles2 = [...before.matchAll(/"title":\[0,"((?:[^"\\]|\\.)*)"\]/g)];
        const title = titles2.length ? titles2[titles2.length - 1][1] : "";
        if (normTitle(title) && wanted.has(normTitle(title))) {
          return { ref: slug, count: parseChapters(await seriesHtml(slug)).length };
        }
      }
    }
    return null;
  },

  async chapters(slug) {
    return parseChapters(await seriesHtml(slug))
      .sort((a, b) => Number(a.number) - Number(b.number))
      .map((c) => ({ id: `asura:${slug}:${c.number}`, number: String(c.number), title: "", pages: c.pages, group: NAME, date: c.date }));
  },

  // id do capítulo = "asura:<slug>:<n>"; aqui chega "<slug>:<n>".
  async pages(ref) {
    const i = ref.lastIndexOf(":");
    const slug = ref.slice(0, i), num = ref.slice(i + 1);
    const html = await getHtml(`/comics/${slug}/chapter/${num}`);
    const urls = [];
    const seen = new Set();
    for (const m of html.matchAll(/https?:\/\/cdn\.asurascans\.com\/asura-images\/chapters(?:-merged)?\/[^"'\s<>\\]+?\.(?:webp|jpg|jpeg|png)(?:\?[^"'\s<>\\]*)?/gi)) {
      if (seen.has(m[0])) continue;
      seen.add(m[0]);
      urls.push(m[0]);
    }
    if (!urls.length) throw new Error("Asura: páginas não encontradas");
    return urls.map((u) => `/api/image?url=${encodeURIComponent(u)}`);
  },
};
