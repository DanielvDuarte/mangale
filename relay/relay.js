// Relay MangáLê — roda numa máquina COM IP BRASILEIRO (VPS no Brasil ou PC em casa).
// O app no Render manda as requisições do MangaDash/Taiyō por aqui, então os sites enxergam um IP do Brasil.
// Só repassa; não guarda nada. Sem dependências: `node relay.js`.
//
//   RELAY_KEY   (obrigatória) senha compartilhada com o app (BR_RELAY_KEY no Render)
//   PORT        porta (padrão 8787)

import http from "node:http";
import { Readable } from "node:stream";

const KEY = process.env.RELAY_KEY || "";
const PORT = Number(process.env.PORT) || 8787;
if (!KEY || KEY.length < 16) { console.error("Defina RELAY_KEY com pelo menos 16 caracteres."); process.exit(1); }

// Só estes sites: o relay não vira um proxy aberto para a internet.
const ALLOWED = /^(?:[a-z0-9-]+\.)*(?:mangadash\.net|taiyo\.moe)$/i;
const MAX_BODY = 1_000_000;

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/health") return res.end("ok");
  if (u.pathname !== "/fetch") { res.statusCode = 404; return res.end(); }
  if (req.headers["x-relay-key"] !== KEY) { res.statusCode = 401; return res.end("chave inválida"); }

  let target;
  try { target = new URL(u.searchParams.get("url")); } catch { res.statusCode = 400; return res.end("url inválida"); }
  if (target.protocol !== "https:" || !ALLOWED.test(target.hostname)) { res.statusCode = 403; return res.end("host não permitido"); }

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
}).listen(PORT, () => console.log(`Relay ouvindo na porta ${PORT}`));
