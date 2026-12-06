// Configurações compartilhadas pelo servidor e pelas fontes.

// O MangaDex pede um User-Agent descritivo. Troque pelo seu contato/projeto se quiser.
export const UA = process.env.MD_USER_AGENT || "MangaLe/1.0 (leitor pessoal; contato: suportelincego@gmail.com)";

// Classificações incluídas nas buscas/feeds. Remova "erotica" se quiser algo mais restrito.
export const RATINGS = ["safe", "suggestive", "erotica"];
// Adulto (+18): só na busca "+18" do app, que pede confirmação. Nas listas de capítulos de uma obra já aberta
// entra também "pornographic", senão uma obra adulta apareceria sem capítulos.
export const RATINGS_ADULT = ["erotica", "pornographic"];
export const RATINGS_FEED = [...RATINGS, "pornographic"];

// Tempo máximo esperando uma fonte externa antes de desistir dela.
export const FETCH_TIMEOUT_MS = 10_000;

// Relay no Brasil (relay/relay.js): alguns sites só aceitam IP brasileiro. Se houver uma URL de relay,
// as requisições para esses sites saem por ele em vez de direto do servidor.
// A URL vem de BR_RELAY_URL (fixa) ou é atualizada em tempo real pelo próprio relay (POST /api/relay-url),
// que é o que permite usar o túnel rápido do Cloudflare, cuja URL muda a cada início.
let relayUrl = (process.env.BR_RELAY_URL || "").replace(/\/+$/, "");
const RELAY_KEY = process.env.BR_RELAY_KEY || "";
const RELAYED = /^(?:[a-z0-9-]+\.)*(?:mangadash\.net|taiyo\.moe|manhwato\.com|asurascans\.com)$/i;
const viaRelay = (url) => { try { return !!relayUrl && RELAYED.test(new URL(url).hostname); } catch { return false; } };

export const relayConfigured = () => !!relayUrl;
export const getRelayUrl = () => relayUrl;
export const relayKey = () => RELAY_KEY;
export const setRelayUrl = (u) => { relayUrl = String(u || "").replace(/\/+$/, ""); };

// fetch com User-Agent e timeout, para nenhuma fonte lenta travar o app.
// `timeoutMs` permite um prazo maior (ex.: baixar um PDF de vários MB).
export async function http(url, { timeoutMs = FETCH_TIMEOUT_MS, browser = false, ...opts } = {}) {
  const headers = { "User-Agent": UA, ...(opts.headers || {}) };
  const signal = AbortSignal.timeout(timeoutMs);
  let relayed = viaRelay(url);
  let r;

  if (relayed) {
    try {
      r = await fetch(`${relayUrl}/${browser ? "browser" : "fetch"}?url=${encodeURIComponent(url)}`, {
        method: opts.method || "GET",
        body: opts.body,
        headers: { "X-Relay-Key": RELAY_KEY, "X-Relay-Headers": JSON.stringify(headers) },
        signal,
      });
      // 502/503/504/530 vindos do túnel = relay ou PC fora do ar (o Cloudflare responde assim quando
      // o túnel caiu), não é uma resposta do site. Cai para o acesso direto.
      if ([502, 503, 504, 530].includes(r.status)) throw new Error(`túnel do relay fora do ar (HTTP ${r.status})`);
    } catch (e) {
      // relay lento (estourou o prazo): o relay está de pé, só demorou. Repassa o erro para quem chamou
      // poder tentar de novo, em vez de cair no acesso direto (que o MangaDash bloqueia).
      if (e.name === "TimeoutError" || e.name === "AbortError") throw e;
      // relay indisponível: tenta direto, assim fontes que funcionam sem ele (ex.: Taiyō) não caem junto
      console.warn(`[http] relay indisponível (${e.message}); tentando direto em ${new URL(url).host}`);
      relayed = false;
      r = null;
    }
  }
  if (!r) r = await fetch(url, { ...opts, headers, signal: AbortSignal.timeout(timeoutMs) });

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
