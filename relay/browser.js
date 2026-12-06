// relay/browser.js (novo)
import { chromium } from 'playwright';

let browser;

async function getBrowser() {
  if (!browser) {
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
    });
  }
  return browser;
}

export async function fetchChapterHtml(url) {
  const b = await getBrowser();
  const context = await b.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    locale: 'pt-BR',
    viewport: { width: 1366, height: 768 },
  });
  const page = await context.newPage();

  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });

    // Espera o Cloudflare sumir (título muda ou some o challenge)
    await page.waitForFunction(() => {
      return !document.title.includes('Just a moment') &&
             !document.title.includes('Attention Required') &&
             !document.body.innerText.includes('Checking your browser');
    }, { timeout: 30000 });

    // Opcional: espera o pdfUrl aparecer no HTML
    await page.waitForFunction(() => {
      return document.documentElement.innerHTML.includes('pdfUrl');
    }, { timeout: 15000 }).catch(() => {});

    const html = await page.content();
    return html;
  } finally {
    await context.close();
  }
}