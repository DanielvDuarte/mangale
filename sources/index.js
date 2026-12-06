// Fontes de capítulos.
// Para cada obra (id do MangaDex), consulta TODAS as fontes e COMBINA as listas: cada capítulo
// vem da fonte que o tem (em empate, a de maior prioridade, abaixo). Assim ficamos com os
// capítulos antigos de uma fonte e os mais novos de outra — o que importa é estar em dia, e
// a fonte com "mais capítulos" nem sempre é a mais atualizada.
// Exceção: capítulo do MangaDash que não está no Drive dá lugar ao do MangaDex (veja preferMangadex).
// Uma fonte que falha ou não acha a obra é simplesmente ignorada.

import { ttlCache } from "../lib/cache.js";
import { obraDoDrive } from "../lib/driveCatalog.js";
import { mangadex } from "./mangadex.js";
import { taiyo } from "./taiyo.js";
import { mangadash } from "./mangadash.js";
import { manhwato } from "./manhwato.js";
import { asura } from "./asura.js";
import { REFERENCES } from "./references.js";

// Ordem = prioridade no empate de um mesmo capítulo (imagens leves antes do PDF convertido).
export const SOURCES = { mangadex, taiyo, mangadash, manhwato, asura };
const EXTRAS = [taiyo, mangadash, manhwato, asura]; // fontes que precisam achar a obra pelo título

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
  const found = results.filter((r) => r.status === "fulfilled" && r.value).map((r) => r.value);
  found.failed = results.flatMap((r, i) => (r.status === "rejected" ? [i === 0 ? mangadex.id : EXTRAS[i - 1].id] : []));
  return found;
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
  // fontes "merge:false" (ex.: sites em inglês) não entram na lista combinada; ficam só para escolha manual.
  const mergeable = loaded.filter((c) => c.source.merge !== false);
  const ranked = [...mergeable].sort((a, b) => b.chapters.length - a.chapters.length || order.indexOf(a.source.id) - order.indexOf(b.source.id));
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

// O MangaDash passou a pedir verificação "não sou um robô" nas páginas de capítulo, então o que não está no
// Drive pode não abrir. Nesses casos vale o MangaDex, se o capítulo lá parecer completo: há entradas com
// só 1 página (avisos, chamadas), que não substituem o capítulo.
const MIN_PAGINAS_COMPLETO = 5;

// Troca, na lista combinada, os capítulos do MangaDash fora do Drive pelos do MangaDex. Altera `combined`.
export function preferMangadex({ chapters, used }, mangadexList, noDrive) {
  const alternativas = new Map(
    mangadexList.filter((c) => c.number !== "—" && c.pages >= MIN_PAGINAS_COMPLETO).map((c) => [numKey(c.number), c]),
  );
  const guardados = new Set([...noDrive].map(numKey));
  chapters.forEach((ch, i) => {
    const k = numKey(ch.number);
    const alt = ch.source === mangadash.id && !guardados.has(k) && alternativas.get(k);
    if (!alt) return;
    chapters[i] = { ...alt, source: mangadex.id };
    used.set(mangadash.id, used.get(mangadash.id) - 1);
    used.set(mangadex.id, used.get(mangadex.id) + 1);
  });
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

// Fontes que não dá para escolher nesta obra, com o motivo (o app mostra todas, para a ausência não parecer sumiço).
export function unavailableSources(candidates, loadedIds) {
  return Object.values(SOURCES).filter((s) => !loadedIds.includes(s.id)).map((s) => {
    const c = candidates.find((x) => x.source.id === s.id);
    const falhou = candidates.failed?.includes(s.id) || c?.count > 0; // achou a obra, mas a lista não veio
    return { id: s.id, name: s.name, reason: falhou ? "não respondeu" : "sem capítulos desta obra" };
  });
}

// Devolve { chapters, source, sources, unavailable, latest, gaps }.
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
    return { chapters: [], source: { id: "merged", name: "Todas as fontes" }, sources, unavailable: unavailableSources(candidates, sources.map((s) => s.id)), latest: null, gaps: { count: 0, sample: [] } };
  }

  const combined = combine(loaded);
  const md = loaded.find((c) => c.source.id === mangadex.id);
  const dash = loaded.find((c) => c.source.id === mangadash.id);
  if (md && dash) {
    const guardados = (await obraDoDrive(dash.ref))?.capitulos?.map((c) => c.number) || [];
    preferMangadex(combined, md.chapters, guardados);
  }
  const { chapters: mergedChapters, used } = combined;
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
    unavailable: unavailableSources(candidates, sources.map((s) => s.id)),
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
