// Regression test: the guest's drawn head must never move diagonally.
// Bug (reported 2026-12-16): after a couple of turns the guest bike went
// oblique. Cause: drawn head = authoritative cell + predicted offset on
// the other axis, with a single predicted heading overwritten/cleared
// during rapid turns, so snapshot jumps combined with the bend into a
// diagonal displacement (and a diagonal last trail segment).
// This test plays host+guest through the relay with delay/jitter, makes
// the guest do 6 rapid turns, samples both drawn heads (probes p0/p1)
// every animation frame on both screens and asserts every displacement
// is on a single axis.
// Run: node tests/guest-turns.test.cjs [--delay ms] [--jitter ms]
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? +process.argv[i + 1] : d; };
const DELAY = arg('delay', 120), JITTER = arg('jitter', 60);
let errCount = 0;

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('light-bikes:muted', 'true'); } catch (e) {}
  });
  await ctx.addInitScript(o => { window.__FAKE_FB__ = o; }, { delay: DELAY, jitter: JITTER, duplicate: 0, seed: 999 });
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if (m.type() === 'error' && !/AudioContext/.test(m.text())) { errCount++; console.log(name, 'console.error:', m.text()); } });
    p.on('pageerror', e => { errCount++; console.log(name, 'PAGEERROR:', e.message); });
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(800);
  for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
  for (const p of [host, guest]) await p.evaluate(() => {
    window.__S = [];
    const loop = () => {
      const pr = window.__pewplayNetProbes;
      if (pr && pr.p1) window.__S.push([performance.now(), pr.p0(), pr.p1()]);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });
  let started = false;
  for (let i = 0; i < 100 && !started; i++) {
    const x = await guest.evaluate(() => window.__pewplayNetProbes.p1()[0]);
    if (x < 53.5) started = true; else await sleep(100);
  }
  console.log('started', started, 'delay', DELAY, 'jitter', JITTER);
  // host dives to the bottom lane so it survives the whole sampling
  await host.keyboard.press('ArrowDown');
  setTimeout(() => host.keyboard.press('ArrowRight').catch(() => {}), 700);
  // guest: 6 rapid turns, staircase north-west, 170 ms apart
  const keys = ['ArrowUp', 'ArrowLeft', 'ArrowUp', 'ArrowLeft', 'ArrowUp', 'ArrowLeft'];
  for (const k of keys) { await guest.keyboard.press(k); await sleep(170); }
  await sleep(1200);

  let ok = started;
  for (const [name, p] of [['GUEST', guest], ['HOST', host]]) {
    const S = await p.evaluate(() => window.__S);
    for (const idx of [1, 2]) {
      let diag = 0, moving = 0, maxStep = 0;
      const ex = [];
      for (let i = 1; i < S.length; i++) {
        const dx = S[i][idx][0] - S[i - 1][idx][0], dy = S[i][idx][1] - S[i - 1][idx][1];
        if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue;
        moving++;
        maxStep = Math.max(maxStep, Math.hypot(dx, dy));
        if (Math.abs(dx) > 0.02 && Math.abs(dy) > 0.02 // 2% of a cell: sampler corner artifact tolerance) {
          diag++;
          if (ex.length < 5) ex.push([S[i-1][idx].map(v=>v.toFixed(3)).join(','), S[i][idx].map(v=>v.toFixed(3)).join(',')]);
        }
      }
      console.log(name, idx === 2 ? 'guest-bike' : 'host-bike',
        'samples', S.length, 'movingFrames', moving, 'diagonal', diag, 'maxStep', maxStep.toFixed(2), ex.length ? JSON.stringify(ex) : '');
      if (diag !== 0 || moving < 60) ok = false;
    }
  }
  console.log('errors', errCount);
  console.log('complete:', ok && errCount === 0);
  await browser.close();
  server.close();
  process.exit(ok && errCount === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
