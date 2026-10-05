// Escolha da fonte de capítulos.
// Para cada obra (id do MangaDex), pergunta a todas as fontes quantos capítulos têm e
// apresenta a lista da que tiver MAIS. Empate: vence a de maior prioridade (ordem abaixo).
// Uma fonte que falha ou não acha a obra é simplesmente ignorada.

import { ttlCache } from "../lib/cache.js";
import { mangadex } from "./mangadex.js";
import { taiyo } from "./taiyo.js";
import { mangadash } from "./mangadash.js";

// Ordem = prioridade no empate (a mais estável/leve primeiro).
export const SOURCES = { mangadex, taiyo, mangadash };
const EXTRAS = [taiyo, mangadash]; // fontes que precisam achar a obra pelo título

const pickCache = ttlCache({ ttlMs: 10 * 60_000 });
const listCache = ttlCache({ ttlMs: 15 * 60_000 });

async function candidatesFor(mangaId, titles) {
  const jobs = [
    mangadex.count(mangaId).then((count) => ({ source: mangadex, ref: mangaId, count })),
    ...EXTRAS.map((s) => s.find(titles).then((f) => f && { source: s, ref: f.ref, count: f.count })),
  ];
  const results = await Promise.allSettled(jobs);
  results.forEach((r, i) => {
    if (r.status === "rejected") console.warn(`[fontes] falhou (${i === 0 ? "mangadex" : EXTRAS[i - 1].id}):`, r.reason?.message);
  });
  return results.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
}

const loadList = (c) => listCache.get(`ch:${c.source.id}:${c.ref}`, () => c.source.chapters(c.ref));

// Devolve { chapters, source, sources } — `force` (id de fonte) escolhe manualmente.
export async function pickChapters({ mangaId, titles, force }) {
  const candidates = await pickCache.get(`pick:${mangaId}`, () => candidatesFor(mangaId, titles));
  if (!candidates.length) throw new Error("Nenhuma fonte respondeu");

  const order = Object.keys(SOURCES);
  const byCount = (a, b) => b.count - a.count || order.indexOf(a.source.id) - order.indexOf(b.source.id);

  // A contagem rápida é aproximada (pode incluir duplicatas). Quando a disputa é próxima,
  // compara pelas listas reais (já deduplicadas) das fontes que podem vencer.
  const top = Math.max(...candidates.map((c) => c.count));
  const finalists = candidates.filter((c) => c.count > 0 && c.count >= top * 0.6);
  const loaded = (
    await Promise.allSettled(finalists.map(async (c) => {
      const chapters = await loadList(c);
      return { ...c, chapters, count: chapters.length };
    }))
  ).filter((r) => r.status === "fulfilled").map((r) => r.value);

  const exact = new Map(loaded.map((c) => [c.source.id, c]));
  const merged = candidates.map((c) => exact.get(c.source.id) || c);
  const ranked = (loaded.length ? loaded : merged).sort(byCount);

  let chosen = (force && merged.find((c) => c.source.id === force)) || ranked[0] || [...merged].sort(byCount)[0];
  if (!chosen.chapters) chosen = { ...chosen, chapters: await loadList(chosen) };

  return {
    chapters: chosen.chapters,
    source: { id: chosen.source.id, name: chosen.source.name },
    sources: [...merged].sort(byCount).map((c) => ({ id: c.source.id, name: c.source.name, count: c.count })),
  };
}

// id de capítulo: "<fonte>:<ref>" para fontes extras; sem prefixo = MangaDex.
export function sourceForChapter(chapterId) {
  const i = chapterId.indexOf(":");
  const prefix = i > 0 ? chapterId.slice(0, i) : null;
  if (prefix && SOURCES[prefix] && prefix !== "mangadex") return { source: SOURCES[prefix], ref: chapterId.slice(i + 1) };
  return { source: mangadex, ref: chapterId };
}
