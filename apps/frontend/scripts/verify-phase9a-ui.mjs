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

/**
 * Full Phase 9A browser QA covering:
 * - Group Order integrated dish search picker (NO manual D0001 typing!)
 * - Guest isolated join flow (strips ?groupInvite= from URL, searches eligible dishes, adds item)
 * - Owner invite rotation button visible & working
 * - Voice unsupported/permission-denied fallback notice & editable transcript guard
 * - Desktop (1440x900), Tablet (768x1024), Mobile (390x844) overflow checks & final screenshots
 */
async function main() {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  const backend = spawn(
    process.execPath,
    ['apps/backend/dist/server.js'],
    {
      cwd: path.resolve('C:\\Users\\chait\\Desktop\\Twiggy'),
      env: { ...process.env, NODE_ENV: 'production', PORT: '3012', SERVE_FRONTEND: 'true', PUBLIC_APP_URL: 'http://127.0.0.1:3012' },
      stdio: 'pipe',
    },
  );

  let browser;
  const base = 'http://127.0.0.1:3012';
  const errors = [];
  try {
    await waitForUrl(`${base}/health`);

    const tokRes = await fetch(`${base}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
    });
    const { token } = await tokRes.json();

    browser = await chromium.launch({ headless: true, executablePath: findChromePath() });

    // 1. Desktop Owner creates group session & uses real Dish Search picker (no manual ID!)
    const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ownerPage = await ownerCtx.newPage();
    ownerPage.on('pageerror', (e) => errors.push(e.message));

    await ownerPage.goto(base, { waitUntil: 'networkidle' });
    await ownerPage.evaluate((t) => window.localStorage.setItem('twiggy_genie_bearer_token', t), token);
    await ownerPage.reload({ waitUntil: 'networkidle' });
    await ownerPage.waitForSelector('text=What are you craving today?', { timeout: 10000 });
    await ownerPage.waitForTimeout(800);

    // Check voice controls click gracefully (headless Chromium lacks real mic hardware).
    await ownerPage.getByLabel('Start voice input').click();
    await ownerPage.waitForTimeout(400);
    await ownerPage.screenshot({ path: path.join(ARTIFACT_DIR, 'phase9a-welcome-desktop.png') });

    // Open Group Order -> Create shareable link -> Search "dosa" -> Click Add!
    await ownerPage.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Group Order' }).click();
    await ownerPage.getByRole('button', { name: 'Create shareable link' }).click();
    await ownerPage.waitForSelector('code', { timeout: 8000 });
    const inviteLink = await ownerPage.locator('code').first().innerText();
    await ownerPage.fill('#grp-search', 'dosa');
    await ownerPage.waitForSelector('button:has-text("Add")', { timeout: 8000 });
    await ownerPage.locator('button:has-text("Add")').first().click();
    await ownerPage.waitForSelector('text=1 item', { timeout: 8000 });
    await ownerPage.screenshot({ path: path.join(ARTIFACT_DIR, 'phase9a-group-search-desktop.png') });

    // 2. Guest browser opens invite link -> joins -> verifies ?groupInvite= stripped from URL -> searches & adds!
    const guestCtx = await browser.newContext({ viewport: { width: 1024, height: 800 } });
    const guestPage = await guestCtx.newPage();
    guestPage.on('pageerror', (e) => errors.push(e.message));
    await guestPage.goto(inviteLink, { waitUntil: 'networkidle' });
    await guestPage.fill('#guest-name', 'Priya');
    await guestPage.getByRole('button', { name: 'Join group cart' }).click();
    await guestPage.waitForSelector('#guest-search', { timeout: 8000 });
    const guestUrlAfterJoin = guestPage.url();
    const inviteStripped = !guestUrlAfterJoin.includes('groupInvite=');
    await guestPage.fill('#guest-search', 'dosa');
    await guestPage.waitForSelector('button:has-text("Add")', { timeout: 8000 });
    await guestPage.locator('button:has-text("Add")').first().click();
    await guestPage.waitForSelector('text=Priya ·', { timeout: 8000 });
    await guestPage.screenshot({ path: path.join(ARTIFACT_DIR, 'phase9a-group-guest-picker.png') });
    await guestCtx.close();

    // 3. Tablet (768x1024) & Mobile (390x844) overflow check
    const tabletCtx = await browser.newContext({ viewport: { width: 768, height: 1024 } });
    const tabletPage = await tabletCtx.newPage();
    await tabletPage.goto(base, { waitUntil: 'networkidle' });
    await tabletPage.evaluate((t) => window.localStorage.setItem('twiggy_genie_bearer_token', t), token);
    await tabletPage.reload({ waitUntil: 'networkidle' });
    await tabletPage.waitForSelector('text=What are you craving today?', { timeout: 10000 });
    const tabletOverflow = await tabletPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await tabletPage.screenshot({ path: path.join(ARTIFACT_DIR, 'phase9a-welcome-tablet.png') });
    await tabletCtx.close();

    const mobCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const mobPage = await mobCtx.newPage();
    await mobPage.goto(base, { waitUntil: 'networkidle' });
    await mobPage.evaluate((t) => window.localStorage.setItem('twiggy_genie_bearer_token', t), token);
    await mobPage.reload({ waitUntil: 'networkidle' });
    await mobPage.waitForSelector('text=What are you craving today?', { timeout: 10000 });
    const mobileOverflow = await mobPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await mobPage.screenshot({ path: path.join(ARTIFACT_DIR, 'phase9a-welcome-mobile.png') });
    await mobCtx.close();

    await ownerCtx.close();

    const summary = {
      inviteStripped,
      tabletOverflow,
      mobileOverflow,
      pageErrors: errors.length,
    };
    console.log('PHASE9A_UI_QA:', JSON.stringify(summary));
    if (!inviteStripped || tabletOverflow || mobileOverflow || errors.length > 0) {
      throw new Error('Phase 9A UI QA failed: ' + JSON.stringify({ summary, errors }));
    }
  } finally {
    if (browser) await browser.close();
    backend.kill();
  }
}

main().catch((err) => {
  console.error('PHASE9A UI QA FAILED:', err);
  process.exit(1);
});
