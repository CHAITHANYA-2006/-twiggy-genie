import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const ARTIFACT_DIR = 'C:\\Users\\chait\\.gemini\\antigravity\\brain\\32ae1c9b-6dbe-4eb1-994d-be4b059f2cf1';

function findChromePath() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1259/chrome-win64/chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1228/chrome-win64/chrome.exe'),
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

async function waitForUrl(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

  const backend = spawn(
    process.execPath,
    ['apps/backend/dist/server.js'],
    {
      cwd: path.resolve('C:\\Users\\chait\\Desktop\\Twiggy'),
      env: { ...process.env, NODE_ENV: 'production', PORT: '3011', SERVE_FRONTEND: 'true', PUBLIC_APP_URL: 'http://127.0.0.1:3011' },
      stdio: 'pipe',
    },
  );

  let browser;
  try {
    await waitForUrl('http://127.0.0.1:3011/health');
    const base = 'http://127.0.0.1:3011';

    // Fresh eval user via mandatory endpoint so no manual signup clutter left behind.
    const tokRes = await fetch(`${base}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
    });
    const { token } = await tokRes.json();

    // Create a group order & invite link for screenshot inspection.
    const grpRes = await fetch(`${base}/api/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ title: 'Team Lunch Demo', ttlMinutes: 60 }),
    });
    const grpData = await grpRes.json();
    await fetch(`${base}/api/groups/${grpData.group.id}/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ dishId: 'D0001', quantity: 2 }),
    });

    browser = await chromium.launch({ headless: true, executablePath: findChromePath() });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // Seed auth token directly in localStorage for instant authenticated UI capture.
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.evaluate((t) => window.localStorage.setItem('twiggy_genie_bearer_token', t), token);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('text=What are you craving today?', { timeout: 10000 });
    // Wait briefly for /api/recommendations (meal slot + weather chip) to render.
    await page.waitForTimeout(1500);

    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'phase8-welcome-desktop.png'), fullPage: false });
    const micVisible = await page.getByLabel('Start voice input').isVisible();
    const speakVisible = await page.getByLabel('Speak assistant replies').isVisible();
    console.log('UI_CHECKS_DESKTOP:', JSON.stringify({ micVisible, speakVisible }));

    // Group Order view screenshot
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Group Order' }).click();
    await page.waitForSelector('text=Team Lunch Demo', { timeout: 8000 });
    await page.getByText('Team Lunch Demo').click();
    await page.waitForSelector('text=Group total:', { timeout: 8000 });
    await page.screenshot({ path: path.join(ARTIFACT_DIR, 'phase8-group-desktop.png'), fullPage: false });

    // Guest Join page screenshot (isolated — no auth token!)
    const guestCtx = await browser.newContext({ viewport: { width: 1024, height: 800 } });
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(`${base}/?groupInvite=${encodeURIComponent(grpData.inviteToken)}`, { waitUntil: 'networkidle' });
    await guestPage.waitForSelector('text=Join shared cart', { timeout: 8000 });
    await guestPage.screenshot({ path: path.join(ARTIFACT_DIR, 'phase8-group-guest.png'), fullPage: false });
    await guestCtx.close();

    // Mobile welcome + voice controls screenshot
    const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobPage = await mobCtx.newPage();
    await mobPage.goto(base, { waitUntil: 'networkidle' });
    await mobPage.evaluate((t) => window.localStorage.setItem('twiggy_genie_bearer_token', t), token);
    await mobPage.reload({ waitUntil: 'networkidle' });
    await mobPage.waitForSelector('text=What are you craving today?', { timeout: 10000 });
    await mobPage.waitForTimeout(1000);
    await mobPage.screenshot({ path: path.join(ARTIFACT_DIR, 'phase8-welcome-mobile.png'), fullPage: false });
    const overflow = await mobPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    console.log('UI_CHECKS_MOBILE:', JSON.stringify({ horizontalOverflow: overflow, pageErrors: errors.length }));
    await mobCtx.close();

    if (!micVisible || !speakVisible || overflow || errors.length > 0) {
      throw new Error(`UI checks failed: mic=${micVisible} speak=${speakVisible} overflow=${overflow} errors=${errors.join('; ')}`);
    }
    console.log('PHASE8_UI_SCREENSHOTS: PASS');
  } finally {
    if (browser) await browser.close();
    backend.kill();
  }
}

main().catch((err) => {
  console.error('PHASE8 UI VERIFY FAILED:', err);
  process.exit(1);
});
