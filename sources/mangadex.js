// Fonte: MangaDex (API oficial, pública). É também o catálogo base do MangáLê:
// os ids de obra do app são ids do MangaDex.

import { http, RATINGS_FEED } from "../lib/config.js";

const MD = "https://api.mangadex.org";

// Monta querystring suportando arrays no padrão do MangaDex: campo[]=a&campo[]=b
export function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) v.forEach((item) => p.append(`${k}[]`, item));
    else p.append(k, v);
  }
  return p.toString();
}

export async function md(pathAndQuery) {
  const r = await http(`${MD}${pathAndQuery}`);
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw new Error(`MangaDex ${r.status}: ${body.slice(0, 200)}`);
  }
  return r.json();
}

export const mangadex = {
  id: "mangadex",
  name: "MangaDex",

  // Quantos capítulos distintos existem em pt-br (barato: 1 chamada, sem baixar a lista).
  async count(mangaId) {
    const j = await md(`/manga/${mangaId}/aggregate?${qs({ translatedLanguage: ["pt-br"] })}`);
    const vols = Array.isArray(j.volumes) ? j.volumes : Object.values(j.volumes || {});
    return vols.reduce((n, v) => n + Object.keys(v.chapters || {}).length, 0);
  },

  // Lista de capítulos em pt-br, deduplicada por número.
  async chapters(mangaId) {
    const seen = new Map();
    let offset = 0;
    const limit = 100;
    for (let guard = 0; guard < 25; guard++) {
      const feed = await md(
        `/manga/${mangaId}/feed?${qs({
          translatedLanguage: ["pt-br"],
          "order[chapter]": "asc",
          limit,
          offset,
          contentRating: RATINGS_FEED,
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
          date: at.publishAt || at.readableAt || null,
        });
      }
      offset += limit;
      if (offset >= (feed.total || 0)) break;
    }
    return [...seen.values()];
  },

  // URLs das páginas (já apontando para o proxy de imagem).
  async pages(chapterId) {
    const j = await md(`/at-home/server/${chapterId}`);
    const { baseUrl, chapter } = j;
    return (chapter.data || []).map(
      (f) => `/api/image?url=${encodeURIComponent(`${baseUrl}/data/${chapter.hash}/${f}`)}`
    );
  },
};
