/**
 * End-to-end Playwright smoke suite against a deployed TeleTrack instance.
 * Supply target URLs and credentials via environment variables (no committed secrets).
 *
 * Required env vars:
 *   TELETRACK_WEB_URL, TELETRACK_API_URL, TEST_USER_EMAIL, TEST_USER_PASSWORD
 * Optional env vars:
 *   COOLIFY_URL, COOLIFY_API_TOKEN, COOLIFY_PROJECT_UUID
 *   EVOLUTION_API_URL, EVOLUTION_API_KEY, PLAYWRIGHT_OUTPUT_DIR
 */
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const OUTPUT_DIR = path.resolve(process.env.PLAYWRIGHT_OUTPUT_DIR || './playwright-results');
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
}

const WEB_URL = (process.env.TELETRACK_WEB_URL || 'http://localhost:3100').replace(/\/$/, '');
const API_URL = (process.env.TELETRACK_API_URL || 'http://localhost:4100').replace(/\/$/, '');
const TEST_EMAIL = process.env.TEST_USER_EMAIL;
const TEST_PASSWORD = process.env.TEST_USER_PASSWORD;

const RESULTS = {
  timestamp: new Date().toISOString(),
  tests: []
};

function logTest(name, passed, details) {
  const status = passed ? 'PASS' : 'FAIL';
  console.log(`[${status}] ${name}`);
  if (details) {
    console.log(`       Details: ${JSON.stringify(details)}`);
  }
  RESULTS.tests.push({ name, passed, details, time: new Date().toISOString() });
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  if (process.env.COOLIFY_URL && process.env.COOLIFY_API_TOKEN) {
    try {
      const apiResp = await context.request.get(`${process.env.COOLIFY_URL.replace(/\/$/, '')}/api/v1/projects`, {
        headers: { Authorization: `Bearer ${process.env.COOLIFY_API_TOKEN}`, Accept: 'application/json' }
      });
      const projects = await apiResp.json();
      const found = Array.isArray(projects)
        ? projects.some(p => p.uuid === process.env.COOLIFY_PROJECT_UUID || String(p.name || '').includes('TeleTrack'))
        : false;
      logTest('Coolify REST API Project Discovery', apiResp.status() === 200 && found, { status: apiResp.status() });
    } catch (err) {
      logTest('Coolify REST API Project Discovery', false, { error: err.message });
    }
  }

  if (process.env.EVOLUTION_API_URL && process.env.EVOLUTION_API_KEY) {
    try {
      const evoResp = await context.request.get(`${process.env.EVOLUTION_API_URL.replace(/\/$/, '')}/instance/fetchInstances`, {
        headers: { apikey: process.env.EVOLUTION_API_KEY, Accept: 'application/json' }
      });
      logTest('Evolution API Instance Query', evoResp.status() === 200, { status: evoResp.status() });
    } catch (err) {
      logTest('Evolution API Instance Query', false, { error: err.message });
    }
  }

  try {
    const healthResp = await context.request.get(`${API_URL}/health`);
    const healthJson = await healthResp.json();
    logTest('TeleTrack API Health Check', healthResp.status() === 200 && healthJson.status === 'healthy', {
      status: healthResp.status()
    });
  } catch (err) {
    logTest('TeleTrack API Health Check', false, { error: err.message });
  }

  if (!TEST_EMAIL || !TEST_PASSWORD) {
    console.warn('Skipping authenticated UI checks: set TEST_USER_EMAIL and TEST_USER_PASSWORD.');
  } else {
    try {
      await page.goto(`${WEB_URL}/login`, { waitUntil: 'networkidle', timeout: 35000 });
      await page.fill('input[type="email"]', TEST_EMAIL);
      await page.fill('input[type="password"]', TEST_PASSWORD);
      await page.click('button[type="submit"]');
      await page.waitForTimeout(2500);
      await page.screenshot({ path: path.join(OUTPUT_DIR, 'dashboard.png'), fullPage: true });
      logTest('Web Login & Dashboard', !page.url().includes('/login'), { url: page.url() });

      for (const route of ['/calls', '/employees', '/settings', '/downloads']) {
        await page.goto(`${WEB_URL}${route}`, { waitUntil: 'networkidle', timeout: 35000 });
        await page.waitForTimeout(1000);
        const text = (await page.textContent('body')) || '';
        logTest(`Route ${route}`, text.trim().length > 50, { url: page.url() });
      }
    } catch (err) {
      logTest('Authenticated UI Smoke Suite', false, { error: err.message });
    }
  }

  await browser.close();

  const reportJsonPath = path.join(OUTPUT_DIR, 'test-report.json');
  fs.writeFileSync(reportJsonPath, JSON.stringify(RESULTS, null, 2));

  const failed = RESULTS.tests.filter(t => !t.passed).length;
  console.log(`Summary: ${RESULTS.tests.length - failed}/${RESULTS.tests.length} passed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

run().catch(err => {
  console.error('Fatal execution error:', err.message);
  process.exit(1);
});
