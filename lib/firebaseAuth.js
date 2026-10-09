// Confere quem está fazendo o pedido: valida o token de login (Firebase / Google) enviado pelo app e
// decide se é o DONO. Usado para ações pesadas, como mandar uma obra inteira para o Drive.
//
// Sem biblioteca: o token é um JWT assinado pelo Google (RS256). Conferimos assinatura, projeto, validade
// e e-mail verificado, usando os certificados públicos do Google.
//
//   FIREBASE_PROJECT_ID   projeto do login (padrão: o do app, "mangale-56644")
//   OWNER_EMAILS          e-mails que podem usar as ações de dono, separados por vírgula;
//                         se vazio, vale só a conta Google dona do Drive configurado

import crypto from "node:crypto";
import { driveConfigured, emailDaConta } from "./drive.js";

const projeto = () => process.env.FIREBASE_PROJECT_ID || "mangale-56644";
const certsUrl = () => process.env.FIREBASE_CERTS_URL || "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
const b64 = (s) => Buffer.from(s, "base64url");

let certs = { v: null, ate: 0 };
async function certificados() {
  if (certs.v && Date.now() < certs.ate) return certs.v;
  const r = await fetch(certsUrl(), { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`certificados do Google: HTTP ${r.status}`);
  const maxAge = Number(r.headers.get("cache-control")?.match(/max-age=(\d+)/)?.[1]) || 3600;
  certs = { v: await r.json(), ate: Date.now() + Math.min(maxAge, 6 * 3600) * 1000 };
  return certs.v;
}

// Parte pura (fácil de testar): devolve { email, uid } se o token é válido, senão null.
export function verificarComCertificados(idToken, certificadosPorKid, { projetoId, agoraMs = Date.now() } = {}) {
  try {
    const [h, p, s] = String(idToken || "").split(".");
    if (!h || !p || !s) return null;
    const header = JSON.parse(b64(h).toString("utf8")), payload = JSON.parse(b64(p).toString("utf8"));
    if (header.alg !== "RS256" || !header.kid) return null;        // recusa "alg: none" e afins
    const chave = certificadosPorKid[header.kid];
    if (!chave) return null;
    if (!crypto.createVerify("RSA-SHA256").update(`${h}.${p}`).verify(chave, b64(s))) return null;
    const t = Math.floor(agoraMs / 1000);
    if (payload.aud !== projetoId || payload.iss !== `https://securetoken.google.com/${projetoId}`) return null;
    if (!payload.sub || !(payload.exp > t) || payload.iat > t + 60) return null;
    if (!payload.email || payload.email_verified !== true) return null;
    return { email: String(payload.email).toLowerCase(), uid: payload.sub };
  } catch { return null; }
}

export async function verificarToken(idToken) {
  try { return verificarComCertificados(idToken, await certificados(), { projetoId: projeto() }); }
  catch (e) { console.warn("[auth]", e.message); return null; }
}

let dono = { v: [], ate: 0 };
export async function emailsDonos() {
  const lista = (process.env.OWNER_EMAILS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (lista.length) return lista;
  if (Date.now() < dono.ate) return dono.v;
  let v = [];
  try { if (driveConfigured()) { const e = await emailDaConta(); if (e) v = [e.toLowerCase()]; } } catch (e) { console.warn("[auth] dono:", e.message); }
  dono = { v, ate: Date.now() + (v.length ? 3600_000 : 60_000) };
  return v;
}

// Para rotas: devolve o usuário (dono) ou responde 401/403 e devolve null.
export async function exigirDono(req, res) {
  const token = String(req.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const u = token ? await verificarToken(token) : null;
  if (!u) { res.status(401).json({ error: "Entre com o Google para usar isto." }); return null; }
  if (!(await emailsDonos()).includes(u.email)) {
    res.status(403).json({ error: "Só o dono do app pode fazer isto (a sua conta Google não é a do dono)." });
    return null;
  }
  return u;
}
