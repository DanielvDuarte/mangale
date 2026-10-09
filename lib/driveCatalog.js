// Catálogo no Drive: o que o servidor precisa para LISTAR obras e capítulos do MangaDash quando o site
// (ou o relay/PC de casa) está inacessível. Dois tipos de arquivo em mangale/_indice:
//
//   catalogo.json         { "<título normalizado>": "<slug da obra no MangaDash>" }
//                         escrito pelo servidor quando acha uma obra pelo título (uma vez por obra)
//   obra__<slug>.json     { slug, capitulos: [{ number, date }] }  — só os capítulos JÁ guardados no Drive
//                         escrito pelo relay a cada capítulo enviado
//
// Tudo é "melhor esforço": sem Drive configurado, ou em qualquer falha, devolve vazio/null.

import { ttlCache } from "./cache.js";
import { driveConfigured, lerManifesto, gravarManifesto } from "./drive.js";

const memoria = ttlCache({ ttlMs: 5 * 60_000, max: 200 });

async function ler(chave) {
  if (!driveConfigured()) return null;
  try { return await memoria.get(chave, async () => (await lerManifesto(chave)) || null); }
  catch (e) { console.warn(`[drive] ${chave}: ${e.message}`); return null; }
}

// Aprende que o título (já normalizado) corresponde a esta obra do MangaDash.
export async function aprenderTitulo(tituloNorm, slug) {
  if (!driveConfigured() || !tituloNorm || !slug) return;
  try {
    const atual = (await ler("catalogo")) || {};
    if (atual[tituloNorm] === slug) return;
    await gravarManifesto("catalogo", { ...atual, [tituloNorm]: slug });
    memoria.del("catalogo");
  } catch (e) { console.warn("[drive] catálogo:", e.message); }
}

// Dado um conjunto de títulos normalizados, devolve o slug de uma obra conhecida (ou null).
export async function slugPorTitulos(titulosNorm) {
  const catalogo = await ler("catalogo");
  if (!catalogo) return null;
  for (const t of titulosNorm) if (catalogo[t]) return catalogo[t];
  return null;
}

// { slug, capitulos: [{ number, date }] } com os capítulos guardados no Drive, ou null.
// `fresco: true` ignora a cópia em memória (para mostrar progresso em tempo real).
export function obraDoDrive(slug, { fresco = false } = {}) {
  if (fresco) memoria.del(`obra__${slug}`);
  return ler(`obra__${slug}`);
}
