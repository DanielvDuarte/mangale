// relay/browser.js — busca o HTML de páginas protegidas pelo "não sou um robô" (Cloudflare Turnstile)
// usando um Chrome REAL com perfil PERSISTENTE.
//
// Ideia: o Cloudflare confia em um navegador de verdade. O cookie de liberação (cf_clearance) fica
// salvo no perfil e é reaproveitado nas próximas buscas. Quando a verificação aparecer, RESOLVA uma
// vez na janela que abre no PC — depois o relay reutiliza a liberação até o cookie expirar (aí pede
// de novo). Não é um "resolvedor" automático de Turnstile; é o reuso da sua própria sessão.
//
// Requer, na máquina do relay:
//   npm i playwright@1.60.0            (versão compatível com Node 18)
//   npx playwright install chromium
//   e o Google Chrome instalado (usa o canal "chrome"; cai no Chromium do Playwright se não achar).

import path from "node:path";
import os from "node:os";

let ctx;        // BrowserContext persistente — mantém os cookies entre as buscas
let launching;  // garante que só um navegador abre por vez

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
