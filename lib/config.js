// Configurações compartilhadas pelo servidor e pelas fontes.

// O MangaDex pede um User-Agent descritivo. Troque pelo seu contato/projeto se quiser.
export const UA = process.env.MD_USER_AGENT || "MangaLe/1.0 (leitor pessoal; contato: suportelincego@gmail.com)";

// Classificações incluídas nas buscas/feeds. Remova "erotica" se quiser algo mais restrito.
export const RATINGS = ["safe", "suggestive", "erotica"];

// Tempo máximo esperando uma fonte externa antes de desistir dela.
export const FETCH_TIMEOUT_MS = 10_000;

// Relay no Brasil (relay/relay.js): alguns sites só aceitam IP brasileiro. Se BR_RELAY_URL estiver
// definida, as requisições para esses sites saem por ele em vez de direto do servidor.
const RELAY_URL = (process.env.BR_RELAY_URL || "").replace(/\/+$/, "");
const RELAY_KEY = process.env.BR_RELAY_KEY || "";
const RELAYED = /^(?:[a-z0-9-]+\.)*(?:mangadash\.net|taiyo\.moe)$/i;
const viaRelay = (url) => { try { return !!RELAY_URL && RELAYED.test(new URL(url).hostname); } catch { return false; } };

// fetch com User-Agent e timeout, para nenhuma fonte lenta travar o app.
// `timeoutMs` permite um prazo maior (ex.: baixar um PDF de vários MB).
export async function http(url, { timeoutMs = FETCH_TIMEOUT_MS, ...opts } = {}) {
  const headers = { "User-Agent": UA, ...(opts.headers || {}) };
  const signal = AbortSignal.timeout(timeoutMs);
  const relayed = viaRelay(url);
  const r = relayed
    ? await fetch(`${RELAY_URL}/fetch?url=${encodeURIComponent(url)}`, {
        method: opts.method || "GET",
        body: opts.body,
        headers: { "X-Relay-Key": RELAY_KEY, "X-Relay-Headers": JSON.stringify(headers) },
        signal,
      })
    : await fetch(url, { ...opts, headers, signal });
  // diagnóstico: bloqueio por IP/região costuma aparecer como 403/451/429 nessas fontes
  if (!r.ok && /mangadash|taiyo/i.test(url)) {
    console.warn(`[http] ${r.status} em ${new URL(url).host}${relayed ? " (via relay BR)" : " (direto)"}`);
  }
  return r;
}

// Normaliza título para comparar entre fontes: sem acento, caixa ou pontuação.
export function normTitle(s) {
  return String(s || "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}
