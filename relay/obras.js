// Descobre a categoria de uma obra (Mangá / Manhwa / Manhua) para organizar as pastas no Drive.
// Usa o idioma original informado pelo MangaDex (a busca é pelo nome da obra) e guarda a resposta
// em obras.json, então cada obra é consultada uma vez só. Sem resposta clara, cai em "Outros".

import fs from "node:fs/promises";
import path from "node:path";
import { DADOS_DIR } from "./cache.js";
import { http, normTitle } from "../lib/config.js";

const ARQUIVO = path.join(DADOS_DIR, "obras.json");
const TIPO = { ja: "Mangá", ko: "Manhwa", zh: "Manhua", "zh-hk": "Manhua" };
let guardado = null;

async function carregar() {
  if (guardado) return guardado;
  try { guardado = JSON.parse(await fs.readFile(ARQUIVO, "utf8")); } catch { guardado = {}; }
  return guardado;
}

// "mushoku-tensei" -> "Mushoku Tensei"
export const nomeBonito = (dir) =>
  String(dir).replace(/[-_]+/g, " ").trim().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) || "Obra";

export async function categoriaDe(obraDir) {
  const todos = await carregar();
  if (todos[obraDir]) return todos[obraDir];

  let categoria = "Outros";
  try {
    const nome = nomeBonito(obraDir);
    const r = await http(`https://api.mangadex.org/manga?${new URLSearchParams({ title: nome, limit: "5" })}`);
    if (r.ok) {
      const alvo = normTitle(nome);
      for (const m of (await r.json()).data || []) {
        const titulos = [...Object.values(m.attributes?.title || {}), ...(m.attributes?.altTitles || []).flatMap((t) => Object.values(t))];
        if (titulos.some((t) => normTitle(t) === alvo)) { categoria = TIPO[m.attributes?.originalLanguage] || "Outros"; break; }
      }
    }
  } catch (e) { console.error("[obras] sem categoria:", e.message); return categoria; } // não guarda: tenta de novo depois

  todos[obraDir] = categoria;
  fs.mkdir(DADOS_DIR, { recursive: true }).then(() => fs.writeFile(ARQUIVO, JSON.stringify(todos, null, 1))).catch(() => {});
  return categoria;
}
