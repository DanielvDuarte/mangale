// Páginas dos PDFs de capítulo, vindas do Google Drive (se o capítulo já foi guardado lá) ou do relay.
//
//  1. Drive: o relay guarda cada capítulo convertido no Drive e um manifesto (nº de páginas + ids dos
//     arquivos). Lendo de lá, o servidor não depende do PC de casa estar ligado, nem do trecho instável.
//  2. Relay (no Brasil, em casa): abre e converte o PDF lá e devolve só a página pedida (~0,5 MB),
//     e ainda manda guardar o capítulo no Drive para as próximas vezes.
//  3. Se nada disso responder, devolve null e quem chamou converte no próprio servidor (caminho antigo).
//
// Tudo aqui é "melhor esforço": qualquer falha vira null, nunca um erro para o leitor.

import { getRelayUrl, relayConfigured, relayKey } from "./config.js";
import { driveConfigured, baixar, lerManifesto, chavePdf } from "./drive.js";

const TENTATIVAS = 2;
const FORA_DO_AR = [502, 503, 504, 530]; // respostas do túnel quando o PC/relay está desligado

// pdfUrl -> ids dos arquivos de cada página no Drive (guardados por um tempo, para não repetir a consulta)
const idsPorPdf = new Map();
function guardarIds(pdfUrl, files) {
  if (!Array.isArray(files) || !files.length) return;
  idsPorPdf.delete(pdfUrl); idsPorPdf.set(pdfUrl, { files, ate: Date.now() + 3600_000 });
  while (idsPorPdf.size > 500) idsPorPdf.delete(idsPorPdf.keys().next().value);
}
const idsDe = (pdfUrl) => { const x = idsPorPdf.get(pdfUrl); return x && x.ate > Date.now() ? x.files : null; };

// Manifesto de um capítulo no Drive (chave "mangadash:<obra>:<n>"). Devolve { pdfUrl, pages } ou null.
export async function manifestoDoDrive(chaveCapitulo) {
  if (!driveConfigured()) return null;
  try {
    const m = await lerManifesto(chaveCapitulo);
    if (m?.pdfUrl && m.pages > 0 && m.files?.length === m.pages) { guardarIds(m.pdfUrl, m.files); return { pdfUrl: m.pdfUrl, pages: m.pages }; }
  } catch (e) { console.warn("[drive] manifesto:", e.message); }
  return null;
}

// Pedido simples ao relay que devolve { status, json } (ou null se ele não respondeu): usado pelos botões do Drive.
export async function relayJson(caminho, prazoMs = 15_000) {
  if (!relayConfigured()) return null;
  try {
    const r = await fetch(`${getRelayUrl()}${caminho}`, { headers: { "X-Relay-Key": relayKey() }, signal: AbortSignal.timeout(prazoMs) });
    if (FORA_DO_AR.includes(r.status)) return null;
    return { status: r.status, json: await r.json().catch(() => ({})) };
  } catch { return null; }
}

async function pedir(caminho, prazoMs) {
  if (!relayConfigured()) return null;
  for (let t = 1; t <= TENTATIVAS; t++) {
    try {
      const r = await fetch(`${getRelayUrl()}${caminho}`, {
        headers: { "X-Relay-Key": relayKey() },
        signal: AbortSignal.timeout(prazoMs),
      });
      if (r.ok) return r;
      if (!FORA_DO_AR.includes(r.status)) return null; // 401/403/404/501...: repetir não adianta
      console.warn(`[relayPdf] relay fora do ar (HTTP ${r.status})`);
      return null;
    } catch (e) {
      console.warn(`[relayPdf] ${t}/${TENTATIVAS} falhou: ${e.message}`);
    }
  }
  return null;
}

// Número de páginas do PDF, ou null se o relay não conseguiu. `chaveCapitulo` ajuda o relay a nomear o
// manifesto no Drive; se o capítulo já estiver no Drive, os ids vêm junto e as páginas saem de lá.
export async function relayPdfInfo(pdfUrl, chaveCapitulo) {
  const q = `url=${encodeURIComponent(pdfUrl)}${chaveCapitulo ? `&ck=${encodeURIComponent(chaveCapitulo)}` : ""}`;
  const r = await pedir(`/pdf/info?${q}`, 45_000);
  if (!r) return null;
  const j = await r.json().catch(() => null);
  const n = j?.pages;
  if (!(Number.isInteger(n) && n > 0)) return null;
  if (j.files?.length === n) guardarIds(pdfUrl, j.files);
  return n;
}

// Página `p` (1..N) já em JPEG: do Drive, senão do relay; null se nenhum respondeu.
export async function relayPdfPage(pdfUrl, p) {
  if (driveConfigured()) {
    try {
      let files = idsDe(pdfUrl);
      if (!files) { // o servidor reiniciou desde que abriu o capítulo: acha o manifesto pelo endereço do PDF
        const m = await lerManifesto(chavePdf(pdfUrl));
        if (m?.files?.length) { guardarIds(pdfUrl, m.files); files = m.files; }
      }
      if (files?.[p - 1]) return await baixar(files[p - 1]);
    } catch (e) { console.warn(`[drive] página ${p}: ${e.message}; tentando o relay`); }
  }
  const r = await pedir(`/pdf/page?url=${encodeURIComponent(pdfUrl)}&p=${p}`, 30_000);
  if (!r) return null;
  try { return Buffer.from(await r.arrayBuffer()); } catch { return null; }
}
