// Memoriza as obras do MangaDash que você lê (o relay vê cada capítulo que o app abre) e, uma vez por dia,
// baixa e converte os próximos capítulos delas, para já estarem prontos no disco quando você chegar lá.
//
//   CACHE_AHEAD   quantos capítulos à frente do último que você abriu (padrão: 5, ou 50 com o Drive ligado)
//   CACHE_MAX_POR_RODADA   máximo de capítulos convertidos por rodada (padrão 40); o resto continua depois
//
// Só obras lidas nos últimos 60 dias entram. O que passar do teto de espaço é apagado (cache.js).

import fs from "node:fs/promises";
import path from "node:path";
import { DADOS_DIR, limpar } from "./cache.js";
import { baixarCapitulo, disponivel } from "./pdfcache.js";
import { ativo as driveAtivo, enfileirar as enfileirarDrive } from "./drive-sync.js";
import { mangadash } from "../sources/mangadash.js";
import { http } from "../lib/config.js";

const ARQUIVO = path.join(DADOS_DIR, "seguindo.json");
// Quantos capítulos à frente baixar: pouco sem Drive (o disco do PC é limitado), bastante com Drive.
const aheadAtual = () => Number(process.env.CACHE_AHEAD) || (driveAtivo() ? 50 : 5);
const MAX_POR_RODADA = Number(process.env.CACHE_MAX_POR_RODADA) || 40;
const DIAS_ATIVA = 60;
const INTERVALO_MS = 20 * 3600_000; // no máximo uma rodada a cada ~20 h

let estado = { series: {}, ultimaRodada: 0 };
let rodando = false;

export async function carregar() {
  try { estado = { series: {}, ultimaRodada: 0, ...JSON.parse(await fs.readFile(ARQUIVO, "utf8")) }; } catch { /* primeira vez */ }
}
let salvando = null;
function salvar() {
  clearTimeout(salvando);
  salvando = setTimeout(async () => {
    try { await fs.mkdir(DADOS_DIR, { recursive: true }); await fs.writeFile(ARQUIVO, JSON.stringify(estado, null, 1)); }
    catch (e) { console.error("[seguir] não salvou:", e.message); }
  }, 500);
}

// chamado quando o app abre um capítulo do MangaDash
export function registrarLeitura(slug, numero) {
  const n = Number(numero);
  if (isNaN(n)) return;
  const s = (estado.series[slug] ||= { maior: -1, ultimaLeitura: 0 });
  s.ultimaLeitura = Date.now();
  s.maior = Math.max(s.maior, n);
  salvar();
}

export const resumoSeguindo = () => ({
  obras: Object.keys(estado.series).length,
  ultimaRodada: estado.ultimaRodada || null,
  rodando,
});

export async function pdfDoCapitulo(slug, numero) {
  const r = await http(`https://mangadash.net/capitulo/${slug}/${numero}`);
  if (!r.ok) throw new Error(`capítulo ${numero}: HTTP ${r.status}`);
  const url = (await r.text()).match(/"pdfUrl":\s*"(https:\/\/leitor\.mangadash\.net\/storage\/[^"]+\.pdf)"/)?.[1];
  if (!url) throw new Error(`capítulo ${numero}: PDF não encontrado`);
  return url;
}

// Uma rodada: para cada obra lida recentemente, baixa os próximos capítulos que faltam.
export async function rodada(motivo = "agenda") {
  if (rodando) return { ignorado: "já há uma rodada em andamento" };
  if (!disponivel()) return { ignorado: "conversor de PDF indisponível" };
  rodando = true;
  const r = { obras: 0, capitulos: 0, paginas: 0, erros: 0, pendente: false };
  const t0 = Date.now();
  const adiante = aheadAtual();
  console.error(`[cache] rodada iniciada (${motivo}; até ${adiante} capítulos à frente de cada obra)`);
  try {
    obras: for (const [slug, s] of Object.entries(estado.series)) {
      if (Date.now() - s.ultimaLeitura > DIAS_ATIVA * 86400_000) continue;
      r.obras++;
      try {
        mangadash.forget(slug); // lista fresca do site
        const todos = await mangadash.chapters(slug);
        const alvo = todos.filter((c) => Number(c.number) > s.maior).slice(0, adiante);
        for (const c of alvo) {
          const pdfUrl = await pdfDoCapitulo(slug, c.number);
          const novas = await baixarCapitulo(pdfUrl);
          enfileirarDrive(pdfUrl, `mangadash:${slug}:${c.number}`); // com Drive ligado, também vai para a nuvem
          if (novas) {
            r.capitulos++; r.paginas += novas; console.error(`[cache] ${slug} cap ${c.number}: ${novas} páginas`);
            // lote grande: para depois de N capítulos e continua na próxima conferência (a cada 30 min)
            if (r.capitulos >= MAX_POR_RODADA) { r.pendente = true; break obras; }
          }
        }
      } catch (e) { r.erros++; console.error(`[cache] ${slug}: ${e.message}`); }
    }
    if (!r.pendente) estado.ultimaRodada = Date.now(); // pendente: não marca, então a próxima conferência continua
    salvar();
    const lim = await limpar();
    console.error(`[cache] rodada ${r.pendente ? "parcial" : "concluída"} em ${Math.round((Date.now() - t0) / 1000)} s: ${JSON.stringify(r)}${lim.apagados ? `; apagou ${lim.apagados} capítulos antigos` : ""}`);
    return r;
  } finally {
    rodando = false;
  }
}

// confere de tempos em tempos se já passou o intervalo desde a última rodada
export function agendar() {
  const checar = () => { if (Date.now() - (estado.ultimaRodada || 0) > INTERVALO_MS) rodada("agenda").catch((e) => console.error("[cache]", e.message)); };
  setTimeout(checar, 2 * 60_000);          // 2 min depois de ligar (dá tempo de o PC terminar de iniciar)
  setInterval(checar, 30 * 60_000).unref();
}
