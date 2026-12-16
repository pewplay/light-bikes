/* Light Bikes by PewPlay — original PewPlay game, revised.
 * Mechanics kept from the original: 64x40 arena, bikes that never stop and
 * leave a solid trail, right-angle turns only, 1 rival or 3 rivals against
 * the computer (Easy/Normal/Hard, same space-flood AI), first to 3 rounds,
 * old save keys (mode/level/played/stats/muted under "light-bikes:").
 * Added: common pp-start/pp-panel shell, light/dark themes, 2 players on
 * one screen (arrows + W A S D, turn buttons on touch) and Online duels.
 *
 * Online is real time and follows the latency rule (multiplayer/README.md):
 * the host runs the authoritative fixed-step simulation (50 ms steps) and
 * streams state through pewplay-net.js (60/s direct, 30/s relay) with the
 * true message age. The guest never waits for the host to see its own turn:
 * a turn bends the predicted head in the same frame it is pressed and is
 * sent as a reliable event; the host applies it at its next step and its
 * state reconciles the prediction. On the guest screen both drawn heads
 * are display movers: they glide continuously and turn at right angles
 * (one axis per frame, never diagonally), speeding up or slowing down to
 * stay with the authoritative state (extrapolated by message age, cap
 * 100 ms) instead of teleporting cell to cell when a snapshot lands.
 * Zero-bar HUD (Tank Duel standard, adapted): mode panel top-left, big
 * scoreboard top-centre with a colour bar per bike, red fullscreen +
 * pause/sound top-right (also in the menu), mini ping bottom-left
 * online only, small ghost turn pads on touch. Clean panels, the neon
 * stays in the arena.
 * Probes p0/p1/ball report head positions in cell coordinates on both
 * screens for lag-test.cjs; there is no pointer-follow piece in this game,
 * so no meScreen probe (the local command is a turn, measured in tests as
 * input -> predicted bend in the same frame).
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var GW = 64, GH = 40;
  var DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  var COL = ['#19b8e6', '#ff8a2a', '#ff3fa8', '#7ed321'];
  var COL_DARK = ['#39d7ff', '#ff9a3d', '#ff5cb8', '#9dff4a'];
  var NAMES = ['You', 'Orange', 'Pink', 'Lime'];
  var GLYPH = ['\u25CF', '\u25A0', '\u25B2', '\u25C6']; // round, square, triangle, diamond
  var STEP_CPU = [75, 60, 50];      // ms per cell, as the original
  var STEP_DUO = 60, STEP_ONLINE = 50;
  var WIN_ROUNDS = 3;

  /* ---------- storage (old keys, same formats) ---------- */
  var store = {
    get: function (k, fb) {
      try { var v = localStorage.getItem('light-bikes:' + k); return v === null ? fb : JSON.parse(v); }
      catch (e) { return fb; }
    },
    set: function (k, v) { try { localStorage.setItem('light-bikes:' + k, JSON.stringify(v)); } catch (e) {} }
  };
  var arena = store.get('mode', 0) ? 1 : 0;       // 0 = 1 rival, 1 = 3 rivals
  var level = Math.min(2, Math.max(0, store.get('level', 1) | 0));
  var muted = !!store.get('muted', false);

  /* ---------- audio: tiny WebAudio bleeps, from code ---------- */
  var AC = null;
  function beep(freq, dur, type, vol, slide) {
    if (muted) return;
    try {
      AC = AC || new (window.AudioContext || window.webkitAudioContext)();
      if (AC.state === 'suspended') AC.resume();
      var o = AC.createOscillator(), g = AC.createGain(), t = AC.currentTime;
      o.type = type || 'square'; o.frequency.setValueAtTime(freq, t);
      if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
      g.gain.setValueAtTime(vol || 0.05, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(AC.destination); o.start(t); o.stop(t + dur);
    } catch (e) {}
  }
  function sndTurn() { beep(660, 0.05, 'square', 0.02); }
  function sndCrash() { beep(220, 0.35, 'sawtooth', 0.07, 40); }
  function sndRound(win) { beep(win ? 784 : 330, 0.16, 'triangle', 0.06); setTimeout(function () { beep(win ? 1047 : 262, 0.22, 'triangle', 0.06); }, 130); }
  function sndCount(go) { beep(go ? 1047 : 523, go ? 0.2 : 0.09, 'triangle', 0.05); }

  /* ---------- game state ---------- */
  var mode = null;            // 'cpu' | 'duo' | 'online'
  var phase = 'menu';         // 'count' | 'run' | 'roundover' | 'matchover'
  var bikes = [], grid = null, wins = [], tick = 0, rid = 0;
  var disp = [null, null], predQueue = []; // guest display heads + predicted turns
  var stepMs = STEP_DUO, acc = 0, countT = 0, roundT = 0, msg = '', msgSub = '';
  var paused = false, matchCounted = false;
  var crashes = [];
  var reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  function bikeCount() { return mode === 'cpu' ? (arena === 0 ? 2 : 4) : 2; }
  function names() {
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    if (mode === 'online') return room && room.isHost ? ['You', 'Rival'] : ['Rival', 'You'];
    return NAMES;
  }
  function setupRound() {
    rid++;
    grid = new Uint8Array(GW * GH);
    var n = bikeCount();
    var starts = [[8, GH / 2, 0], [GW - 9, GH / 2, 2], [GW / 2, 5, 1], [GW / 2, GH - 6, 3]];
    bikes = [];
    for (var i = 0; i < n; i++) {
      var s = starts[i];
      bikes.push({ i: i, x: s[0], y: s[1], px: s[0], py: s[1], d: s[2], alive: true, trail: [[s[0], s[1]]], queue: [] });
      grid[s[1] * GW + s[0]] = i + 1;
    }
    tick = 0; acc = 0; crashes = []; msg = ''; msgSub = '';
    disp = [null, null]; predQueue = [];
  }
  function startMatch(m) {
    mode = m;
    stepMs = m === 'cpu' ? STEP_CPU[level] : m === 'online' ? STEP_ONLINE : STEP_DUO;
    wins = []; for (var i = 0; i < bikeCount(); i++) wins.push(0);
    matchCounted = false;
    if (m === 'cpu') store.set('played', store.get('played', 0) + 1);
    setupRound();
    showStage();
    beginCountdown(1500);
  }
  function beginCountdown(ms) {
    phase = 'count'; countT = ms; acc = 0;
    sndCount(false);
  }

  /* ---------- simulation (original rules) ---------- */
  function free(x, y) { return x >= 0 && y >= 0 && x < GW && y < GH && !grid[y * GW + x]; }
  function space(x, y, limit) {
    if (!free(x, y)) return 0;
    var seen = new Set([y * GW + x]), q = [[x, y]];
    for (var k = 0; k < q.length && seen.size < limit; k++) {
      var cx = q[k][0], cy = q[k][1];
      for (var j = 0; j < 4; j++) {
        var nx = cx + DIRS[j][0], ny = cy + DIRS[j][1], key = ny * GW + nx;
        if (free(nx, ny) && !seen.has(key)) { seen.add(key); q.push([nx, ny]); }
      }
    }
    return seen.size;
  }
  function aiTurn(b) {
    var opts = [b.d, (b.d + 1) % 4, (b.d + 3) % 4];
    var limit = [60, 200, 500][level];
    var best = b.d, bv = -1;
    for (var k = 0; k < 3; k++) {
      var d = opts[k], nx = b.x + DIRS[d][0], ny = b.y + DIRS[d][1];
      var v = space(nx, ny, limit);
      if (d === b.d) v += 2;
      if (level === 2 && bikes[0].alive) {
        var me = bikes[0];
        v += Math.max(0, 10 - (Math.abs(nx - (me.x + DIRS[me.d][0] * 4)) + Math.abs(ny - (me.y + DIRS[me.d][1] * 4)))) * 0.6;
      }
      if (level === 0) v *= 0.6 + Math.random() * 0.8;
      if (v > bv) { bv = v; best = d; }
    }
    if (level === 0 && Math.random() < 0.03) best = opts[1 + Math.floor(Math.random() * 2)];
    b.d = best;
  }
  function isHuman(i) {
    if (mode === 'cpu') return i === 0;
    if (mode === 'duo') return i < 2;
    return true; // online: host bike 0 local, bike 1 from guest events
  }
  function step() {
    tick++;
    var i, b;
    for (i = 0; i < bikes.length; i++) {
      b = bikes[i];
      if (!b.alive) continue;
      if (mode === 'cpu' && i > 0) aiTurn(b);
      else if (b.queue.length) {
        var d = b.queue.shift();
        if (d !== (b.d + 2) % 4 && d !== b.d) b.d = d;
      }
    }
    var next = bikes.map(function (bb) { return bb.alive ? [bb.x + DIRS[bb.d][0], bb.y + DIRS[bb.d][1]] : null; });
    var died = [];
    bikes.forEach(function (bb, j) {
      if (!bb.alive) return;
      var nx = next[j][0], ny = next[j][1];
      var headOn = next.some(function (o, k) { return k !== j && o && o[0] === nx && o[1] === ny; });
      // swapping heads is also a crash (crossing through each other)
      var swap = bikes.some(function (o, k) { return k !== j && o.alive && next[k] && next[k][0] === bb.x && next[k][1] === bb.y && nx === o.x && ny === o.y; });
      if (!free(nx, ny) || headOn || swap) died.push(j);
    });
    died.forEach(function (j) {
      var bb = bikes[j];
      bb.alive = false;
      crashes.push({ x: bb.x, y: bb.y, i: j, t: 0 });
      sndCrash();
    });
    bikes.forEach(function (bb, j) {
      bb.px = bb.x; bb.py = bb.y;
      if (!bb.alive) return;
      bb.x = next[j][0]; bb.y = next[j][1];
      grid[bb.y * GW + bb.x] = j + 1;
      bb.trail.push([bb.x, bb.y]);
    });
    var alive = bikes.filter(function (bb) { return bb.alive; });
    var humanOut = mode === 'cpu' && !bikes[0].alive;
    if (alive.length <= 1 || humanOut) endRound(alive);
  }
  function endRound(alive) {
    phase = 'roundover'; roundT = 0;
    var w = -1;
    if (alive.length === 1) w = alive[0].i;
    else if (alive.length > 1) w = alive[Math.floor(Math.random() * alive.length)].i;
    var nm = names();
    if (w >= 0) {
      wins[w]++;
      msg = (mode !== 'duo' && nm[w] === 'You') ? 'You win the round!' : nm[w] + ' wins the round';
      sndRound(nm[w] === 'You');
    } else { msg = 'Draw!'; sndRound(false); }
    msgSub = scoreLine();
    updateHud();
    if (mode === 'online' && room && room.isHost) {
      net.event('round', { k: 'round', w: w, wins: wins.slice(), rid: rid });
    }
  }
  function scoreLine() {
    var nm = names();
    return wins.map(function (v, i) { return GLYPH[i] + ' ' + nm[i] + ' ' + v; }).join('  ·  ');
  }
  function matchWinner() {
    for (var i = 0; i < wins.length; i++) if (wins[i] >= WIN_ROUNDS) return i;
    return -1;
  }
  function endMatch() {
    phase = 'matchover';
    var w = matchWinner(), nm = names();
    if (mode === 'cpu' && !matchCounted) {
      matchCounted = true;
      var st = store.get('stats', { w: 0, g: 0 });
      st.g++; if (w === 0) st.w++;
      store.set('stats', st);
      updateRecord();
    }
    var title = nm[w] === 'You' ? 'Champion of the grid!' : nm[w] + ' takes the match';
    var text = 'Final score — ' + scoreLine() + '.';
    if (mode === 'online') {
      againMe = againPeer = false;
      showOverlay('Online duel', title, text, 'Rematch', function () {
        againMe = true;
        ovPrimary.textContent = 'Waiting for rival…';
        if (net) net.event('again', { k: 'again' });
        if (room && room.isHost && againPeer) hostRematch();
      });
    } else {
      showOverlay(mode === 'duo' ? '2 players' : 'vs Computer', title, text, 'Play again', function () {
        hideOverlay(); startMatch(mode);
      });
    }
  }

  /* ---------- input ---------- */
  function queueTurn(i, d) {
    var b = bikes[i];
    if (!b || !b.alive || phase !== 'run') return;
    var last = b.queue.length ? b.queue[b.queue.length - 1] : b.d;
    if (d === last || d === (last + 2) % 4) return;
    if (b.queue.length < 3) { b.queue.push(d); sndTurn(); }
  }
  function relTurn(i, side) { // side -1 left, +1 right, relative to current heading
    var b = bikes[i];
    if (!b) return;
    var base = b.queue.length ? b.queue[b.queue.length - 1] : b.d;
    queueTurn(i, (base + (side > 0 ? 1 : 3)) % 4);
  }
  function myBikeIndex() { return mode === 'online' && room && !room.isHost ? 1 : 0; }
  function pressTurn(d) {
    if (mode === 'online') {
      if (!room) return;
      if (room.isHost) queueTurn(0, d);
      else guestTurn(d);
    } else queueTurn(0, d);
  }
  function pressRel(side) {
    if (mode === 'online' && room && !room.isHost) {
      var base = predQueue.length ? predQueue[predQueue.length - 1].d : (bikes[1] ? bikes[1].d : 2);
      guestTurn((base + (side > 0 ? 1 : 3)) % 4);
    } else relTurn(myBikeIndex(), side);
  }

  var KEY1 = { ArrowRight: 0, ArrowDown: 1, ArrowLeft: 2, ArrowUp: 3 };
  var KEY2 = { KeyD: 0, KeyS: 1, KeyA: 2, KeyW: 3 };
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Escape' && fsElement()) return; // Esc exits fullscreen, no pause
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (phase !== 'menu' && mode) { e.preventDefault(); togglePause(); }
      return;
    }
    if (!mode || paused || phase !== 'run') return;
    if (KEY1[e.code] !== undefined) { e.preventDefault(); pressTurn(KEY1[e.code]); }
    else if (mode === 'duo' && KEY2[e.code] !== undefined) { e.preventDefault(); queueTurn(1, KEY2[e.code]); }
    else if (mode !== 'duo' && KEY2[e.code] !== undefined) { e.preventDefault(); pressTurn(KEY2[e.code]); }
  });

  // swipe / tap on the arena steers player 1 (or you, online)
  var swipe = null;
  var canvas = $('game'), ctx = canvas.getContext('2d');
  canvas.addEventListener('pointerdown', function (e) { swipe = { x: e.clientX, y: e.clientY, id: e.pointerId }; });
  canvas.addEventListener('pointermove', function (e) {
    if (!swipe || e.pointerId !== swipe.id || paused || phase !== 'run') return;
    var dx = e.clientX - swipe.x, dy = e.clientY - swipe.y;
    // a near-diagonal swipe is ambiguous: wait until one axis clearly wins
    if (Math.hypot(dx, dy) > 26 && Math.max(Math.abs(dx), Math.abs(dy)) > Math.min(Math.abs(dx), Math.abs(dy)) * 1.4) {
      pressTurn(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 0 : 2) : (dy > 0 ? 1 : 3));
      swipe.x = e.clientX; swipe.y = e.clientY;
    }
  });
  canvas.addEventListener('pointerup', function (e) {
    if (swipe && e.pointerId === swipe.id && Math.hypot(e.clientX - swipe.x, e.clientY - swipe.y) < 12 && !paused && phase === 'run') {
      var r = canvas.getBoundingClientRect();
      pressRel(e.clientX < r.left + r.width / 2 ? -1 : 1);
    }
    swipe = null;
  });
  canvas.addEventListener('pointercancel', function () { swipe = null; });

  document.querySelectorAll('.turn-btn').forEach(function (btn) {
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) {
      btn.addEventListener(t, function () { btn.classList.remove('on'); });
    });
    btn.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      btn.blur();
      btn.classList.add('on');
      if (paused || phase !== 'run') return;
      var parts = btn.dataset.turn.split(',');
      var who = +parts[0], side = +parts[1];
      if (mode === 'duo' && who === 2) relTurn(1, side);
      else pressRel(side);
    });
  });

  /* ---------- online ---------- */
  var room = null, net = null;
  var againMe = false, againPeer = false, waitShown = false;
  var hostTickAt = 0, hostAge = 0;                  // guest: when host state was made
  var guestHistTick = -1;

  function guestTurn(d) {
    var b = bikes[1];
    if (!b || !b.alive || phase !== 'run') return;
    var base = predQueue.length ? predQueue[predQueue.length - 1].d : b.d;
    if (d === base || d === (base + 2) % 4) return;
    if (predQueue.length >= 3) return; // host queue holds 3: predict only what it can apply
    predQueue.push({ d: d, at: performance.now() });
    // bend the drawn head at the next frame, at a right angle, from
    // wherever it is now: queued, so rapid turns each get their corner
    if (!disp[1]) guestHead(1, performance.now());
    disp[1].pending.push(d);
    sndTurn();
    if (net) net.event('turn', { k: 'turn', d: d, tick: tick, rid: rid });
  }
  // Drop predicted turns the host has applied (its heading reached them,
  // possibly passing through the first between two snapshots). Never drop
  // one just because time/ticks passed: that snapped the head back and,
  // combined with the snapshot jump, drew it diagonally.
  function prunePred() {
    var b = bikes[1];
    if (!b) { predQueue = []; return; }
    while (predQueue.length && b.d === predQueue[0].d) predQueue.shift();
    if (predQueue.length > 1 && b.d === predQueue[1].d) predQueue.splice(0, 2);
    // safety net only: a reliable turn event should confirm within ~1.5 s
    if (predQueue.length && performance.now() - predQueue[0].at > 1500) predQueue = [];
  }
  function hostState() {
    return {
      ph: phase, tick: tick, rid: rid, wins: wins.slice(),
      b: bikes.map(function (b) { return [b.x, b.y, b.d, b.alive ? 1 : 0]; }),
      hist: hist.slice(-14)
    };
  }
  var hist = []; // host: [tick, x0,y0,d0,a0, x1,y1,d1,a1] per step, for guest gap filling
  function pushHist() {
    if (bikes.length < 2) return;
    hist.push([tick, bikes[0].x, bikes[0].y, bikes[0].d, bikes[0].alive ? 1 : 0,
      bikes[1].x, bikes[1].y, bikes[1].d, bikes[1].alive ? 1 : 0]);
    if (hist.length > 40) hist.shift();
  }
  function guestApplyState(p, age) {
    if (!p || mode !== 'online' || !room || room.isHost) return;
    hostAge = age; hostTickAt = performance.now() - age;
    if (waitShown) { waitShown = false; hideOverlay(); }
    if (p.rid !== rid) {
      // new round started on the host: reset trails from its heads
      rid = p.rid; tick = p.tick; wins = p.wins.slice();
      bikes = p.b.map(function (h, i) {
        return { i: i, x: h[0], y: h[1], px: h[0], py: h[1], d: h[2], alive: !!h[3], trail: [[h[0], h[1]]], queue: [] };
      });
      grid = new Uint8Array(GW * GH);
      bikes.forEach(function (b, i) { grid[b.y * GW + b.x] = i + 1; });
      hist = []; guestHistTick = p.tick;
      predQueue = []; disp = [null, null];
      if (phase !== 'matchover') { phase = p.ph === 'count' ? 'count' : 'run'; countT = 900; }
      updateHud();
      return;
    }
    wins = p.wins.slice();
    // fill trails from the host step history (covers lost states)
    var needSync = false;
    (p.hist || []).forEach(function (h) {
      if (h[0] <= guestHistTick) return;
      if (h[0] > guestHistTick + 1 && guestHistTick >= 0) needSync = true;
      guestHistTick = h[0];
      for (var i = 0; i < 2; i++) {
        var x = h[1 + i * 4], y = h[2 + i * 4], b = bikes[i];
        if (!b) continue;
        var last = b.trail[b.trail.length - 1];
        if (!last || last[0] !== x || last[1] !== y) {
          if (last && Math.abs(last[0] - x) + Math.abs(last[1] - y) > 1) needSync = true;
          b.trail.push([x, y]);
          if (x >= 0 && y >= 0 && x < GW && y < GH) grid[y * GW + x] = i + 1;
        }
      }
    });
    if (needSync && net) net.event('sync?', { k: 'sync?' });
    tick = Math.max(tick, p.tick);
    p.b.forEach(function (h, i) {
      var b = bikes[i]; if (!b) return;
      b.px = b.x; b.py = b.y;
      b.x = h[0]; b.y = h[1]; b.d = h[2];
      if (b.alive && !h[3]) { crashes.push({ x: b.x, y: b.y, i: i, t: 0 }); sndCrash(); }
      b.alive = !!h[3];
    });
    prunePred();
    if (p.ph === 'run' && phase === 'count') phase = 'run';
    updateHud();
  }
  function fullSync() {
    // host -> guest: whole trails as direction strings (reliable event)
    return {
      k: 'sync', rid: rid, tick: tick, wins: wins.slice(), ph: phase,
      b: bikes.map(function (b) {
        var dirs = '';
        for (var j = 1; j < b.trail.length; j++) {
          var dx = b.trail[j][0] - b.trail[j - 1][0], dy = b.trail[j][1] - b.trail[j - 1][1];
          dirs += dx === 1 ? '0' : dy === 1 ? '1' : dx === -1 ? '2' : '3';
        }
        return { s: b.trail[0], dirs: dirs, d: b.d, a: b.alive ? 1 : 0 };
      })
    };
  }
  function guestApplySync(d) {
    if (!d || d.rid !== rid) return;
    tick = d.tick; wins = d.wins.slice(); guestHistTick = d.tick;
    grid = new Uint8Array(GW * GH);
    bikes = d.b.map(function (h, i) {
      var trail = [[h.s[0], h.s[1]]], x = h.s[0], y = h.s[1];
      grid[y * GW + x] = i + 1;
      for (var j = 0; j < h.dirs.length; j++) {
        var dir = DIRS[+h.dirs[j]]; x += dir[0]; y += dir[1];
        trail.push([x, y]); grid[y * GW + x] = i + 1;
      }
      return { i: i, x: x, y: y, px: x, py: y, d: h.d, alive: !!h.a, trail: trail, queue: [] };
    });
    // keep the drawn heads where they are: the movers walk orthogonally
    // back to the authoritative line instead of teleporting diagonally
    predQueue = [];
    disp.forEach(function (dp, i) { if (dp) { dp.pending = []; dp.corr = null; dp.dir = bikes[i].d; } });
    updateHud();
  }
  function onNetEvent(type, d, age) {
    if (mode !== 'online' || !room) return;
    if (type === 'turn' && room.isHost) {
      if (d && d.rid === rid && phase === 'run') queueTurn(1, d.d | 0);
    } else if (type === 'sync?' && room.isHost) {
      if (net) net.event('sync', fullSync());
    } else if (type === 'sync' && !room.isHost) {
      guestApplySync(d);
    } else if (type === 'setup' && !room.isHost) {
      againMe = againPeer = false;
      wins = (d.wins || [0, 0]).slice(); matchCounted = false;
      setupRound(); rid = d.rid; // follow the host round id
      hideOverlay();
      showStage();
      beginCountdown(Math.max(400, (d.cd || 1500) - age));
      if (net) net.event('ack', { k: 'ack' });
    } else if (type === 'round' && !room.isHost) {
      wins = d.wins.slice();
      var nm = names();
      msg = d.w < 0 ? 'Draw!' : nm[d.w] === 'You' ? 'You win the round!' : nm[d.w] + ' wins the round';
      msgSub = scoreLine();
      phase = 'roundover'; roundT = 0;
      sndRound(d.w === 1);
      updateHud();
      if (matchWinner() >= 0) setTimeout(function () { if (mode === 'online' && phase === 'roundover') endMatch(); }, 1600);
    } else if (type === 'again') {
      againPeer = true;
      if (room.isHost && againMe) hostRematch();
      else if (phase === 'matchover') ovPrimary.textContent = 'Rematch — rival is ready!';
    }
  }
  function hostRematch() {
    againMe = againPeer = false;
    hideOverlay();
    startMatch('online');
    if (net) net.event('setup', { k: 'setup', rid: rid, wins: wins.slice(), cd: 1500 });
  }
  function leaveOnline() {
    if (net) { try { net.destroy(); } catch (e) {} net = null; }
    if (room) { try { room.leave(); } catch (e) {} room = null; }
    $('ping').classList.add('hidden');
  }
  function startOnline(r) {
    room = r;
    mode = 'online';
    againMe = againPeer = false; waitShown = false; predQueue = []; disp = [null, null]; hist = [];
    startMatch('online');
    net = window.PewPlayNet.create(room, {
      getState: function () {
        return room.isHost ? hostState() : { ph: phase, tick: tick, rid: rid };
      },
      onState: function (p, age) { guestApplyState(p, age); },
      onEvent: onNetEvent
    });
    net.probe('p0', function () { var h = headPos(0); return [h[0], h[1]]; });
    net.probe('p1', function () { var h = headPos(1); return [h[0], h[1]]; });
    net.probe('ball', function () { var h = headPos(1); return [h[0], h[1]]; });
    room.on('player-left', function () {
      if (mode === 'online' && phase !== 'matchover') {
        phase = 'matchover';
        showOverlay('Online duel', 'Your rival left', 'The match ended early. Head back and find a new rival!', 'Main menu', openMenu);
      }
    });
    room.on('closed', function () {
      if (mode === 'online' && phase !== 'matchover') {
        phase = 'matchover';
        showOverlay('Online duel', 'Match closed', 'The host closed the match.', 'Main menu', openMenu);
      }
    });
    if (room.isHost) {
      net.event('setup', { k: 'setup', rid: rid, wins: wins.slice(), cd: Math.round(countT) });
    }
  }

  /* ---------- drawing ---------- */
  var geo = { c: 10, x0: 0, y0: 0, w: 0, h: 0 };
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function resize() {
    var W = window.innerWidth, H = window.innerHeight;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(50, Math.round(W * dpr));
    canvas.height = Math.max(50, Math.round(H * dpr));
    // zero-bar HUD owns the top row (portrait: scoreboard on a second row)
    var portrait = W <= 640, compact = H <= 520 && W > 560;
    var top = portrait ? 148 : compact ? 82 : 110;
    var availW = W - 40, availH = H - top - 20;
    var c = Math.min(availW / GW, availH / GH);
    geo = { c: c, x0: (W - c * GW) / 2, y0: top + (availH - c * GH) / 2, w: W, h: H, dpr: dpr };
  }
  window.addEventListener('resize', resize);
  window.addEventListener('pewplay-theme', function () {});

  // Guest display head: a mover that only ever travels along one axis.
  // The old formula (authoritative cell + predicted offset on the other
  // axis) moved diagonally whenever a snapshot landed mid-turn, and the
  // single predicted heading was overwritten/cleared after a couple of
  // rapid turns, snapping the head back across the corner. Here the head
  // keeps its own position and heading: turns (predicted for my bike,
  // authoritative for the rival) bend it at a right angle from wherever
  // it is, one axis per frame; speed eases up/down to stay with the
  // authoritative head extrapolated by message age; a lateral offset
  // left by prediction is walked off with a small orthogonal jog.
  function guestHead(i, now, update) {
    var b = bikes[i];
    var dp = disp[i];
    if (!dp) {
      dp = disp[i] = { x: b.x, y: b.y, dir: b.d, lastT: now, pending: [], corr: null, corrAt: 0 };
      return [dp.x, dp.y];
    }
    // move once per drawn frame only: headPos is also called by probes
    // and twice per draw, and several small updates between two samples
    // could add up to a diagonal displacement
    if (!update) return [dp.x, dp.y];
    var dt = Math.min(100, Math.max(0, now - dp.lastT));
    dp.lastT = now;
    if (phase !== 'run' || !b.alive || dt === 0) return [dp.x, dp.y];
    var ageMs = Math.min(100, Math.max(0, now - hostTickAt));
    var tx = b.x + DIRS[b.d][0] * ageMs / STEP_ONLINE;
    var ty = b.y + DIRS[b.d][1] * ageMs / STEP_ONLINE;
    if (Math.hypot(tx - dp.x, ty - dp.y) > 24) { // true desync only, never mid-turn
      dp.x = tx; dp.y = ty; dp.dir = b.d; dp.pending = []; dp.corr = null;
      return [dp.x, dp.y];
    }
    var budget = Math.min(0.75, dt / STEP_ONLINE); // cells/frame cap: a hitch never teleports the head
    if (dp.corr) {
      var stepC = Math.min(budget * 1.5, dp.corr.left);
      dp.x += DIRS[dp.corr.dir][0] * stepC;
      dp.y += DIRS[dp.corr.dir][1] * stepC;
      dp.corr.left -= stepC;
      if (dp.corr.left <= 1e-9) { dp.dir = dp.corr.back; dp.corr = null; }
      return [dp.x, dp.y]; // remainder discarded: one axis this frame
    }
    if (dp.pending.length) dp.dir = dp.pending.shift();
    else if (i !== 1 || !predQueue.length) dp.dir = b.d;
    // else: my predicted heading stands until the host confirms it
    var h = DIRS[dp.dir];
    var relX = tx - dp.x, relY = ty - dp.y;
    var along = relX * h[0] + relY * h[1];
    var lat = relX * -h[1] + relY * h[0]; // signed offset from the true line
    var predicting = i === 1 && (predQueue.length || dp.pending.length);
    if (!predicting && dp.dir === b.d && Math.abs(lat) >= 0.45 && along > -2 &&
        now - dp.corrAt > 300) {
      // jog sideways onto the authoritative line, then resume heading
      var side = lat > 0 ? [-h[1], h[0]] : [h[1], -h[0]];
      var corrDir = DIRS.findIndex(function (d) { return d[0] === side[0] && d[1] === side[1]; });
      dp.corr = { dir: corrDir, left: Math.abs(lat), back: dp.dir };
      dp.corrAt = now;
      var stepJ = Math.min(budget * 1.5, dp.corr.left);
      dp.x += side[0] * stepJ; dp.y += side[1] * stepJ;
      dp.corr.left -= stepJ;
      if (dp.corr.left <= 1e-9) { dp.dir = dp.corr.back; dp.corr = null; }
      return [dp.x, dp.y];
    }
    var speed = predicting ? 0.85 : Math.min(1.7, Math.max(0.4, 1 + along * 0.6));
    var move = budget * speed;
    if (!predicting && along > 0) move = Math.min(move, along + 0.35);
    dp.x = Math.min(GW - 0.5, Math.max(-0.5, dp.x + h[0] * move));
    dp.y = Math.min(GH - 0.5, Math.max(-0.5, dp.y + h[1] * move));
    return [dp.x, dp.y];
  }
  // head position in cell coordinates, gliding between steps.
  function headPos(i) {
    var b = bikes[i];
    if (!b) return [0, 0];
    if (mode === 'online' && room && !room.isHost) return guestHead(i, performance.now(), false);
    var k = phase === 'run' && b.alive ? Math.min(1, acc / stepMs) : 1;
    return [b.px + (b.x - b.px) * k, b.py + (b.y - b.py) * k];
  }
  function draw() {
    if (!grid) return;
    var dark = isDark();
    var dpr = geo.dpr || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var c = geo.c, x0 = geo.x0, y0 = geo.y0, aw = c * GW, ah = c * GH;
    // backdrop: deep navy (or pale sky) with the arena grid running
    // through the margins and two faint light trails, so no space is dead
    var bg = ctx.createLinearGradient(0, 0, 0, geo.h);
    if (dark) { bg.addColorStop(0, '#0d1430'); bg.addColorStop(1, '#05081a'); }
    else { bg.addColorStop(0, '#eef4fd'); bg.addColorStop(1, '#c9dcf4'); }
    ctx.fillStyle = bg; ctx.fillRect(0, 0, geo.w, geo.h);
    ctx.strokeStyle = dark ? 'rgba(57,215,255,.07)' : 'rgba(21,80,140,.1)';
    ctx.lineWidth = 1; ctx.beginPath();
    for (var bx = 48; bx < geo.w; bx += 48) { ctx.moveTo(bx, 0); ctx.lineTo(bx, geo.h); }
    for (var by = 48; by < geo.h; by += 48) { ctx.moveTo(0, by); ctx.lineTo(geo.w, by); }
    ctx.stroke();
    ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = 7;
    ctx.globalAlpha = dark ? .16 : .2; ctx.strokeStyle = dark ? COL_DARK[0] : COL[0];
    ctx.beginPath(); ctx.moveTo(-10, geo.h * .82); ctx.lineTo(geo.w * .3, geo.h * .82);
    ctx.lineTo(geo.w * .3, geo.h * .55); ctx.lineTo(geo.w * .62, geo.h * .55); ctx.stroke();
    ctx.strokeStyle = dark ? COL_DARK[1] : COL[1];
    ctx.beginPath(); ctx.moveTo(geo.w + 10, geo.h * .24); ctx.lineTo(geo.w * .72, geo.h * .24);
    ctx.lineTo(geo.w * .72, geo.h * .48); ctx.lineTo(geo.w * .42, geo.h * .48); ctx.stroke();
    ctx.restore();
    // arena floor
    var fl = ctx.createLinearGradient(x0, y0, x0, y0 + ah);
    if (dark) { fl.addColorStop(0, '#0a1029'); fl.addColorStop(1, '#060a1e'); }
    else { fl.addColorStop(0, '#f4f8fe'); fl.addColorStop(1, '#e2ecfa'); }
    ctx.fillStyle = 'rgba(5,8,26,.35)';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x0, y0 + 7, aw, ah, 10); else ctx.rect(x0, y0 + 7, aw, ah);
    ctx.fill();
    ctx.fillStyle = fl;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x0, y0, aw, ah, 10); else ctx.rect(x0, y0, aw, ah);
    ctx.fill();
    ctx.strokeStyle = dark ? 'rgba(57,215,255,.10)' : 'rgba(21,80,140,.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var gx = 4; gx < GW; gx += 4) { ctx.moveTo(x0 + gx * c, y0); ctx.lineTo(x0 + gx * c, y0 + ah); }
    for (var gy = 4; gy < GH; gy += 4) { ctx.moveTo(x0, y0 + gy * c); ctx.lineTo(x0 + aw, y0 + gy * c); }
    ctx.stroke();
    ctx.strokeStyle = dark ? 'rgba(127,232,255,.35)' : 'rgba(21,153,196,.35)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x0, y0, aw, ah, 10); else ctx.rect(x0, y0, aw, ah);
    ctx.stroke();
    ctx.strokeStyle = dark ? '#7fe8ff' : '#1599c4';
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x0, y0, aw, ah, 10); else ctx.rect(x0, y0, aw, ah);
    ctx.stroke();
    var cols = dark ? COL_DARK : COL;
    if (mode === 'online' && room && !room.isHost) {
      var nowMs = performance.now();
      guestHead(0, nowMs, true); guestHead(1, nowMs, true);
    }
    // trails: colour + a different centre pattern per bike (never colour alone)
    bikes.forEach(function (b) {
      if (b.trail.length < 1) return;
      var head = headPos(b.i);
      var path = function () {
        ctx.beginPath();
        b.trail.forEach(function (p, j) {
          var px = x0 + (p[0] + 0.5) * c, py = y0 + (p[1] + 0.5) * c;
          if (j === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        if (mode === 'online' && room && !room.isHost) {
          // join the authoritative trail to the drawn head with an L, so
          // the last segment is orthogonal even while prediction and the
          // host disagree by a cell or two (both bikes, not just mine)
          var last = b.trail[b.trail.length - 1];
          if (Math.abs(head[0] - last[0]) > 1e-9 && Math.abs(head[1] - last[1]) > 1e-9) {
            ctx.lineTo(x0 + (head[0] + 0.5) * c, y0 + (last[1] + 0.5) * c);
          }
        }
        ctx.lineTo(x0 + (head[0] + 0.5) * c, y0 + (head[1] + 0.5) * c);
      };
      ctx.save();
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.globalAlpha = b.alive ? 1 : 0.4;
      if (dark) { ctx.strokeStyle = cols[b.i]; ctx.globalAlpha *= 0.28; ctx.lineWidth = c * 1.35; path(); ctx.stroke(); ctx.globalAlpha = b.alive ? 1 : 0.4; }
      ctx.strokeStyle = cols[b.i]; ctx.lineWidth = Math.max(2, c * 0.55); path(); ctx.stroke();
      // centre pattern: 0 solid light, 1 dashed dark, 2 dotted light, 3 dashed light
      ctx.strokeStyle = b.i === 1 ? 'rgba(20,16,8,.75)' : 'rgba(255,255,255,.9)';
      ctx.lineWidth = Math.max(1, c * 0.18);
      if (b.i === 1 || b.i === 3) ctx.setLineDash([c * 0.7, c * 0.7]);
      else if (b.i === 2) ctx.setLineDash([0.1, c * 0.8]);
      path(); ctx.stroke();
      ctx.restore();
    });
    // heads: shape per bike + direction nose
    bikes.forEach(function (b) {
      if (!b.alive) return;
      var head = headPos(b.i);
      var px = x0 + (head[0] + 0.5) * c, py = y0 + (head[1] + 0.5) * c;
      var r = Math.max(3, c * 0.62);
      ctx.save();
      ctx.translate(px, py);
      ctx.fillStyle = dark ? '#0a0c14' : '#ffffff';
      ctx.strokeStyle = cols[b.i]; ctx.lineWidth = Math.max(2, c * 0.28);
      ctx.beginPath();
      if (b.i === 0) ctx.arc(0, 0, r, 0, 7);
      else if (b.i === 1) ctx.rect(-r, -r, r * 2, r * 2);
      else if (b.i === 2) { ctx.moveTo(0, -r * 1.15); ctx.lineTo(r * 1.05, r * 0.85); ctx.lineTo(-r * 1.05, r * 0.85); ctx.closePath(); }
      else { ctx.moveTo(0, -r * 1.2); ctx.lineTo(r, 0); ctx.lineTo(0, r * 1.2); ctx.lineTo(-r, 0); ctx.closePath(); }
      ctx.fill(); ctx.stroke();
      var d = (mode === 'online' && room && !room.isHost && disp[b.i]) ? disp[b.i].dir : b.d;
      ctx.fillStyle = cols[b.i];
      ctx.beginPath();
      ctx.arc(DIRS[d][0] * r * 0.45, DIRS[d][1] * r * 0.45, Math.max(1.6, r * 0.34), 0, 7);
      ctx.fill();
      ctx.restore();
    });
    // crash rings
    crashes = crashes.filter(function (cr) { return cr.t < 0.6; });
    crashes.forEach(function (cr) {
      var px = x0 + (cr.x + 0.5) * c, py = y0 + (cr.y + 0.5) * c;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - cr.t / 0.6);
      ctx.strokeStyle = cols[cr.i]; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(px, py, c * (1 + cr.t * 10), 0, 7); ctx.stroke();
      ctx.restore();
    });
    // centre messages
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (phase === 'count') {
      var n = Math.ceil(countT / 500);
      var pw = Math.min(aw * .72, 460), ph = Math.min(ah * .52, 168);
      ctx.fillStyle = dark ? 'rgba(11,16,38,.88)' : 'rgba(255,255,255,.9)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x0 + (aw - pw) / 2, y0 + (ah - ph) / 2, pw, ph, 12);
      else ctx.rect(x0 + (aw - pw) / 2, y0 + (ah - ph) / 2, pw, ph);
      ctx.fill();
      ctx.strokeStyle = dark ? 'rgba(127,232,255,.35)' : 'rgba(20,33,61,.16)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = dark ? '#ffffff' : '#161622';
      ctx.font = '900 ' + Math.round(Math.min(54, ah * 0.16)) + 'px system-ui, sans-serif';
      ctx.fillText(countT > 500 ? String(Math.min(3, n)) : 'GO!', x0 + aw / 2, y0 + ah / 2);
      ctx.font = '700 15px system-ui, sans-serif';
      ctx.fillStyle = dark ? 'rgba(255,255,255,.75)' : 'rgba(22,22,34,.7)';
      ctx.fillText(mode === 'duo' ? 'Player 1 arrows · Player 2 W A S D' : 'Arrows, swipe, tap a side or the turn pads', x0 + aw / 2, y0 + ah * 0.68);
    } else if (phase === 'roundover' && msg) {
      var rw = Math.min(aw * .82, 540), rh = Math.min(ah * .34, 128);
      ctx.fillStyle = dark ? 'rgba(11,16,38,.9)' : 'rgba(255,255,255,.92)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x0 + (aw - rw) / 2, y0 + (ah - rh) / 2, rw, rh, 12);
      else ctx.rect(x0 + (aw - rw) / 2, y0 + (ah - rh) / 2, rw, rh);
      ctx.fill();
      ctx.strokeStyle = dark ? 'rgba(127,232,255,.35)' : 'rgba(20,33,61,.16)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = dark ? '#ffffff' : '#161622';
      ctx.font = '900 ' + Math.round(Math.min(34, ah * 0.09)) + 'px system-ui, sans-serif';
      ctx.fillText(msg, x0 + aw / 2, y0 + ah * 0.465);
      ctx.font = '700 15px system-ui, sans-serif';
      ctx.fillStyle = dark ? 'rgba(255,255,255,.8)' : 'rgba(22,22,34,.75)';
      ctx.fillText(msgSub, x0 + aw / 2, y0 + ah * 0.555);
    }
  }

  /* ---------- main loop: fixed-step simulation ---------- */
  var lastFrame = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (net && mode === 'online') net.frame(dt);
    syncPing();
    if (!mode || paused) { if (mode) draw(); return; }
    crashes.forEach(function (cr) { cr.t += dt; });
    var guestOnline = mode === 'online' && room && !room.isHost;
    if (phase === 'count') {
      countT -= dt * 1000;
      if (countT <= 0) { phase = 'run'; acc = 0; sndCount(true); }
    } else if (phase === 'run' && !guestOnline) {
      acc += dt * 1000;
      var guard = 0;
      while (acc >= stepMs && phase === 'run' && guard++ < 8) {
        acc -= stepMs;
        step();
        if (mode === 'online') pushHist();
      }
      if (acc > stepMs * 4) acc = 0; // tab was asleep: do not fast-forward
    } else if (phase === 'roundover') {
      roundT += dt;
      if (!guestOnline && roundT > 1.9) {
        if (matchWinner() >= 0) endMatch();
        else {
          setupRound();
          if (mode === 'online' && net) net.event('setup', { k: 'setup', rid: rid, wins: wins.slice(), cd: 1200 });
          beginCountdown(1200);
          updateHud();
        }
      }
    }
    if (mode === 'online' && net && phase !== 'matchover') {
      var silence = net.silence();
      if (silence > 15000) {
        phase = 'matchover';
        showOverlay('Online duel', 'Connection lost', 'No word from your rival for 15 seconds, so the match ended.', 'Main menu', openMenu);
      } else if (silence > 4000 && !waitShown && phase === 'run') {
        waitShown = true;
        showOverlay('Online duel', 'Waiting for your rival…', 'The connection went quiet. The arena keeps running.', 'Keep waiting', function () {
          waitShown = false; hideOverlay();
        });
      }
    }
    draw();
  }
  requestAnimationFrame(frame);

  /* ---------- shell / HUD / overlay ---------- */
  var startEl = $('start'), touchEl = $('touch');
  var hudModeEl = $('hud-mode'), hudModeName = $('hud-mode-name'), hudModeSub = $('hud-mode-sub');
  var scoreEl = $('scoreboard'), pingEl = $('ping'), pingMs = $('ping-ms'), btnFs = $('btn-fullscreen');
  var overlay = $('overlay'), ovTitle = $('ov-title'), ovName = $('ov-name'), ovText = $('ov-text');
  var ovPrimary = $('ov-primary'), ovSecondary = $('ov-secondary');
  var primaryFn = null;
  function showOverlay(eyebrow, title, text, primaryLabel, fn) {
    ovTitle.textContent = eyebrow;
    ovName.textContent = title;
    ovText.textContent = text;
    ovPrimary.textContent = primaryLabel;
    primaryFn = fn;
    overlay.classList.remove('hidden');
    ovPrimary.focus();
  }
  function hideOverlay() { overlay.classList.add('hidden'); }
  ovPrimary.addEventListener('click', function () { ovPrimary.blur(); if (primaryFn) primaryFn(); });
  ovSecondary.addEventListener('click', function () { ovSecondary.blur(); openMenu(); });

  // HUD nel DOM: modalità alto-sinistra, punteggio grande alto-centro
  // con barretta colore per moto, ping mini basso-sinistra solo online.
  function updateHud() {
    $('hud-score').textContent = scoreLine();
    if (!wins.length) return;
    var nm = names(), cols = isDark() ? COL_DARK : COL, html = '';
    wins.forEach(function (v, i) {
      html += '<div class="sb-side" style="box-shadow:inset 0 5px 0 ' + cols[i] + '">' +
        '<div class="sb-name">' + GLYPH[i] + ' ' + nm[i] + '</div>' +
        '<div class="sb-score">' + v + '</div></div>';
    });
    html += '<div class="sb-mid"><span class="sb-big">' + WIN_ROUNDS + '</span><span>ROUNDS TO WIN</span></div>';
    scoreEl.innerHTML = html;
    hudModeName.textContent = mode === 'cpu' ? 'vs Computer' : mode === 'duo' ? '2 Players' : 'Online';
    hudModeSub.textContent = mode === 'cpu'
      ? ['Easy', 'Normal', 'Hard'][level] + (arena ? ' · 3 rivals' : ' · 1 rival') + ' · first to 3'
      : mode === 'duo' ? 'Arrows vs W A S D · first to 3' : 'First to 3 rounds';
  }
  function syncPing() {
    if (!pingEl) return;
    var rtt = (mode === 'online' && net) ? net.stats().rtt : 0;
    var show = !!(mode && phase !== 'menu' && rtt);
    pingEl.classList.toggle('hidden', !show);
    if (show) {
      pingMs.textContent = rtt + ' ms';
      pingEl.className = rtt <= 100 ? '' : rtt <= 200 ? 'warn' : 'bad';
    }
  }
  function showStage() {
    startEl.classList.add('hidden');
    hudModeEl.classList.remove('hidden');
    scoreEl.classList.remove('hidden');
    $('btn-pause').classList.remove('hidden');
    touchEl.classList.remove('hidden');
    touchEl.classList.toggle('solo', mode !== 'duo');
    touchEl.classList.toggle('duo', mode === 'duo');
    $('pad-p1-label').textContent = mode === 'duo' ? 'Player 1' : 'You';
    updateHud();
    resize();
  }
  function openMenu() {
    leaveOnline();
    mode = null; phase = 'menu'; paused = false;
    hideOverlay();
    hudModeEl.classList.add('hidden');
    scoreEl.classList.add('hidden');
    pingEl.classList.add('hidden');
    $('btn-pause').classList.add('hidden');
    touchEl.classList.add('hidden');
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function updateRecord() {
    var st = store.get('stats', { w: 0, g: 0 });
    $('record').textContent = st.g
      ? 'Matches vs computer: ' + st.w + ' won of ' + st.g + ' played.'
      : 'First to win 3 rounds takes the match.';
  }
  function togglePause() {
    if (!mode || phase === 'matchover') return;
    if (mode === 'online') {
      showOverlay('Online duel', 'Paused view', 'The arena keeps running online — your rival is still riding!', 'Back to the arena', hideOverlay);
      return;
    }
    if (paused) { paused = false; hideOverlay(); return; }
    paused = true;
    showOverlay('Paused', 'Take a breath', 'Score — ' + scoreLine() + '. Resume when you are ready.', 'Resume', function () {
      paused = false; hideOverlay();
    });
  }
  $('btn-pause').addEventListener('click', function () { this.blur(); togglePause(); });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden && mode && mode !== 'online' && phase === 'run' && !paused) togglePause();
    if (document.hidden) hiddenAt = performance.now();
    else if (hiddenAt && performance.now() - hiddenAt > 15000 && room) openMenu();
    if (!document.hidden) hiddenAt = 0;
  });
  var hiddenAt = 0;
  window.addEventListener('pagehide', function () { if (room) { try { room.leave(); } catch (e) {} } });

  /* ---------- start screen wiring ---------- */
  function syncSegs() {
    document.querySelectorAll('.seg-btn.arena').forEach(function (b) {
      b.setAttribute('aria-pressed', String(+b.dataset.arena === arena));
    });
    document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
      b.setAttribute('aria-pressed', String(+b.dataset.level === level));
    });
  }
  document.querySelectorAll('.seg-btn.arena').forEach(function (b) {
    b.addEventListener('click', function () { arena = +b.dataset.arena; store.set('mode', arena); syncSegs(); b.blur(); });
  });
  document.querySelectorAll('.seg-btn.lvl').forEach(function (b) {
    b.addEventListener('click', function () { level = +b.dataset.level; store.set('level', level); syncSegs(); b.blur(); });
  });
  $('btn-cpu').addEventListener('click', function () { this.blur(); startMatch('cpu'); });
  $('btn-duo').addEventListener('click', function () { this.blur(); startMatch('duo'); });
  $('btn-online').addEventListener('click', function () {
    this.blur();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({
      game: 'light-bikes', max: 2, title: 'Play online', gameTitle: 'Light Bikes',
      onReady: startOnline, onCancel: openMenu
    });
  });
  var soundBtn = $('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function () {
    muted = !muted; store.set('muted', muted); syncSound(); this.blur();
    if (!muted) sndTurn();
  });

  // ── fullscreen: pulsante rosso dentro il gioco, anche in menu ──
  // Safari iPhone non ha il fullscreen degli elementi: pulsante nascosto.
  // Se la richiesta viene rifiutata (iframe senza allowfullscreen) si nasconde.
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function () {
    btnFs.blur();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  [btnFs, $('btn-pause'), soundBtn].forEach(function (b) {
    b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  });

  syncSegs();
  syncSound();
  openMenu();
  resize();
})();
