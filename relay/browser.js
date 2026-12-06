// relay/browser.js — busca o HTML de páginas protegidas pelo "não sou um robô" (Cloudflare Turnstile)
// usando um Chrome REAL com perfil PERSISTENTE, e BLOQUEANDO anúncios/redirecionamentos.
//
// Ideia: o Cloudflare confia num navegador de verdade. O cookie de liberação (cf_clearance) fica no
// perfil e é reaproveitado. Quando a verificação aparecer, RESOLVA uma vez na janela que abre no PC;
// depois o relay reutiliza até o cookie expirar. Não é um resolvedor automático de Turnstile.
//
// As páginas de capítulo do MangaDash têm anúncios que abrem pop-ups e redirecionam a aba. Como o
// perfil do relay não tem bloqueador, filtramos aqui: só deixamos a página NAVEGAR para o próprio
// MangaDash e o Cloudflare; pop-ups são fechados. Scripts/CSS/imagens passam, para o capítulo montar.
//
// Requer, na máquina do relay:
//   npm i playwright@1.60.0            (versão compatível com Node 18)
//   npx playwright install chromium
//   e o Google Chrome instalado (usa o canal "chrome"; cai no Chromium do Playwright se não achar).

import path from "node:path";
import os from "node:os";

let ctx;        // BrowserContext persistente — mantém os cookies entre as buscas
let launching;  // garante que só um navegador abre por vez

const liberado = (host) =>
  /(^|\.)mangadash\.net$/i.test(host) || /(^|\.)cloudflare\.com$/i.test(host);

async function getContext() {
  if (ctx) return ctx;
  if (!launching) {
    launching = (async () => {
      const { chromium } = await import("playwright");
      const userDataDir = path.join(os.homedir(), ".mangale-relay-chrome"); // perfil só do relay (não mexe no seu Chrome)
      const opts = {
        headless: false, // visível: você resolve a verificação uma vez, quando ela aparecer
        viewport: { width: 1280, height: 800 },
        locale: "pt-BR",
        args: ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check"],
      };
      let c;
      try {
        c = await chromium.launchPersistentContext(userDataDir, { ...opts, channel: "chrome" }); // Chrome instalado
      } catch {
        c = await chromium.launchPersistentContext(userDataDir, opts); // sem Chrome: usa o Chromium do Playwright
      }
      // Deixa passar SÓ o MangaDash e o Cloudflare (Turnstile); corta todo o resto — inclusive os
      // scripts de anúncio que redirecionavam a aba. Seguro: o pdfUrl vem no HTML do capítulo, não
      // depende de script de terceiro. (data:/blob:/about: passam.)
      await c.route("**/*", (route) => {
        const u = route.request().url();
        if (!/^https?:/i.test(u)) return route.continue();
        let host = "";
        try { host = new URL(u).hostname; } catch { /* url estranha */ }
        return liberado(host) ? route.continue() : route.abort();
      });
      c.on("close", () => { ctx = null; });
      ctx = c;
      return c;
    })();
  }
  try { return await launching; } finally { launching = null; }
}

// Busca o HTML já liberado. Espera até 2 min pelo conteúdo real (pdfUrl), dando tempo de você
// resolver a verificação na janela caso ela apareça. Se não aparecer, devolve o que tiver.
export async function fetchChapterHtml(url) {
  const c = await getContext();
  const page = await c.newPage();
  page.on("popup", (p) => p.close().catch(() => {})); // fecha pop-unders de anúncio
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page
      .waitForFunction(() => document.documentElement.innerHTML.includes("pdfUrl"), { timeout: 120000 })
      .catch(() => {});
    return await page.content();
  } finally {
    await page.close().catch(() => {});
  }
}
