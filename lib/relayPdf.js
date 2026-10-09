// Pede ao relay (no Brasil, em casa) para abrir e converter os PDFs de capítulo.
// Assim o PDF inteiro (~12 MB) não precisa atravessar o trecho Render <-> casa: só viajam a contagem
// de páginas e cada página já em JPEG (~0,5 MB), sob demanda. O relay guarda o resultado em disco.
//
// Tudo aqui é "melhor esforço": sem relay, ou se ele falhar, devolve null e quem chamou usa o caminho
// antigo (baixar e converter o PDF no próprio servidor).

import { getRelayUrl, relayConfigured, relayKey } from "./config.js";

const TENTATIVAS = 2;
const FORA_DO_AR = [502, 503, 504, 530]; // respostas do túnel quando o PC/relay está desligado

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

// Número de páginas do PDF, ou null se o relay não conseguiu.
export async function relayPdfInfo(pdfUrl) {
  const r = await pedir(`/pdf/info?url=${encodeURIComponent(pdfUrl)}`, 45_000);
  if (!r) return null;
  const n = (await r.json().catch(() => null))?.pages;
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Página `p` (1..N) já convertida em JPEG, ou null.
export async function relayPdfPage(pdfUrl, p) {
  const r = await pedir(`/pdf/page?url=${encodeURIComponent(pdfUrl)}&p=${p}`, 30_000);
  if (!r) return null;
  try { return Buffer.from(await r.arrayBuffer()); } catch { return null; }
}
