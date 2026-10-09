// "Guardar tudo no Drive": manda TODOS os capítulos de uma obra do MangaDash para o Drive, em segundo plano.
// Devagar de propósito (uma obra grande leva horas): converte um capítulo, deixa o envio ao Drive acompanhar
// (no máximo 2 na fila) e faz uma pausa entre os pedidos ao site. Pula o que já está no Drive, então rodar de
// novo só traz o que é novo. Dá para acompanhar o progresso e para parar a qualquer momento.

import fs from "node:fs/promises";
import path from "node:path";
import { mangadash } from "../sources/mangadash.js";
import { DADOS_DIR } from "./cache.js";
import { baixarCapitulo, disponivel } from "./pdfcache.js";
import { pdfDoCapitulo } from "./seguir.js";
import { ativo, enfileirar, tamanhoFila, capitulosGuardados } from "./drive-sync.js";
import { manterAcordado, liberar } from "./acordado.js";

const jobs = new Map(); // slug -> estado do trabalho

// Obras com envio em andamento ficam gravadas em disco. Se o relay reiniciar (ou o PC desligar) no meio,
// ao ligar de novo ele retoma sozinho, sem precisar abrir a página nem tocar em "Guardar".
const ARQUIVO = path.join(DADOS_DIR, "obras-guardando.json");
const pendentes = new Set();
async function gravarPendentes() {
  try { await fs.mkdir(DADOS_DIR, { recursive: true }); await fs.writeFile(ARQUIVO, JSON.stringify([...pendentes])); }
  catch (e) { console.error("[obra] não gravou pendências:", e.message); }
}

export async function retomar() {
  let slugs = [];
  try { slugs = JSON.parse(await fs.readFile(ARQUIVO, "utf8")); } catch { return; }
  for (const slug of slugs) {
    if (!SLUG.test(slug)) continue;
    try { iniciar(slug); console.error(`[obra] ${slug}: retomando o envio que estava em andamento`); }
    catch (e) { console.error(`[obra] ${slug}: não retomou (${e.message})`); pendentes.delete(slug); }
  }
  await gravarPendentes();
}
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const SLUG = /^[a-z0-9-]{1,80}$/;
const PAUSA_ENTRE_CAPITULOS_MS = 1500;
const MAX_FILA_ENVIO = 2;

export function progresso(slug) {
  const j = jobs.get(slug);
  return {
    rodando: !!j?.rodando, parando: !!(j?.rodando && j.parar), total: j?.total || 0, falhas: j?.falhas || 0,
    atual: j?.atual || null, erro: j?.erro || null, terminou: !!(j && !j.rodando),
    guardados: capitulosGuardados(slug).size,
  };
}

export function parar(slug) { const j = jobs.get(slug); if (j?.rodando) j.parar = true; return !!j?.rodando; }

export function iniciar(slug) {
  if (!SLUG.test(slug)) throw new Error("obra inválida");
  if (!ativo()) throw new Error("Drive não configurado");
  if (!disponivel()) throw new Error("conversor de PDF indisponível");
  if (jobs.get(slug)?.rodando) return { jaRodando: true };
  const job = { rodando: true, parar: false, total: 0, falhas: 0, atual: null, erro: null };
  jobs.set(slug, job);
  pendentes.add(slug); gravarPendentes();
  manterAcordado(`obra:${slug}`);
  executar(slug, job)
    .catch((e) => { job.erro = e.message; console.error(`[obra] ${slug}: ${e.message}`); })
    .finally(() => {
      pendentes.delete(slug); gravarPendentes(); // terminou, parou ou falhou: não retoma sozinho no próximo início
      liberar(`obra:${slug}`);
      job.rodando = false; job.atual = null; console.error(`[obra] ${slug}: ${job.parar ? "parado" : "concluído"} (${capitulosGuardados(slug).size} no Drive, ${job.falhas} falhas)`); });
  return { jaRodando: false };
}

async function executar(slug, job) {
  mangadash.forget(slug);
  const lista = await mangadash.chapters(slug); // direto do site, pelo IP de casa
  job.total = lista.length;
  console.error(`[obra] ${slug}: ${lista.length} capítulos no site; ${capitulosGuardados(slug).size} já no Drive`);

  for (const c of lista) {
    if (job.parar) return;
    if (capitulosGuardados(slug).has(c.number)) continue;
    job.atual = c.number;
    try {
      const pdfUrl = await pdfDoCapitulo(slug, c.number);
      await baixarCapitulo(pdfUrl);                              // converte no disco do PC
      enfileirar(pdfUrl, `mangadash:${slug}:${c.number}`);       // e manda para o Drive
      while (tamanhoFila() > MAX_FILA_ENVIO && !job.parar) await dormir(2000); // deixa o envio acompanhar
    } catch (e) {
      job.falhas++;
      console.error(`[obra] ${slug} cap ${c.number}: ${e.message}`);
    }
    await dormir(PAUSA_ENTRE_CAPITULOS_MS);
  }
  while (tamanhoFila() > 0 && !job.parar) await dormir(2000); // espera os últimos envios
}
