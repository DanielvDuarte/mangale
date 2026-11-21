// Tradução automática (inglês -> português) dos resumos das obras que só existem em inglês.
// Usa o endpoint público do Google Tradutor (sem chave). Se falhar ou demorar, devolve o texto original:
// o app nunca deixa de abrir por causa disso. Só traduz textos de obras (nada do usuário é enviado).

const cache = new Map(); // texto original -> tradução (só guarda o que deu certo)
const MAX_CACHE = 800;
const TIMEOUT_MS = 6000;

// Tira o "lixo" de markdown que o MangaDex costuma ter nos resumos (links, listas, avisos no fim).
export function limparResumo(txt, max = 2200) {
  let t = String(txt || "").replace(/\r/g, "");
  const cut = t.search(/\n\s*(?:-{3,}|\*{3,}|_{3,}|\*\*\s*(?:links?|official|read|source|follow)\b)/i);
  if (cut > 40) t = t.slice(0, cut);
  t = t
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (t.length > max) {
    const s = t.slice(0, max), i = Math.max(s.lastIndexOf(". "), s.lastIndexOf("\n"));
    t = (i > max * 0.5 ? s.slice(0, i + 1) : s).trim();
  }
  return t;
}

// Corta num ponto final perto do limite (para o resumo do carrossel não terminar no meio da frase).
export function encurtar(txt, max) {
  if (txt.length <= max) return txt;
  const s = txt.slice(0, max), i = s.lastIndexOf(". ");
  return (i > max * 0.5 ? s.slice(0, i + 1) : s.replace(/\s+\S*$/, "") + "…").trim();
}

function pedacos(txt, max = 1200) {
  const out = []; let cur = "";
  for (const par of txt.split(/(?<=[.!?…])\s+|\n+/)) {
    if (cur && cur.length + par.length + 1 > max) { out.push(cur); cur = ""; }
    cur += (cur ? " " : "") + par;
  }
  if (cur) out.push(cur);
  return out;
}

async function traduzPedaco(p) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=pt&dt=t&q=${encodeURIComponent(p)}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`tradução ${r.status}`);
  const j = await r.json();
  return (j[0] || []).map((x) => x[0]).join("");
}

export async function traduzir(texto) {
  const t = String(texto || "").trim();
  if (!t) return "";
  if (cache.has(t)) return cache.get(t);
  try {
    const partes = await Promise.all(pedacos(t).map(traduzPedaco));
    const out = partes.join(" ").replace(/\s+([,.!?;:])/g, "$1").trim() || t;
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(t, out);
    return out;
  } catch (e) {
    console.warn("[tradução] falhou:", e.message);
    return t;
  }
}
