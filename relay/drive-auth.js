// Autoriza o MangáLê a guardar capítulos no SEU Google Drive. Rode UMA vez:  node relay/drive-auth.js
//
// Antes, no Google Cloud (console.cloud.google.com), com a sua conta:
//   1) crie um projeto; ative a "Google Drive API";
//   2) Tela de consentimento OAuth: tipo "Externo", e depois clique em "Publicar app" (status "Em produção").
//      Se ficar em "Teste", o Google invalida a autorização a cada 7 dias;
//   3) Credenciais > Criar credenciais > ID do cliente OAuth > tipo "App para computador";
//   4) copie o ID e a chave secreta para relay/.env:
//        GDRIVE_CLIENT_ID=...apps.googleusercontent.com
//        GDRIVE_CLIENT_SECRET=...
//
// Este script abre o navegador para você entrar e permitir. O acesso pedido é só `drive.file`: o app enxerga
// APENAS os arquivos que ele mesmo criar, nunca o resto do seu Drive. No fim, grava GDRIVE_REFRESH_TOKEN em relay/.env.
// A sua senha do Google nunca passa por este programa.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exec } from "node:child_process";

const envPath = process.env.RELAY_ENV_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), ".env");
const lerEnv = () => Object.fromEntries(fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8").split(/\r?\n/).map((l) => l.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/)).filter(Boolean).map((m) => [m[1], m[2]]) : []);

// Troca (ou cria) variáveis no .env sem mexer nas outras linhas.
function gravarEnv(valores) {
  const atual = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  let linhas = atual.split(/\r?\n/).filter((l) => !Object.keys(valores).some((k) => new RegExp(`^\\s*${k}\\s*=`).test(l)));
  while (linhas.length && linhas.at(-1) === "") linhas.pop();
  fs.writeFileSync(envPath, [...linhas, ...Object.entries(valores).map(([k, v]) => `${k}=${v}`)].join("\n") + "\n");
}

// Se você passou o arquivo JSON baixado do Google (client_secret_....json) — ou arrastou em cima do
// autorizar-drive.bat — o ID e a chave secreta são copiados daqui para o .env, sem digitar nada.
const arquivoJson = process.argv.slice(2).find((a) => !a.startsWith("--"));
if (arquivoJson) {
  try {
    const j = JSON.parse(fs.readFileSync(arquivoJson.replace(/^"|"$/g, ""), "utf8"));
    const c = j.installed || j.web;
    if (!c?.client_id || !c?.client_secret) throw new Error("não achei client_id/client_secret no arquivo");
    gravarEnv({ GDRIVE_CLIENT_ID: c.client_id, GDRIVE_CLIENT_SECRET: c.client_secret });
    console.log("ID do cliente e chave secreta importados para relay/.env.");
  } catch (e) { console.error("Não consegui ler o arquivo do Google:", e.message); process.exit(1); }
  if (process.argv.includes("--so-importar")) process.exit(0);
}
const cfg = lerEnv();

if (!cfg.GDRIVE_CLIENT_ID || !cfg.GDRIVE_CLIENT_SECRET) {
  console.error("Faltam GDRIVE_CLIENT_ID e GDRIVE_CLIENT_SECRET em relay/.env. Veja os passos no começo deste arquivo.");
  process.exit(1);
}

const servidor = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://127.0.0.1");
  if (u.pathname !== "/callback") { res.statusCode = 404; return res.end(); }
  const codigo = u.searchParams.get("code");
  if (!codigo) { res.end("Autorização negada ou cancelada. Pode fechar esta aba."); console.error("Autorização cancelada:", u.searchParams.get("error")); return servidor.close(() => process.exit(1)); }
  try {
    const r = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: codigo, client_id: cfg.GDRIVE_CLIENT_ID, client_secret: cfg.GDRIVE_CLIENT_SECRET, redirect_uri: redirect, grant_type: "authorization_code" }),
    });
    const j = await r.json();
    if (!j.refresh_token) throw new Error(j.error_description || j.error || "o Google não devolveu o refresh token (revogue o acesso anterior em myaccount.google.com/permissions e repita)");
    gravarEnv({ GDRIVE_REFRESH_TOKEN: j.refresh_token });
    // as 3 variáveis prontas para copiar no Render (arquivo fora do Git, ao lado do .env)
    const v = lerEnv();
    fs.writeFileSync(path.join(path.dirname(envPath), "valores-drive-render.txt"),
      "Cole estas 3 variaveis no Render (servico mangale -> Environment) e reinicie o servico.\r\n" +
      "(NAO compartilhe este arquivo: sao senhas. Ele fica fora do Git.)\r\n\r\n" +
      `GDRIVE_CLIENT_ID\r\n${v.GDRIVE_CLIENT_ID}\r\n\r\nGDRIVE_CLIENT_SECRET\r\n${v.GDRIVE_CLIENT_SECRET}\r\n\r\nGDRIVE_REFRESH_TOKEN\r\n${v.GDRIVE_REFRESH_TOKEN}\r\n`);
    res.setHeader("Content-Type", "text/html; charset=utf-8"); res.end("<meta charset=utf-8>Pronto! O MangáLê foi autorizado. Pode fechar esta aba e voltar ao terminal.");
    console.log("\nAutorizado. GDRIVE_REFRESH_TOKEN gravado em relay/.env.");
    console.log("As 3 variáveis para o Render estão prontas em relay/valores-drive-render.txt (abra e copie para Environment).");
  } catch (e) {
    res.end("Falhou: " + e.message); console.error("Falhou:", e.message); process.exitCode = 1;
  }
  servidor.close();
});

let redirect;
servidor.listen(0, "127.0.0.1", () => {
  redirect = `http://127.0.0.1:${servidor.address().port}/callback`;
  const url = "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
    client_id: cfg.GDRIVE_CLIENT_ID, redirect_uri: redirect, response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.file", access_type: "offline", prompt: "consent",
  });
  console.log("Abrindo o navegador para você autorizar...\nSe não abrir sozinho, copie e cole este endereço no navegador:\n\n" + url + "\n");
  exec(process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`, () => {});
});
