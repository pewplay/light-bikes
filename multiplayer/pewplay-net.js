/* PewPlay Net 1.0.0 — sincronizzazione comune per i giochi online IN TEMPO REALE (sopra pewplay-mp.js ≥ 1.3.0).
 * Una sola implementazione per tutti: orario dell'host e scarto degli orologi, età di ogni messaggio, invio a ritmo
 * fisso (60/s diretto, 30/s via Firebase), scarto dei messaggi vecchi, jitter e persi, ping a schermo, riquadro di
 * rete (Ctrl+Alt+Shift+N, ?netdebug o 3 s di pressione sulla scritta del ping), aiuti per estrapolare e correggere.
 * Regole d'uso: multiplayer/README.md, "Giochi in tempo reale". Nessun testo tra giocatori: solo dati del gioco.
 *
 *   const net = PewPlayNet.create(room, {
 *     getState: () => ({ x: me.x, y: me.y }),        // cosa mando (host: palla e punteggio; ospite: il suo input)
 *     onState: (p, age) => { ... },                   // arrivato dall'altro; age = ms passati da quando è stato mandato
 *     onEvent: (type, d, age) => { ... },             // eventi affidabili (colpi, punti)
 *     pingEl: document.getElementById('ping'),        // facoltativo: lo aggiorna net ("Ping 40 ms · direct")
 *   });
 *   // nel loop, a ogni fotogramma: net.frame(dt)  (dt in secondi)
 *   net.event('hit', { vx, vy });                     // affidabile, con numero e orario
 *   net.silence()                                     // ms dall'ultimo messaggio ricevuto (attesa 4 s / fine 15 s)
 *   net.stats()                                       // { rtt, netRtt, jitter, loss, late, age, direct, fps, frameMs, rate }
 *   net.destroy()                                     // a fine partita
 */
(function (global) {
  'use strict';
  const now = () => performance.now();
  const probes = global.__pewplayNetProbes = global.__pewplayNetProbes || {};

  function create(room, o) {
    o = o || {};
    const me = String(room.slot), other = me === '0' ? '1' : '0';
    const rateDirect = o.rate || 60, rateRelay = o.rateRelay || 30;
    let n = 0, ev = 0, acc = 0, dead = false;
    let lastN = -1, lastEv = -1;                 // ultimi numeri ricevuti (stato, eventi)
    let peerT = null, peerAt = 0;                // ultimo orario dell'altro e quando l'ho ricevuto (per l'eco)
    let offset = null, samples = [];             // orologio dell'altro → il mio
    let rtt = null, jitter = 0, prevRecv = null, prevT = null, lastAge = 0, lastRecv = now();
    let win = [];                                // [ora, n] per calcolare i persi
    let frames = [], frameMs = 0, rtcRtt = null, late = 0;
    const off = [];

    function stamp(extra) {
      const t = now();
      return Object.assign({ t, e: peerT, h: peerT == null ? 0 : Math.round(t - peerAt) }, extra);
    }
    function receive(m) {
      const at = now();
      lastRecv = at;
      if (typeof m.t !== 'number') return null;
      if (m.e != null) {                         // eco del mio orario → ping e scarto degli orologi (come NTP)
        const r = at - m.e - (m.h || 0);
        if (r >= 0 && r < 5000) {
          rtt = rtt == null ? r : rtt + (r - rtt) * 0.2;
          samples.push({ at, r, off: at - r / 2 - m.t });
          samples = samples.filter(s => at - s.at < 5000);
          offset = samples.reduce((a, b) => (b.r < a.r ? b : a)).off;
        }
      }
      if (peerT == null || m.t > peerT) { peerT = m.t; peerAt = at; }
      if (prevRecv != null) { const d = (at - prevRecv) - (m.t - prevT); jitter += (Math.abs(d) - jitter) / 16; }
      prevRecv = at; prevT = m.t;
      lastAge = offset == null ? (rtt || 0) / 2 : Math.max(0, at - (m.t + offset));
      return lastAge;
    }
    function onStateMsg(m) {
      if (!m || typeof m.n !== 'number') return;
      if (!win.some(w => w[1] === m.n)) win.push([now(), m.n]);   // per i persi contano anche quelli arrivati tardi
      if (m.n <= lastN) { late++; return; }      // vecchio o doppio: scarto
      lastN = m.n;
      const age = receive(m);
      if (age != null && o.onState) o.onState(m.p, age);
    }
    function onEventMsg(m) {
      if (!m || m.n <= lastEv) return;
      lastEv = m.n;
      const age = receive(m);
      if (o.onEvent) o.onEvent(m.type, m.d, age || 0);
    }
    function on(name, fn) { room.on(name, fn); off.push([name, fn]); }

    on('direct-message', m => { if (m.k === 's') onStateMsg(m); else if (m.k === 'v') onEventMsg(m); });
    on('state', s => { if (!room.direct && s && s['_n' + other]) onStateMsg(s['_n' + other]); });
    on('event', e => { if (!e.mine && e.type === '_nv' && e.d) onEventMsg(e.d); });

    function send() {
      const m = stamp({ k: 's', n: ++n, p: o.getState ? o.getState() : null });
      if (!room.sendDirect(m)) room.setState({ ['_n' + me]: m });
    }
    const net = {
      frame(dt) {
        if (dead) return;
        frames.push(dt); if (frames.length > 60) frames.shift();
        frameMs = frames.reduce((a, b) => a + b, 0) / frames.length * 1000;
        acc += dt;
        const step = 1 / (room.direct ? rateDirect : rateRelay);
        if (acc >= step) { acc = Math.min(acc - step, step); send(); }
        if (pingEl) drawPing();
        if (box) drawBox();
      },
      event(type, d) {
        const m = stamp({ k: 'v', n: ++ev, type: String(type).slice(0, 24), d: d == null ? null : d });
        if (!room.sendDirect(m, { reliable: true })) room.send('_nv', m);
      },
      silence: () => now() - lastRecv,
      /** età in ms di un orario dell'altro (es. l'istante di un colpo) sul mio orologio */
      ageOf: t => (offset == null ? (rtt || 0) / 2 : Math.max(0, now() - (t + offset))),
      stats() {
        const t = now(); win = win.filter(w => t - w[0] < 2000);
        let lo = Infinity, hi = -Infinity; for (const w of win) { if (w[1] < lo) lo = w[1]; if (w[1] > hi) hi = w[1]; }
        const exp = win.length ? hi - lo + 1 : 0;
        return {
          rtt: Math.round(rtt || 0),                // andata e ritorno vista dal gioco (quella che sente il giocatore)
          netRtt: rtcRtt,                           // solo rete, da getStats del collegamento diretto
          late,                                     // messaggi arrivati fuori ordine e scartati
          jitter: Math.round(jitter * 10) / 10,
          loss: exp ? Math.round((1 - win.length / exp) * 1000) / 10 : 0, age: Math.round(lastAge),
          direct: !!room.direct, fps: frameMs ? Math.round(1000 / frameMs) : 0, frameMs: Math.round(frameMs * 10) / 10,
          rate: room.direct ? rateDirect : rateRelay,
        };
      },
      /** posizione estrapolata: x + v (unità/s) × età (ms), con un tetto (default 100 ms) */
      extrapolate: (x, v, age, cap) => x + v * Math.min(age, cap == null ? 100 : cap) / 1000,
      /** correzione dolce di obj verso target in ~ms (≤ 100), salto se l'errore supera snap */
      correct(obj, target, dt, ms, snap) {
        const dx = target.x - obj.x, dy = target.y - obj.y;
        if (snap != null && dx * dx + dy * dy > snap * snap) { obj.x = target.x; obj.y = target.y; return; }
        const k = 1 - Math.exp(-dt * 1000 / (ms || 80));
        obj.x += dx * k; obj.y += dy * k;
      },
      /** per le prove automatiche (tools/mp-test/lag-test.cjs): valori in coordinate del gioco */
      probe(name, fn) { probes[name] = fn; },
      destroy() {
        dead = true; clearInterval(rtcTimer);
        off.forEach(([name, fn]) => room.off && room.off(name, fn));
        removeEventListener('keydown', onKey, true);
        if (box) { box.remove(); box = null; }
      },
    };

    // RTT vero del collegamento diretto (getStats), una volta al secondo
    const rtcTimer = setInterval(() => {
      if (room.netStats) room.netStats().then(s => { if (s && s.rtt != null) rtcRtt = s.rtt; }).catch(() => {});
    }, 1000);

    // ping a schermo e riquadro di rete
    const pingEl = o.pingEl || null;
    function drawPing() {
      const s = net.stats();
      const txt = rtt == null ? 'Ping …' : `Ping ${s.rtt} ms · ${s.direct ? 'direct' : 'relay'}`;
      if (pingEl.textContent !== txt) pingEl.textContent = txt;
      pingEl.dataset.level = s.rtt <= 100 ? 'good' : s.rtt <= 200 ? 'ok' : 'bad';
    }
    let box = null;
    function toggleBox() {
      if (box) { box.remove(); box = null; return; }
      box = document.createElement('div');
      box.setAttribute('aria-live', 'off');
      box.style.cssText = 'position:fixed;left:calc(24px + env(safe-area-inset-left));bottom:calc(26px + env(safe-area-inset-bottom));z-index:99;'
        + 'font:12px/1.4 ui-monospace,monospace;padding:6px 8px;border-radius:8px;pointer-events:none;white-space:pre;'
        + 'background:var(--pp-panel,#fff);color:var(--pp-text,#111);border:1px solid var(--pp-line,#ccc)';
      document.body.appendChild(box);
    }
    function drawBox() {
      const s = net.stats();
      box.textContent = `RTT ${s.rtt} ms (net ${s.netRtt == null ? '–' : s.netRtt})  jitter ${s.jitter} ms  lost ${s.loss}%\nage ${s.age} ms  ${s.direct ? 'direct' : 'relay'} ${s.rate}/s\n${s.fps} fps  frame ${s.frameMs} ms`;
    }
    // combinazione che nessun gioco usa; niente tasti singoli
    function onKey(e) {
      if (e.ctrlKey && e.altKey && e.shiftKey && e.code === 'KeyN') { e.preventDefault(); e.stopPropagation(); toggleBox(); }
    }
    addEventListener('keydown', onKey, true);
    if (/[?&]netdebug\b/.test(location.search)) toggleBox();
    if (pingEl) {
      let hold = null;
      pingEl.addEventListener('pointerdown', () => { hold = setTimeout(toggleBox, 3000); });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => pingEl.addEventListener(t, () => clearTimeout(hold)));
    }
    global.__pewplayNetStats = () => net.stats();   // per lag-test.cjs
    return net;
  }

  global.PewPlayNet = { create, version: '1.0.0' };
})(typeof window !== 'undefined' ? window : this);
