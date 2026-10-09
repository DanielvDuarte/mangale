// Drive SIMULADO, só para testes: imita o mínimo da API do Google Drive (login, pastas, envio, leitura).
// Uso:  FAKE_PORT=9000 node test/fake-drive.mjs
//       e rode o app com GDRIVE_API_URL=http://localhost:9000 GDRIVE_TOKEN_URL=http://localhost:9000/token
//   FAKE_RATE_LIMIT_FIRST=N   os N primeiros envios de arquivo respondem 403 "userRateLimitExceeded" (testa as novas tentativas)
//   GET /_stats  mostra contadores e a árvore de pastas

import http from "node:http";

const files = new Map(); // id -> { id, name, parent, mime, data }
let seq = 0, uploads = 0, downloads = 0, limitados = 0;
const LIMIT_FIRST = Number(process.env.FAKE_RATE_LIMIT_FIRST) || 0;
const novoId = () => `fake${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const corpo = (req) => new Promise((ok) => { const p = []; req.on("data", (c) => p.push(c)); req.on("end", () => ok(Buffer.concat(p))); });
const json = (res, status, obj) => { res.statusCode = status; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(obj)); };

function arvore() {
  const caminho = (f) => (f.parent && files.get(f.parent) ? caminho(files.get(f.parent)) + "/" : "") + f.name;
  return [...files.values()].filter((f) => f.mime !== "application/vnd.google-apps.folder").map(caminho).sort();
}

function multipart(buf, contentType) {
  const limite = contentType.match(/boundary=(.+)$/)?.[1];
  const partes = buf.toString("latin1").split(`--${limite}`).slice(1, -1);
  return partes.map((p) => {
    const i = p.indexOf("\r\n\r\n");
    const cab = p.slice(0, i), dados = p.slice(i + 4, p.length - 2);
    return { mime: cab.match(/Content-Type:\s*([^\r\n;]+)/i)?.[1]?.trim(), dados: Buffer.from(dados, "latin1") };
  });
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/_stats") return json(res, 200, { arquivos: files.size, uploads, downloads, limitados, arvore: arvore() });
  if (u.pathname === "/token") {
    const form = new URLSearchParams((await corpo(req)).toString());
    if (form.get("grant_type") !== "refresh_token" || !form.get("refresh_token")) return json(res, 400, { error: "invalid_request" });
    return json(res, 200, { access_token: "fake", expires_in: 3600 });
  }
  if (req.headers.authorization !== "Bearer fake") return json(res, 401, { error: { message: "token inválido" } });

  // conta dona do Drive: GET /drive/v3/about
  if (req.method === "GET" && u.pathname === "/drive/v3/about") return json(res, 200, { user: { emailAddress: process.env.FAKE_EMAIL || "dono@example.com" } });
  // listar: GET /drive/v3/files?q=...
  if (req.method === "GET" && u.pathname === "/drive/v3/files") {
    const q = u.searchParams.get("q") || "";
    const nome = q.match(/name='((?:\\.|[^'])*)'/)?.[1]?.replace(/\\(.)/g, "$1");
    const pai = q.match(/'([^']+)' in parents/)?.[1];
    const pasta = q.includes("mimeType='application/vnd.google-apps.folder'");
    const naoPasta = q.includes("mimeType!='application/vnd.google-apps.folder'");
    const achados = [...files.values()].filter((f) =>
      (nome === undefined || f.name === nome) && (!pai || (f.parent || "root") === pai) &&
      (!pasta || f.mime === "application/vnd.google-apps.folder") && (!naoPasta || f.mime !== "application/vnd.google-apps.folder"));
    return json(res, 200, { files: achados.map(({ id, name }) => ({ id, name })) });
  }
  // criar pasta: POST /drive/v3/files
  if (req.method === "POST" && u.pathname === "/drive/v3/files") {
    const m = JSON.parse((await corpo(req)).toString());
    const id = novoId(); files.set(id, { id, name: m.name, parent: m.parents?.[0], mime: m.mimeType, data: Buffer.alloc(0) });
    return json(res, 200, { id });
  }
  // enviar arquivo: POST /upload/drive/v3/files?uploadType=multipart
  if (req.method === "POST" && u.pathname === "/upload/drive/v3/files") {
    const bruto = await corpo(req);
    if (uploads + limitados < LIMIT_FIRST) { limitados++; return json(res, 403, { error: { errors: [{ reason: "userRateLimitExceeded" }], message: "User Rate Limit Exceeded" } }); }
    const [meta, arq] = multipart(bruto, req.headers["content-type"] || "");
    const m = JSON.parse(meta.dados.toString());
    const id = novoId(); uploads++;
    files.set(id, { id, name: m.name, parent: m.parents?.[0], mime: arq.mime, data: arq.dados });
    return json(res, 200, { id });
  }
  // atualizar conteúdo: PATCH /upload/drive/v3/files/:id
  const up = u.pathname.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/);
  if (req.method === "PATCH" && up) {
    const f = files.get(up[1]); if (!f) return json(res, 404, { error: { message: "não existe" } });
    f.data = await corpo(req); return json(res, 200, { id: f.id });
  }
  // ler: GET /drive/v3/files/:id?alt=media
  const dl = u.pathname.match(/^\/drive\/v3\/files\/([^/]+)$/);
  if (req.method === "GET" && dl) {
    const f = files.get(dl[1]); if (!f) return json(res, 404, { error: { message: "não existe" } });
    downloads++; res.setHeader("Content-Type", f.mime || "application/octet-stream"); return res.end(f.data);
  }
  json(res, 404, { error: { message: "rota desconhecida: " + req.method + " " + u.pathname } });
}).listen(Number(process.env.FAKE_PORT) || 9000, () => console.log(`Drive simulado em http://localhost:${process.env.FAKE_PORT || 9000}`));
