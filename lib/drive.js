// Google Drive via API REST (login OAuth com "refresh token"). Sem dependências.
// Usado pelo relay (envia as páginas convertidas) e pelo servidor (lê de volta).
//
// O acesso pedido é o mínimo (`drive.file`): o app só enxerga os arquivos que ELE mesmo criou, nunca o
// resto do seu Drive. Estrutura:  mangale/<categoria>/<obra>/<capítulo>/p001.jpg ...
// e mangale/_indice/<chave>.json (manifestos: quantas páginas e os ids dos arquivos de cada capítulo).
//
//   GDRIVE_CLIENT_ID / GDRIVE_CLIENT_SECRET / GDRIVE_REFRESH_TOKEN   (veja relay/drive-auth.js)
//   GDRIVE_ROOT      nome da pasta raiz (padrão "mangale")
//   GDRIVE_API_URL / GDRIVE_TOKEN_URL   só para testes com um Drive simulado

import crypto from "node:crypto";

const e = () => process.env;
// chave do manifesto de um capítulo, a partir do endereço do PDF (igual no relay e no servidor)
export const chavePdf = (pdfUrl) => crypto.createHash("sha1").update(pdfUrl).digest("hex").slice(0, 16);
const apiUrl = () => e().GDRIVE_API_URL || "https://www.googleapis.com";
const tokenUrl = () => e().GDRIVE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const raizNome = () => e().GDRIVE_ROOT || "mangale";

export const driveConfigured = () => !!(e().GDRIVE_CLIENT_ID && e().GDRIVE_CLIENT_SECRET && e().GDRIVE_REFRESH_TOKEN);

let token = { v: "", exp: 0 };
async function accessToken() {
  if (token.v && Date.now() < token.exp - 60_000) return token.v;
  const r = await fetch(tokenUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: e().GDRIVE_CLIENT_ID, client_secret: e().GDRIVE_CLIENT_SECRET,
      refresh_token: e().GDRIVE_REFRESH_TOKEN, grant_type: "refresh_token",
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Drive: login falhou (${r.status}) ${(await r.text().catch(() => "")).slice(0, 160)}`);
  const j = await r.json();
  token = { v: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return token.v;
}

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Uma chamada à API, com nova tentativa em falhas passageiras (limite de uso, erro 5xx, token vencido).
async function chamar(url, { method = "GET", headers = {}, body, tentativas = 4, prazoMs = 60_000 } = {}) {
  let ultimo;
  for (let t = 1; t <= tentativas; t++) {
    try {
      const r = await fetch(url, {
        method, body, signal: AbortSignal.timeout(prazoMs),
        headers: { ...headers, Authorization: `Bearer ${await accessToken()}` },
      });
      if (r.ok) return r;
      const txt = await r.text().catch(() => "");
      ultimo = Object.assign(new Error(`Drive ${r.status}: ${txt.slice(0, 200)}`), { status: r.status });
      if (r.status === 401) token = { v: "", exp: 0 }; // token vencido: renova e tenta de novo
      const passageiro = r.status === 401 || [429, 500, 502, 503, 504].includes(r.status) ||
        (r.status === 403 && /rateLimit|userRateLimit|quota/i.test(txt));
      if (!passageiro) throw Object.assign(ultimo, { definitivo: true });
    } catch (err) {
      if (err.definitivo) throw err;
      ultimo = err;
    }
    if (t < tentativas) await dormir(800 * 2 ** (t - 1));
  }
  throw ultimo;
}

const limpaNome = (s) => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").trim().slice(0, 120) || "sem-nome";
const escQ = (s) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
const MIME_PASTA = "application/vnd.google-apps.folder";

async function listar(q) {
  const r = await chamar(`${apiUrl()}/drive/v3/files?${new URLSearchParams({ q, fields: "files(id,name)", pageSize: "10", spaces: "drive" })}`);
  return (await r.json()).files || [];
}

// Pastas são criadas uma de cada vez: dois envios ao mesmo tempo não podem criar a mesma pasta duas vezes.
let fila = Promise.resolve();
const emSerie = (fn) => { const p = fila.then(fn, fn); fila = p.catch(() => {}); return p; };
const pastasConhecidas = new Map(); // "/mangale/Manhwa/Overgeared" -> id

// Devolve o id da pasta (relativa à raiz). Com `criar: false`, devolve null se ela não existir.
export function pasta(partes, { criar = true } = {}) {
  return emSerie(async () => {
    let pai = "root", caminho = "";
    for (const nome of [raizNome(), ...partes].map(limpaNome)) {
      caminho += "/" + nome;
      let id = pastasConhecidas.get(caminho);
      if (!id) {
        id = (await listar(`name='${escQ(nome)}' and '${pai}' in parents and mimeType='${MIME_PASTA}' and trashed=false`))[0]?.id;
        if (!id && !criar) return null;
        if (!id) {
          const r = await chamar(`${apiUrl()}/drive/v3/files?fields=id`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: nome, mimeType: MIME_PASTA, parents: [pai] }),
          });
          id = (await r.json()).id;
        }
        pastasConhecidas.set(caminho, id);
      }
      pai = id;
    }
    return pai;
  });
}

export async function acharArquivo(paiId, nome) {
  return (await listar(`name='${escQ(limpaNome(nome))}' and '${paiId}' in parents and mimeType!='${MIME_PASTA}' and trashed=false`))[0]?.id ?? null;
}

// Envia um arquivo novo para a pasta `paiId`. Devolve o id.
export async function enviar(paiId, nome, dados, mime) {
  const limite = "mangale" + Math.random().toString(16).slice(2);
  const meta = JSON.stringify({ name: limpaNome(nome), parents: [paiId] });
  const corpo = Buffer.concat([
    Buffer.from(`--${limite}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${limite}\r\nContent-Type: ${mime}\r\n\r\n`),
    Buffer.isBuffer(dados) ? dados : Buffer.from(dados),
    Buffer.from(`\r\n--${limite}--`),
  ]);
  const r = await chamar(`${apiUrl()}/upload/drive/v3/files?uploadType=multipart&fields=id`, {
    method: "POST", headers: { "Content-Type": `multipart/related; boundary=${limite}` }, body: corpo, prazoMs: 120_000,
  });
  return (await r.json()).id;
}

export async function atualizar(id, dados, mime) {
  await chamar(`${apiUrl()}/upload/drive/v3/files/${id}?uploadType=media`, {
    method: "PATCH", headers: { "Content-Type": mime }, body: Buffer.isBuffer(dados) ? dados : Buffer.from(dados), prazoMs: 120_000,
  });
}

export async function baixar(id) {
  const r = await chamar(`${apiUrl()}/drive/v3/files/${id}?alt=media`, { prazoMs: 45_000 });
  return Buffer.from(await r.arrayBuffer());
}

// E-mail da conta Google dona do Drive (usado para saber quem é o "dono" do app).
export async function emailDaConta() {
  const r = await chamar(`${apiUrl()}/drive/v3/about?fields=user(emailAddress)`, { tentativas: 2, prazoMs: 15_000 });
  return (await r.json()).user?.emailAddress || null;
}

/* ---- manifestos: o servidor lê o capítulo sem precisar do PC/relay ligado ---- */
const nomeManifesto = (chave) => `${String(chave).replace(/[^\w.-]+/g, "__")}.json`;

export async function lerManifesto(chave) {
  const pai = await pasta(["_indice"], { criar: false });
  if (!pai) return null;
  const id = await acharArquivo(pai, nomeManifesto(chave));
  return id ? JSON.parse((await baixar(id)).toString("utf8")) : null;
}

export async function gravarManifesto(chave, obj) {
  const pai = await pasta(["_indice"]);
  const dados = JSON.stringify(obj);
  const id = await acharArquivo(pai, nomeManifesto(chave));
  if (id) await atualizar(id, dados, "application/json");
  else await enviar(pai, nomeManifesto(chave), dados, "application/json");
}
