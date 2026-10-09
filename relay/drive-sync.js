// Envia ao Google Drive os capítulos já convertidos, em segundo plano e uma obra de cada vez.
// Pastas:  mangale/<categoria>/<obra>/<capítulo>/p001.jpg ...   +   mangale/_indice/<chave>.json
// O manifesto em _indice permite ao servidor ler o capítulo direto do Drive, com o PC desligado.
// Só funciona com as variáveis GDRIVE_* configuradas (veja drive-auth.js); sem elas, nada acontece.

import fs from "node:fs/promises";
import path from "node:path";
import { DADOS_DIR, lerPagina } from "./cache.js";
import { baixarCapitulo, infoPdf } from "./pdfcache.js";
import { categoriaDe, nomeBonito } from "./obras.js";
import * as drive from "../lib/drive.js";

const ARQUIVO = path.join(DADOS_DIR, "drive-index.json");
const PARALELO = 3;      // páginas enviadas ao mesmo tempo
const TENTATIVAS = 3;    // por capítulo

export const ativo = () => drive.driveConfigured();
export const hashPdf = drive.chavePdf;

// índice local: pdfUrl -> { pages, files[], done }
let indice = {};
export async function carregarIndice() { try { indice = JSON.parse(await fs.readFile(ARQUIVO, "utf8")); } catch { indice = {}; } }
let salvando = null;
const salvar = () => { clearTimeout(salvando); salvando = setTimeout(() => fs.mkdir(DADOS_DIR, { recursive: true }).then(() => fs.writeFile(ARQUIVO, JSON.stringify(indice))).catch((e) => console.error("[drive] índice:", e.message)), 400); };

export function noDrive(pdfUrl) {
  const e = indice[hashPdf(pdfUrl)];
  return e?.done ? { pages: e.pages, files: e.files } : null;
}

const fila = [];
const naFila = new Set();
let trabalhando = false;
const stats = { enviados: 0, falhas: 0 };
export const resumoDrive = () => ({ ativo: ativo(), fila: fila.length + (trabalhando ? 1 : 0), capitulosEnviados: stats.enviados, falhas: stats.falhas, noIndice: Object.values(indice).filter((e) => e.done).length });

// pdfUrl: https://leitor.mangadash.net/storage/mangas/<obra>/Capitulo_342.pdf
function nomesDoPdf(pdfUrl) {
  const partes = new URL(pdfUrl).pathname.split("/").filter(Boolean);
  return { obraDir: decodeURIComponent(partes.at(-2) || "obra"), capitulo: decodeURIComponent((partes.at(-1) || "capitulo").replace(/\.pdf$/i, "")) };
}

export function enfileirar(pdfUrl, chaveCapitulo) {
  if (!ativo() || noDrive(pdfUrl) || naFila.has(pdfUrl)) return;
  naFila.add(pdfUrl);
  fila.push({ pdfUrl, ck: chaveCapitulo || null, tentativas: 0 });
  trabalhar();
}

async function enviarCapitulo({ pdfUrl, ck }) {
  const { obraDir, capitulo } = nomesDoPdf(pdfUrl);
  await baixarCapitulo(pdfUrl);               // garante todas as páginas convertidas no disco do PC
  const pages = await infoPdf(pdfUrl);
  const k = hashPdf(pdfUrl);
  const e = (indice[k] ||= { pdfUrl, pages, files: [], done: false });
  e.pages = pages; if (ck) e.ck = ck;

  const pai = await drive.pasta([await categoriaDe(obraDir), nomeBonito(obraDir), capitulo]);
  const faltam = Array.from({ length: pages }, (_, i) => i + 1).filter((p) => !e.files[p - 1]);
  for (let i = 0; i < faltam.length; i += PARALELO) {
    await Promise.all(faltam.slice(i, i + PARALELO).map(async (p) => {
      const buf = await lerPagina(pdfUrl, p);
      if (!buf) throw new Error(`página ${p} não está no disco`);
      e.files[p - 1] = await drive.enviar(pai, `p${String(p).padStart(3, "0")}.jpg`, buf, "image/jpeg");
    }));
    salvar();
  }
  if (e.files.length !== pages || e.files.some((f) => !f)) throw new Error("envio incompleto");

  const manifesto = { pdfUrl, pages, files: e.files, ts: Date.now() };
  await drive.gravarManifesto(k, manifesto);          // por PDF (o servidor acha pelo endereço do PDF)
  if (ck) await drive.gravarManifesto(ck, manifesto); // por capítulo (o servidor acha sem falar com o MangaDash)
  e.done = true; salvar();
}

async function trabalhar() {
  if (trabalhando) return;
  trabalhando = true;
  try {
    while (fila.length) {
      const item = fila.shift();
      try {
        await enviarCapitulo(item);
        stats.enviados++;
        console.error(`[drive] enviado: ${nomesDoPdf(item.pdfUrl).obraDir}/${nomesDoPdf(item.pdfUrl).capitulo}`);
        naFila.delete(item.pdfUrl);
      } catch (e) {
        item.tentativas++;
        console.error(`[drive] falhou (${item.tentativas}/${TENTATIVAS}) ${item.pdfUrl.split("/").slice(-2).join("/")}: ${e.message}`);
        if (item.tentativas < TENTATIVAS) { fila.push(item); await new Promise((r) => setTimeout(r, 5000 * item.tentativas)); }
        else { stats.falhas++; naFila.delete(item.pdfUrl); }
      }
    }
  } finally { trabalhando = false; }
}
