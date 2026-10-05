/* MangáLê — frontend
   Conversa com o backend local (/api/*). Favoritos e progresso ficam no navegador. */

const app = document.getElementById("app");

/* -------- estado -------- */
let state = {
  view: "library",         // library | detail | reader
  tab: "buscar",           // buscar | favoritos
  query: "",
  results: [],
  loading: false,
  error: null,
  manga: null,             // detalhe carregado
  chIdx: 0,
  page: 1,
  pages: [],               // páginas do capítulo atual
  mode: "paged-rtl",       // modo de leitura efetivo
  uiHidden: false,
};

/* -------- persistência (localStorage) -------- */
const FKEY = "mangale_favs_v1", PKEY = "mangale_progress_v1";
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {} } catch { return {} } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} };
let favs = read(FKEY), progress = read(PKEY);

function isFav(id) { return !!favs[id] }
function toggleFav(m) {
  if (favs[m.id]) delete favs[m.id];
  else favs[m.id] = { id: m.id, titlePt: m.titlePt, titleOriginal: m.titleOriginal, cover: m.cover, type: m.type };
  write(FKEY, favs);
}
function setProgress(id, chIdx, chNumber, page) {
  progress[id] = { chIdx, chNumber, page, ts: Date.now() };
  write(PKEY, progress);
}

/* -------- API -------- */
async function api(path) {
  const r = await fetch(path);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Erro ${r.status}`);
  return j;
}

/* -------- navegação -------- */
function go(patch) { Object.assign(state, patch); render(); }

async function doSearch() {
  go({ loading: true, error: null, results: [] });
  try {
    const { results } = await api(`/api/search?q=${encodeURIComponent(state.query)}`);
    go({ results, loading: false });
  } catch (e) { go({ loading: false, error: e.message }); }
}

async function openDetail(id) {
  go({ view: "detail", loading: true, error: null, manga: null });
  try {
    const manga = await api(`/api/manga/${id}`);
    go({ manga, loading: false });
  } catch (e) { go({ loading: false, error: e.message }); }
}

async function openReader(chIdx, page) {
  const m = state.manga;
  go({ view: "reader", chIdx, page: page || 1, pages: [], loading: true, error: null, mode: m.mode, uiHidden: false });
  try {
    const ch = m.chapters[chIdx];
    const { pages } = await api(`/api/chapter/${ch.id}`);
    setProgress(m.id, chIdx, ch.number, page || 1);
    go({ pages, loading: false });
    if (state.mode !== "vertical") requestAnimationFrame(() => {}); // paged já renderiza na página certa
  } catch (e) { go({ loading: false, error: e.message }); }
}

/* -------- render raiz -------- */
function render() {
  if (state.view === "reader") return renderReader();
  let html = `<div class="topbar">
    <div class="logo"><span class="dot">本</span>MangáLê</div><div class="spacer"></div>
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
  const m = state.results.find((x) => x.id === id) || favs[id] || (state.manga?.id === id ? state.manga : null);
  if (m) { toggleFav(m); render(); }
};

/* -------- biblioteca -------- */
function renderLibrary() {
  const tabs = [["buscar", "Buscar"], ["favoritos", `Favoritos${Object.keys(favs).length ? ` (${Object.keys(favs).length})` : ""}`]];
  let body = "";

  if (state.tab === "favoritos") {
    const list = Object.values(favs);
    body = `<div class="grid">${list.length ? list.map(cardHTML).join("") : `<div class="empty">Nenhum favorito ainda ♡<br>Toque no coração em qualquer obra.</div>`}</div>`;
  } else {
    if (state.error) body += `<div class="err">${esc(state.error)}</div>`;
    if (state.loading) body += `<div class="grid"><div class="loading">Buscando…</div></div>`;
    else if (!state.results.length) body += `<div class="grid"><div class="empty">${state.query ? "Nada encontrado 🔍" : "Busque por um título ou toque em Buscar para ver populares em pt-br."}</div></div>`;
    else body += `<div class="grid">${state.results.map(cardHTML).join("")}</div>`;
  }

  return `<div class="wrap">
    ${state.tab === "buscar" ? `<div class="search">🔍
      <input id="q" placeholder="Buscar mangá ou manhwa em português…" onkeydown="if(event.key==='Enter')submitSearch(this.value)">
    </div>` : ""}
    <div class="tabs">${tabs.map(([k, l]) => `<button class="tab ${state.tab === k ? "active" : ""}" onclick="switchTab('${k}')">${l}</button>`).join("")}</div>
    ${body}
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
  if (state.loading) return `<div class="wrap"><button class="back" onclick="go({view:'library'})">‹ Voltar</button><div class="loading">Carregando…</div></div>`;
  if (state.error) return `<div class="wrap"><button class="back" onclick="go({view:'library'})">‹ Voltar</button><div class="err">${esc(state.error)}</div></div>`;
  const m = state.manga; const pr = progress[m.id];

  const chapters = m.chapters.length ? m.chapters.map((c, i) => {
    const current = pr && pr.chIdx === i;
    return `<button class="ch-item ${pr && pr.chIdx > i ? "read" : ""}" onclick="openReader(${i},${current ? pr.page : 1})">
      <div class="ch-num">${c.number === "—" ? "Único" : "Cap " + c.number}</div>
      <div class="ch-main"><div class="t">${esc(c.title) || "Capítulo " + c.number}</div>
        <div class="s">${c.pages} págs${c.group ? " · " + esc(c.group) : ""}${current ? ` · parou na pág. ${pr.page}` : ""}</div></div>
      <div class="ch-go">›</div></button>`;
  }).join("") : `<div class="empty">Nenhum capítulo em pt-br disponível para este título.</div>`;

  const ctaCh = pr ? pr.chIdx : 0, ctaPage = pr ? pr.page : 1;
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
        ${m.chapters.length ? `<button class="btn-primary" onclick="openReader(${ctaCh},${ctaPage})">${pr ? "Continuar · Cap " + pr.chNumber : "Começar a ler"}</button>` : ""}
        <button class="btn-ghost ${isFav(m.id) ? "" : ""}" onclick="favCard('${m.id}')" title="favoritar">${isFav(m.id) ? "♥" : "♡"}</button>
      </div>
      <div class="sec-title">Capítulos · ${m.chapters.length}</div>
      <div class="ch-list">${chapters}</div>
    </div>
  </div>`;
}

/* -------- leitor -------- */
function renderReader() {
  const m = state.manga, ch = m.chapters[state.chIdx];
  const hide = state.uiHidden ? "hide" : "";
  const topBar = `<div class="reader-bar top ${hide}">
    <button class="rb-back" onclick="go({view:'detail'})">‹</button>
    <div class="rb-title"><div class="t">${esc(m.titlePt)}</div>
      <div class="s">Cap ${ch.number}${ch.title ? " · " + esc(ch.title) : ""}</div></div>
    <button class="mode-btn" onclick="toggleMode()">${state.mode === "vertical" ? "↕ Rolagem" : "⇄ Página"}</button>
  </div>`;

  if (state.loading) { app.innerHTML = `<div class="reader">${topBar}<div class="reader-loading"><div><div class="spinner"></div>Carregando páginas…</div></div></div>`; return; }
  if (state.error) { app.innerHTML = `<div class="reader">${topBar}<div class="reader-loading"><div class="err">${esc(state.error)}</div></div></div>`; return; }

  if (state.mode === "vertical") {
    const imgs = state.pages.map((p) => `<img src="${p}" loading="lazy" alt="">`).join("");
    const next = state.chIdx + 1, hasNext = next < m.chapters.length;
    app.innerHTML = `<div class="reader">${topBar}
      <div class="vertical" id="vs" onclick="toggleUI()" onscroll="onVScroll()">
        ${imgs}
        <div class="chapter-end"><div class="big">Fim do capítulo ${ch.number}</div>
          <div class="sm">${hasNext ? "Pronto pro próximo?" : "Último capítulo disponível."}</div>
          ${hasNext ? `<button class="next-btn" onclick="openReader(${next},1)">Próximo capítulo ›</button>`
                    : `<button class="next-btn" onclick="go({view:'detail'})">Voltar aos detalhes</button>`}
        </div></div></div>`;
    return;
  }

  // paginado
  const total = state.pages.length, p = Math.min(state.page, total), pct = total ? Math.round(p / total * 100) : 0;
  const rtl = state.mode === "paged-rtl";
  app.innerHTML = `<div class="reader">${topBar}
    <div class="paged">
      <div class="tapzone ${rtl ? "right" : "left"}" onclick="turn(-1)"></div>
      <div class="tapzone ${rtl ? "left" : "right"}" onclick="turn(1)"></div>
      <div onclick="toggleUI()" style="max-height:100%">${total ? `<img src="${state.pages[p - 1]}" alt="">` : ""}</div>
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
window.toggleUI = () => go({ uiHidden: !state.uiHidden });
window.toggleMode = () => {
  const order = ["paged-rtl", "paged-ltr", "vertical"];
  state.mode = order[(order.indexOf(state.mode) + 1) % order.length];
  state.page = 1; render();
};
let vsT;
window.onVScroll = () => {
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
