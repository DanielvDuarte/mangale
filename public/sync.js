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

  async function login() {
    const provider = new firebase.auth.GoogleAuthProvider();
    try {
      await auth.signInWithPopup(provider);
    } catch (e) {
      if (e.code === "auth/popup-closed-by-user" || e.code === "auth/cancelled-popup-request") return;
      if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") {
        return auth.signInWithRedirect(provider);
      }
      alert("Não foi possível entrar: " + (e.message || e.code));
    }
  }

  function menu() {
    if (!user) return;
    if (confirm(`Conectado como ${user.email}.\n\nSair desta conta? (seus dados continuam salvos na nuvem)`)) auth.signOut();
  }

  function btnHTML() {
    if (!ready) return "";
    if (!user) return `<button class="login-btn" onclick="MangaSync.login()">Entrar com Google</button>`;
    const photo = user.photoURL ? `<img src="${user.photoURL}" alt="" referrerpolicy="no-referrer">` : "";
    return `<button class="user-btn" onclick="MangaSync.menu()" title="${(user.email || "").replace(/"/g, "")}">${photo}<span>☁</span></button>`;
  }

  window.MangaSync = { login, menu, btnHTML, push: schedulePush };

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
