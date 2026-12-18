// 使い方: node render.js <url> <out.json>
// Playwright で表示後の HTML・タイトル・リンクを取る（JavaScript で表示されるページ用）
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const [url, out] = process.argv.slice(2);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) research-textmining-bot (student project; low-rate)',
    locale: 'ja-JP',
  });
  const page = await ctx.newPage();
  let result = { url, ok: false };
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    try { await page.waitForLoadState('networkidle', { timeout: 12000 }); } catch (e) {}
    await page.waitForTimeout(1500);
    const status = resp ? resp.status() : 0;
    const ctype = resp ? (resp.headers()['content-type'] || '') : '';
    const data = await page.evaluate(() => ({
      title: document.title,
      h1: (document.querySelector('h1') || {}).innerText || '',
      html: document.documentElement.outerHTML,
      links: Array.from(document.querySelectorAll('a[href]')).map(a => ({ href: a.href, text: (a.innerText || a.getAttribute('aria-label') || a.title || '').trim().slice(0, 120) })),
    }));
    result = { url, final_url: page.url(), status, ctype, ok: status >= 200 && status < 400, ...data };
  } catch (e) {
    result = { url, ok: false, error: String(e) };
  }
  fs.writeFileSync(out, JSON.stringify(result));
  await browser.close();
})();
