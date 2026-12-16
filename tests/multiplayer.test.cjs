// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// light-bikes online relay, finto Firebase semantica RTDB vera, diretto off.
// Due partite complete (primo a 3 round) + rivincita doppio consenso
// (ospite accetta per primo) giocata fino in fondo, vincitore invertito.
// Round scriptato: il perdente svolta in alto e muore sul muro (1 s), il
// vincitore svolta in basso e poi corre lungo il bordo inferiore.
// Match1 perde l'ospite (evento turn in relay), match2 perde l'host.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
let errCount = 0;
function logErr(s) { errCount++; if (logs.length < 25) logs.push(s); }

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('light-bikes:muted', 'true'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logErr(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logErr(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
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
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(800);
  for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });

  const dom = p => p.evaluate(() => ({
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    startHidden: document.getElementById('start').classList.contains('hidden'),
    eyebrow: document.getElementById('ov-title').textContent,
    name: document.getElementById('ov-name').textContent,
    text: document.getElementById('ov-text').textContent,
    primary: document.getElementById('ov-primary').textContent,
    score: document.getElementById('hud-score').textContent,
    stats: window.__pewplayNetStats ? window.__pewplayNetStats() : null,
    p0: window.__pewplayNetProbes && window.__pewplayNetProbes.p0 ? window.__pewplayNetProbes.p0() : null,
    p1: window.__pewplayNetProbes && window.__pewplayNetProbes.p1 ? window.__pewplayNetProbes.p1() : null,
  }));
  const jh = await dom(host), jg = await dom(guest);
  console.log('join HOST', JSON.stringify(jh));
  console.log('join GUEST', JSON.stringify(jg));
  console.log('errors at join', errCount); logs.slice(0, 5).forEach(l => console.log(l));
  const joinOk = jh.p0 && jg.p0 && Math.abs(jh.p0[0] - jg.p0[0]) < 3 && Math.abs(jh.p1[0] - jg.p1[0]) < 3;

  async function playMatch(label, winner) {
    const t0 = Date.now();
    const loserPage = winner === 'host' ? guest : host;
    const winnerPage = winner === 'host' ? host : guest;
    const winnerHoriz = winner === 'host' ? 'ArrowRight' : 'ArrowLeft';
    let roundsScripted = 0, lastScore = '';
    for (let i = 0; i < 600; i++) {
      const [h, g] = await Promise.all([dom(host), dom(guest)]);
      if (h.overlay && g.overlay && /Champion|takes the match/.test(h.name) && /Champion|takes the match/.test(g.name)) {
        console.log(label, 'finished in', ((Date.now() - t0) / 1000).toFixed(1), 's rounds scripted', roundsScripted,
          'HOST', h.name, '|', h.text, '|', h.primary,
          ' GUEST', g.name, '|', g.text, '|', g.primary, 'errors', errCount);
        return { h, g, roundsScripted };
      }
      // nuovo round in corsa: teste appena partite dalle posizioni iniziali
      const running = !h.overlay && h.p0 && h.p0[0] >= 9.5 && h.p0[0] <= 18 && Math.abs(h.p0[1] - 20) < 1.5;
      if (running && h.score !== lastScore + '|scripted') {
        lastScore = h.score + '|scripted';
        roundsScripted++;
        await winnerPage.keyboard.press('ArrowDown');
        await loserPage.keyboard.press('ArrowUp');
        await sleep(750);
        await winnerPage.keyboard.press(winnerHoriz);
      }
      await sleep(80);
    }
    console.log(label, 'TIMEOUT', JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    return null;
  }

  const end1 = await playMatch('match1', 'host');

  let rematchStarted = false, end2 = null;
  if (end1) {
    await guest.click('#ov-primary');
    await sleep(900);
    const gWait = await dom(guest);
    console.log('rematch guest waiting:', gWait.overlay, '|', gWait.name, '|', gWait.primary, 'errors', errCount);
    await host.click('#ov-primary');
    for (const p of [host, guest]) await p.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    for (let i = 0; i < 60 && !rematchStarted; i++) {
      const [h, g] = await Promise.all([dom(host), dom(guest)]);
      rematchStarted = !h.overlay && !g.overlay;
      if (!rematchStarted) await sleep(200);
    }
    console.log('rematch started:', rematchStarted, 'errors', errCount);
    if (rematchStarted) end2 = await playMatch('match2', 'guest');
  }

  const mirrored = (e, winner) => {
    if (!e) return false;
    // host: "● You X · ■ Rival Y"; guest: "● Rival X · ■ You Y"
    const mh = e.h.text.match(/You (\d+)\s+·\s+■ Rival (\d+)/);
    const mg = e.g.text.match(/Rival (\d+)\s+·\s+■ You (\d+)/);
    if (!mh || !mg) return false;
    const h = mh.slice(1).map(Number), g = mg.slice(1).map(Number);
    const scoreOk = h[0] === g[0] && h[1] === g[1];
    const winOk = winner === 'host'
      ? (e.h.name === 'Champion of the grid!' && /takes the match/.test(e.g.name) && h[0] === 3 && h[1] === 0)
      : (/takes the match/.test(e.h.name) && e.g.name === 'Champion of the grid!' && h[0] === 0 && h[1] === 3);
    return scoreOk && winOk && e.roundsScripted >= 3;
  };
  const statsH = (await dom(host)).stats, statsG = (await dom(guest)).stats;
  console.log('stats HOST', JSON.stringify(statsH), 'GUEST', JSON.stringify(statsG));
  const ok = !!(joinOk && end1 && end2 && rematchStarted && mirrored(end1, 'host') && mirrored(end2, 'guest')
    && statsH && statsG && statsH.direct === false && statsG.direct === false);
  console.log('complete:', ok, 'joinOk', joinOk, 'mirrored1', mirrored(end1, 'host'), 'mirrored2', mirrored(end2, 'guest'));
  console.log('ERRORS', errCount);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && errCount === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
