/* MangáLê — frontend
   Conversa com o backend local (/api/*). Favoritos e progresso ficam no navegador. */

const app = document.getElementById("app");

/* -------- estado -------- */
let state = {
  view: "library",         // library | detail | reader
  tab: "buscar",           // buscar | favoritos
  query: "",
  cat: "",                 // tipo: "" (todos) | manga | manhwa | manhua
  genre: "",               // gênero (id da tag no MangaDex) ou "" = todos
  adult: false,            // busca +18 (pede confirmação)
  tags: [],                // gêneros do menu, vindos de /api/tags
  results: [],
  total: 0,                // total de resultados no MangaDex (p/ "carregar mais")
  loadingMore: false,
  loading: false,
  error: null,
  manga: null,             // detalhe carregado
  chOrder: null,           // ordem da lista de capítulos: asc | desc | resume (null = automático)
  chIdx: 0,
  page: 1,
  pages: [],               // páginas do capítulo atual
  mode: "paged-rtl",       // modo de leitura efetivo
  uiHidden: false,
};

/* -------- persistência (localStorage) -------- */
const FKEY = "mangale_favs_v1", PKEY = "mangale_progress_v1", MKEY = "mangale_mode_v1";
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {} } catch { return {} } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} };
let favs = read(FKEY), progress = read(PKEY);

// Cada item tem `ts` (última alteração). Remover = lápide { deleted:true, ts }, pra a remoção
// também se propagar entre aparelhos na sincronização (vale o ts mais recente).
const live = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => !v.deleted));
const prog = (id) => (progress[id] && !progress[id].deleted ? progress[id] : null);
const changed = () => window.MangaSync?.push();   // avisa a sincronização (se ativa)

function isFav(id) { return !!favs[id] && !favs[id].deleted }
function toggleFav(m) {
  if (isFav(m.id)) favs[m.id] = { deleted: true, ts: Date.now() };
  else favs[m.id] = { id: m.id, titlePt: m.titlePt, titleOriginal: m.titleOriginal, cover: m.cover, type: m.type, ts: Date.now() };
  write(FKEY, favs); changed();
}
function setProgress(id, chIdx, chNumber, page) {
  const m = state.manga;
  // guarda título/capa junto, pra montar "Continuar lendo" na página principal
  const meta = m && m.id === id ? { titlePt: m.titlePt, titleOriginal: m.titleOriginal, cover: m.cover, type: m.type } : {};
  progress[id] = { ...(prog(id) || {}), ...meta, chIdx, chNumber, page, ts: Date.now() };
  write(PKEY, progress); changed();
}
function removeProgress(id) { progress[id] = { deleted: true, ts: Date.now() }; write(PKEY, progress); changed(); render(); }
window.removeProgress = removeProgress;

/* ponte com a sincronização (sync.js): mescla dados remotos por item, vence o `ts` mais recente */
function mergeMaps(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) if (!out[k] || (v.ts || 0) > (out[k].ts || 0)) out[k] = v;
  return out;
}
window.MangaData = {
  get: () => ({ favs, progress }),
  mergeMaps,
  // aplica dados remotos ao estado local; devolve true se algo mudou
  applyRemote(remote) {
    const nf = mergeMaps(favs, remote.favs), np = mergeMaps(progress, remote.progress);
    const diff = JSON.stringify(nf) !== JSON.stringify(favs) || JSON.stringify(np) !== JSON.stringify(progress);
    if (diff) { favs = nf; progress = np; write(FKEY, favs); write(PKEY, progress); }
    return diff;
  },
  rerender: () => { if (state.view !== "reader") render(); }, // não mexe no leitor aberto
};

/* -------- API -------- */
// 502/503/504 vêm do servidor/gateway reiniciando ou sobrecarregado (ex.: lendo um PDF pesado):
// tenta de novo algumas vezes antes de mostrar erro.
async function api(path, tries = 4) {
  for (let i = 1; ; i++) {
    let r, j = {};
    try { r = await fetch(path); j = await r.json().catch(() => ({})); } catch (e) { if (i >= tries) throw e; }
    if (r?.ok) return j;
    const transient = !r || [502, 503, 504].includes(r.status);
    if (!transient || i >= tries) throw new Error(j.error || (r ? `Erro ${r.status}` : "sem conexão com o servidor"));
    await new Promise((ok) => setTimeout(ok, 1500 * i));
  }
}

/* -------- navegação -------- */
function go(patch) { Object.assign(state, patch); render(); }

// Categorias (menu): filtra a busca pelo idioma original da obra e os favoritos/histórico pelo tipo.
const CATS = [["", "Todas"], ["manga", "Mangá"], ["manhwa", "Manhwa"], ["manhua", "Manhua"]];
const CAT_TYPE = { manga: "Mangá", manhwa: "Manhwa", manhua: "Manhua" };
const ADULT_KEY = "mangale_adult_ok_v1";
const catQ = () => (state.cat ? `&cat=${state.cat}` : "") + (state.genre ? `&tag=${state.genre}` : "") + (state.adult ? "&adult=1" : "");
window.setGenre = (id) => { state.genre = id; state.adult = false; if (state.tab !== "buscar") state.tab = "buscar"; doSearch(); };
window.setAdult = () => {
  if (state.adult) { state.adult = false; return doSearch(); }
  let ok = false; try { ok = localStorage.getItem(ADULT_KEY) === "1"; } catch {}
  if (!ok) {
    if (!confirm("Conteúdo adulto (+18): erótico/hentai. Você confirma que tem 18 anos ou mais?")) return;
    try { localStorage.setItem(ADULT_KEY, "1"); } catch {}
  }
  state.adult = true; state.genre = ""; state.tab = "buscar"; doSearch();
};
async function loadTags() { try { go({ tags: (await api("/api/tags")).tags || [] }); } catch { /* sem menu de gêneros: o app segue normal */ } }
const inCat = (type) => !state.cat || type === CAT_TYPE[state.cat];
window.setCat = (c) => { state.cat = c; if (state.tab === "buscar") doSearch(); else render(); };

async function doSearch() {
  go({ loading: true, error: null, results: [], total: 0 });
  try {
    const { results, total } = await api(`/api/search?q=${encodeURIComponent(state.query)}${catQ()}`);
    go({ results, total, loading: false });
  } catch (e) { go({ loading: false, error: e.message }); }
}

async function loadMore() {
  if (state.loadingMore) return;
  state.loadingMore = true; render();
  try {
    const { results, total } = await api(`/api/search?q=${encodeURIComponent(state.query)}&offset=${state.results.length}${catQ()}`);
    const seen = new Set(state.results.map((m) => m.id));
    go({ results: [...state.results, ...results.filter((m) => !seen.has(m.id))], total, loadingMore: false });
  } catch (e) { go({ loadingMore: false, error: e.message }); }
}
window.loadMore = loadMore;

// Fonte escolhida à mão por obra (senão o servidor usa a que tiver mais capítulos).
const SKEY = "mangale_source_v1";
const forcedSource = (id) => read(SKEY)[id] || null;

async function openDetail(id, source, keepOrder, refresh) {
  const force = source === undefined ? forcedSource(id) : source; // "" = voltar ao automático
  clearInterval(driveTimer);
  go({ view: "detail", loading: true, error: null, manga: null, drive: null, chOrder: keepOrder ? state.chOrder : null });
  const q = [force ? `source=${encodeURIComponent(force)}` : "", refresh ? "refresh=1" : ""].filter(Boolean).join("&");
  try {
    const manga = await api(`/api/manga/${id}${q ? `?${q}` : ""}`);
    const d = manga.drive;
    go({ manga, loading: false, drive: d && d.ativo ? { slug: d.slug, guardados: d.guardados, total: d.total, offline: d.offline, rodando: false, parando: false, erro: null } : null });
  } catch (e) { go({ loading: false, error: e.message }); }
}

/* -------- Guardar a obra no Drive (só o dono; o relay faz o trabalho pesado em casa) -------- */
let driveTimer = null;

function driveInner(d) {
  if (d.offline) return `<span class="muted">☁ Drive: o PC está desligado, então não dá para conferir nem guardar capítulos novos agora. Já guardados: <b>${d.guardados}</b>.</span>`;
  const faltam = Math.max(0, (d.total || 0) - d.guardados);
  let html;
  if (d.rodando) {
    html = `<span>☁ Guardando no Drive… <b>${d.guardados}</b> de <b>${d.total}</b>${d.parando ? " (parando…)" : ""}</span>
      <button class="retry-btn" onclick="driveParar()">Parar</button>`;
  } else if (d.total > 0 && faltam === 0) {
    html = `<span class="ok">☁ Tudo guardado no Drive ✓ — <b>${d.guardados}</b> de <b>${d.total}</b> capítulos (sincronizado)</span>
      <button class="retry-btn" onclick="driveSync()">Conferir novos</button>`;
  } else {
    const t = d.guardados ? `☁ Drive: <b>${d.guardados}</b> de <b>${d.total}</b> capítulos guardados (faltam ${faltam})` : `☁ Nada desta obra no Drive ainda (${d.total} capítulos)`;
    html = `<span>${t}</span> <button class="retry-btn" onclick="driveSync()">Guardar tudo no Drive</button>`;
  }
  return html + (d.erro ? `<div class="ref warn">${esc(d.erro)}</div>` : "");
}
const driveBoxHTML = () => (state.drive ? `<div class="drivebox" id="drivebox">${driveInner(state.drive)}</div>` : "");
function driveRedesenhar() { const el = document.getElementById("drivebox"); if (el && state.drive) el.innerHTML = driveInner(state.drive); }

async function driveChamar(caminho, metodo = "POST") {
  const tok = window.MangaSync?.token ? await window.MangaSync.token() : null;
  if (!tok) throw new Error("Entre com o Google (botão no topo) para guardar no Drive.");
  const r = await fetch(caminho, {
    method: metodo,
    headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" },
    body: metodo === "POST" ? JSON.stringify({ slug: state.drive.slug }) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Erro ${r.status}`);
  return j;
}

window.driveSync = async () => {
  const d = state.drive; if (!d) return;
  d.erro = null;
  try { await driveChamar("/api/drive/sync"); d.rodando = true; driveRedesenhar(); driveVigiar(); }
  catch (e) { d.erro = e.message; driveRedesenhar(); }
};
window.driveParar = async () => {
  try { await driveChamar("/api/drive/parar"); state.drive.parando = true; }
  catch (e) { state.drive.erro = e.message; }
  driveRedesenhar();
};

// acompanha o envio a cada 15 s; para sozinho ao terminar, ao parar, ao sair da obra ou se o PC desligar
function driveVigiar() {
  clearInterval(driveTimer);
  const slug = state.drive.slug;
  const tick = async () => {
    if (state.view !== "detail" || state.drive?.slug !== slug) return clearInterval(driveTimer);
    try {
      const p = await driveChamar(`/api/drive/progresso?slug=${slug}`, "GET");
      const d = state.drive;
      d.guardados = p.guardados; d.parando = !!p.parando;
      if (p.total) d.total = p.total;
      if (!p.relayOnline) { d.rodando = false; d.erro = "O PC com o relay está desligado: o envio parou. Ligue-o e toque em Guardar de novo."; clearInterval(driveTimer); }
      else if (!p.rodando) { d.rodando = false; clearInterval(driveTimer); d.erro = p.erro || (p.falhas ? `${p.falhas} capítulo(s) falharam; toque em Guardar para tentar de novo.` : null); }
      driveRedesenhar();
    } catch { /* falha passageira: tenta no próximo ciclo */ }
  };
  driveTimer = setInterval(tick, 15000);
  setTimeout(tick, 2500);
}
// Botão "Atualizar": busca a obra de novo nas fontes, ignorando o que o servidor tinha guardado.
window.refreshDetail = () => openDetail(state.manga.id, undefined, true, true);
window.setSource = (src) => {
  const id = state.manga.id, all = read(SKEY);
  if (src) all[id] = src; else delete all[id];
  write(SKEY, all);
  openDetail(id, src, true);
};

// "2026-10-02T…" -> "02/10/2026" (sem passar por fuso, para o dia não "pular")
function fmtDate(iso) {
  const [y, mo, d] = String(iso).slice(0, 10).split("-");
  return y && mo && d ? `${d}/${mo}/${y}` : "";
}
const srcName = (m, id) => (m.sources.find((s) => s.id === id) || {}).name || "";

// Onde o usuário parou nesta lista de capítulos. A lista muda conforme a fonte, então
// procura pelo NÚMERO do capítulo (e não pela posição). Sem o mesmo número, usa o mais próximo.
function resumePoint(m, pr) {
  const exact = m.chapters.findIndex((c) => c.number === pr.chNumber);
  if (exact >= 0) return { idx: exact, page: pr.page };
  const n = Number(pr.chNumber);
  let best = -1;
  if (!isNaN(n)) m.chapters.forEach((c, i) => { const x = Number(c.number); if (!isNaN(x) && x <= n) best = i; });
  return { idx: Math.max(0, best >= 0 ? best : Math.min(pr.chIdx, m.chapters.length - 1)), page: 1 };
}

async function openReader(chIdx, page, refresh) {
  const m = state.manga;
  // padrão: rolagem contínua (estilo papiro); a escolha do usuário fica salva
  const mode = (read(MKEY).mode) || "vertical";
  go({ view: "reader", chIdx, page: page || 1, pages: [], loading: true, error: null, mode, uiHidden: false });
  try {
    const ch = m.chapters[chIdx];
    const { pages } = await api(`/api/chapter/${ch.id}${refresh ? "?refresh=1" : ""}`);
    setProgress(m.id, chIdx, ch.number, page || 1);
    go({ pages, loading: false });
    if (state.mode !== "vertical") requestAnimationFrame(() => {}); // paged já renderiza na página certa
  } catch (e) { go({ loading: false, error: e.message }); }
}

/* -------- atualizar / tentar de novo (o app instalado não tem botão de recarregar do navegador) -------- */

// Busca de novo os dados da tela atual (obra, resultados ou páginas do capítulo), ignorando o cache do servidor.
window.softRefresh = () => {
  if (state.view === "reader") return openReader(state.chIdx, state.page, true);
  if (state.view === "detail") return refreshDetail();
  return doSearch();
};

// Recarrega o app inteiro: limpa o cache do service worker e baixa a versão mais nova da tela.
window.reloadApp = async () => {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
    await Promise.all(regs.map((r) => r.update().catch(() => {})));
    await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
  } catch { /* segue para o reload mesmo assim */ }
  location.reload();
};

// Imagem que não carregou: tenta sozinha 2 vezes; se ainda falhar, vira um botão "tentar de novo".
const bust = (src, n) => src + (src.includes("?") ? "&" : "?") + "r=" + n;
window.imgFail = (img) => {
  const base = img.dataset.src || img.getAttribute("src");
  img.dataset.src = base;
  const n = Number(img.dataset.retry || 0);
  if (n < 2) { img.dataset.retry = n + 1; setTimeout(() => { img.src = bust(base, n + 1); }, 1500 * (n + 1)); return; }
  const btn = document.createElement("button");
  btn.className = "img-retry";
  btn.textContent = "↻ Esta página não carregou — toque para tentar de novo";
  btn.onclick = (ev) => { ev.stopPropagation(); btn.replaceWith(img); img.dataset.retry = 0; img.src = bust(base, Date.now()); };
  img.replaceWith(btn);
};

const retryButtons = () => `<div class="retry-row"><button class="retry-btn" onclick="softRefresh()">↻ Tentar de novo</button><button class="retry-btn" onclick="reloadApp()">Recarregar o app</button></div>`;
// aparece sozinho depois de uns segundos de espera (CSS), para quando algo está demorando demais
const slowHint = () => `<div class="slow-hint">Demorando? <button class="retry-btn" onclick="softRefresh()">↻ Tentar de novo</button></div>`;

/* -------- PWA: instalar na área de trabalho / tela inicial -------- */
let installEvt = null;
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
const rerenderIfIdle = () => window.MangaData.rerender();
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; rerenderIfIdle(); });
window.addEventListener("appinstalled", () => { installEvt = null; rerenderIfIdle(); });

function installBtnHTML() {
  if (isStandalone()) return "";
  if (installEvt || isIOS) return `<button class="install-btn" onclick="installApp()">⬇ Instalar</button>`;
  return "";
}
window.installApp = async () => {
  if (installEvt) {
    installEvt.prompt();
    await installEvt.userChoice.catch(() => {});
    installEvt = null; rerenderIfIdle();
  } else if (isIOS) {
    alert("No iPhone/iPad: toque em Compartilhar (□↑) e depois em “Adicionar à Tela de Início”.");
  }
};

/* -------- render raiz -------- */
function render() {
  if (state.view === "reader") return renderReader();
  let html = `<div class="topbar">
    <div class="logo"><img class="logo-img" src="/icons/favicon-48.png" alt="">MangáLê</div><div class="spacer"></div>
    <button class="refresh-top" onclick="softRefresh()" title="Atualizar esta tela" aria-label="Atualizar esta tela">↻</button>
    ${window.MangaSync?.btnHTML() || ""}${installBtnHTML()}
  </div>`;
  html += state.view === "detail" ? renderDetail() : renderLibrary();
  app.innerHTML = html;
  const q = document.getElementById("q");
  if (q && state.view === "library") { q.focus(); q.value = state.query; q.setSelectionRange(q.value.length, q.value.length); }
}

/* -------- card -------- */
function cardHTML(m) {
  const cover = m.cover
    ? `<img src="${m.cover}" loading="lazy" alt="">`
    : `<div style="position:absolute;inset:0;display:grid;place-items:center;color:#667">sem capa</div>`;
  const badge = (m.type || "hq").toLowerCase();
  return `<div class="card">
    <button class="cover" onclick="openDetail('${m.id}')">
      ${cover}<span class="badge ${badge}">${m.type || "HQ"}</span>
    </button>
    <button class="fav ${isFav(m.id) ? "on" : ""}" onclick="favCard('${m.id}')" aria-label="favoritar">${isFav(m.id) ? "♥" : "♡"}</button>
    <button class="meta" style="text-align:left" onclick="openDetail('${m.id}')">
      <div class="pt">${esc(m.titlePt)}</div><div class="og">${esc(m.titleOriginal)}</div>
    </button>
  </div>`;
}
window.favCard = (id) => {
  const m = state.results.find((x) => x.id === id) || live(favs)[id] || (state.manga?.id === id ? state.manga : null);
  if (m) { toggleFav(m); render(); }
};

/* -------- continuar lendo (obras já abertas) -------- */
function recentHTML() {
  const list = Object.entries(live(progress))
    .filter(([, p]) => p.titlePt && inCat(p.type))
    .sort((a, b) => b[1].ts - a[1].ts)
    .slice(0, 20);
  if (!list.length) return "";
  const items = list.map(([id, p]) => {
    const badge = (p.type || "hq").toLowerCase();
    return `<div class="card">
      <button class="cover" onclick="openDetail('${id}')">
        ${p.cover ? `<img src="${p.cover}" loading="lazy" alt="">` : ""}<span class="badge ${badge}">${p.type || "HQ"}</span>
      </button>
      <button class="fav" onclick="removeProgress('${id}')" aria-label="remover do histórico" title="Remover do histórico">✕</button>
      <button class="meta" style="text-align:left" onclick="openDetail('${id}')">
        <div class="pt">${esc(p.titlePt)}</div><div class="og">Cap ${esc(String(p.chNumber))} · pág. ${p.page}</div>
      </button>
    </div>`;
  }).join("");
  return `<section class="recent"><div class="sec-title" style="margin-top:0">Continuar lendo</div><div class="rail">${items}</div></section>`;
}

/* -------- biblioteca -------- */
function renderLibrary() {
  const favList = Object.values(live(favs));
  const tabs = [["buscar", "Buscar"], ["favoritos", `Favoritos${favList.length ? ` (${favList.length})` : ""}`]];
  let body = "";

  if (state.tab === "favoritos") {
    const list = favList.filter((f) => inCat(f.type));
    body = `<div class="grid">${list.length ? list.map(cardHTML).join("") : favList.length ? `<div class="empty">Nenhum favorito nesta categoria.</div>` : `<div class="empty">Nenhum favorito ainda ♡<br>Toque no coração em qualquer obra.</div>`}</div>`;
  } else {
    if (state.error) body += `<div class="err">${esc(state.error)}${retryButtons()}</div>`;
    if (state.loading) body += `<div class="grid"><div class="loading">Buscando…${slowHint()}</div></div>`;
    else if (!state.results.length) body += `<div class="grid"><div class="empty">${state.query ? "Nada encontrado 🔍" : "Busque por um título ou toque em Buscar para ver populares em pt-br."}</div></div>`;
    else {
      const more = state.results.length < state.total
        ? `<button class="more-btn" onclick="loadMore()" ${state.loadingMore ? "disabled" : ""}>${state.loadingMore ? "Carregando…" : "Carregar mais"}</button>` : "";
      body += `<div class="grid">${state.results.map(cardHTML).join("")}${more}</div>`;
    }
  }

  return `<div class="wrap">
    ${state.tab === "buscar" ? `<div class="search">🔍
      <input id="q" placeholder="Buscar mangá ou manhwa em português…" onkeydown="if(event.key==='Enter')submitSearch(this.value)">
    </div>` : ""}
    <div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${state.tab === k ? "active" : ""}" onclick="switchTab('${k}')">${l}</button>`).join("")}</div>
    ${state.tags.length ? `<div class="genres" role="group" aria-label="Gêneros">
      <button class="tab small ${!state.genre && !state.adult ? "active" : ""}" onclick="setGenre('')">Todos os gêneros</button>
      ${state.tags.map((t) => `<button class="tab small ${state.genre === t.id ? "active" : ""}" onclick="setGenre('${t.id}')">${esc(t.name)}</button>`).join("")}
      <button class="tab small ${state.adult ? "active" : ""}" onclick="setAdult()" title="Conteúdo adulto">+18</button>
    </div>` : ""}
    <div class="tabs cats" role="group" aria-label="Tipo">${CATS.map(([k, l]) => `<button class="tab small ${state.cat === k ? "active" : ""}" onclick="setCat('${k}')">${l}</button>`).join("")}</div>
    ${state.tab === "buscar" && !state.query ? recentHTML() : ""}
    ${body}
    <div class="foot"><button class="linkbtn" onclick="reloadApp()">↻ Recarregar o app (baixa a versão mais nova)</button> · <a class="linkbtn" href="/privacidade" target="_blank" rel="noopener">Privacidade</a></div>
  </div>`;
}
window.submitSearch = (v) => { state.query = v.trim(); doSearch(); };
window.switchTab = (t) => {
  state.tab = t;
  if (t === "buscar" && !state.results.length && !state.query) doSearch(); // mostra populares
  else render();
};

/* -------- detalhe -------- */
function renderDetail() {
  if (state.loading) return `<div class="wrap"><button class="back" onclick="go({view:'library'})">‹ Voltar</button><div class="loading">Carregando…${slowHint()}</div></div>`;
  if (state.error) return `<div class="wrap"><button class="back" onclick="go({view:'library'})">‹ Voltar</button><div class="err">${esc(state.error)}${retryButtons()}</div></div>`;
  const m = state.manga; const pr = m.chapters.length ? prog(m.id) : null;
  const at = pr ? resumePoint(m, pr) : null; // { idx, page } na lista atual

  // ordem da lista: 1→último, último→1, ou a partir de onde parou
  const order = state.chOrder || (pr ? "resume" : "asc");
  let idxs = m.chapters.map((_, i) => i);
  if (order === "desc") idxs.reverse();
  else if (order === "resume" && pr) idxs = idxs.slice(at.idx);
  const skipped = m.chapters.length - idxs.length;
  const orders = [["asc", "1 → último"], ["desc", "Último → 1"], ...(pr ? [["resume", "Onde parei"]] : [])];
  const orderBar = m.chapters.length > 1
    ? `<div class="tabs" style="margin:0 0 10px">${orders.map(([k, l]) => `<button class="tab ${order === k ? "active" : ""}" onclick="setOrder('${k}')">${l}</button>`).join("")}</div>` : "";
  const skippedBtn = order === "resume" && skipped > 0
    ? `<button class="ch-item" style="justify-content:center;color:var(--muted)" onclick="setOrder('asc')">‹ ${skipped} capítulo${skipped > 1 ? "s" : ""} anterior${skipped > 1 ? "es" : ""}</button>` : "";

  const chapters = m.chapters.length ? skippedBtn + idxs.map((i) => {
    const c = m.chapters[i];
    const current = at && at.idx === i;
    const via = m.source.id === "merged" ? srcName(m, c.source) : "";
    const info = [c.pages ? `${c.pages} págs` : "", c.group ? esc(c.group) : "", c.date ? fmtDate(c.date) : "", via, current && at.page > 1 ? `parou na pág. ${at.page}` : ""].filter(Boolean).join(" · ");
    return `<button class="ch-item ${at && at.idx > i ? "read" : ""}" onclick="openReader(${i},${current ? at.page : 1})">
      <div class="ch-num">${c.number === "—" ? "Único" : "Cap " + c.number}</div>
      <div class="ch-main"><div class="t">${esc(c.title) || "Capítulo " + c.number}</div>
        <div class="s">${info || "&nbsp;"}</div></div>
      <div class="ch-go">›</div></button>`;
  }).join("") : `<div class="empty">${forcedSource(m.id) ? "Esta fonte não tem capítulos desta obra. Toque em “Automático” para voltar." : "Nenhum capítulo em pt-br encontrado em nenhuma das fontes."}</div>`;

  // painel de atualização: até onde cada fonte vai, e se estamos em dia com os sites de referência
  const forced = forcedSource(m.id);
  const latestNum = m.latest ? Number(m.latest.number) : null;
  // Possível desatualização: obra em andamento com o último capítulo antigo, e nenhum site de
  // referência confirmando que estamos em dia (se a referência tem o mesmo capítulo, está tudo certo).
  const confirmed = (m.references || []).some((r) => r.latest != null && latestNum != null && Number(r.latest) <= latestNum);
  const ageDays = m.latest?.date ? (Date.now() - Date.parse(String(m.latest.date).slice(0, 10))) / 86400000 : null;
  const stale = m.status === "ongoing" && ageDays != null && ageDays > 60 && !confirmed;
  const months = ageDays != null ? Math.floor(ageDays / 30) : 0;
  const srcBar = m.source ? `<div class="srcbar">
      <button class="refresh-btn" onclick="refreshDetail()" title="Buscar de novo nas fontes">↻ Atualizar</button>
      ${stale ? `<div class="ref warn">⚠ O último capítulo é de há ${months} ${months === 1 ? "mês" : "meses"} e a obra está em andamento — pode estar desatualizado. Toque em “Atualizar” para conferir de novo.</div>` : ""}
      ${m.latest ? `<div class="fresh">Último capítulo disponível: <b>Cap ${esc(String(m.latest.number))}</b>${m.latest.date ? ` · ${fmtDate(m.latest.date)}` : ""}${m.latest.source ? ` <span class="muted">(${esc(m.latest.source)})</span>` : ""}</div>` : ""}
      ${(m.references || []).map((r) => {
        const ahead = r.latest != null && latestNum != null && Number(r.latest) > latestNum;
        return `<div class="ref ${ahead ? "warn" : "ok"}">${ahead ? "⚠ " : "✓ "}${esc(r.name)} (referência): até o <b>Cap ${esc(String(r.latest ?? "?"))}</b>${r.latestDate ? ` · ${fmtDate(r.latestDate)}` : ""}
          — ${ahead ? "está à frente de nós" : "estamos em dia"} <a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">abrir ↗</a></div>`;
      }).join("")}
      ${m.gaps && m.gaps.count ? `<div class="ref warn">⚠ Faltam ${m.gaps.count} capítulo${m.gaps.count > 1 ? "s" : ""} no meio da lista em todas as fontes (ex.: ${m.gaps.sample.join(", ")}${m.gaps.count > m.gaps.sample.length ? "…" : ""}). Se a numeração parecer trocada, escolha uma fonte só nas abas abaixo.</div>` : ""}
      <div class="muted" style="margin-top:8px">Lista: <b>${esc(m.source.name)}</b>${forced ? " (escolhida)" : m.sources.length > 1 ? " — usa a fonte mais completa e completa os buracos com as outras" : ""}${m.sources.some((s) => latestNum != null && s.latest != null && Number(s.latest) < latestNum) ? " · ⚠ = fonte atrás das demais" : ""}</div>
      ${m.sources.length ? `<div class="tabs" style="margin:6px 0 0">${m.sources.length > 1 ? `<button class="tab ${m.source.id === "merged" ? "active" : ""}" onclick="setSource('')">Combinadas</button>` : ""}${m.sources.map((s) =>
        `<button class="tab ${s.id === m.source.id ? "active" : ""}" onclick="setSource('${s.id}')" title="${s.count} capítulos${s.latestDate ? ` · último em ${fmtDate(s.latestDate)}` : ""}">${esc(s.name)} · até ${s.latest ?? "—"}${latestNum != null && s.latest != null && Number(s.latest) < latestNum ? " ⚠" : ""}</button>`).join("")}</div>` : ""}
    </div>` : "";

  const ctaCh = at ? at.idx : 0, ctaPage = at ? at.page : 1;
  const bg = m.cover ? `background-image:url('${m.cover}')` : "";

  return `<div>
    <div class="detail-hero">
      <div class="hero-bg" style="${bg}"></div>
      <button class="back" onclick="go({view:'library'})">‹ Biblioteca</button>
      <div class="hero-row">
        <div class="hero-cover">${m.cover ? `<img src="${m.cover}" alt="">` : ""}</div>
        <div class="hero-info">
          <h1>${esc(m.titlePt)}</h1>
          <div class="og-title">${esc(m.titleOriginal)}</div>
          <div class="chips">${m.tags.map((t) => `<span class="chip">${esc(t)}</span>`).join("")}</div>
          <div class="facts">
            ${m.author ? `<span><b>${esc(m.author)}</b></span>` : ""}
            ${m.year ? `<span>${m.year}</span>` : ""}
            ${m.status ? `<span>${traduzStatus(m.status)}</span>` : ""}
            <span><b>${m.type}</b></span></div>
        </div>
      </div>
    </div>
    <div class="wrap" style="padding-top:8px">
      ${m.description ? `<p class="synopsis">${esc(m.description)}</p>` : ""}
      <div class="cta">
        ${m.chapters.length ? `<button class="btn-primary" onclick="openReader(${ctaCh},${ctaPage})">${pr ? "Continuar · Cap " + m.chapters[ctaCh].number : "Começar a ler"}</button>` : ""}
        <button class="btn-ghost ${isFav(m.id) ? "" : ""}" onclick="favCard('${m.id}')" title="favoritar">${isFav(m.id) ? "♥" : "♡"}</button>
      </div>
      <div class="sec-title">Capítulos · ${m.chapters.length}</div>
      ${srcBar}
      ${driveBoxHTML()}
      ${orderBar}
      <div class="ch-list">${chapters}</div>
    </div>
  </div>`;
}

window.setOrder = (o) => { state.chOrder = o; render(); };

/* -------- leitor -------- */
function renderReader() {
  const m = state.manga, ch = m.chapters[state.chIdx];
  const hide = state.uiHidden ? "hide" : "";
  const hasPrev = state.chIdx > 0, hasNext = state.chIdx < m.chapters.length - 1;
  const topBar = `<div class="reader-bar top ${hide}">
    <button class="rb-back" onclick="go({view:'detail'})" title="Voltar à obra">‹</button>
    <button class="rb-logo" onclick="go({view:'library'})" title="Menu principal"><img src="/icons/favicon-48.png" alt="MangáLê"></button>
    <div class="rb-title"><div class="t">${esc(m.titlePt)}</div>
      <div class="s">Cap ${ch.number}${ch.title ? " · " + esc(ch.title) : ""}${m.source.id === "merged" && srcName(m, ch.source) ? ` · <span class="via">${esc(srcName(m, ch.source))}</span>` : ""}</div></div>
    <button class="rb-ch" onclick="openReader(${state.chIdx - 1},1)" title="Capítulo anterior" aria-label="Capítulo anterior" ${hasPrev ? "" : "disabled"}>«</button>
    <button class="rb-ch" onclick="openReader(${state.chIdx + 1},1)" title="Próximo capítulo" aria-label="Próximo capítulo" ${hasNext ? "" : "disabled"}>»</button>
    <button class="rb-ch" onclick="softRefresh()" title="Recarregar este capítulo" aria-label="Recarregar este capítulo">↻</button>
    <button class="mode-btn" onclick="toggleMode()">${state.mode === "vertical" ? "↕ Rolagem" : "⇄ Página"}</button>
  </div>`;

  if (state.loading) { app.innerHTML = `<div class="reader">${topBar}<div class="reader-loading"><div><div class="spinner"></div>Carregando páginas…${slowHint()}</div></div></div>`; return; }
  if (state.error) { app.innerHTML = `<div class="reader">${topBar}<div class="reader-loading"><div class="err">${esc(state.error)}${retryButtons()}</div></div></div>`; return; }

  if (state.mode === "vertical") {
    const imgs = state.pages.map((p) => `<img src="${p}" data-src="${p}" loading="lazy" alt="" onerror="imgFail(this)">`).join("");
    const next = state.chIdx + 1, hasNext = next < m.chapters.length;
    app.innerHTML = `<div class="reader">${topBar}
      <div class="vertical" id="vs" onclick="toggleUI()" onscroll="onVScroll()">
        ${imgs}
        <div class="chapter-end"><div class="big">Fim do capítulo ${ch.number}</div>
          <div class="sm">${hasNext ? "Pronto pro próximo?" : "Último capítulo disponível."}</div>
          ${hasNext ? `<button class="next-btn" onclick="openReader(${next},1)">Próximo capítulo ›</button>`
                    : `<button class="next-btn" onclick="go({view:'detail'})">Voltar aos detalhes</button>`}
        </div></div>
      <button class="to-top" id="totop" onclick="scrollTopReader()" aria-label="Voltar ao topo" title="Voltar ao topo">↑</button></div>`;
    lastTop = 0;
    // retoma de onde parou (aproximado: rola até a imagem da página salva)
    if (state.page > 1) document.querySelectorAll("#vs img")[state.page - 1]?.scrollIntoView();
    return;
  }

  // paginado
  const total = state.pages.length, p = Math.min(state.page, total), pct = total ? Math.round(p / total * 100) : 0;
  const rtl = state.mode === "paged-rtl";
  app.innerHTML = `<div class="reader">${topBar}
    <div class="paged">
      <div class="tapzone ${rtl ? "right" : "left"}" onclick="turn(-1)"></div>
      <div class="tapzone ${rtl ? "left" : "right"}" onclick="turn(1)"></div>
      <div class="page-box" onclick="toggleUI()">${total ? `<img src="${state.pages[p - 1]}" data-src="${state.pages[p - 1]}" alt="" onerror="imgFail(this)">` : ""}</div>
    </div>
    <div class="reader-bar bottom ${hide}">
      <div class="page-nav">
        <button onclick="turn(1)" title="próxima">${rtl ? "←" : "→"}</button>
        <div class="page-count">${p} / ${total}${rtl ? "  ·  dir→esq" : ""}</div>
        <button onclick="turn(-1)" title="anterior">${rtl ? "→" : "←"}</button>
      </div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
    </div></div>`;
  setProgress(m.id, state.chIdx, ch.number, p);
}

function turn(dir) { // +1 avança
  const m = state.manga, ch = m.chapters[state.chIdx];
  let p = state.page + dir;
  if (p < 1) { if (state.chIdx > 0) return openReader(state.chIdx - 1, 1); return; }
  if (p > state.pages.length) { if (state.chIdx < m.chapters.length - 1) return openReader(state.chIdx + 1, 1); return; }
  go({ page: p });
}
window.turn = turn;
window.toggleUI = () => {
  state.uiHidden = !state.uiHidden;
  // sem re-render: preserva a posição da rolagem
  document.querySelectorAll(".reader-bar").forEach((b) => b.classList.toggle("hide", state.uiHidden));
};
window.toggleMode = () => {
  const order = ["paged-rtl", "paged-ltr", "vertical"];
  state.mode = order[(order.indexOf(state.mode) + 1) % order.length];
  write(MKEY, { mode: state.mode });
  state.page = 1; render();
};
// Rolagem vertical: o botão "↑" leva ao topo (e mostra a barra com Menu/Voltar); rolar para cima também
// traz a barra de volta, e rolar para baixo a esconde, para ela estar sempre a um gesto de distância.
let lastTop = 0;
window.scrollTopReader = () => {
  const el = document.getElementById("vs"); if (!el) return;
  el.scrollTo({ top: 0, behavior: "smooth" });
  state.uiHidden = false;
  document.querySelectorAll(".reader-bar").forEach((b) => b.classList.remove("hide"));
};
function barraPelaRolagem() {
  const el = document.getElementById("vs"); if (!el) return;
  const y = el.scrollTop, dy = y - lastTop;
  document.getElementById("totop")?.classList.toggle("show", y > 500);
  if (Math.abs(dy) < 24) return;               // ignora tremidas
  lastTop = y;
  const esconder = dy > 0 && y > 120;          // descendo: esconde; subindo (ou perto do topo): mostra
  if (esconder === state.uiHidden) return;
  state.uiHidden = esconder;
  document.querySelectorAll(".reader-bar").forEach((b) => b.classList.toggle("hide", esconder));
}
let vsT;
window.onVScroll = () => {
  barraPelaRolagem();
  clearTimeout(vsT); vsT = setTimeout(() => {
    const el = document.getElementById("vs"); if (!el) return;
    const ratio = el.scrollTop / ((el.scrollHeight - el.clientHeight) || 1);
    const pg = Math.max(1, Math.round(ratio * state.pages.length));
    setProgress(state.manga.id, state.chIdx, state.manga.chapters[state.chIdx].number, pg);
  }, 250);
};

/* teclado (desktop) */
document.addEventListener("keydown", (e) => {
  if (state.view !== "reader" || state.mode === "vertical") return;
  const rtl = state.mode === "paged-rtl";
  if (e.key === "ArrowLeft") turn(rtl ? 1 : -1);
  if (e.key === "ArrowRight") turn(rtl ? -1 : 1);
  if (e.key === "Escape") go({ view: "detail" });
});

/* utils */
function esc(s) { return (s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
function traduzStatus(s) { return { ongoing: "Em andamento", completed: "Completo", hiatus: "Em hiato", cancelled: "Cancelado" }[s] || s; }

window.go = go; window.openDetail = openDetail; window.openReader = openReader;

/* início: carrega populares */
doSearch();
loadTags();
