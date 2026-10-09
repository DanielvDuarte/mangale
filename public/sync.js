/* MangáLê — sincronização de favoritos e "continuar lendo" entre aparelhos.
   Login com Google (Firebase Auth) + um documento por usuário no Firestore: users/{uid}.
   Só liga se window.FIREBASE_CONFIG estiver preenchido (firebase-config.js); sem isso o app
   segue 100% local, como antes. Mesclagem item a item: vence o `ts` mais recente. */

(function () {
  const cfg = window.FIREBASE_CONFIG;
  if (!cfg || !cfg.apiKey) return;

  const V = "10.12.2";
  const SDK = ["app", "auth", "firestore"].map((m) => `https://www.gstatic.com/firebasejs/${V}/firebase-${m}-compat.js`);
  const load = (src) => new Promise((ok, ko) => {
    const s = document.createElement("script");
    s.src = src; s.onload = ok; s.onerror = () => ko(new Error("falha ao carregar " + src));
    document.head.appendChild(s);
  });

  let auth, db, user = null, ready = false, unsub = null, pushTimer = null;

  // JSON com chaves ordenadas: compara conteúdo sem depender da ordem (evita laço de gravações)
  const canon = (o) => JSON.stringify(o, (_, v) => (v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
  const clean = (o) => JSON.parse(JSON.stringify(o || {})); // Firestore não aceita undefined
  const docRef = () => db.collection("users").doc(user.uid);
  const rerender = () => window.MangaData.rerender();

  function startListening() {
    stopListening();
    unsub = docRef().onSnapshot((snap) => {
      if (snap.metadata.hasPendingWrites) return; // eco da nossa própria gravação
      const remote = snap.exists ? snap.data() : {};
      if (window.MangaData.applyRemote({ favs: remote.favs, progress: remote.progress })) rerender();
      // se o local tem algo que o remoto ainda não tem (ex.: 1º login com dados locais), envia
      const d = window.MangaData.get();
      if (canon(d.favs) !== canon(remote.favs || {}) || canon(d.progress) !== canon(remote.progress || {})) schedulePush();
    }, (err) => console.warn("[sync] leitura falhou:", err.message));
  }
  function stopListening() { if (unsub) { unsub(); unsub = null; } }

  function schedulePush() {
    if (!user) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(doPush, 2500); // agrupa várias mudanças (ex.: virar páginas)
  }

  // transação: lê o remoto, mescla com o local e grava — dois aparelhos não se sobrescrevem
  async function doPush() {
    if (!user) return;
    try {
      const ref = docRef();
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const remote = snap.exists ? snap.data() : {};
        const d = window.MangaData.get(), M = window.MangaData.mergeMaps;
        tx.set(ref, { favs: clean(M(remote.favs, d.favs)), progress: clean(M(remote.progress, d.progress)), updatedAt: Date.now() });
      });
    } catch (e) { console.warn("[sync] gravação falhou:", e.message); }
  }

  const esc = (t) => String(t || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // select_account: sempre deixa escolher a conta (em vez de reaproveitar a última automaticamente)
  async function login() {
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    try {
      await auth.signInWithPopup(provider);
      closeMenu();
    } catch (e) {
      if (e.code === "auth/popup-closed-by-user" || e.code === "auth/cancelled-popup-request") return;
      if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") {
        return auth.signInWithRedirect(provider);
      }
      if (e.code === "auth/unauthorized-domain") {
        return alert(`Este endereço (${location.hostname}) não está autorizado no Firebase.\n\n` +
          `Firebase Console → Authentication → Settings → Authorized domains → Add domain → ${location.hostname}`);
      }
      alert("Não foi possível entrar: " + (e.message || e.code));
    }
  }

  async function logout() {
    closeMenu();
    clearTimeout(pushTimer);
    try { await doPush(); } catch (_) {} // garante que o que ficou pendente foi para a nuvem
    await auth.signOut();
  }

  function closeMenu() { document.getElementById("acct-ov")?.remove(); }

  function menu() {
    if (!user) return;
    closeMenu();
    const ov = document.createElement("div");
    ov.id = "acct-ov"; ov.className = "acct-ov";
    ov.onclick = (e) => { if (e.target === ov) closeMenu(); };
    const photo = user.photoURL ? `<img src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer">` : `<div class="acct-ph">☁</div>`;
    ov.innerHTML = `<div class="acct-card" role="dialog" aria-label="Conta">
      <div class="acct-head">${photo}<div class="acct-who">
        <b>${esc(user.displayName || "Conta Google")}</b><span>${esc(user.email)}</span></div></div>
      <p class="acct-note">☁ Favoritos e “continuar lendo” sincronizados com esta conta.</p>
      <button class="acct-act" onclick="MangaSync.login()">Trocar de conta</button>
      <button class="acct-act danger" onclick="MangaSync.logout()">Sair</button>
      <button class="acct-act ghost" onclick="MangaSync.closeMenu()">Fechar</button>
    </div>`;
    document.body.appendChild(ov);
  }

  function btnHTML() {
    if (!ready) return "";
    if (!user) return `<button class="login-btn" onclick="MangaSync.login()">Entrar com Google</button>`;
    const photo = user.photoURL ? `<img src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer">` : "";
    return `<button class="user-btn" onclick="MangaSync.menu()" title="${esc(user.email)}">${photo}<span>${esc((user.displayName || user.email || "Conta").split(/[ @]/)[0])}</span></button>`;
  }

  // token de login para ações de dono no servidor (ex.: guardar uma obra inteira no Drive); null se não estiver logado
  const token = async () => (user ? user.getIdToken() : null);

  window.MangaSync = { login, logout, menu, closeMenu, btnHTML, push: schedulePush, token };

  (async () => {
    try {
      for (const src of SDK) await load(src);
      firebase.initializeApp(cfg);
      auth = firebase.auth();
      db = firebase.firestore();
      auth.onAuthStateChanged((u) => {
        user = u; ready = true;
        if (u) startListening(); else stopListening();
        rerender();
      });
    } catch (e) { console.warn("[sync] desativada:", e.message); }
  })();
})();
