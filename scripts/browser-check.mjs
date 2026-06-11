/**
 * Browser-level verification: boots the production server + built client in
 * headless Chromium, plays a full round against the AI through the real UI
 * (canvas raycasting included), and screenshots the key moments.
 *
 * Not part of `npm test` (requires Playwright); used for release verification:
 *   node scripts/browser-check.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { chromium } from 'playwright';

const PORT = 8901;
const BASE = `http://localhost:${PORT}`;
const SHOTS = '.shots';
const DATA_DIR = '.browser-check-data';

fs.rmSync(DATA_DIR, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });

const server = spawn('node', ['server/src/index.js'], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR, SESSION_SECRET: 'browser-check' },
  stdio: 'ignore',
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (cond, label) => {
  console.log(`  ${cond ? '✅' : '❌'} ${label}`);
  if (!cond) failures++;
};

try {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) break;
    } catch {}
    await wait(200);
  }

  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  console.log('\nBooting client…');
  await page.goto(BASE);
  await page.waitForSelector('.menu-title', { timeout: 15000 });
  check(true, 'menu renders');
  const balance = await page.locator('.wallet-chip:not(.profile-chip)').first().textContent();
  check(balance?.includes('1,000'), `starting balance shown (${balance?.trim()})`);
  await page.screenshot({ path: `${SHOTS}/1-menu.png` });

  console.log('\nStarting AI match…');
  await page.click('text=Play vs AI');
  await page.waitForSelector('.ai-card');
  await page.click('.ai-card >> nth=2'); // Jade Fox
  await page.click('text=Begin the Duel');
  await page.waitForSelector('.phase-banner', { timeout: 15000 });
  check(true, 'match starts with intro banner');
  await page.screenshot({ path: `${SHOTS}/2-intro.png` });

  // Wait for hiding phase and act based on our role.
  await page.waitForFunction(
    () => document.querySelector('.phase-banner')?.textContent?.match(/Hide the Orb|Being Hidden/),
    { timeout: 20000 }
  );
  const banner = await page.locator('.phase-banner').textContent();
  const iAmHider = banner?.includes('Hide the Orb');
  check(true, `hiding phase reached (role: ${iAmHider ? 'hider' : 'guesser'})`);
  await page.screenshot({ path: `${SHOTS}/3-hiding.png` });

  const clickCup = async (which) => {
    // Coconut slots are at fixed world positions; click via canvas coordinates.
    const box = await page.locator('canvas.game-canvas').boundingBox();
    const xs = { left: 0.34, mid: 0.5, right: 0.66 };
    await page.mouse.click(box.x + box.width * xs[which], box.y + box.height * 0.62);
  };

  const hideStarted = Date.now();
  if (iAmHider) {
    await wait(1400); // wait for cups to lift
    await clickCup('mid');
  }

  // Either way we should reach the guessing phase.
  await page.waitForFunction(
    () => document.querySelector('.phase-banner')?.textContent?.match(/Choose a Coconut|They Are Choosing/),
    { timeout: 30000 }
  );
  const hideToGuessMs = Date.now() - hideStarted;
  check(true, 'shuffle completed, guessing phase reached');
  // If our canvas click had missed, the 20s hider auto-place timeout would
  // have fired instead — so a quick transition proves picking works.
  if (iAmHider) check(hideToGuessMs < 12000, `canvas click registered (${(hideToGuessMs / 1000).toFixed(1)}s to guessing)`);
  await page.screenshot({ path: `${SHOTS}/4-guessing.png` });

  const guessing = await page.locator('.phase-banner').textContent();
  if (guessing?.includes('Choose a Coconut')) {
    await wait(600);
    await clickCup('left');
  }

  await page.waitForFunction(
    () => document.querySelector('.phase-banner')?.textContent?.match(/CORRECT|Wrong Coconut|They Found It|They Missed|Time Ran Out/),
    { timeout: 30000 }
  );
  const result = await page.locator('.phase-banner').textContent();
  check(true, `reveal reached: "${result?.slice(0, 40)}…"`);
  await page.screenshot({ path: `${SHOTS}/5-reveal.png` });

  // Round 2 should start automatically with switched roles.
  await page.waitForFunction(
    () => document.querySelector('.round-tag')?.textContent?.includes('Round 2'),
    { timeout: 20000 }
  );
  check(true, 'round 2 begins automatically (roles switched)');

  await page.click('text=Leave table');
  await page.waitForSelector('.result-title', { timeout: 10000 });
  check(true, 'match-end summary shown');
  await page.screenshot({ path: `${SHOTS}/6-summary.png` });
  await page.click('text=Back to menu');
  await page.waitForSelector('.menu-title');
  check(true, 'returned to menu');

  // Buy tokens through the sandbox checkout.
  console.log('\nSandbox purchase…');
  await page.click('.wallet-chip:not(.profile-chip)');
  await page.waitForSelector('.pack');
  await page.click('.pack >> nth=2'); // Popular
  await page.waitForSelector('text=Confirm Purchase');
  await page.click('text=/Pay R250/');
  await page.waitForSelector('text=Purchase Complete', { timeout: 10000 });
  check(true, 'sandbox purchase credits tokens');
  await page.screenshot({ path: `${SHOTS}/7-purchase.png` });

  const fatal = errors.filter(
    (e) =>
      !e.includes('favicon') &&
      !e.includes('Autoplay') &&
      // External font/CDN fetch failures (offline or MITM-proxied environments)
      // are cosmetic — the UI falls back to system fonts.
      !e.includes('Failed to load resource')
  );
  check(fatal.length === 0, `no console/page errors (${fatal.length})`);
  if (fatal.length) console.log(fatal.slice(0, 5));

  await browser.close();
} finally {
  server.kill();
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
}

console.log(failures === 0 ? '\n🥥 Browser check passed.' : `\n💥 ${failures} browser check(s) failed.`);
process.exit(failures ? 1 : 0);
