// Relay MangáLê — roda numa máquina COM IP BRASILEIRO (VPS no Brasil ou PC em casa).
// O app no Render manda as requisições do MangaDash/Taiyō por aqui, então os sites enxergam um IP do Brasil.
// Também abre e converte os PDFs de capítulo aqui (e guarda as páginas em disco), para o app receber só
// páginas pequenas em JPEG em vez do PDF inteiro. Veja README.md.
//
//   RELAY_KEY      (obrigatória) senha compartilhada com o app (BR_RELAY_KEY no Render)
//   PORT           porta (padrão 8787)
//   CACHE_DIR / CACHE_MAX_GB / CACHE_AHEAD   cache em disco (veja cache.js e seguir.js)

import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";

// Lê relay/.env (RELAY_KEY, GDRIVE_*...) sem sobrescrever o que já veio do ambiente.
try {
  const arq = path.join(path.dirname(fileURLToPath(import.meta.url)), ".env");
  for (const linha of fs.readFileSync(arq, "utf8").split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
} catch { /* sem .env: usa só o ambiente */ }

const { resumo } = await import("./cache.js");
const pdf = await import("./pdfcache.js");
const { carregar, agendar, registrarLeitura, rodada, resumoSeguindo } = await import("./seguir.js");
const driveSync = await import("./drive-sync.js");
const obraSync = await import("./obra-sync.js");

const KEY = process.env.RELAY_KEY || "";
const PORT = Number(process.env.PORT) || 8787;
if (!KEY || KEY.length < 16) { console.error("Defina RELAY_KEY com pelo menos 16 caracteres."); process.exit(1); }

// o relay trabalha em segundo plano: prioridade baixa, para nunca atrapalhar o uso normal do PC
try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* não é crítico */ }

// Só estes sites: o relay não vira um proxy aberto para a internet.
const ALLOWED = /^(?:[a-z0-9-]+\.)*(?:mangadash\.net|taiyo\.moe|manhwato\.com|asurascans\.com)$/i;
const PDF_PERMITIDO = /^https:\/\/leitor\.mangadash\.net\/storage\/.+\.pdf$/i; // só PDFs do MangaDash
const CAPITULO = /^\/capitulo\/([a-z0-9-]+)\/(\d+(?:\.\d+)?)\/?$/i;
const MAX_BODY = 1_000_000;

const json = (res, status, obj) => { res.statusCode = status; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(obj)); };

async function rotaPdf(u, res) {
  if (!pdf.disponivel()) return json(res, 501, { error: "conversor de PDF indisponível neste relay (rode `npm install` na raiz do projeto)" });
  const url = u.searchParams.get("url") || "";
  if (!PDF_PERMITIDO.test(url)) return json(res, 403, { error: "pdf não permitido" });
  try {
    if (u.pathname === "/pdf/info") {
      const pages = await pdf.infoPdf(url);
      // com Drive: se o capítulo já está lá, devolve os ids (o servidor lê direto de lá); senão manda enviar
      const ck = (u.searchParams.get("ck") || "").match(/^[\w:.-]{1,120}$/)?.[0] || null;
      const guardado = driveSync.noDrive(url);
      if (!guardado) driveSync.enfileirar(url, ck);
      else driveSync.garantirNaObra(ck); // já está no Drive: garante que também conste na lista da obra
      return json(res, 200, { pages, files: guardado?.files || null });
    }
    const p = parseInt(u.searchParams.get("p"), 10);
    if (!(p >= 1 && p <= 2000)) return json(res, 400, { error: "página inválida" });
    const buf = await pdf.paginaPdf(url, p);
    res.statusCode = 200; res.setHeader("Content-Type", "image/jpeg"); res.end(buf);
  } catch (e) {
    console.error("[pdf]", e.message);
    json(res, /fora do PDF/.test(e.message) ? 400 : 502, { error: "falha no relay: " + e.message });
  }
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/health") return res.end("ok");
  if (req.headers["x-relay-key"] !== KEY) { res.statusCode = 401; return res.end("chave inválida"); }

  if (u.pathname === "/pdf/info" || u.pathname === "/pdf/page") return rotaPdf(u, res);

  // "Guardar tudo no Drive" (uma obra inteira), pedido pelo servidor a mando do dono
  if (u.pathname === "/drive/sync" || u.pathname === "/drive/progresso" || u.pathname === "/drive/parar") {
    const slug = (u.searchParams.get("slug") || "").toLowerCase();
    if (!/^[a-z0-9-]{1,80}$/.test(slug)) return json(res, 400, { error: "obra inválida" });
    try {
      if (u.pathname === "/drive/progresso") return json(res, 200, { ...obraSync.progresso(slug), drive: driveSync.resumoDrive() });
      if (u.pathname === "/drive/parar") return json(res, 200, { parou: obraSync.parar(slug) });
      return json(res, 202, obraSync.iniciar(slug));
    } catch (e) { return json(res, 409, { error: e.message }); }
  }

  if (u.pathname === "/cache/status") return json(res, 200, { ...(await resumo()), seguindo: resumoSeguindo(), pdf: pdf.disponivel(), drive: driveSync.resumoDrive() });
  if (u.pathname === "/cache/run") { // começa uma rodada agora (em segundo plano)
    rodada("manual").catch((e) => console.error("[cache]", e.message));
    return json(res, 202, { ok: true });
  }

  if (u.pathname === "/browser") { // busca o HTML por navegador real (passa pelo "não sou um robô" do Cloudflare)
    let alvo;
    try { alvo = new URL(u.searchParams.get("url")); } catch { res.statusCode = 400; return res.end("url inválida"); }
    if (alvo.protocol !== "https:" || !ALLOWED.test(alvo.hostname)) { res.statusCode = 403; return res.end("host não permitido"); }
    try {
      const { fetchChapterHtml } = await import("./browser.js");
      const html = await fetchChapterHtml(alvo.href);
      res.statusCode = 200; res.setHeader("Content-Type", "text/html; charset=utf-8"); return res.end(html);
    } catch (e) { console.error("[browser]", e.message); return json(res, 502, { error: "navegador indisponível: " + e.message }); }
  }

  if (u.pathname !== "/fetch") { res.statusCode = 404; return res.end(); }

  let target;
  try { target = new URL(u.searchParams.get("url")); } catch { res.statusCode = 400; return res.end("url inválida"); }
  if (target.protocol !== "https:" || !ALLOWED.test(target.hostname)) { res.statusCode = 403; return res.end("host não permitido"); }

  // lembra qual capítulo do MangaDash foi aberto (para o cache diário saber quais obras acompanhar)
  if (/^(?:www\.)?mangadash\.net$/i.test(target.hostname)) {
    const m = target.pathname.match(CAPITULO);
    if (m) registrarLeitura(m[1].toLowerCase(), m[2]);
  }

  let headers = {};
  try { headers = JSON.parse(req.headers["x-relay-headers"] || "{}"); } catch { /* sem cabeçalhos extras */ }
  delete headers.host; delete headers["content-length"];

  try {
    let body;
    if (req.method !== "GET" && req.method !== "HEAD") {
      const parts = []; let n = 0;
      for await (const c of req) { n += c.length; if (n > MAX_BODY) { res.statusCode = 413; return res.end(); } parts.push(c); }
      body = Buffer.concat(parts);
    }
    const r = await fetch(target, { method: req.method, headers, body, redirect: "follow", signal: AbortSignal.timeout(60_000) });
    res.statusCode = r.status;
    for (const h of ["content-type", "cache-control", "last-modified"]) if (r.headers.get(h)) res.setHeader(h, r.headers.get(h));
    if (!r.body) return res.end();
    Readable.fromWeb(r.body).on("error", () => res.destroy()).pipe(res);
  } catch (e) {
    res.statusCode = 502; res.end("falha no relay: " + e.message);
  }
}).listen(PORT, async () => {
  console.log(`Relay ouvindo na porta ${PORT}`);
  await carregar();
  await driveSync.carregarIndice();
  driveSync.reconciliarObras();
  agendar();
  await obraSync.retomar(); // continua as obras que estavam sendo guardadas quando o relay parou
  console.error(`[relay] cache em ${(await resumo()).pasta} | conversor de PDF: ${pdf.disponivel() ? "ok" : "indisponível"} | Drive: ${driveSync.ativo() ? "ligado" : "desligado"}`);
});
