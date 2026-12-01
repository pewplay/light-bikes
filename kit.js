// ================================================================
//  PewPlay kit — base condivisa del gioco
//  Canvas nitido e ridimensionabile, loop con delta time, menu e
//  schermate in pagina, pausa automatica, audio sintetizzato con
//  pulsante mute, particelle, testi fluttuanti e salvataggi con
//  prefisso. La logica del gioco è in game.js.
// ================================================================
(function () {
  'use strict';

  const PP = {};
  window.PP = PP;

  // roundRect per i browser più vecchi (Safari < 16, Firefox < 112)
  if (window.CanvasRenderingContext2D && !CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
      r = Math.max(0, Math.min(typeof r === 'number' ? r : (r && r[0]) || 0, Math.abs(w) / 2, Math.abs(h) / 2));
      this.moveTo(x + r, y);
      this.arcTo(x + w, y, x + w, y + h, r);
      this.arcTo(x + w, y + h, x, y + h, r);
      this.arcTo(x, y + h, x, y, r);
      this.arcTo(x, y, x + w, y, r);
      this.closePath();
      return this;
    };
  }

  // ── UTILITÀ ───────────────────────────────────────
  PP.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  PP.lerp = (a, b, t) => a + (b - a) * t;
  PP.rand = (a, b) => a + Math.random() * (b - a);
  PP.randInt = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
  PP.pick = arr => arr[Math.floor(Math.random() * arr.length)];
  PP.shuffle = arr => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };
  PP.dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
  PP.easeOut = t => 1 - Math.pow(1 - t, 3);
  PP.easeInOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  PP.FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  // ── SALVATAGGI (chiavi con prefisso GAME_ID) ──────
  PP.store = {
    get(key, fallback) {
      try { const v = localStorage.getItem(`${PP.id}:${key}`); return v === null ? fallback : JSON.parse(v); }
      catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(`${PP.id}:${key}`, JSON.stringify(value)); } catch (e) { /* storage pieno o bloccato */ }
    },
  };

  // ── CANVAS ────────────────────────────────────────
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  PP.canvas = canvas;
  PP.ctx = ctx;
  PP.W = 0; PP.H = 0; PP.dpr = 1;
  function resize() {
    PP.dpr = Math.min(window.devicePixelRatio || 1, 2);
    PP.W = Math.max(1, canvas.clientWidth);
    PP.H = Math.max(1, canvas.clientHeight);
    canvas.width = Math.round(PP.W * PP.dpr);
    canvas.height = Math.round(PP.H * PP.dpr);
    ctx.setTransform(PP.dpr, 0, 0, PP.dpr, 0, 0);
    if (PP.game && PP.game.resize) PP.game.resize(PP.W, PP.H);
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 120));

  // Area di gioco a rapporto fisso, scalata e centrata: { s, x, y, w, h }
  PP.fit = (w, h, margin = 0) => {
    const s = Math.min((PP.W - margin * 2) / w, (PP.H - margin * 2) / h);
    return { s, x: (PP.W - w * s) / 2, y: (PP.H - h * s) / 2, w, h };
  };

  // ── DISEGNO ───────────────────────────────────────
  PP.rr = (x, y, w, h, r) => {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  };
  PP.text = (str, x, y, size, color, align = 'center', weight = 700, base = 'middle') => {
    ctx.font = `${weight} ${size}px ${PP.FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = base;
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  };
  PP.circle = (x, y, r, color) => { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill(); };
  PP.vgrad = (y0, y1, c0, c1) => { const g = ctx.createLinearGradient(0, y0, 0, y1); g.addColorStop(0, c0); g.addColorStop(1, c1); return g; };

  // ── AUDIO (Web Audio, solo dopo un gesto) ─────────
  let ac = null;
  let master = null;
  PP.muted = false;
  function ensureAudio() {
    if (ac) { if (ac.state === 'suspended') ac.resume().catch(() => {}); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      ac = new AC();
      master = ac.createGain();
      master.gain.value = PP.muted ? 0 : 0.5;
      master.connect(ac.destination);
    } catch (e) { ac = null; }
  }
  PP.sfx = {
    // tono singolo: frequenza, durata, forma, volume, frequenza finale
    tone(freq, dur = 0.12, type = 'sine', vol = 0.3, to = null, delay = 0) {
      if (!ac || PP.muted) return;
      const t = ac.currentTime + delay;
      const o = ac.createOscillator();
      const g = ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (to) o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(master);
      o.start(t); o.stop(t + dur + 0.02);
    },
    noise(dur = 0.2, vol = 0.25, filter = 1200, delay = 0) {
      if (!ac || PP.muted) return;
      const t = ac.currentTime + delay;
      const len = Math.max(1, Math.floor(ac.sampleRate * dur));
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ac.createBufferSource();
      src.buffer = buf;
      const f = ac.createBiquadFilter();
      f.type = 'lowpass'; f.frequency.value = filter;
      const g = ac.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(master);
      src.start(t);
    },
    chord(freqs, dur = 0.3, type = 'triangle', vol = 0.16, gap = 0.07) {
      freqs.forEach((f, i) => PP.sfx.tone(f, dur, type, vol, null, i * gap));
    },
    click() { PP.sfx.tone(660, 0.05, 'square', 0.08); },
    win() { PP.sfx.chord([523, 659, 784, 1047], 0.35, 'triangle', 0.18, 0.09); },
    lose() { PP.sfx.chord([392, 330, 262], 0.4, 'sawtooth', 0.1, 0.12); },
  };

  // ── PARTICELLE, TESTI, SCOSSA ─────────────────────
  const parts = [];
  const floats = [];
  PP.shake = 0;
  PP.burst = (x, y, color, n = 16, speed = 220, size = 4, life = 0.7, gravity = 300) => {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.35 + Math.random() * 0.65);
      parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, size: size * (0.6 + Math.random() * 0.8), color: Array.isArray(color) ? PP.pick(color) : color, g: gravity });
    }
  };
  PP.floatText = (str, x, y, color = '#fff', size = 22) => floats.push({ str, x, y, color, size, t: 0 });
  PP.clearFx = () => { parts.length = 0; floats.length = 0; PP.shake = 0; };
  function updateFx(dt) {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      p.vy += p.g * dt; p.vx *= 1 - dt * 1.5; p.x += p.vx * dt; p.y += p.vy * dt;
    }
    for (let i = floats.length - 1; i >= 0; i--) { floats[i].t += dt; if (floats[i].t > 1) floats.splice(i, 1); }
    PP.shake = Math.max(0, PP.shake - dt * 30);
  }
  PP.drawFx = () => {
    for (const p of parts) {
      ctx.globalAlpha = Math.max(0, p.life / p.max);
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * p.life / p.max), 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (const f of floats) {
      ctx.globalAlpha = 1 - f.t;
      ctx.font = `800 ${f.size}px ${PP.FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,.45)';
      ctx.strokeText(f.str, f.x, f.y - f.t * 40);
      ctx.fillStyle = f.color;
      ctx.fillText(f.str, f.x, f.y - f.t * 40);
    }
    ctx.globalAlpha = 1;
  };

  // ── SCHERMATE (menu, pausa, fine partita) ─────────
  // Menu v2: icona del gioco, record, opzioni a pillole o a schede con
  // descrizione, "Come si gioca" (da game.json), tastiera completa.
  const overlay = document.getElementById('overlay');
  const box = overlay.querySelector('.overlay-content');
  const INFO = window.PP_INFO || {};
  let primaryBtn = null;
  let refocus = null;          // dopo un cambio di opzione il menu si ridisegna: rimetti il focus lì
  let helpOpen = false;
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  };
  const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" fill="currentColor"/></svg>';
  const ICON_HELP = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.4 2.3c-.7.3-1 .8-1 1.5v.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="17" r="1.2" fill="currentColor"/></svg>';

  function gameIcon(size) {
    const g = PP.game;
    if (!g || !g.icon) return null;
    const c = el('canvas', 'menu-icon');
    const d = Math.min(3, window.devicePixelRatio || 1);
    c.width = c.height = Math.round(size * d);
    c.setAttribute('aria-hidden', 'true');
    const paint = () => {
      const x = c.getContext('2d');
      x.setTransform(d, 0, 0, d, 0, 0);
      x.clearRect(0, 0, size, size);
      try { x.save(); g.icon(x, size); x.restore(); } catch (err) { /* icona facoltativa */ }
    };
    paint();
    setTimeout(paint, 250); setTimeout(paint, 1200);   // icone che usano immagini locali
    return c;
  }

  function choiceRow(c, rowIndex) {
    const opts = c.options.map(o => (typeof o === 'string' ? { label: o } : o));
    const descs = c.descs || opts.map(o => o.desc || '');
    const cards = c.style === 'cards';
    const row = el('div', 'choice' + (cards ? ' choice-cards' : ''));
    if (c.label) row.appendChild(el('span', 'choice-label', c.label));
    const group = el('div', cards ? 'opt-cards' : 'seg');
    group.setAttribute('role', 'radiogroup');
    if (c.label) group.setAttribute('aria-label', c.label);
    group.dataset.row = rowIndex;
    const desc = !cards && descs.some(Boolean) ? el('div', 'choice-desc', descs[c.value] || '') : null;
    opts.forEach((o, i) => {
      const b = el('button', i === c.value ? 'on' : '');
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(i === c.value));
      b.tabIndex = i === c.value ? 0 : -1;
      b.dataset.i = i;
      if (cards) {
        b.appendChild(el('strong', '', o.label));
        if (descs[i]) b.appendChild(el('small', '', descs[i]));
        if (o.badge) b.appendChild(el('em', '', o.badge));
      } else b.textContent = o.label;
      if (o.locked) { b.disabled = true; b.classList.add('locked'); b.title = o.locked === true ? 'Locked' : o.locked; }
      b.addEventListener('click', e => {
        e.stopPropagation();
        if (i === c.value) return;
        ensureAudio(); PP.sfx.click();
        c.value = i;
        group.querySelectorAll('button').forEach((x, j) => {
          x.classList.toggle('on', j === i);
          x.setAttribute('aria-checked', String(j === i));
          x.tabIndex = j === i ? 0 : -1;
        });
        if (desc) desc.textContent = descs[i] || '';
        refocus = { row: rowIndex, i };
        c.onChange(i);
        // se onChange ha ridisegnato il menu, il focus torna sulla stessa opzione
        if (refocus) { const again = box.querySelector(`[data-row="${rowIndex}"] [data-i="${i}"]`); if (again) again.focus({ preventScroll: true }); refocus = null; }
      });
      group.appendChild(b);
    });
    row.appendChild(group);
    if (desc) row.appendChild(desc);
    return row;
  }

  function helpPanel() {
    const g = PP.game;
    const how = g.howTo || INFO.howToPlay || '';
    const controls = g.controls || INFO.controls || [];
    const tips = g.tips || INFO.tips || [];
    if (!how && !controls.length) return null;
    const p = el('div', 'help');
    if (how) p.appendChild(el('p', 'help-text', how));
    if (controls.length) {
      const t = el('dl', 'help-keys');
      for (const k of controls) {
        const input = k.input || k[0], action = k.action || k[1];
        const dt = el('dt'); dt.appendChild(el('kbd', '', input));
        t.appendChild(dt); t.appendChild(el('dd', '', action));
      }
      p.appendChild(t);
    }
    if (tips.length) p.appendChild(el('p', 'help-tip', 'Tip: ' + tips[Math.floor(Math.random() * tips.length)]));
    return p;
  }

  // menu({ kind, title, text, icon, stats:[{label,value}], score:{value,label,record},
  //        choices:[{ label, options:[str|{label,desc,badge,locked}], value, onChange, style:'seg'|'cards' }],
  //        buttons:[{ label, onClick, primary }], help:true })
  PP.menu = (opt) => {
    const wasHidden = overlay.classList.contains('hidden') || !box.childElementCount;
    box.innerHTML = '';
    box.className = 'overlay-content kind-' + (opt.kind || 'plain');
    // due blocchi: "side" (icona, titolo, testo, record) e "main" (opzioni, pulsanti)
    const side = el('div', 'menu-side');
    const main = el('div', 'menu-main');
    box.appendChild(side);
    box.appendChild(main);

    const head = el('div', 'menu-head');
    if (opt.icon) { const ic = gameIcon(64); if (ic) head.appendChild(ic); }
    const titles = el('div', 'menu-titles');
    if (opt.eyebrow) titles.appendChild(el('div', 'menu-eyebrow', opt.eyebrow));
    const h = el('h1', '', opt.title || '');
    h.id = 'overlay-title';
    titles.appendChild(h);
    head.appendChild(titles);
    side.appendChild(head);

    if (opt.score) {
      const s = el('div', 'menu-score' + (opt.score.record ? ' record' : ''));
      if (opt.score.record) s.appendChild(el('div', 'record-badge', 'New record'));
      const v = el('div', 'score-value', '0');
      s.appendChild(v);
      if (opt.score.label) s.appendChild(el('div', 'score-label', opt.score.label));
      side.appendChild(s);
      // conteggio animato
      const target = Number(opt.score.value) || 0;
      if (Number.isFinite(target) && typeof opt.score.value === 'number') {
        const t0 = performance.now();
        const step = now => {
          const k = Math.min(1, (now - t0) / 700);
          v.textContent = Math.round(target * PP.easeOut(k)).toLocaleString('en-US');
          if (k < 1 && v.isConnected) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      } else v.textContent = String(opt.score.value);
    }

    const text = el('p', 'menu-text', opt.text || '');
    text.id = 'overlay-text';
    if (!opt.text) text.style.display = 'none';
    side.appendChild(text);

    if (opt.stats && opt.stats.length) {
      const st = el('div', 'menu-stats');
      for (const s of opt.stats) {
        if (s === null || s === undefined || s === '') continue;
        const chip = el('div', 'stat' + (s.hi ? ' hi' : ''));
        if (typeof s === 'string') chip.appendChild(el('span', 'stat-value', s));
        else { chip.appendChild(el('span', 'stat-value', String(s.value))); chip.appendChild(el('span', 'stat-label', s.label)); }
        st.appendChild(chip);
      }
      if (st.childElementCount) side.appendChild(st);
    }

    const choices = el('div', 'menu-choices');
    choices.id = 'overlay-choices';
    (opt.choices || []).forEach((c, i) => choices.appendChild(choiceRow(c, i)));
    if (choices.childElementCount) main.appendChild(choices);

    const panel = opt.help ? helpPanel() : null;
    if (panel) { panel.hidden = !helpOpen; main.appendChild(panel); }

    const buttons = el('div', 'menu-buttons');
    buttons.id = 'overlay-buttons';
    primaryBtn = null;
    for (const btn of opt.buttons || []) {
      const b = el('button', btn.primary ? 'btn primary' : 'btn');
      b.type = 'button';
      if (btn.primary && opt.kind === 'main') { b.innerHTML = ICON_PLAY; b.appendChild(el('span', '', btn.label)); }
      else b.textContent = btn.label;
      b.addEventListener('click', e => { e.stopPropagation(); ensureAudio(); PP.sfx.click(); btn.onClick(); });
      buttons.appendChild(b);
      if (btn.primary && !primaryBtn) primaryBtn = b;
    }
    if (panel) {
      const hb = el('button', 'btn ghost help-toggle');
      hb.type = 'button';
      hb.innerHTML = ICON_HELP;
      const hl = el('span', '', helpOpen ? 'Hide help' : 'How to play');
      hb.appendChild(hl);
      hb.setAttribute('aria-expanded', String(helpOpen));
      hb.addEventListener('click', e => {
        e.stopPropagation(); ensureAudio(); PP.sfx.click();
        helpOpen = !helpOpen;
        panel.hidden = !helpOpen;
        hl.textContent = helpOpen ? 'Hide help' : 'How to play';
        hb.setAttribute('aria-expanded', String(helpOpen));
        box.classList.toggle('help-open', helpOpen);
      });
      buttons.appendChild(hb);
      box.classList.toggle('help-open', helpOpen);
    }
    main.appendChild(buttons);

    if (wasHidden) { box.classList.remove('enter'); void box.offsetWidth; box.classList.add('enter'); }
    overlay.classList.remove('hidden');
    PP.overlayOpen = true;
    if (!refocus && primaryBtn) primaryBtn.focus({ preventScroll: true });
  };
  PP.hideMenu = () => { overlay.classList.add('hidden'); PP.overlayOpen = false; helpOpen = false; };
  PP.overlayOpen = false;

  // frecce nel menu: ←/→ cambiano l'opzione, ↑/↓ passano da una riga all'altra
  function menuKeys(e) {
    const t = e.target;
    const group = t && t.closest && t.closest('[role="radiogroup"]');
    if (group && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
      e.preventDefault();
      const all = [...group.querySelectorAll('button:not([disabled])')];
      const cur = all.indexOf(group.querySelector('button.on'));
      const next = all[(cur + (e.code === 'ArrowRight' ? 1 : -1) + all.length) % all.length];
      if (next) next.click();
      return true;
    }
    if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
      const stops = [...box.querySelectorAll('[role="radiogroup"] button.on, .menu-buttons button')];
      if (!stops.length) return false;
      e.preventDefault();
      let i = stops.indexOf(group ? group.querySelector('button.on') : t);
      i = i < 0 ? (e.code === 'ArrowDown' ? 0 : stops.length - 1) : PP.clamp(i + (e.code === 'ArrowDown' ? 1 : -1), 0, stops.length - 1);
      stops[i].focus({ preventScroll: false });
      return true;
    }
    return false;
  }

  // ── STATO E FLUSSO ────────────────────────────────
  // state: 'menu' | 'playing' | 'paused' | 'over'
  PP.state = 'menu';
  PP.time = 0;

  PP.showMain = () => {
    PP.state = 'menu';
    const g = PP.game;
    const best = g.bestText ? g.bestText() : '';
    const stats = g.stats ? g.stats() : (best ? [best] : []);
    PP.menu({
      kind: 'main',
      icon: true,
      eyebrow: g.eyebrow || '',
      title: g.title,
      text: g.intro,
      stats,
      choices: g.choices ? g.choices() : [],
      buttons: [{ label: g.playLabel || 'Play', primary: true, onClick: PP.start }, ...(g.menuButtons ? g.menuButtons() : [])],
      help: true,
    });
  };
  PP.start = () => {
    PP.clearFx();
    PP.hideMenu();
    PP.state = 'playing';
    PP.game.start();
  };
  PP.pause = () => {
    if (PP.state !== 'playing' || PP.game.noPause) return;
    PP.state = 'paused';
    PP.menu({
      kind: 'pause',
      title: 'Paused',
      text: PP.game.pauseText ? PP.game.pauseText() : '',
      buttons: [
        { label: 'Resume', primary: true, onClick: PP.resume },
        { label: 'Restart', onClick: PP.start },
        { label: 'Menu', onClick: PP.showMain },
      ],
      help: true,
    });
  };
  PP.resume = () => { PP.hideMenu(); PP.state = 'playing'; };
  // over(title, text, extraButtons?, { score, label, record, stats })
  PP.over = (title, text, extra, info) => {
    PP.state = 'over';
    const o = info || {};
    const record = o.record !== undefined ? o.record : /record|best score/i.test(title || '');
    setTimeout(() => {
      if (PP.state !== 'over') return;
      PP.menu({
        kind: 'over',
        title, text,
        score: o.score !== undefined ? { value: o.score, label: o.label || 'Score', record } : null,
        stats: o.stats || [],
        buttons: [
          { label: 'Play again', primary: true, onClick: PP.start },
          ...(extra || []),
          { label: 'Menu', onClick: PP.showMain },
        ],
      });
      if (record) box.classList.add('celebrate');
    }, PP.game.overDelay === undefined ? 650 : PP.game.overDelay);
  };
  // result({ title, score, label, best, record, stats:[{label,value}], text, buttons })
  PP.result = (r) => PP.over(r.title, r.text || '', r.buttons, { score: r.score, label: r.label, record: r.record,
    stats: [...(r.best !== undefined ? [{ label: 'Best', value: r.best }] : []), ...(r.stats || [])] });

  // ── BARRA PULSANTI (pausa + audio) ────────────────
  const ICON_SOUND = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/></svg>';
  const ICON_MUTE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor"/><path d="M16.5 9.5l5 5m0-5l-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg>';
  const muteBtn = document.getElementById('mute-btn');
  const pauseBtn = document.getElementById('pause-btn');
  function paintMute() {
    muteBtn.innerHTML = PP.muted ? ICON_MUTE : ICON_SOUND;
    muteBtn.setAttribute('aria-label', PP.muted ? 'Unmute' : 'Mute');
  }
  muteBtn.addEventListener('click', e => {
    e.stopPropagation();
    PP.muted = !PP.muted;
    PP.store.set('muted', PP.muted);
    ensureAudio();
    if (master) master.gain.value = PP.muted ? 0 : 0.5;
    paintMute();
  });
  pauseBtn.innerHTML = ICON_PAUSE;
  pauseBtn.addEventListener('click', e => { e.stopPropagation(); ensureAudio(); PP.pause(); });
  for (const b of [muteBtn, pauseBtn]) b.addEventListener('pointerdown', e => e.stopPropagation());

  // ── INPUT ─────────────────────────────────────────
  PP.keys = {};
  function local(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, id: e.pointerId, type: e.pointerType, button: e.button };
  }
  canvas.addEventListener('pointerdown', e => {
    ensureAudio();
    if (PP.state !== 'playing') return;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignorato */ }
    if (PP.game.pointerDown) PP.game.pointerDown(local(e));
  });
  canvas.addEventListener('pointermove', e => { if (PP.state === 'playing' && PP.game.pointerMove) PP.game.pointerMove(local(e)); });
  const up = e => { if (PP.state === 'playing' && PP.game.pointerUp) PP.game.pointerUp(local(e)); };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('contextmenu', e => e.preventDefault());

  document.addEventListener('keydown', e => {
    ensureAudio();
    PP.keys[e.code] = true;
    const onButton = e.target && e.target.tagName === 'BUTTON';
    // nei giochi che usano le lettere (lettersInput) la P serve per scrivere
    if ((e.code === 'Escape' || (e.code === 'KeyP' && !PP.game.lettersInput)) && !e.repeat) {
      e.preventDefault();
      if (PP.state === 'playing') PP.pause();
      else if (PP.state === 'paused') PP.resume();
      return;
    }
    if (PP.overlayOpen) {
      if (menuKeys(e)) return;
      if ((e.code === 'Enter' || e.code === 'Space') && !onButton && primaryBtn) { e.preventDefault(); primaryBtn.click(); }
      return;
    }
    if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
    if (PP.state === 'playing' && PP.game.keyDown) PP.game.keyDown(e.code, e);
  });
  document.addEventListener('keyup', e => { PP.keys[e.code] = false; if (PP.state === 'playing' && PP.game.keyUp) PP.game.keyUp(e.code, e); });

  document.addEventListener('visibilitychange', () => { if (document.hidden) PP.pause(); });
  window.addEventListener('blur', () => PP.pause());

  // ── LOOP ──────────────────────────────────────────
  let last = performance.now();
  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    PP.time += dt;
    const g = PP.game;
    if (PP.state === 'playing' && g.update) g.update(dt);
    if (PP.state !== 'paused') updateFx(dt);
    if (g.idle && PP.state === 'menu') g.idle(dt);
    ctx.save();
    if (PP.shake > 0) ctx.translate((Math.random() - 0.5) * PP.shake, (Math.random() - 0.5) * PP.shake);
    g.draw(ctx, PP.W, PP.H);
    ctx.restore();
    requestAnimationFrame(loop);
  }

  // ── AVVIO ─────────────────────────────────────────
  // PP.run(game): game = { id, title, intro, start(), update(dt), draw(ctx,W,H), ... }
  PP.run = (game) => {
    PP.game = game;
    PP.id = game.id;
    PP.muted = PP.store.get('muted', false);
    paintMute();
    resize();
    if (game.init) game.init();
    PP.showMain();
    requestAnimationFrame(t => { last = t; loop(t); });
  };

  // Per gli screenshot e le prove: porta il gioco a uno stato preciso
  PP.demo = (n) => {
    PP.clearFx();
    PP.hideMenu();
    PP.state = 'playing';
    PP.game.start();
    if (PP.game.demo) PP.game.demo(n);
  };
})();
