// Tradução automática (inglês -> português) dos resumos das obras que só existem em inglês.
// Usa endpoints públicos (Google, com reserva no MyMemory), sem chave. Se tudo falhar ou demorar, devolve
// o texto original: o app nunca deixa de abrir por causa disso. Só traduz textos de obras (nada do usuário é enviado).

const cache = new Map(); // texto original -> tradução (só guarda o que deu certo)
const MAX_CACHE = 800;
const TIMEOUT_MS = 6000;

// Tira o "lixo" de markdown que o MangaDex costuma ter nos resumos (links, listas, avisos no fim).
export function limparResumo(txt, max = 2200) {
  let t = String(txt || "").replace(/\r/g, "");
  // corta a partir de uma linha "---" (mesmo colada no texto) ou de um bloco "**Links**", "**Official**"...
  const cut = t.search(/-{3,}|\*{3,}|_{3,}|\n\s*\*\*\s*(?:links?|official|read|source|follow)\b/i);
  if (cut > 40) t = t.slice(0, cut);
  t = t
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/([.!?…])(?=[A-ZÀ-Ý])/g, "$1 ") // "gear!Grid" -> "gear! Grid"
    .replace(/\.{4,}/g, "…")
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

function pedacos(txt, max = 450) {
  const out = []; let cur = "";
  for (const par of txt.split(/(?<=[.!?…])\s+|\n+/)) {
    if (cur && cur.length + par.length + 1 > max) { out.push(cur); cur = ""; }
    cur += (cur ? " " : "") + par;
  }
  if (cur) out.push(cur);
  return out;
}

const get = (url) => fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });

// Provedores em ordem; se um responde 429/erro, fica 2 min de castigo e o próximo assume.
const PROVEDORES = [
  { nome: "google", async run(p) {
    const r = await get(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=pt&dt=t&q=${encodeURIComponent(p)}`);
    if (!r.ok) throw new Error(`google ${r.status}`);
    return ((await r.json())[0] || []).map((x) => x[0]).join("");
  } },
  { nome: "google2", async run(p) {
    const r = await get(`https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=pt&q=${encodeURIComponent(p)}`);
    if (!r.ok) throw new Error(`google2 ${r.status}`);
    const j = await r.json(), x = Array.isArray(j[0]) ? j[0][0] : j[0];
    if (!x) throw new Error("google2 vazio");
    return x;
  } },
  { nome: "mymemory", async run(p) {
    const r = await get(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(p)}&langpair=en|pt-BR`);
    if (!r.ok) throw new Error(`mymemory ${r.status}`);
    const t = (await r.json())?.responseData?.translatedText;
    if (!t || /MYMEMORY WARNING|QUERY LENGTH/i.test(t)) throw new Error("mymemory sem cota");
    return t;
  } },
];
const castigo = new Map(); // provedor -> até quando evitar

async function traduzPedaco(p) {
  let ultimo;
  for (const pv of PROVEDORES) {
    if ((castigo.get(pv.nome) || 0) > Date.now()) continue;
    try { return await pv.run(p); }
    catch (e) { ultimo = e; castigo.set(pv.nome, Date.now() + 120_000); console.warn("[tradução]", e.message); }
  }
  throw ultimo || new Error("tradução indisponível");
}

// Uma tradução por vez: várias de uma vez (ex.: os 5 resumos da busca) estouravam o limite e davam 429.
let fila = Promise.resolve();
const naFila = (fn) => { const r = fila.then(fn, fn); fila = r.catch(() => {}); return r; };

export function traduzir(texto) {
  const t = String(texto || "").trim();
  if (!t) return Promise.resolve("");
  if (cache.has(t)) return Promise.resolve(cache.get(t));
  return naFila(async () => {
    if (cache.has(t)) return cache.get(t);
    try {
      const partes = [];
      for (const p of pedacos(t)) partes.push(await traduzPedaco(p));
      const out = partes.join(" ").replace(/\s+([,.!?;:])/g, "$1").trim() || t;
      if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
      cache.set(t, out);
      return out;
    } catch (e) {
      console.warn("[tradução] falhou:", e.message);
      return t;
    }
  });
}
