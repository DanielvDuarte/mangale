// Cache em disco do relay: páginas de capítulos já convertidas em JPEG.
// Fica no PC (por padrão em %LOCALAPPDATA%\MangaleRelay\cache, fora do OneDrive). Nada daqui vai para a nuvem.
//
//   CACHE_DIR     pasta do cache
//   CACHE_MAX_GB  teto de espaço (padrão 10); passando disso, apaga os capítulos mais antigos

import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const BASE = process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share");
export const DADOS_DIR = process.env.RELAY_DATA_DIR || path.join(BASE, "MangaleRelay");
export const CACHE_DIR = process.env.CACHE_DIR || path.join(DADOS_DIR, "cache");
const MAX_BYTES = (Number(process.env.CACHE_MAX_GB) || 10) * 1024 ** 3;

// Cada capítulo (PDF) vira uma pasta: info.json + p1.jpg, p2.jpg...
const chave = (pdfUrl) => crypto.createHash("sha1").update(pdfUrl).digest("hex").slice(0, 16);
const pasta = (pdfUrl) => path.join(CACHE_DIR, chave(pdfUrl));
const arquivoPagina = (pdfUrl, p) => path.join(pasta(pdfUrl), `p${p}.jpg`);

// grava por inteiro ou nada (evita arquivo pela metade se o PC desligar no meio)
async function escrever(arquivo, dados) {
  await fs.mkdir(path.dirname(arquivo), { recursive: true });
  const tmp = `${arquivo}.${process.pid}.tmp`;
  await fs.writeFile(tmp, dados);
  await fs.rename(tmp, arquivo);
}

const marcarUso = (pdfUrl) => { const agora = new Date(); fs.utimes(pasta(pdfUrl), agora, agora).catch(() => {}); };

export async function lerInfo(pdfUrl) {
  try { return JSON.parse(await fs.readFile(path.join(pasta(pdfUrl), "info.json"), "utf8")); } catch { return null; }
}
export const gravarInfo = (pdfUrl, info) =>
  escrever(path.join(pasta(pdfUrl), "info.json"), JSON.stringify({ ...info, pdfUrl, ts: Date.now() }));

export async function lerPagina(pdfUrl, p) {
  try { const buf = await fs.readFile(arquivoPagina(pdfUrl, p)); marcarUso(pdfUrl); return buf; } catch { return null; }
}
export const gravarPagina = (pdfUrl, p, buf) => escrever(arquivoPagina(pdfUrl, p), buf);

// o capítulo está completo se todas as páginas informadas existem
export async function capituloCompleto(pdfUrl) {
  const info = await lerInfo(pdfUrl);
  if (!info?.pages) return false;
  for (let p = 1; p <= info.pages; p++) {
    try { await fs.access(arquivoPagina(pdfUrl, p)); } catch { return false; }
  }
  return true;
}

async function tamanhoPasta(dir) {
  let total = 0;
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.isFile()) total += (await fs.stat(path.join(dir, e.name)).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

export async function resumo() {
  const pastas = (await fs.readdir(CACHE_DIR, { withFileTypes: true }).catch(() => [])).filter((e) => e.isDirectory());
  let bytes = 0;
  for (const d of pastas) bytes += await tamanhoPasta(path.join(CACHE_DIR, d.name));
  return { pasta: CACHE_DIR, capitulos: pastas.length, mb: Math.round(bytes / 1024 / 1024), tetoGb: MAX_BYTES / 1024 ** 3 };
}

// Se passou do teto, apaga os capítulos menos usados recentemente até voltar a caber.
export async function limpar() {
  const pastas = [];
  for (const e of (await fs.readdir(CACHE_DIR, { withFileTypes: true }).catch(() => [])).filter((x) => x.isDirectory())) {
    const dir = path.join(CACHE_DIR, e.name);
    const st = await fs.stat(dir).catch(() => null);
    if (st) pastas.push({ dir, uso: st.mtimeMs, bytes: await tamanhoPasta(dir) });
  }
  let total = pastas.reduce((s, x) => s + x.bytes, 0), apagados = 0;
  pastas.sort((a, b) => a.uso - b.uso); // mais antigos primeiro
  for (const x of pastas) {
    if (total <= MAX_BYTES) break;
    await fs.rm(x.dir, { recursive: true, force: true });
    total -= x.bytes; apagados++;
  }
  return { apagados, mb: Math.round(total / 1024 / 1024) };
}
