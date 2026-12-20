/**
 * End-to-end Playwright verification against a Coolify deployment.
 * Supply credentials and URLs via environment variables (no committed secrets).
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUTPUT_DIR = path.resolve(process.env.PLAYWRIGHT_OUTPUT_DIR || './playwright-results');
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const COOLIFY_DOMAIN = (process.env.COOLIFY_API_URL || '').replace(/\/$/, '');
const COOLIFY_TOKEN = process.env.COOLIFY_API_TOKEN || '';
const COOLIFY_SERVICE_UUID = process.env.COOLIFY_SERVICE_UUID || '';
const APP_URL = (process.env.TELETRACK_WEB_URL || '').replace(/\/$/, '');
const TEST_EMAIL = process.env.TEST_USER_EMAIL || '';
const TEST_PASSWORD = process.env.TEST_USER_PASSWORD || '';

const RESULTS = { timestamp: new Date().toISOString(), tests: [] };

function logTest(name, passed, details) {
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}`);
  if (details) console.log(`       ${JSON.stringify(details)}`);
  RESULTS.tests.push({ name, passed, details, time: new Date().toISOString() });
}

async function run() {
  if (!APP_URL) {
    throw new Error('Set TELETRACK_WEB_URL to the deployed TeleTrack URL.');
  }

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  if (COOLIFY_DOMAIN && COOLIFY_TOKEN && COOLIFY_SERVICE_UUID) {
    try {
      const resp = await context.request.get(`${COOLIFY_DOMAIN}/api/v1/services/${COOLIFY_SERVICE_UUID}`, {
        headers: { Authorization: `Bearer ${COOLIFY_TOKEN}`, Accept: 'application/json' }
      });
      const svcData = await resp.json();
      const isRunning = String(svcData.status || '').includes('running');
      logTest('Coolify Service Running', resp.status() === 200 && isRunning, {
        status: resp.status(),
        serviceStatus: svcData.status
      });
    } catch (err) {
      logTest('Coolify Service Running', false, { error: err.message });
    }
  }

  try {
    const healthResp = await context.request.get(`${APP_URL}/health`);
    const healthJson = await healthResp.json();
    logTest('App /health', healthResp.status() === 200 && healthJson.status === 'healthy', { status: healthResp.status() });
  } catch (err) {
    logTest('App /health', false, { error: err.message });
  }

  if (TEST_EMAIL && TEST_PASSWORD) {
    try {
      await page.goto(`${APP_URL}/login`, { waitUntil: 'networkidle', timeout: 35000 });
      await page.fill('input[type="email"]', TEST_EMAIL);
      await page.fill('input[type="password"]', TEST_PASSWORD);
      await page.click('button[type="submit"]');
      await page.waitForTimeout(2500);
      logTest('Coolify Deployment Login', !page.url().includes('/login'), { url: page.url() });
      await page.screenshot({ path: path.join(OUTPUT_DIR, 'coolify_dashboard.png'), fullPage: true });
    } catch (err) {
      logTest('Coolify Deployment Login', false, { error: err.message });
    }
  } else {
    console.warn('Skipping login check: set TEST_USER_EMAIL and TEST_USER_PASSWORD.');
  }

  try {
    const apkResp = await context.request.head(`${APP_URL}/teletrack.apk`);
    logTest('Android APK Download Available', apkResp.status() === 200, { status: apkResp.status() });
  } catch (err) {
    logTest('Android APK Download Available', false, { error: err.message });
  }

  await browser.close();
  fs.writeFileSync(path.join(OUTPUT_DIR, 'coolify-deployment-test-report.json'), JSON.stringify(RESULTS, null, 2));

  const failed = RESULTS.tests.filter(t => !t.passed).length;
  console.log(`Summary: ${RESULTS.tests.length - failed}/${RESULTS.tests.length} passed.`);
  if (failed > 0) process.exit(1);
}

run().catch(err => {
  console.error('Fatal execution error:', err.message);
  process.exit(1);
});
