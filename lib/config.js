// Configurações compartilhadas pelo servidor e pelas fontes.

// O MangaDex pede um User-Agent descritivo. Troque pelo seu contato/projeto se quiser.
export const UA = process.env.MD_USER_AGENT || "MangaLe/1.0 (leitor pessoal; contato: suportelincego@gmail.com)";

// Classificações incluídas nas buscas/feeds. Remova "erotica" se quiser algo mais restrito.
export const RATINGS = ["safe", "suggestive", "erotica"];

// Tempo máximo esperando uma fonte externa antes de desistir dela.
export const FETCH_TIMEOUT_MS = 10_000;

// fetch com User-Agent e timeout, para nenhuma fonte lenta travar o app.
// `timeoutMs` permite um prazo maior (ex.: baixar um PDF de vários MB).
export function http(url, { timeoutMs = FETCH_TIMEOUT_MS, ...opts } = {}) {
  return fetch(url, {
    ...opts,
    headers: { "User-Agent": UA, ...(opts.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

// Normaliza título para comparar entre fontes: sem acento, caixa ou pontuação.
export function normTitle(s) {
  return String(s || "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
