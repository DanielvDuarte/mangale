// Abre e converte PDFs de capítulo aqui no relay (IP do Brasil, sem limite de CPU/memória do plano grátis).
// Cada página convertida vai para o cache em disco; o que já estiver lá é devolvido na hora.
// As bibliotecas de PDF vêm do projeto (lib/pdf.js, precisa de `npm install` na raiz); se não carregarem,
// `disponivel()` é falso e o relay segue funcionando só como repassador.

import { lerInfo, gravarInfo, lerPagina, gravarPagina, capituloCompleto } from "./cache.js";

let lib = null;
try { lib = await import("../lib/pdf.js"); if (!lib.pdfAvailable()) lib = null; } catch (e) { console.error("[pdf] indisponível:", e.message); }
export const disponivel = () => !!lib;

// junta pedidos iguais que chegam ao mesmo tempo (ex.: o celular pede várias páginas de uma vez)
const emVoo = new Map();
function unico(chave, fn) {
  if (emVoo.has(chave)) return emVoo.get(chave);
  const p = fn().finally(() => emVoo.delete(chave));
  emVoo.set(chave, p);
  return p;
}

export async function infoPdf(pdfUrl) {
  const guardada = await lerInfo(pdfUrl);
  if (guardada?.pages) return guardada.pages;
  return unico(`info:${pdfUrl}`, async () => {
    const pages = await lib.pdfPageCount(pdfUrl);
    await gravarInfo(pdfUrl, { pages });
    return pages;
  });
}

export async function paginaPdf(pdfUrl, p) {
  const guardada = await lerPagina(pdfUrl, p);
  if (guardada) return guardada;
  return unico(`pg:${pdfUrl}#${p}`, async () => {
    const buf = await lib.renderPdfPage(pdfUrl, p);
    await gravarPagina(pdfUrl, p, buf);
    return buf;
  });
}

// Baixa e converte o capítulo inteiro, uma página por vez e com pausa (não pesa no PC). Devolve nº de páginas.
export async function baixarCapitulo(pdfUrl, pausaMs = 150) {
  if (await capituloCompleto(pdfUrl)) return 0;
  const total = await infoPdf(pdfUrl);
  let novas = 0;
  for (let p = 1; p <= total; p++) {
    if (await lerPagina(pdfUrl, p)) continue;
    await paginaPdf(pdfUrl, p);
    novas++;
    await new Promise((r) => setTimeout(r, pausaMs));
  }
  return novas;
}
