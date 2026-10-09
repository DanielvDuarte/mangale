// Converte páginas de PDF em imagens JPEG, no servidor, sob demanda.
// Usado por fontes que entregam capítulos em PDF (ex.: MangaDash). Assim o leitor continua
// recebendo só imagens leves, igual às outras fontes — o celular nunca baixa o PDF inteiro.
//
// pdfjs-dist + @napi-rs/canvas (sem programas externos). Se não carregarem no servidor,
// `pdfAvailable()` devolve false e as fontes que dependem de PDF são simplesmente ignoradas.

import { createRequire } from "module";
import { http } from "./config.js";

const require = createRequire(import.meta.url);

const DOWNLOAD_PRAZO_MS = 25_000;   // prazo de cada tentativa de download do PDF
const DOWNLOAD_TENTATIVAS = 2;
const MAX_WIDTH = 900;          // largura máxima do JPEG gerado
const MAX_PIXELS = 36_000_000;  // teto de pixels por página (protege a memória)
const MAX_DOCS = 2;             // PDFs abertos ao mesmo tempo
const MAX_PARALLEL_RENDERS = 2;

let libs; // { pdfjs, createCanvas, CanvasFactory } | false
function load() {
  if (libs === undefined) {
    try {
      const { createCanvas, DOMMatrix, Path2D, ImageData } = require("@napi-rs/canvas");
      globalThis.DOMMatrix ??= DOMMatrix; globalThis.Path2D ??= Path2D; globalThis.ImageData ??= ImageData;
      const pdfjs = require("pdfjs-dist/legacy/build/pdf.js");
      class CanvasFactory {
        create(w, h) { const canvas = createCanvas(w, h); return { canvas, context: canvas.getContext("2d") }; }
        reset(c, w, h) { c.canvas.width = w; c.canvas.height = h; }
        destroy(c) { c.canvas.width = 0; c.canvas.height = 0; c.canvas = null; c.context = null; }
      }
      libs = { pdfjs, createCanvas, CanvasFactory };
    } catch (e) {
      console.warn("[pdf] renderização de PDF indisponível:", e.message);
      libs = false;
    }
  }
  return libs;
}
export const pdfAvailable = () => !!load();

// PDFs abertos (os mais recentes), com a abertura compartilhada entre requisições simultâneas.
const docs = new Map(); // url -> Promise<PDFDocumentProxy>

// Baixa o PDF. Um download normal leva ~5 s; às vezes a conexão (principalmente pelo relay) trava,
// e esperar o prazo todo não adianta. Por isso 2 tentativas com prazo menor: a nova costuma dar certo.
async function baixar(url) {
  let ultimo;
  for (let tentativa = 1; tentativa <= DOWNLOAD_TENTATIVAS; tentativa++) {
    try {
      const r = await http(url, { timeoutMs: DOWNLOAD_PRAZO_MS });
      if (!r.ok) throw Object.assign(new Error(`PDF ${r.status}`), { definitivo: r.status >= 400 && r.status < 500 });
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      ultimo = e;
      console.warn(`[pdf] download ${tentativa}/${DOWNLOAD_TENTATIVAS} falhou: ${e.message}`);
      if (e.definitivo) break; // 403/404 não melhora tentando de novo
    }
  }
  throw ultimo;
}

function openDoc(url) {
  if (docs.has(url)) { const p = docs.get(url); docs.delete(url); docs.set(url, p); return p; }
  const p = (async () => {
    const data = await baixar(url);
    const { pdfjs, CanvasFactory } = load();
    return pdfjs.getDocument({
      data, canvasFactory: new CanvasFactory(), isEvalSupported: false, useSystemFonts: false, verbosity: 0,
    }).promise;
  })();
  docs.set(url, p);
  p.catch(() => docs.delete(url)); // não guarda falhas
  while (docs.size > MAX_DOCS) {
    const [oldUrl, oldP] = docs.entries().next().value;
    docs.delete(oldUrl);
    oldP.then((d) => d.destroy()).catch(() => {});
  }
  return p;
}

export async function pdfPageCount(url) {
  return (await openDoc(url)).numPages;
}

// Fila simples: no máximo N renderizações ao mesmo tempo (renderizar usa CPU e memória).
let running = 0; const waiting = [];
async function slot() {
  if (running >= MAX_PARALLEL_RENDERS) await new Promise((ok) => waiting.push(ok));
  running++;
}
function release() { running--; waiting.shift()?.(); }

// Renderiza a página `n` (1-based) como JPEG.
export async function renderPdfPage(url, n) {
  const { CanvasFactory } = load();
  const doc = await openDoc(url);
  if (n < 1 || n > doc.numPages) throw new Error("página fora do PDF");

  await slot();
  try {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    let scale = Math.min(1, MAX_WIDTH / base.width);
    if (base.width * base.height * scale * scale > MAX_PIXELS) scale = Math.sqrt(MAX_PIXELS / (base.width * base.height));
    const viewport = page.getViewport({ scale });

    const factory = new CanvasFactory();
    const cc = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: cc.context, viewport, canvasFactory: factory }).promise;
    const buf = cc.canvas.toBuffer("image/jpeg", 82);
    factory.destroy(cc);
    page.cleanup();
    return buf;
  } finally {
    release();
  }
}
