// Fontes de capítulos.
// Para cada obra (id do MangaDex), consulta TODAS as fontes e COMBINA as listas: cada capítulo
// vem da fonte que o tem (em empate, a de maior prioridade, abaixo). Assim ficamos com os
// capítulos antigos de uma fonte e os mais novos de outra — o que importa é estar em dia, e
// a fonte com "mais capítulos" nem sempre é a mais atualizada.
// Uma fonte que falha ou não acha a obra é simplesmente ignorada.

import { ttlCache } from "../lib/cache.js";
import { mangadex } from "./mangadex.js";
import { taiyo } from "./taiyo.js";
import { mangadash } from "./mangadash.js";
import { REFERENCES } from "./references.js";

// Ordem = prioridade no empate de um mesmo capítulo (imagens leves antes do PDF convertido).
export const SOURCES = { mangadex, taiyo, mangadash };
const EXTRAS = [taiyo, mangadash]; // fontes que precisam achar a obra pelo título

const pickCache = ttlCache({ ttlMs: 10 * 60_000 });
const listCache = ttlCache({ ttlMs: 15 * 60_000 });
const refCache = ttlCache({ ttlMs: 15 * 60_000 });

async function candidatesFor(mangaId, titles) {
  const jobs = [
    mangadex.count(mangaId).then((count) => ({ source: mangadex, ref: mangaId, count })),
    ...EXTRAS.map((s) => s.find(titles).then((f) => f && { source: s, ref: f.ref, count: f.count, offline: !!f.offline })),
  ];
  const results = await Promise.allSettled(jobs);
  results.forEach((r, i) => {
    if (r.status === "rejected") console.warn(`[fontes] falhou (${i === 0 ? "mangadex" : EXTRAS[i - 1].id}):`, r.reason?.message);
  });
  return results.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
}

const loadList = (c) => listCache.get(`ch:${c.source.id}:${c.ref}`, () => c.source.chapters(c.ref));

// "10.0" e "10" são o mesmo capítulo; o que não é número ("—") fica como está.
const numKey = (n) => { const x = Number(n); return n !== "—" && !isNaN(x) ? String(x) : String(n); };

// Maior número de capítulo de uma lista e a data dele (para "até onde esta fonte vai").
function latestOf(chapters) {
  let best = null;
  for (const c of chapters) {
    const n = Number(c.number);
    if (!isNaN(n) && c.number !== "—" && (!best || n > best.n)) best = { n, number: c.number, date: c.date || null };
  }
  return best;
}

// Junta as listas. A fonte com MAIS capítulos vira a principal (em empate, a de maior prioridade) e as outras
// só entram onde ela não tem o número. Assim a leitura fica quase toda numa fonte só, em vez de alternar
// entre fontes a cada capítulo (o que dava a impressão de capítulos pulados quando a numeração difere).
function combine(loaded) {
  const byNum = new Map();
  const used = new Map(loaded.map((c) => [c.source.id, 0]));
  const order = Object.keys(SOURCES);
  const ranked = [...loaded].sort((a, b) => b.chapters.length - a.chapters.length || order.indexOf(a.source.id) - order.indexOf(b.source.id));
  for (const c of ranked) {
    for (const ch of c.chapters) {
      const k = numKey(ch.number);
      if (byNum.has(k)) continue;
      byNum.set(k, { ...ch, source: c.source.id });
      used.set(c.source.id, used.get(c.source.id) + 1);
    }
  }
  const chapters = [...byNum.values()].sort((a, b) => {
    const x = Number(a.number), y = Number(b.number);
    const nx = a.number === "—" || isNaN(x), ny = b.number === "—" || isNaN(y);
    return nx !== ny ? (nx ? 1 : -1) : nx ? 0 : x - y;
  });
  return { chapters, used };
}

// Capítulos inteiros que faltam no meio da lista (ex.: tem 11 e 14, faltam 12 e 13), em todas as fontes.
// Só olha números inteiros; decimais ("10.5") são extras e não contam como buraco.
function findGaps(chapters) {
  const ints = new Set();
  for (const c of chapters) { const n = Number(c.number); if (c.number !== "—" && Number.isInteger(n) && n >= 0) ints.add(n); }
  if (ints.size < 2) return { count: 0, sample: [] };
  const lo = Math.min(...ints), hi = Math.max(...ints);
  if (hi - lo > 5000) return { count: 0, sample: [] };
  const missing = [];
  for (let n = lo; n <= hi; n++) if (!ints.has(n)) missing.push(n);
  return { count: missing.length, sample: missing.slice(0, 12) };
}

// Devolve { chapters, source, sources, latest, gaps }.
//  - sem `force`: capítulos combinados de todas as fontes;
//  - `force` (id de uma fonte): só os capítulos dela.
export async function pickChapters({ mangaId, titles, force }) {
  const candidates = await pickCache.get(`pick:${mangaId}`, () => candidatesFor(mangaId, titles));
  if (!candidates.length) throw new Error("Nenhuma fonte respondeu");

  const order = Object.keys(SOURCES);
  const byPriority = (a, b) => order.indexOf(a.source.id) - order.indexOf(b.source.id);

  // Carrega a lista completa de cada fonte que achou a obra (em paralelo; fica em cache).
  const loaded = (
    await Promise.allSettled(candidates.filter((c) => c.count > 0).map(async (c) => {
      const chapters = await loadList(c);
      return { ...c, chapters, count: chapters.length, latest: latestOf(chapters) };
    }))
  ).filter((r) => r.status === "fulfilled" && r.value.chapters.length).map((r) => r.value).sort(byPriority);

  if (!loaded.length) {
    // nenhuma fonte tem capítulos: devolve vazio, mas ainda mostra quais fontes responderam
    const sources = candidates.sort(byPriority).map((c) => ({ id: c.source.id, name: c.source.name, count: 0, latest: null, latestDate: null, used: 0, ref: c.ref, offline: !!c.offline }));
    return { chapters: [], source: { id: "merged", name: "Todas as fontes" }, sources, latest: null, gaps: { count: 0, sample: [] } };
  }

  const { chapters: mergedChapters, used } = combine(loaded);
  const forced = force && loaded.find((c) => c.source.id === force);
  const chapters = forced ? forced.chapters.map((ch) => ({ ...ch, source: forced.source.id })) : mergedChapters;

  // estatísticas por fonte: quantos capítulos tem, até qual vai e quantos entram na lista combinada
  const sources = loaded.map((c) => ({
    id: c.source.id,
    name: c.source.name,
    count: c.count,
    latest: c.latest?.number ?? null,
    latestDate: c.latest?.date ?? null,
    used: used.get(c.source.id) || 0,
    ref: c.ref,                 // id da obra nessa fonte (o "slug", no MangaDash)
    offline: !!c.offline,       // true = fonte inacessível agora; a contagem veio só do que está no Drive
  })).sort((a, b) => Number(b.latest ?? -1) - Number(a.latest ?? -1) || order.indexOf(a.id) - order.indexOf(b.id));

  const top = latestOf(chapters);
  const topSource = top && chapters.find((c) => c.number === top.number)?.source;
  return {
    chapters,
    source: forced ? { id: forced.source.id, name: forced.source.name } : { id: "merged", name: "Todas as fontes" },
    sources,
    latest: top ? { number: top.number, date: top.date, source: SOURCES[topSource]?.name || null } : null,
    gaps: findGaps(chapters),
  };
}

// "Atualizar": faz as próximas chamadas desta obra buscarem tudo de novo nas fontes.
export async function refreshManga(mangaId) {
  // as listas estão em cache por (fonte, ref): descobre quais usar a partir do último resultado
  const known = pickCache.peek(`pick:${mangaId}`) || [];
  for (const c of known) {
    listCache.del(`ch:${c.source.id}:${c.ref}`);
    c.source.forget?.(c.ref);
  }
  pickCache.del(`pick:${mangaId}`);
  refCache.del(`ref:${mangaId}`);
}

// Sites que só usamos para COMPARAR atualização (não para ler). Falhas são ignoradas.
export async function findReferences(mangaId, titles) {
  return refCache.get(`ref:${mangaId}`, async () => {
    const res = await Promise.allSettled(REFERENCES.map((r) => r.find(titles)));
    res.forEach((r, i) => { if (r.status === "rejected") console.warn(`[referência] falhou (${REFERENCES[i].id}):`, r.reason?.message); });
    return res.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
  });
}

// id de capítulo: "<fonte>:<ref>" para fontes extras; sem prefixo = MangaDex.
export function sourceForChapter(chapterId) {
  const i = chapterId.indexOf(":");
  const prefix = i > 0 ? chapterId.slice(0, i) : null;
  if (prefix && SOURCES[prefix] && prefix !== "mangadex") return { source: SOURCES[prefix], ref: chapterId.slice(i + 1) };
  return { source: mangadex, ref: chapterId };
}
