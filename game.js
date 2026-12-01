// ================================================================
//  LIGHT BIKES — PewPlay
//  @bg #03040a
//  @accent #39d7ff
//  @files art.js
//  Moto di luce in un'arena al neon: ogni moto lascia un muro dietro
//  di sé. Chiudi gli avversari, non sbattere. Primo a tre round.
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp } = PP;
  const A = PP.art;

  const GAME_ID = 'light-bikes';
  const MODES = [{ label: '1 rival', desc: 'A duel in the arena' }, { label: '3 rivals', desc: 'Four bikes, total chaos' }];
  const LEVELS = ['Easy', 'Normal', 'Hard'];
  const COL = ['#39d7ff', '#ff8a2a', '#ff3fa8', '#9dff4a'];
  const NAMES = ['You', 'Orange', 'Pink', 'Lime'];
  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

  let mode = 0, level = 1;
  let GW, GH, grid, bikes, tick, stepT, wins, roundOver, roundT, over, queue, crashes;
  let geo = {};

  function setupRound() {
    GW = 64; GH = 40;
    grid = new Uint8Array(GW * GH);
    const n = mode === 0 ? 2 : 4;
    const starts = [[8, GH / 2, 0], [GW - 9, GH / 2, 2], [GW / 2, 5, 1], [GW / 2, GH - 6, 3]];
    bikes = [];
    for (let i = 0; i < n; i++) { const [x, y, d] = starts[i]; bikes.push({ x, y, d, alive: true, trail: [[x, y]], i }); grid[y * GW + x] = i + 1; }
    stepT = 0; tick = 0; roundOver = false; roundT = 0; queue = []; crashes = [];
  }
  function start() {
    wins = new Array(mode === 0 ? 2 : 4).fill(0); over = false;
    setupRound();
    store.set('played', store.get('played', 0) + 1);
  }
  const free = (x, y) => x >= 0 && y >= 0 && x < GW && y < GH && !grid[y * GW + x];

  // spazio raggiungibile da una cella (limitato, per decidere dove girare)
  function space(x, y, limit) {
    if (!free(x, y)) return 0;
    const seen = new Set([y * GW + x]), q = [[x, y]];
    for (let k = 0; k < q.length && seen.size < limit; k++) {
      const [cx, cy] = q[k];
      for (const [dx, dy] of DIRS) { const nx = cx + dx, ny = cy + dy, key = ny * GW + nx; if (free(nx, ny) && !seen.has(key)) { seen.add(key); q.push([nx, ny]); } }
    }
    return seen.size;
  }
  function aiTurn(b) {
    const opts = [b.d, (b.d + 1) % 4, (b.d + 3) % 4];
    const limit = [60, 200, 500][level];
    let best = b.d, bv = -1;
    for (const d of opts) {
      const [dx, dy] = DIRS[d], nx = b.x + dx, ny = b.y + dy;
      let v = space(nx, ny, limit);
      if (d === b.d) v += 2;                                   // preferisci andare dritto
      if (level === 2) { // va verso il giocatore per chiuderlo
        const me = bikes[0];
        if (me.alive) v += Math.max(0, 10 - (Math.abs(nx - (me.x + DIRS[me.d][0] * 4)) + Math.abs(ny - (me.y + DIRS[me.d][1] * 4)))) * 0.6;
      }
      if (level === 0) v *= 0.6 + Math.random() * 0.8;
      if (v > bv) { bv = v; best = d; }
    }
    if (level === 0 && Math.random() < 0.03) best = opts[1 + Math.floor(Math.random() * 2)];
    b.d = best;
  }
  function step() {
    tick++;
    if (queue.length) { const d = queue.shift(); if (d !== (bikes[0].d + 2) % 4) bikes[0].d = d; }
    if (auto && bikes[0].alive) aiTurn(bikes[0]);
    for (const b of bikes) if (b.alive && b.i > 0) aiTurn(b);
    const next = bikes.map(b => (b.alive ? [b.x + DIRS[b.d][0], b.y + DIRS[b.d][1]] : null));
    // collisioni (anche testa contro testa)
    bikes.forEach((b, i) => {
      if (!b.alive) return;
      const [nx, ny] = next[i];
      const headOn = next.some((o, j) => j !== i && o && o[0] === nx && o[1] === ny);
      if (!free(nx, ny) || headOn) { b.alive = false; crashes.push({ x: b.x, y: b.y, c: COL[i], t: 0 }); sfx.noise(0.4, 0.15, 900); PP.shake = i === 0 ? 10 : 4; const p = cell(b.x, b.y); PP.burst(p.x, p.y, [COL[i], '#fff'], 40, 300, 3, 0.8, 0); }
    });
    bikes.forEach((b, i) => { if (!b.alive) return; b.x = next[i][0]; b.y = next[i][1]; grid[b.y * GW + b.x] = i + 1; b.trail.push([b.x, b.y]); });
    const alive = bikes.filter(b => b.alive);
    if (alive.length <= 1 || !bikes[0].alive) {
      roundOver = true; roundT = 0;
      let w = -1;
      if (alive.length === 1) w = alive[0].i;
      else if (alive.length > 1) w = alive[Math.floor(Math.random() * alive.length)].i;   // il giocatore è fuori: il round va a uno dei superstiti
      if (w >= 0) { wins[w]++; msg = w === 0 ? 'You win the round!' : `${NAMES[w]} wins the round`; if (w === 0) sfx.win(); else sfx.lose(); }
      else msg = 'Draw!';
      if (Math.max(...wins) >= 3) setTimeout(() => endMatch(), 900);
    }
  }
  let msg = '';
  function endMatch() {
    if (over) return;
    over = true;
    const win = wins[0] >= 3;
    const st = store.get('stats', { w: 0, g: 0 }); st.g++; if (win) st.w++; store.set('stats', st);
    PP.game.overDelay = 300;
    PP.result({ title: win ? 'Champion of the grid!' : `${NAMES[wins.indexOf(Math.max(...wins))]} takes the match`, score: wins[0], label: 'rounds won', record: false, stats: wins.slice(1).map((v, i) => ({ label: NAMES[i + 1], value: v })) });
  }

  // ── DISEGNO ─────────────────────────────────────
  function layout() {
    const W = PP.W, H = PP.H, top = 56;
    const c = Math.min((W - 16) / GW, (H - top - 12) / GH);
    geo = { W, H, c, x0: (W - c * GW) / 2, y0: top + (H - top - 12 - c * GH) / 2 };
  }
  const cell = (x, y) => ({ x: geo.x0 + (x + 0.5) * geo.c, y: geo.y0 + (y + 0.5) * geo.c });
  function draw(ctx, W, H) {
    if (!grid) setupRound();
    layout();
    ctx.fillStyle = '#03040a'; ctx.fillRect(0, 0, W, H);
    const { c, x0, y0 } = geo, aw = c * GW, ah = c * GH;
    // pavimento lucido con griglia
    const fl = ctx.createLinearGradient(0, y0, 0, y0 + ah); fl.addColorStop(0, '#071224'); fl.addColorStop(1, '#0b0a1e');
    ctx.fillStyle = fl; ctx.fillRect(x0, y0, aw, ah);
    ctx.save(); ctx.globalAlpha = 0.25; ctx.fillStyle = A.pat(ctx, 'metal', { color: '#1a2a44', scale: 0.8 }); ctx.fillRect(x0, y0, aw, ah); ctx.restore();
    ctx.strokeStyle = 'rgba(57,215,255,.09)'; ctx.lineWidth = 1; ctx.beginPath();
    for (let x = 0; x <= GW; x += 4) { ctx.moveTo(x0 + x * c, y0); ctx.lineTo(x0 + x * c, y0 + ah); }
    for (let y = 0; y <= GH; y += 4) { ctx.moveTo(x0, y0 + y * c); ctx.lineTo(x0 + aw, y0 + y * c); }
    ctx.stroke();
    // bordo arena
    ctx.save(); ctx.shadowColor = '#39d7ff'; ctx.shadowBlur = 16; ctx.strokeStyle = '#7fe8ff'; ctx.lineWidth = 2; ctx.strokeRect(x0, y0, aw, ah); ctx.restore();
    // scie luminose
    for (const b of bikes) {
      if (b.trail.length < 2) continue;
      const path = () => { ctx.beginPath(); b.trail.forEach(([x, y], k) => { const p = cell(x, y); k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); }); };
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.globalAlpha = b.alive ? 1 : 0.45;
      ctx.strokeStyle = A.alpha(COL[b.i], 0.25); ctx.lineWidth = c * 1.4; path(); ctx.stroke();
      ctx.strokeStyle = COL[b.i]; ctx.lineWidth = c * 0.55; path(); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = c * 0.18; path(); ctx.stroke();
      ctx.restore();
    }
    // moto
    const k = clamp(stepT / stepTime(), 0, 1);
    for (const b of bikes) {
      if (!b.alive) continue;
      const p = cell(b.x, b.y);
      const ang = [0, Math.PI / 2, Math.PI, -Math.PI / 2][b.d];
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(ang);
      A.glow(ctx, 0, 0, c * 4, COL[b.i], 0.35);
      ctx.fillStyle = '#0a0c14'; ctx.beginPath(); ctx.roundRect(-c * 1.6, -c * 0.55, c * 2.4, c * 1.1, c * 0.5); ctx.fill();
      ctx.strokeStyle = COL[b.i]; ctx.lineWidth = Math.max(1.5, c * 0.25); ctx.stroke();
      ctx.fillStyle = COL[b.i]; ctx.beginPath(); ctx.arc(c * 0.5, 0, c * 0.35, 0, 7); ctx.fill();
      ctx.restore();
    }
    void k;
    for (const cr of crashes) { cr.t += 1 / 60; if (cr.t < 0.6) { const p = cell(cr.x, cr.y); ctx.strokeStyle = A.alpha(cr.c, 1 - cr.t / 0.6); ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(p.x, p.y, c * (1 + cr.t * 12), 0, 7); ctx.stroke(); } }
    PP.drawFx();
    // punteggio
    PP.text('Light Bikes', 14, 24, 16, '#fff', 'left', 850);
    wins && wins.forEach((v, i) => { ctx.fillStyle = COL[i]; ctx.beginPath(); ctx.arc(20 + i * 56, 44, 6, 0, 7); ctx.fill(); PP.text(`${v}`, 32 + i * 56, 44, 13, '#fff', 'left', 850); });
    if (roundOver && msg) PP.text(msg, W / 2, H / 2, 26, '#fff', 'center', 900);
    if (!roundOver && tick < 3 && PP.state === 'playing') PP.text('Steer with arrows or swipes', W / 2, y0 + ah * 0.75, 14, 'rgba(255,255,255,.7)', 'center', 700);
  }
  const stepTime = () => [0.075, 0.06, 0.05][level];

  function update(dt) {
    if (!grid || over || frozen) return;
    if (roundOver) { roundT += dt; if (roundT > 1.8 && Math.max(...wins) < 3) { msg = ''; setupRound(); } return; }
    stepT += dt;
    while (stepT >= stepTime() && !roundOver) { stepT -= stepTime(); step(); }
  }

  // ── INPUT ───────────────────────────────────────
  function turnTo(d) { queue.push(d); if (queue.length > 3) queue.shift(); }
  function keyDown(code) {
    const d = { ArrowRight: 0, KeyD: 0, ArrowDown: 1, KeyS: 1, ArrowLeft: 2, KeyA: 2, ArrowUp: 3, KeyW: 3 }[code];
    if (d !== undefined) turnTo(d);
  }
  let sw = null;
  function pointerDown(p) { sw = { x: p.x, y: p.y }; }
  function pointerMove(p) {
    if (!sw) return;
    const dx = p.x - sw.x, dy = p.y - sw.y;
    if (Math.hypot(dx, dy) > 26) { turnTo(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3)); sw = { x: p.x, y: p.y }; }
  }
  function pointerUp(p) {
    if (sw && Math.hypot(p.x - sw.x, p.y - sw.y) < 12) { // tocco: gira a sinistra/destra rispetto alla moto
      const d = bikes[0].d; turnTo(p.x < PP.W / 2 ? (d + 3) % 4 : (d + 1) % 4);
    }
    sw = null;
  }

  let auto = false, frozen = false;
  function demo(n) {
    mode = n === 2 ? 1 : 0; start(); auto = true;
    for (let k = 0; k < [0, 60, 90, 20][n]; k++) { if (!roundOver) step(); }
    if (roundOver) { setupRound(); for (let k = 0; k < 40; k++) step(); }
    wins = wins.map((_, i) => [[0, 0], [1, 1], [2, 1, 0, 1], [0, 0]][n][i] || 0);
    roundOver = false; msg = ''; frozen = true;
  }
  const _start = start;

  function icon(c, S) {
    c.fillStyle = '#071224'; c.fillRect(0, 0, S, S);
    c.strokeStyle = 'rgba(57,215,255,.15)'; c.lineWidth = 1; for (let k = 0; k <= 8; k++) { c.beginPath(); c.moveTo(k * S / 8, 0); c.lineTo(k * S / 8, S); c.moveTo(0, k * S / 8); c.lineTo(S, k * S / 8); c.stroke(); }
    const trail = (pts, col) => { c.lineJoin = 'round'; c.lineCap = 'round'; c.strokeStyle = A.alpha(col, 0.3); c.lineWidth = S * 0.07; c.beginPath(); pts.forEach(([x, y], k) => (k ? c.lineTo(x * S, y * S) : c.moveTo(x * S, y * S))); c.stroke(); c.strokeStyle = col; c.lineWidth = S * 0.03; c.stroke(); c.strokeStyle = '#fff'; c.lineWidth = S * 0.01; c.stroke(); };
    trail([[0.1, 0.8], [0.45, 0.8], [0.45, 0.35], [0.7, 0.35]], COL[0]);
    trail([[0.9, 0.15], [0.9, 0.6], [0.6, 0.6], [0.6, 0.48]], COL[1]);
    A.glow(c, S * 0.7, S * 0.35, S * 0.12, COL[0], 0.8); A.glow(c, S * 0.6, S * 0.48, S * 0.12, COL[1], 0.8);
  }

  PP.run({
    id: GAME_ID,
    title: 'Light Bikes',
    intro: 'Race a light bike that leaves a glowing wall behind it.\nTrap your rivals in your trail and avoid every wall. First to win three rounds takes the match.',
    stats: () => { const st = store.get('stats', { w: 0, g: 0 }); return [{ label: 'Matches won', value: st.w, hi: true }, { label: 'Played', value: st.g }]; },
    choices: () => [
      { label: 'Arena', style: 'cards', value: mode, options: MODES, onChange: i => { mode = i; store.set('mode', i); } },
      { label: 'Rivals', value: level, options: LEVELS, descs: ['Slow and careless', 'Smart about space', 'Fast and aggressive'], onChange: i => { level = i; store.set('level', i); } },
    ],
    pauseText: () => wins.map((v, i) => `${NAMES[i]} ${v}`).join(' · '),
    init() { mode = store.get('mode', 0); level = store.get('level', 1); },
    start() { auto = false; frozen = false; _start(); }, update, draw, keyDown, pointerDown, pointerMove, pointerUp, demo, icon,
  });
})();
