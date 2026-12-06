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
  fetched: 0,              // quantos itens já foram pedidos ao servidor (deslocamento da próxima página)
  loadingMore: false,
  moreErr: null,
  home: null,              // faixas da tela principal (/api/home)
  searching: false,        // buscando (a lista de obras); `loading` é só da tela de detalhe/leitor
  searchErr: null,
  genresOpen: false,       // menu de gêneros expandido
  libScroll: 0,            // rolagem da biblioteca, para voltar ao mesmo ponto depois de abrir uma obra
  restoreScroll: null,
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
  else favs[m.id] = { id: m.id, titlePt: m.titlePt, titleEn: m.titleEn, titleOriginal: m.titleOriginal, cover: m.cover, type: m.type, ts: Date.now() };
  write(FKEY, favs); changed();
}
function setProgress(id, chIdx, chNumber, page) {
  const m = state.manga;
  // guarda título/capa junto, pra montar "Continuar lendo" na página principal
  const meta = m && m.id === id ? { titlePt: m.titlePt, titleEn: m.titleEn, titleOriginal: m.titleOriginal, cover: m.cover, type: m.type } : {};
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
window.setGenre = (id) => { state.genre = id; state.adult = false; if (state.tab !== "buscar") state.tab = "buscar"; refreshLibrary(); };
window.setAdult = () => {
  if (state.adult) { state.adult = false; return refreshLibrary(); }
  let ok = false; try { ok = localStorage.getItem(ADULT_KEY) === "1"; } catch {}
  if (!ok) {
    if (!confirm("Conteúdo adulto (+18): erótico/hentai. Você confirma que tem 18 anos ou mais?")) return;
    try { localStorage.setItem(ADULT_KEY, "1"); } catch {}
  }
  state.adult = true; state.genre = ""; state.tab = "buscar"; refreshLibrary();
};
window.toggleGenres = () => { state.genresOpen = !state.genresOpen; paintFilters(); };
async function loadTags() { try { state.tags = (await api("/api/tags")).tags || []; if (state.view === "library") paintFilters(); } catch { /* sem menu de gêneros: o app segue normal */ } }
const inCat = (type) => !state.cat || type === CAT_TYPE[state.cat];
window.setCat = (c) => { state.cat = c; if (state.tab === "buscar") refreshLibrary(); else render(); };

// Logo / "Início": volta para a tela principal com tudo limpo (populares, sem filtros).
window.goHome = () => {
  state.query = ""; state.cat = ""; state.genre = ""; state.adult = false; state.tab = "buscar";
  state.restoreScroll = null; state.view = "library";
  render(); window.scrollTo({ top: 0 });
  doSearch(); loadHome();
};
window.backToLibrary = () => { state.restoreScroll = state.libScroll; go({ view: "library" }); };

/* -------- busca: atualiza só a área de resultados (não perde o foco da caixa) + rolagem infinita -------- */
let searchSeq = 0;
function refreshLibrary() { if (state.view !== "library") state.view = "library"; if (!document.getElementById("results")) render(); doSearch(); }

async function doSearch() {
  const seq = ++searchSeq;
  Object.assign(state, { searching: true, searchErr: null, results: [], total: 0, fetched: 0, loadingMore: false, moreErr: null });
  paintResults();
  try {
    const { results, total } = await api(`/api/search?q=${encodeURIComponent(state.query)}${catQ()}`);
    if (seq !== searchSeq) return; // chegou depois de uma busca mais nova: descarta
    Object.assign(state, { results, total, fetched: results.length, searching: false });
  } catch (e) {
    if (seq !== searchSeq) return;
    Object.assign(state, { searching: false, searchErr: e.message });
  }
  paintResults();
}

async function loadMore() {
  if (state.loadingMore || state.searching || state.fetched >= state.total) return;
  const seq = searchSeq;
  Object.assign(state, { loadingMore: true, moreErr: null }); paintEnd();
  try {
    const { results, total } = await api(`/api/search?q=${encodeURIComponent(state.query)}&offset=${state.fetched}${catQ()}`);
    if (seq !== searchSeq) return;
    const seen = new Set(state.results.map((m) => m.id));
    const fresh = results.filter((m) => !seen.has(m.id));
    state.results.push(...fresh);
    state.fetched += results.length;
    state.total = results.length ? total : state.fetched; // página vazia: acabou (evita loop)
    document.getElementById("grid")?.insertAdjacentHTML("beforeend", fresh.map((m) => cardHTML(m)).join(""));
  } catch (e) { if (seq === searchSeq) state.moreErr = e.message; }
  if (seq === searchSeq) { state.loadingMore = false; paintEnd(); }
}
window.loadMore = loadMore;

// Sentinela no fim da lista: ao chegar perto dele (a 700 px), carrega a próxima página sozinho.
const endObserver = "IntersectionObserver" in window
  ? new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) loadMore(); }, { rootMargin: "0px 0px 700px 0px" })
  : null;
function watchEnd() {
  endObserver?.disconnect();
  const el = document.getElementById("end");
  if (el && !state.moreErr && state.fetched < state.total) endObserver?.observe(el);
}

// Fonte escolhida à mão por obra (senão o servidor usa a que tiver mais capítulos).
const SKEY = "mangale_source_v1";
const forcedSource = (id) => read(SKEY)[id] || null;

async function openDetail(id, source, keepOrder, refresh) {
  const force = source === undefined ? forcedSource(id) : source; // "" = voltar ao automático
  clearInterval(driveTimer);
  if (state.view === "library") state.libScroll = window.scrollY;
  go({ view: "detail", loading: true, error: null, manga: null, drive: null, chOrder: keepOrder ? state.chOrder : null });
  if (!keepOrder && !refresh) window.scrollTo(0, 0);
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
  if (state.tab === "favoritos") return render();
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
  clearInterval(heroTimer);
  if (state.view === "reader") return renderReader();
  const favN = Object.values(live(favs)).length;
  const nav = (k, l, fn) => `<button class="nav-link ${state.view === "library" && state.tab === k ? "active" : ""}" onclick="${fn}">${l}</button>`;
  let html = `<header class="topbar">
    <button class="logo" onclick="goHome()" title="Ir para a tela principal" aria-label="MangáLê — tela principal"><img class="logo-img" src="/icons/favicon-48.png" alt=""><span>MANGÁ<b>LÊ</b></span></button>
    <nav class="nav">${nav("buscar", "Início", "goHome()")}${nav("favoritos", `Favoritos${favN ? ` <i>${favN}</i>` : ""}`, "switchTab('favoritos')")}</nav>
    <div class="spacer"></div>
    <button class="refresh-top" onclick="softRefresh()" title="Atualizar esta tela" aria-label="Atualizar esta tela">↻</button>
    ${window.MangaSync?.btnHTML() || ""}${installBtnHTML()}
  </header>`;
  html += state.view === "detail" ? renderDetail() : renderLibrary();
  app.innerHTML = html;
  if (state.view === "library") {
    const q = document.getElementById("q");
    if (q) q.value = state.query;
    heroStart(); watchEnd();
    if (state.restoreScroll != null) { const y = state.restoreScroll; state.restoreScroll = null; window.scrollTo(0, y); }
  }
}

/* -------- card -------- */
// Título principal em português; embaixo, em letra pequena, o nome em inglês e o original.
const subtitulo = (m) => [m.titleEn, m.titleOriginal].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" · ");

function cardHTML(m, extra = "") {
  const cover = m.cover
    ? `<img src="${m.cover}" loading="lazy" alt="">`
    : `<div style="position:absolute;inset:0;display:grid;place-items:center;color:#667">sem capa</div>`;
  const badge = (m.type || "hq").toLowerCase();
  const sub = subtitulo(m);
  return `<div class="card">
    <button class="cover" onclick="openDetail('${m.id}')" aria-label="${esc(m.titlePt)}">
      ${cover}<span class="badge ${badge}">${m.type || "HQ"}</span>
    </button>
    <button class="fav ${isFav(m.id) ? "on" : ""}" data-fav="${m.id}" onclick="favCard('${m.id}')" aria-label="favoritar">${isFav(m.id) ? "♥" : "♡"}</button>
    <button class="meta" onclick="openDetail('${m.id}')">
      <div class="pt">${esc(m.titlePt)}</div>${sub ? `<div class="og">${esc(sub)}</div>` : ""}
    </button>${extra}
  </div>`;
}
window.favCard = (id) => {
  const m = state.results.find((x) => x.id === id) || homeAll().find((x) => x.id === id) || live(favs)[id] || (state.manga?.id === id ? state.manga : null);
  if (!m) return;
  toggleFav(m);
  // atualiza só os corações (sem redesenhar a tela e perder a posição da rolagem)
  document.querySelectorAll(`[data-fav="${id}"]`).forEach((b) => { b.classList.toggle("on", isFav(id)); b.textContent = isFav(id) ? "♥" : "♡"; });
  if (state.view === "library" && state.tab === "favoritos") render();
  else if (state.view === "detail") render();
  else document.querySelectorAll(".nav-link i").forEach((i) => (i.textContent = Object.values(live(favs)).length));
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
      <button class="meta" onclick="openDetail('${id}')">
        <div class="pt">${esc(p.titlePt)}</div><div class="og">Cap ${esc(String(p.chNumber))} · pág. ${p.page}</div>
      </button>
    </div>`;
  }).join("");
  return `<section class="recent">${secHead("clock", "Continuar lendo", "De onde você parou")}<div class="rail">${items}</div></section>`;
}

/* -------- carrossel de destaques (as obras mais populares) -------- */
const HERO_N = 5;
let heroTimer = null, heroIdx = 0;
const heroOn = () => state.tab === "buscar" && !state.query && !state.genre && !state.adult && !state.searching && state.results.length >= 3;

function heroHTML() {
  const list = state.results.slice(0, HERO_N);
  const slides = list.map((m, i) => {
    const sub = subtitulo(m);
    return `<article class="slide ${i === 0 ? "on" : ""}">
      <div class="slide-bg" style="background-image:url('${m.cover || ""}')"></div>
      <div class="slide-body">
        <div class="slide-meta"><span class="badge ${(m.type || "hq").toLowerCase()}">${m.type || "HQ"}</span>${m.status ? `<span class="pill">${traduzStatus(m.status)}</span>` : ""}${m.year ? `<span class="pill ghost">${m.year}</span>` : ""}</div>
        <h2 class="slide-title">${esc(m.titlePt)}</h2>
        ${sub ? `<div class="slide-sub">${esc(sub)}</div>` : ""}
        ${m.description ? `<p class="slide-desc">${esc(m.description)}</p>` : ""}
        <div class="slide-cta">
          <button class="btn-white" onclick="openDetail('${m.id}')">LER AGORA</button>
          <button class="btn-glass" onclick="openDetail('${m.id}')">DETALHES</button>
        </div>
      </div>
      ${m.cover ? `<button class="slide-cover" onclick="openDetail('${m.id}')" aria-label="${esc(m.titlePt)}"><img src="${m.cover}" alt=""></button>` : ""}
    </article>`;
  }).join("");
  const dots = list.map((_, i) => `<button class="dot ${i === 0 ? "on" : ""}" onclick="heroGo(${i})" aria-label="Destaque ${i + 1}"></button>`).join("");
  return `<section class="hero" id="hero" aria-label="Destaques">${slides}<div class="hero-nav"><span class="hero-count">01 / ${String(list.length).padStart(2, "0")}</span><div class="dots">${dots}</div></div></section>`;
}
window.heroGo = (i) => {
  const hero = document.getElementById("hero"); if (!hero) return;
  const n = hero.querySelectorAll(".slide").length; heroIdx = (i + n) % n;
  hero.querySelectorAll(".slide").forEach((s, k) => s.classList.toggle("on", k === heroIdx));
  hero.querySelectorAll(".dot").forEach((d, k) => d.classList.toggle("on", k === heroIdx));
  hero.querySelector(".hero-count").textContent = `${String(heroIdx + 1).padStart(2, "0")} / ${String(n).padStart(2, "0")}`;
};
function heroStart() {
  clearInterval(heroTimer); heroIdx = 0;
  if (!document.getElementById("hero")) return;
  heroTimer = setInterval(() => { if (!document.hidden) heroGo(heroIdx + 1); }, 7000);
}

/* -------- cabeçalhos de seção (ícone + título + subtítulo) e faixas da tela principal -------- */
const ICONS = {
  bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/>',
  star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>',
  fire: '<path d="M12 22c4 0 7-2.7 7-6.5 0-3-2-5-3.5-6.5C14.500 7.500 14 5.500 14 3c-3 2-6 5.500-6 9.500-1-.5-1.500-1.500-1.500-3C5 11 5 13 5 15.500 5 19.300 8 22 12 22z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
};
const secHead = (icon, title, sub) => `<div class="sec-head"><span class="sec-ico"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[icon]}</svg></span><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ""}</div></div>`;

window.railScroll = (btn, dir) => { const r = btn.parentElement.querySelector(".rail"); r.scrollBy({ left: dir * r.clientWidth * 0.85, behavior: "smooth" }); };
const homeAll = () => (state.home ? [...state.home.updates, ...state.home.trending, ...state.home.rated] : []);
const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!(s >= 0)) return "";
  if (s < 3600) return Math.max(1, Math.floor(s / 60)) + " min";
  if (s < 86400) return Math.floor(s / 3600) + " h";
  if (s < 2592000) return Math.floor(s / 86400) + " d";
  return fmtDate(iso);
};
const updExtra = (m) => `<button class="upd" onclick="openDetail('${m.id}')"><b>Cap. ${esc(String(m.latestChapter))}</b><span>${m.latestDate ? ago(m.latestDate) : ""}</span></button>`;
const railHTML = (icon, title, sub, list, extra) => list.length
  ? `<section class="rail-sec">${secHead(icon, title, sub)}<div class="rail-wrap"><button class="rail-arrow left" onclick="railScroll(this,-1)" aria-label="Anterior">‹</button><div class="rail big">${list.map((m) => cardHTML(m, extra ? extra(m) : "")).join("")}</div><button class="rail-arrow right" onclick="railScroll(this,1)" aria-label="Próximo">›</button></div></section>` : "";

// Só aparece na tela principal sem busca/filtros (as faixas ignoram o filtro de tipo, então somem quando ele está ligado).
function homeHTML() {
  if (state.tab !== "buscar" || state.query || state.genre || state.adult) return "";
  let out = recentHTML();
  const h = state.home;
  if (h && !state.cat) {
    out += railHTML("bolt", "Últimas atualizações", "Novos capítulos em português", h.updates, updExtra);
    out += railHTML("fire", "Em alta na semana", "Mais seguidas entre as que receberam capítulo nos últimos 7 dias", h.trending);
    out += railHTML("star", "Mais bem avaliados", "As notas mais altas dos leitores", h.rated);
  }
  return out;
}
function paintHome() { const el = document.getElementById("home-slot"); if (el) el.innerHTML = homeHTML(); }
async function loadHome() {
  try { state.home = await api("/api/home"); if (state.view === "library") paintHome(); } catch { /* sem faixas: o resto da tela segue normal */ }
}

/* -------- biblioteca -------- */
const GENRES_VISIBLE = 12;
function filtersHTML() {
  const cats = `<div class="seg" role="group" aria-label="Tipo">${CATS.map(([k, l]) => `<button class="${state.cat === k ? "on" : ""}" onclick="setCat('${k}')">${l}</button>`).join("")}</div>`;
  if (state.tab !== "buscar" || !state.tags.length) return cats;
  const shown = state.tags.filter((t, i) => state.genresOpen || i < GENRES_VISIBLE || t.id === state.genre);
  const hidden = state.tags.length - shown.length;
  return `${cats}
    <div class="genres" role="group" aria-label="Gêneros">
      <button class="chipbtn ${!state.genre && !state.adult ? "on" : ""}" onclick="setGenre('')">Todos</button>
      ${shown.map((t) => `<button class="chipbtn ${state.genre === t.id ? "on" : ""}" onclick="setGenre('${t.id}')">${esc(t.name)}</button>`).join("")}
      <button class="chipbtn adult ${state.adult ? "on" : ""}" onclick="setAdult()" title="Conteúdo adulto">+18</button>
      ${state.tags.length > GENRES_VISIBLE ? `<button class="chipbtn more" onclick="toggleGenres()">${state.genresOpen ? "Menos ▴" : `Mais gêneros ▾`}</button>` : ""}
    </div>`;
}
function paintFilters() { const el = document.getElementById("filters"); if (el) el.innerHTML = filtersHTML(); }

// Fim da lista: carregando / erro / "carregar mais" (reserva, caso a rolagem automática falhe) / fim.
function endHTML() {
  if (state.loadingMore) return `<div class="end-msg"><div class="spinner sm"></div>Carregando mais obras…</div>`;
  if (state.moreErr) return `<div class="end-msg">Não deu para carregar mais. <button class="retry-btn" onclick="loadMore()">↻ Tentar de novo</button></div>`;
  if (state.fetched < state.total) return `<button class="more-btn" onclick="loadMore()">Carregar mais</button>`;
  return state.results.length > 6 ? `<div class="end-msg dim">Você chegou ao fim ✦</div>` : "";
}
function paintEnd() { const el = document.getElementById("end"); if (el) { el.innerHTML = endHTML(); watchEnd(); } }

function sectionTitle() {
  if (state.query) return `Resultados para “${esc(state.query)}”`;
  if (state.adult) return "Conteúdo +18";
  const g = state.tags.find((t) => t.id === state.genre);
  if (g) return esc(g.name);
  return "Obras populares";
}

function resultsHTML() {
  if (state.tab === "favoritos") {
    const favList = Object.values(live(favs)), list = favList.filter((f) => inCat(f.type));
    return `${secHead("heart", "Seus favoritos", "Obras que você marcou com ♥")}<div class="grid">${list.length ? list.map((m) => cardHTML(m)).join("") : favList.length ? `<div class="empty">Nenhum favorito nesta categoria.</div>` : `<div class="empty">Nenhum favorito ainda ♡<br>Toque no coração em qualquer obra.</div>`}</div>`;
  }
  let out = "";
  if (state.searchErr) out += `<div class="err">${esc(state.searchErr)}${retryButtons()}</div>`;
  if (state.searching) {
    return out + `<div class="grid skeleton">${Array.from({ length: 12 }, () => `<div class="card"><div class="cover sk"></div><div class="sk line"></div><div class="sk line short"></div></div>`).join("")}</div><div class="end-msg dim">Buscando…${slowHint()}</div>`;
  }
  if (!state.results.length) return out + (state.searchErr ? "" : `<div class="grid"><div class="empty">${state.query ? "Nada encontrado 🔍<br>Tente outro nome." : "Nenhuma obra encontrada."}</div></div>`);
  const list = heroOn() ? state.results.slice(HERO_N) : state.results;
  out += secHead(state.query ? "search" : "fire", sectionTitle(), state.query ? `${state.total} obra${state.total === 1 ? "" : "s"} encontrada${state.total === 1 ? "" : "s"}` : "Mais seguidas pelos leitores");
  out += `<div class="grid" id="grid">${list.map((m) => cardHTML(m)).join("")}</div><div id="end">${endHTML()}</div>`;
  return out;
}
const heroSlotHTML = () => (heroOn() ? heroHTML() : "");
function paintResults() {
  const box = document.getElementById("results");
  if (!box) { if (state.view === "library") render(); return; }
  box.innerHTML = resultsHTML();
  const slot = document.getElementById("hero-slot"); if (slot) slot.innerHTML = heroSlotHTML();
  paintHome();
  paintFilters(); heroStart(); watchEnd();
}

function renderLibrary() {
  return `<main class="wrap">
    <div id="hero-slot">${state.tab === "buscar" ? heroSlotHTML() : ""}</div>
    ${state.tab === "buscar" ? `<form class="search" onsubmit="event.preventDefault();submitSearch(document.getElementById('q').value)" role="search">
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input id="q" type="search" enterkeyhint="search" autocomplete="off" placeholder="Buscar mangá, manhwa ou manhua…" oninput="typeSearch(this.value)">
    </form>` : ""}
    <section class="filters" id="filters">${filtersHTML()}</section>
    <div id="home-slot">${homeHTML()}</div>
    <div id="results">${resultsHTML()}</div>
    <div class="foot"><button class="linkbtn" onclick="reloadApp()">↻ Recarregar o app (baixa a versão mais nova)</button> · <a class="linkbtn" href="/privacidade" target="_blank" rel="noopener">Privacidade</a></div>
  </main>`;
}
// Busca enquanto digita (espera 450 ms de pausa) ou ao apertar Enter.
let typeT;
window.typeSearch = (v) => {
  clearTimeout(typeT);
  typeT = setTimeout(() => { const q = v.trim(); if (q !== state.query) { state.query = q; doSearch(); } }, 450);
};
window.submitSearch = (v) => { clearTimeout(typeT); state.query = v.trim(); doSearch(); document.getElementById("q")?.blur(); };
window.switchTab = (t) => {
  state.tab = t;
  if (state.view !== "library") state.view = "library";
  if (t === "buscar" && !state.results.length && !state.query) { render(); doSearch(); } // mostra populares
  else { render(); window.scrollTo({ top: 0 }); }
};

/* -------- detalhe -------- */
function renderDetail() {
  if (state.loading) return `<div class="wrap"><button class="back" onclick="backToLibrary()">‹ Voltar</button><div class="loading">Carregando…${slowHint()}</div></div>`;
  if (state.error) return `<div class="wrap"><button class="back" onclick="backToLibrary()">‹ Voltar</button><div class="err">${esc(state.error)}${retryButtons()}</div></div>`;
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
      <div class="muted" style="margin-top:8px">Servidor de leitura:</div>
      <div class="tabs" style="margin:6px 0 0"><button class="tab ${m.source.id === "merged" ? "active" : ""}" onclick="setSource('')">Combinadas</button>${m.sources.map((s) =>
        `<button class="tab ${s.id === m.source.id ? "active" : ""}" onclick="setSource('${s.id}')" title="${s.count} capítulos${s.latestDate ? ` · último em ${fmtDate(s.latestDate)}` : ""}">${esc(s.name)} · até ${s.latest ?? "—"}${s.offline ? " · só Drive" : ""}${latestNum != null && s.latest != null && Number(s.latest) < latestNum ? " ⚠" : ""}</button>`).join("")}${(m.unavailable || []).map((s) =>
        `<button class="tab" disabled>${esc(s.name)} · ${esc(s.reason)}</button>`).join("")}</div>
    </div>` : "";

  const ctaCh = at ? at.idx : 0, ctaPage = at ? at.page : 1;
  const bg = m.cover ? `background-image:url('${m.cover}')` : "";

  return `<div>
    <div class="detail-hero">
      <div class="hero-bg" style="${bg}"></div>
      <button class="back" onclick="backToLibrary()">‹ Voltar</button>
      <div class="hero-row">
        <div class="hero-cover">${m.cover ? `<img src="${m.cover}" alt="">` : ""}</div>
        <div class="hero-info">
          <h1>${esc(m.titlePt)}</h1>
          ${subtitulo(m) ? `<div class="og-title">${subtitulo(m).split(" · ").map((t) => `<span>${esc(t)}</span>`).join("")}</div>` : ""}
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
        <button class="btn-ghost ${isFav(m.id) ? "on" : ""}" onclick="favCard('${m.id}')" title="favoritar">${isFav(m.id) ? "♥" : "♡"}</button>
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
    <button class="rb-logo" onclick="goHome()" title="Menu principal"><img src="/icons/favicon-48.png" alt="MangáLê"></button>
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
loadHome();
