import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const BASE = 'https://twiggy-genie-tu3x.onrender.com';
const ARTIFACT_DIR = 'C:\\Users\\chait\\.gemini\\antigravity\\brain\\32ae1c9b-6dbe-4eb1-994d-be4b059f2cf1';

function findChromePath() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1259/chrome-win64/chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1228/chrome-win64/chrome.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

async function main() {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  const tokRes = await fetch(`${BASE}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
  });
  const { token } = await tokRes.json();

  const browser = await chromium.launch({ headless: true, executablePath: findChromePath() });
  const pageErrors = [];
  const console404s = [];
  try {
    // Desktop
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('response', (r) => {
      if (r.status() >= 400 && !r.url().includes('/favicon')) {
        console404s.push(`${r.status()} ${r.url()}`);
      }
    });

    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.evaluate((t) => window.localStorage.setItem('twiggy_genie_bearer_token', t), token);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('text=What are you craving today?', { timeout: 15000 });
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'prod-welcome-desktop.png') });

    // Developer & MCP panel check
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Developer & MCP' }).click();
    await page.waitForSelector('text=Connected', { timeout: 15000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'prod-developer-desktop.png') });

    // Mobile
    const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobPage = await mobCtx.newPage();
    mobPage.on('pageerror', (e) => pageErrors.push(e.message));
    await mobPage.goto(BASE, { waitUntil: 'networkidle' });
    await mobPage.evaluate((t) => window.localStorage.setItem('twiggy_genie_bearer_token', t), token);
    await mobPage.reload({ waitUntil: 'networkidle' });
    await mobPage.waitForSelector('text=What are you craving today?', { timeout: 15000 });
    const mobileOverflow = await mobPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await mobPage.screenshot({ path: path.join(ARTIFACT_DIR, 'prod-welcome-mobile.png') });
    await mobCtx.close();

    // Verify Developer & MCP shows actual live host (flag mismatch clearly if PUBLIC_APP_URL lacks -tu3x)
    const devText = await page.innerText('body');
    const showsLiveHost = devText.includes('twiggy-genie-tu3x.onrender.com/mcp');
    const showsTypoHost = devText.includes('https://twiggy-genie.onrender.com/mcp');

    console.log('PROD_UI_VERIFY:', JSON.stringify({
      showsLiveHost,
      showsTypoHost,
      mobileOverflow,
      pageErrors: pageErrors.length,
      httpErrors: console404s,
    }));
    await ctx.close();
  } finally {
    await browser.close();
    await fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('PROD UI VERIFY FAILED:', err);
  process.exit(1);
});
