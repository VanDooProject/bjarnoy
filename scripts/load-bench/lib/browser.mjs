// The browser player: a real Chromium on the settlement view of one simulated account.
import { createRequire } from 'node:module';
import path from 'node:path';
import { SAMPLER_SOURCE } from './frames.mjs';
import { normalizeLabel } from './api.mjs';
import { sleep } from './util.mjs';

/**
 * @param {object} o
 * @param {string} o.repoRoot
 * @param {string} o.base
 * @param {object} o.player      a ready player (userName, password)
 * @param {boolean} o.headless
 * @param {string|undefined} o.channel  e.g. 'chrome' or 'msedge' instead of the bundled Chromium
 * @param {import('./frames.mjs').FrameCollector} o.frames
 * @param {import('./api.mjs').Recorder} o.recorder  the browser's own request samples
 * @param {() => string} o.getPhase
 * @param {{active:boolean, requests:Array}} o.capture  poll-template capture; requests are pushed while `active`
 * @param {(msg:string)=>void} o.log
 * @param {AbortSignal} o.signal
 */
export async function launchBrowserPlayer({ repoRoot, base, player, headless, channel, frames, recorder, getPhase, capture, log, signal }) {
  const require = createRequire(path.join(repoRoot, 'src/frontend/package.json'));
  const { chromium } = require('@playwright/test');

  const browser = await chromium.launch({
    headless,
    channel,
    args: [
      // A headed window that is covered or minimised would otherwise get its frames throttled and skew the numbers.
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
    ],
  });
  const context = await browser.newContext({ viewport: { width: 1296, height: 841 }, deviceScaleFactor: 1 });
  await context.addInitScript(SAMPLER_SOURCE);
  const page = await context.newPage();

  const started = new Map();
  const origin = new URL(base).origin;
  const relative = (url) => url.slice(origin.length);
  const isApi = (req) => req.url().startsWith(`${origin}/api/`) && ['fetch', 'xhr'].includes(req.resourceType());

  page.on('request', (req) => {
    if (!isApi(req)) return;
    const t = Date.now();
    started.set(req, { t, phase: getPhase() });
    if (capture.active && req.method() === 'GET') capture.requests.push({ t, url: relative(req.url()), headers: req.headers() });
  });
  page.on('requestfinished', async (req) => {
    const s = started.get(req);
    if (!s) return;
    started.delete(req);
    let status = 0;
    try {
      status = (await req.response())?.status() ?? 0;
    } catch {
      // page closing
    }
    const timing = req.timing();
    const ms = timing.responseEnd >= 0 ? timing.responseEnd : Date.now() - s.t;
    recorder.add({ phase: s.phase, label: normalizeLabel(req.method(), relative(req.url())), status, ms, t: s.t, error: null, rejection: null });
  });
  page.on('requestfailed', (req) => {
    const s = started.get(req);
    if (!s) return;
    started.delete(req);
    recorder.add({ phase: s.phase, label: normalizeLabel(req.method(), relative(req.url())), status: 0, ms: Date.now() - s.t, t: s.t, error: req.failure()?.errorText ?? 'failed', rejection: null });
  });
  page.on('pageerror', (err) => log(`browser page error: ${String(err.message ?? err).slice(0, 200)}`));

  frames.attach(page);

  // LoginView.vue auto-submits ?username=&password= (bench-generated credentials for this local run) and then follows ?redirect=.
  const loginUrl = `${base}/login?username=${encodeURIComponent(player.userName)}&password=${encodeURIComponent(player.password)}&redirect=${encodeURIComponent('/settlement')}`;
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });

  await page.locator('.map-container[data-map-ready]').waitFor({ timeout: 180_000 });
  await page.locator('[data-testid="map-status-overlay"]').waitFor({ state: 'detached', timeout: 120_000 }).catch(() => {
    log('warning: the map status overlay never went away');
  });
  // A few seconds of real frames, then bakes (fog, water, atlas) get time to settle.
  await page.waitForFunction(() => (window.__bench?.frames.length ?? 0) > 30, null, { timeout: 120_000 }).catch(() => {
    log('warning: fewer than 30 frames drawn after the map became ready');
  });
  const url = page.url();
  if (!/\/settlement/.test(url)) log(`warning: the browser is on ${url.replace(/\?.*$/, '')}, not the settlement view`);
  log('browser ready, letting bakes settle for 10 s');
  await sleep(10_000, signal);

  const webglRenderer = await page.evaluate(() => {
    try {
      const gl = document.createElement('canvas').getContext('webgl2') ?? document.createElement('canvas').getContext('webgl');
      const ext = gl?.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unavailable';
    } catch {
      return 'unavailable';
    }
  });

  return {
    page,
    version: browser.version(),
    webglRenderer,
    async close() {
      await frames.stop();
      await browser.close().catch(() => {});
    },
  };
}
