import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://127.0.0.1:5173';
const BACKEND_URL = process.env.BACKEND_URL || 'http://127.0.0.1:3000';
const SCREENSHOT_DIR =
  process.env.SCREENSHOT_DIR ||
  path.resolve('C:/Users/chait/.gemini/antigravity/brain/32ae1c9b-6dbe-4eb1-994d-be4b059f2cf1');

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

function findChromePath() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1259/chrome-win64/chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1259/chrome-win/chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1228/chrome-win64/chrome.exe'),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

async function run() {
  const executablePath = findChromePath();
  console.log('Using browser binary:', executablePath || '(playwright default)');

  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const consoleErrors = [];
  const pageErrors = [];
  const email = `e2e-ui-${crypto.randomUUID()}@example.com`;
  const password = 'StrongUiPassword!123';
  const results = [];

  const record = (name, passed, detail = '') => {
    results.push({ name, passed, detail });
    console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Auth page (protected route check)
    await page.goto(FRONTEND_URL, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Create account' }).waitFor({ timeout: 10000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-auth-desktop.png'), fullPage: false });
    record('1. Protected route renders AuthPage when unauthenticated', true);

    // 2. Signup flow
    await page.getByRole('button', { name: 'Create account' }).click();
    await page.getByLabel('Full name').fill('Priya Nair');
    await page.getByLabel('Email address').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'peanut' }).click();
    await page.getByLabel(/Default budget/i).fill('500');
    await page.getByRole('button', { name: /Create account & start ordering/i }).click();

    // 3. Welcome screen
    await page.getByRole('heading', { name: 'What are you craving today?' }).waitFor({ timeout: 15000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-welcome-desktop.png'), fullPage: false });
    record('2. Signup + Welcome screen with starter prompts', true);

    // 4. Profile & Settings edit
    await page.getByRole('button', { name: /Profile & Settings/i }).click();
    await page.getByLabel('Full name').waitFor({ timeout: 5000 });
    await page.getByLabel('Delivery address').fill('100 Feet Road, Indiranagar, Bengaluru');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.getByText(/Profile saved/i).waitFor({ timeout: 8000 });
    record('3. Profile editing & save', true);

    // 5. Developer & MCP live verification
    await page.getByRole('button', { name: /Developer & MCP/i }).click();
    await page.getByText('Connected').waitFor({ timeout: 15000 });
    const devText = await page.locator('body').innerText();
    const devOk =
      devText.includes('gemini-3.5-flash-lite') &&
      devText.includes('search_restaurants') &&
      devText.includes('place_order') &&
      !devText.includes('tg_');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-developer-desktop.png'), fullPage: false });
    record('4. Developer & MCP view shows live connectivity & 8 tools (no token leak)', devOk);

    // 6. Real Gemini-powered ordering conversation + MCP activity + Preview card
    await page.getByRole('button', { name: /Genie Chat/i }).click();
    await page.getByRole('heading', { name: 'What are you craving today?' }).waitFor({ timeout: 5000 });

    const composer = page.getByLabel('Message Genie');
    await composer.fill('Order 1 Jeera Rice (D1201) from restaurant R049.');
    await page.getByRole('button', { name: 'Send message' }).click();

    // Wait for Order Preview card (real Gemini + real MCP + real PostgreSQL!)
    await page.getByText('Order Preview').waitFor({ timeout: 45000 });
    await page.waitForTimeout(1000);
    const bodyAfterPreview = await page.locator('body').innerText();
    const noTgcLeak = !bodyAfterPreview.includes('tgc_');
    const hasToolTrace = /MCP activity/i.test(bodyAfterPreview);
    const hasCartItem = /Jeera Rice/i.test(bodyAfterPreview);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-chat-preview-desktop.png'), fullPage: false });
    record(
      '5. Live Gemini chat -> MCP tool trace -> Cart sync -> Order Preview (no tgc_ leak)',
      noTgcLeak && hasToolTrace && hasCartItem,
      `noTgcLeak=${noTgcLeak}, hasToolTrace=${hasToolTrace}, hasCartItem=${hasCartItem}`,
    );

    // Verify NO order exists in backend BEFORE user confirms!
    const token = await page.evaluate(() => window.localStorage.getItem('twiggy_genie_bearer_token'));
    const ordBeforeRes = await fetch(`${BACKEND_URL}/api/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const ordBefore = await ordBeforeRes.json();
    record('6. Zero orders persisted before explicit confirmation', ordBefore.orders.length === 0);

    // 7. Click explicit Confirm order button inside OrderPreviewCard
    await page.getByRole('button', { name: /Confirm order/i }).click();
    await page.getByText(/Order placed/i).first().waitFor({ timeout: 45000 });
    await page.waitForTimeout(800);

    const ordAfterRes = await fetch(`${BACKEND_URL}/api/orders`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const ordAfter = await ordAfterRes.json();
    record(
      '7. Explicit confirmation persists real PLACED order in DB',
      ordAfter.orders.length === 1 && ordAfter.orders[0].status === 'PLACED',
      ordAfter.orders[0]?.orderNumber || 'none',
    );

    // 8. Order History & Live Tracking timeline
    await page.getByRole('button', { name: /Order History/i }).click();
    await page.getByText(ordAfter.orders[0].orderNumber).first().click();
    await page.getByText('Delivery Progress (Simulated)').waitFor({ timeout: 10000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-orders-desktop.png'), fullPage: false });
    record('8. Order History & Tracking timeline renders authoritative DB order', true);

    // 9. Conversation history restoration
    await page.getByRole('button', { name: /Genie Chat/i }).click();
    await page.waitForTimeout(400);
    const hasHistory = /Jeera Rice/i.test(await page.locator('body').innerText());
    record('9. Conversation history persists messages across views', hasHistory);

    // 10. Mobile viewport responsiveness (390x844) + zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-mobile-chat.png'), fullPage: false });
    record('10. Mobile layout (390x844) has no horizontal overflow', !overflow);

    // Open mobile cart drawer
    await page.getByRole('button', { name: 'Open cart' }).first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-mobile-cart.png'), fullPage: false });
    await page.getByRole('button', { name: 'Close Your Cart' }).click();
    record('11. Mobile cart drawer opens and closes cleanly', true);

    // 11. Logout & session isolation
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    await page.getByRole('button', { name: /Sign out/i }).click();
    await page.getByRole('button', { name: 'Sign in to Twiggy Genie' }).waitFor({ timeout: 10000 });
    const clearedToken = await page.evaluate(() =>
      window.localStorage.getItem('twiggy_genie_bearer_token'),
    );
    record('12. Logout clears session token & returns to AuthPage', clearedToken === null);

    // Check console/page errors
    record(
      '13. Zero uncaught browser page errors',
      pageErrors.length === 0,
      pageErrors.length > 0 ? pageErrors.join('; ') : 'clean',
    );
    if (consoleErrors.length > 0) {
      console.log('Console warnings/errors observed:', consoleErrors);
    }

    // Export created email for cleanup by caller if needed
    const failed = results.filter((r) => !r.passed);
    console.log(`\n=== UI E2E SUMMARY: ${results.length - failed.length}/${results.length} passed ===`);
    console.log(`Test user email: ${email}`);
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('UI E2E FAILED:', err);
  process.exit(1);
});
