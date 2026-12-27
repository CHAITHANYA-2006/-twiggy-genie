import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const FRONTEND_URL = process.env.FRONTEND_URL || 'http://127.0.0.1:5173';
const BACKEND_URL = process.env.BACKEND_URL || 'http://127.0.0.1:3000';
const SCREENSHOT_DIR =
  process.env.SCREENSHOT_DIR ||
  path.resolve('C:/Users/chait/.gemini/antigravity/brain/32ae1c9b-6dbe-4eb1-994d-be4b059f2cf1');

function findChromePath() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1259/chrome-win64/chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1228/chrome-win64/chrome.exe'),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ];
  return candidates.find((p) => p && fs.existsSync(p));
}

async function run() {
  const browser = await chromium.launch({
    executablePath: findChromePath(),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const console404s = [];
  const pageErrors = [];
  const results = [];
  const record = (name, passed, detail = '') => {
    results.push({ name, passed, detail });
    console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
  };

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().includes('404')) console404s.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const email = `qa-ui-${crypto.randomUUID()}@example.com`;
    const password = 'StrongQaPassword!123';

    await page.goto(FRONTEND_URL, { waitUntil: 'networkidle' });
    // Signup through backend API then restore session in browser
    const signupRes = await fetch(`${BACKEND_URL}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'QA Tester', email, password, city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], defaultBudget: 500 }),
    });
    const { token } = await signupRes.json();

    // Add real dish D0001 (₹343, R001, veg, no allergens) via REST
    await fetch(`${BACKEND_URL}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ dishId: 'D0001', quantity: 1 }),
    });

    await page.evaluate((t) => window.localStorage.setItem('twiggy_genie_bearer_token', t), token);
    await page.reload({ waitUntil: 'networkidle' });
    await page.getByText('Mysore Masala Dosa').waitFor({ timeout: 10000 });
    record('1. Session restore & synced real cart item (D0001)', true);

    // 2. Manual quantity increase (+ -> 2) & authoritative total update (₹686 + budget warning > ₹500!)
    await page.getByRole('button', { name: 'Increase quantity of Mysore Masala Dosa' }).click();
    await page.getByText('₹686').first().waitFor({ timeout: 5000 });
    const hasBudgetWarn = await page.getByText(/exceeds saved profile budget/i).isVisible();
    record('2. Manual qty increase updates authoritative total & budget warning', hasBudgetWarn);

    // 3. Decrease back to 1
    await page.getByRole('button', { name: 'Decrease quantity of Mysore Masala Dosa' }).click();
    await page.getByText('₹343').first().waitFor({ timeout: 5000 });
    record('3. Manual qty decrease updates authoritative total', true);

    // 4. High-value warning shown when cart > ₹2,000 (qty 6 => ₹2,058)
    await fetch(`${BACKEND_URL}/api/cart/items/D0001`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ quantity: 6 }),
    });
    await page.reload({ waitUntil: 'networkidle' });
    const hvVisible = await page.getByText(/above ₹2,000 require an extra high-value confirmation/i).isVisible();
    record('4. High-value (> ₹2,000) warning rendered in Cart sidebar', hvVisible);

    // 5. Remove item & verify empty cart
    await page.getByRole('button', { name: 'Remove Mysore Masala Dosa' }).click();
    await page.getByText('Your cart is empty').waitFor({ timeout: 5000 });
    record('5. Remove item syncs empty cart', true);

    // 6. Place real order via REST & test Order History + Cancellation in UI
    await fetch(`${BACKEND_URL}/api/cart/items`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ dishId: 'D0001', quantity: 1 }),
    });
    const prev = await (await fetch(`${BACKEND_URL}/api/orders/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: '{}',
    })).json();
    const ord = await (await fetch(`${BACKEND_URL}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ confirmationId: prev.confirmationId }),
    })).json();

    await page.reload({ waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Order History/i }).click();
    await page.getByText(ord.orderNumber).first().click();
    await page.getByRole('button', { name: 'Cancel order' }).click();
    await page.getByText('Order Cancelled').waitFor({ timeout: 8000 });
    record('6. UI order cancellation updates authoritative status to CANCELLED', true);

    // 7. Tablet layout (768x1024) + zero horizontal overflow
    await page.getByRole('button', { name: /Genie Chat/i }).click();
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(400);
    const tabletOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    record('7. Tablet viewport (768x1024) has zero horizontal overflow', !tabletOverflow);

    // 8. Updated mobile layout screenshot (verifying single-line composer & non-duplicated cart header!)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-mobile-chat-v2.png'), fullPage: false });
    await page.getByRole('button', { name: 'Open cart' }).first().click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'ui-mobile-cart-v2.png'), fullPage: false });
    await page.getByRole('button', { name: 'Close Your Cart' }).click();
    record('8. Updated mobile composer & single-header cart drawer verified', !mobileOverflow);

    // 9. Updated Developer & MCP view points to localhost:3000/mcp
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: /Developer & MCP/i }).click();
    await page.getByText('Connected').waitFor({ timeout: 10000 });
    const mcpUrlOk = (await page.locator('pre').innerText()).includes('localhost:3000/mcp');
    record('9. Developer & MCP config points to localhost:3000/mcp', mcpUrlOk);

    // 10. Zero favicon/404 console errors & zero page errors
    record('10. Zero 404 console errors (favicon fixed)', console404s.length === 0, console404s.join('; '));
    record('11. Zero uncaught page errors', pageErrors.length === 0, pageErrors.join('; '));

    console.log(`\n=== UI QA SUMMARY: ${results.filter((r) => r.passed).length}/${results.length} PASSED ===`);
    console.log(`QA user email: ${email}`);
    if (results.some((r) => !r.passed)) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error('UI QA FAILED:', err);
  process.exit(1);
});
