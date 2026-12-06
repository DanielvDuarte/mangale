// Fonte: MangaDash (mangadash.net) — comunidade brasileira.
// ATENÇÃO: não tem API; lemos o HTML do site (scraping). Se o layout mudar, esta fonte para de
// achar obras/capítulos e é ignorada (o app segue com as outras). Os capítulos são PDFs, que o
// servidor converte em imagens página a página (lib/pdf.js).
//
//  - busca:     GET /search?q=...   (cards com link /manga/<id>-<slug> e título)
//  - capítulos: links /capitulo/<id>-<slug>/<n> na página da obra
//  - páginas:   a página do capítulo traz `"pdfUrl": "https://leitor.mangadash.net/storage/..."`

import { http, normTitle } from "../lib/config.js";
import { ttlCache } from "../lib/cache.js";
import { pdfAvailable, pdfPageCount } from "../lib/pdf.js";
import { relayPdfInfo, manifestoDoDrive } from "../lib/relayPdf.js";
import { aprenderTitulo, slugPorTitulos, obraDoDrive } from "../lib/driveCatalog.js";

const BASE = process.env.MANGADASH_URL || "https://mangadash.net"; // MANGADASH_URL: só para testes

const decode = (s) => s
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#0*39;/g, "'").replace(/&#x27;/g, "'");

async function getHtml(path) {
  const r = await http(`${BASE}${path}`);
  if (!r.ok) throw new Error(`MangaDash ${r.status}`);
  return r.text();
}

// Busca o HTML pelo navegador do relay (passa pelo "não sou um robô" do Cloudflare nas páginas de
// capítulo). Sem relay/navegador disponível, cai no fetch simples (que pode esbarrar no desafio).
async function relayFetchHtml(path) {
  try { const r = await http(`${BASE}${path}`, { browser: true, timeoutMs: 60_000 }); if (r.ok) return r.text(); } catch { /* cai para o fetch simples */ }
  return getHtml(path);
}

// A página da obra é grande (~500 KB) e serve tanto para contar quanto para listar: baixa 1 vez.
const mangaPages = ttlCache({ ttlMs: 5 * 60_000, max: 50 });
// Sem "stale": se o site falhar, quem chama escolhe entre a lista do Drive (só o que dá para ler) e a cópia antiga.
const mangaHtml = (slug) => mangaPages.get(slug, () => getHtml(`/manga/${slug}`), { stale: false });

// Devolve [{ n: "342", date: "2026-10-02" | null }] em ordem crescente.
function parseChapters(html, slug) {
  const re = new RegExp(`/capitulo/${slug.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}/(\\d+(?:\\.\\d+)?)`, "g");
  const nums = new Set();
  for (const m of html.matchAll(re)) nums.add(m[1]);

  // a data (dd/mm/aaaa) vem no mesmo bloco de cada capítulo
  const dates = new Map();
  for (const block of html.split('class="chapter-row"').slice(1)) {
    const n = block.match(/data-chapter-number="(\d+(?:\.\d+)?)"/)?.[1];
    const d = block.match(/fa-calendar"><\/i>\s*(\d{2})\/(\d{2})\/(\d{4})/);
    if (n !== undefined && d && !dates.has(n)) dates.set(n, `${d[3]}-${d[2]}-${d[1]}`);
  }
  return [...nums].sort((a, b) => Number(a) - Number(b)).map((n) => ({ n, date: dates.get(n) || null }));
}

// Resultados da busca: [{ slug, title }]
function parseSearch(html) {
  const out = [];
  for (const block of html.split('class="card-poster"').slice(1)) {
    const slug = block.match(/href="\/manga\/(\d+-[a-z0-9-]+)"/i)?.[1];
    const title = block.match(/class="card-title"[^>]*>\s*([^<]+?)\s*</)?.[1];
    if (slug && title) out.push({ slug, title: decode(title) });
  }
  return out;
}

export const mangadash = {
  id: "mangadash",
  name: "MangaDash",

  // Descarta a página da obra guardada (para o "Atualizar" buscar de novo).
  forget(slug) { mangaPages.del(slug); },

  async find(titles) {
    if (!pdfAvailable()) return null; // sem conversor de PDF não dá para ler os capítulos
    const wanted = new Set(titles.map(normTitle).filter((t) => t.length >= 3));

    try {
      for (const q of titles.slice(0, 3)) {
        const hits = parseSearch(await getHtml(`/search?q=${encodeURIComponent(q)}`));
        const hit = hits.find((h) => wanted.has(normTitle(h.title)));
        if (hit) {
          const count = parseChapters(await mangaHtml(hit.slug), hit.slug).length;
          aprenderTitulo(normTitle(hit.title), hit.slug); // guarda no Drive, para achar a obra mesmo sem o site
          return { ref: hit.slug, count };
        }
      }
      return null;
    } catch (e) {
      // sem acesso ao MangaDash (site fora do ar, relay/PC desligado): usa o que já está guardado no Drive
      const slug = await slugPorTitulos(wanted);
      const obra = slug && (await obraDoDrive(slug));
      if (obra?.capitulos?.length) return { ref: slug, count: obra.capitulos.length, offline: true }; // count = só o que está no Drive
      throw e;
    }
  },

  async chapters(slug) {
    try {
      return parseChapters(await mangaHtml(slug), slug).map(({ n, date }) => ({
        id: `mangadash:${slug}:${n}`,
        number: n,
        title: "",
        pages: 0, // a quantidade real só se sabe ao abrir o PDF
        group: "",
        date,
      }));
    } catch (e) {
      // sem o site: lista só os capítulos que já estão no Drive (os únicos que dá para ler agora)
      const obra = await obraDoDrive(slug);
      if (obra?.capitulos?.length) {
        return obra.capitulos.map((c) => ({ id: `mangadash:${slug}:${c.number}`, number: c.number, title: "", pages: 0, group: "", date: c.date || null }));
      }
      // sem Drive para esta obra: melhor a lista antiga do que nada
      const velho = mangaPages.peek(slug);
      if (velho) return parseChapters(velho, slug).map(({ n, date }) => ({ id: `mangadash:${slug}:${n}`, number: n, title: "", pages: 0, group: "", date }));
      throw e;
    }
  },

  // id do capítulo = "mangadash:<slug>:<n>". Devolve URLs de imagem geradas do PDF.
  async pages(ref) {
    const [slug, n] = ref.split(":");
    const ck = `mangadash:${slug}:${n}`;
    const urls = (pdfUrl, total) => Array.from({ length: total }, (_, i) => `/api/pdfpage?url=${encodeURIComponent(pdfUrl)}&p=${i + 1}`);

    // 1) capítulo já guardado no Drive: não precisa falar com o MangaDash nem com o PC de casa
    const guardado = await manifestoDoDrive(ck);
    if (guardado) return urls(guardado.pdfUrl, guardado.pages);

    // 2) senão: acha o PDF no site (pelo relay, se houver)
    const html = await relayFetchHtml(`/capitulo/${slug}/${n}`);
    const pdfUrl = html.match(/"pdfUrl":\s*"(https:\/\/leitor\.mangadash\.net\/storage\/[^"]+\.pdf)"/)?.[1];
    if (!pdfUrl) throw new Error("MangaDash: PDF do capítulo não encontrado");
    // com relay: ele conta as páginas lá em casa (e guarda em disco/Drive); sem ele, abre o PDF aqui
    const total = (await relayPdfInfo(pdfUrl, ck)) ?? (await pdfPageCount(pdfUrl));
    return urls(pdfUrl, total);
  },
};
