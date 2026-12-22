// Stage 0 measurement. Run a production build locally (cd client && npx next build && npx next start -p 3000),
// then: node tests/perf/measure-startup.js http://localhost:3000 <label> [runs]
// Needs playwright-core and a local Chromium; port 3000 is the local address the API accepts.
// Cold-open timing of the home screen in a phone-sized browser on a slowed
// connection. Read-only: anything that is not a GET to the API is blocked.
const { chromium } = require('playwright-core');
const base = process.argv[2], label = process.argv[3], RUNS = Number(process.argv[4] || 7);
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
(async () => {
  const b = await chromium.launch({ executablePath: process.env.HOME + '/Library/Caches/ms-playwright/chromium-1148/chrome-mac/Chromium.app/Contents/MacOS/Chromium' });
  const out = { firstPaint: [], feedReady: [], apiCallsBeforeFeed: [], jsKB: [] };
  for (let i = 0; i < RUNS; i++) {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    const cdp = await ctx.newCDPSession(p);
    await cdp.send('Network.enable');
    // "Fast 4G" as Chrome DevTools defines it, and a 4x slower processor.
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 165, downloadThroughput: 9e6 / 8, uploadThroughput: 1.5e6 / 8 });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    let api = 0, js = 0, done = false;
    await p.route('**/*', (route) => {
      const r = route.request(); const u = r.url();
      if (u.includes('onrender.com') && r.method() !== 'GET') return route.abort();
      if (/sentry|posthog|google-analytics/.test(u)) return route.abort();
      if (u.includes('onrender.com/api/') && !done) api++;
      route.continue();
    });
    p.on('response', async (res) => { if (/\.js(\?|$)/.test(res.url()) && res.url().startsWith(base)) { const l = Number(res.headers()['content-length'] || 0); js += l; } });
    const t0 = Date.now();
    await p.goto(base + '/', { waitUntil: 'commit' });
    // Feed is "ready" when a feed card with a creator handle is on screen.
    await p.waitForFunction(() => /@[A-Za-z0-9_.]+/.test(document.body.innerText), null, { timeout: 45000 }).catch(() => {});
    const feedReady = Date.now() - t0; done = true;
    const fp = await p.evaluate(() => { const e = performance.getEntriesByName('first-contentful-paint')[0]; return e ? Math.round(e.startTime) : -1; });
    out.firstPaint.push(fp); out.feedReady.push(feedReady); out.apiCallsBeforeFeed.push(api); out.jsKB.push(Math.round(js / 1024));
    await ctx.close();
  }
  console.log(JSON.stringify({ label, runs: RUNS, median: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, med(v)])), all: out }));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
