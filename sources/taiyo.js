// Fonte: Taiyō (taiyo.moe) — comunidade brasileira.
// ATENÇÃO: usa a API interna do próprio site (não é uma API oficial/documentada). Pode mudar
// ou bloquear sem aviso; por isso o app trata essa fonte como opcional (se falhar, é ignorada).
//
//  - busca:     Meilisearch deles, com a chave de busca pública que o site entrega ao navegador
//               (sobrescreva com TAIYO_SEARCH_KEY se ela for trocada)
//  - capítulos: tRPC `chapters.getByMediaId` (30 por página)
//  - páginas:   vêm embutidas no HTML da página do capítulo

import { http, normTitle } from "../lib/config.js";

const BASE = "https://taiyo.moe";
const CDN = "https://cdn.taiyo.moe";
const SEARCH_URL = "https://meilisearch.taiyo.moe/multi-search";
const SEARCH_KEY =
  process.env.TAIYO_SEARCH_KEY || "48aa86f73de09a7705a2938a1a35e5a12cff6519695fcad395161315182286e5";
const CONCURRENCY = 4;

async function trpc(proc, input) {
  const url = `${BASE}/api/trpc/${proc}?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: { json: input } }))}`;
  const r = await http(url);
  if (!r.ok) throw new Error(`Taiyō ${r.status}`);
  const d = (await r.json())?.[0]?.result?.data?.json;
  if (!d) throw new Error("Taiyō: resposta inesperada");
  return d;
}

const listPage = (mediaId, page) => trpc("chapters.getByMediaId", { mediaId, page, perPage: 30 });

// Capítulos no total, sem baixar tudo: 1ª e última página bastam.
async function count(mediaId) {
  const first = await listPage(mediaId, 1);
  const pages = first.totalPages || 1;
  if (pages <= 1) return first.chapters.length;
  const last = await listPage(mediaId, pages);
  return (pages - 1) * first.chapters.length + last.chapters.length;
}

export const taiyo = {
  id: "taiyo",
  name: "Taiyō",

  // Acha a mesma obra pelo título (qualquer um dos títulos conhecidos, comparados sem acento/pontuação).
  async find(titles) {
    const wanted = new Set(titles.map(normTitle).filter((t) => t.length >= 3));
    const queries = titles.slice(0, 4).map((q) => ({
      indexUid: "medias", q, filter: ["deletedAt IS NULL"], limit: 10,
    }));
    if (!queries.length) return null;

    const r = await http(SEARCH_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${SEARCH_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ queries }),
    });
    if (!r.ok) throw new Error(`Taiyō busca ${r.status}`);
    const { results = [] } = await r.json();

    for (const res of results) {
      for (const hit of res.hits || []) {
        if ((hit.titles || []).some((t) => wanted.has(normTitle(t.title)))) {
          return { ref: hit.id, count: await count(hit.id) };
        }
      }
    }
    return null;
  },

  async chapters(mediaId) {
    const first = await listPage(mediaId, 1);
    const rest = [];
    for (let p = 2; p <= (first.totalPages || 1); p++) rest.push(p);

    const all = [...first.chapters];
    for (let i = 0; i < rest.length; i += CONCURRENCY) { // poucas chamadas em paralelo, por educação
      const batch = await Promise.all(rest.slice(i, i + CONCURRENCY).map((p) => listPage(mediaId, p)));
      for (const b of batch) all.push(...b.chapters);
    }

    const seen = new Map();
    for (const c of all.sort((a, b) => Number(a.number) - Number(b.number))) {
      const num = c.number == null ? "—" : String(c.number);
      if (seen.has(num)) continue; // mantém a 1ª tradução encontrada
      seen.set(num, {
        id: `taiyo:${mediaId}:${c.id}`,
        number: num,
        title: c.title || "",
        pages: 0, // o Taiyō não informa na listagem
        group: (c.scans || []).map((s) => s.name).join(" + "),
        date: c.createdAt || null,
      });
    }
    return [...seen.values()];
  },

  // id do capítulo = "taiyo:<mediaId>:<chapterId>"
  async pages(ref) {
    const [mediaId, chapterId] = ref.split(":");
    const r = await http(`${BASE}/chapter/${chapterId}/1`);
    if (!r.ok) throw new Error(`Taiyō capítulo ${r.status}`);
    const html = await r.text();

    // O Next.js embute os dados no HTML (com aspas escapadas: \\"pages\\":[...]). Normaliza e tenta
    // mais de um formato, para sobreviver a pequenas mudanças do site.
    const txt = html.replace(/\\+"/g, '"');
    const U = "[0-9a-fA-F-]{36}";
    const seen = new Set();
    const files = [];
    const add = (id, ext) => { if (!seen.has(id)) { seen.add(id); files.push([null, id, ext]); } };

    const start = txt.search(/"pages"\s*:\s*\[/);
    const block = start >= 0 ? txt.slice(start, start + 200_000) : "";
    for (const m of block.matchAll(new RegExp(`\\{[^{}]*?"id"\\s*:\\s*"(${U})"[^{}]*?"extension"\\s*:\\s*"(\\w+)"[^{}]*?\\}`, "g"))) add(m[1], m[2]);
    if (!files.length) {
      for (const m of block.matchAll(new RegExp(`\\{[^{}]*?"extension"\\s*:\\s*"(\\w+)"[^{}]*?"id"\\s*:\\s*"(${U})"[^{}]*?\\}`, "g"))) add(m[2], m[1]);
    }
    if (!files.length) { // último recurso: URLs do CDN que aparecem direto no HTML
      for (const m of txt.matchAll(new RegExp(`/chapters/${chapterId}/(${U})\\.(\\w+)`, "g"))) add(m[1], m[2]);
    }
    if (!files.length) {
      const title = html.match(/<title>([^<]*)/i)?.[1]?.trim() || "";
      console.warn(`[taiyo] sem páginas: capítulo ${chapterId}, html ${html.length}b, título "${title}"`);
      throw new Error("Taiyō: páginas não encontradas");
    }
    return files.map(
      ([, id, ext]) => `/api/image?url=${encodeURIComponent(`${CDN}/medias/${mediaId}/chapters/${chapterId}/${id}.${ext}`)}`
    );
  },
};
