// ================================================================
//  PP.art — materiali e luci disegnati da codice.
//  Texture generate una volta (rumore frattale, venature, fibre) e
//  riusate come pattern, più ombre morbide, luci, sfere lucide,
//  vignettatura e grana: la grafica perde l'aspetto "piatto".
//  Niente immagini esterne: tutto nasce qui.
// ================================================================
(function () {
  'use strict';
  const A = {};
  const SIZE = 256;

  // ── colore ───────────────────────────────────────
  function rgb(hex) {
    if (Array.isArray(hex)) return hex;
    let h = hex.replace('#', '');
    if (h.length === 3) h = h.split('').map(x => x + x).join('');
    const n = parseInt(h, 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }
  const hex2 = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  const toHex = ([r, g, b]) => '#' + hex2(r) + hex2(g) + hex2(b);
  A.rgb = rgb;
  A.mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return toHex([0, 1, 2].map(i => x[i] + (y[i] - x[i]) * t)); };
  A.shade = (c, k) => (k >= 0 ? A.mix(c, '#ffffff', k) : A.mix(c, '#000000', -k));
  A.alpha = (c, a) => { const [r, g, b] = rgb(c); return `rgba(${r},${g},${b},${a})`; };

  // ── rumore ripetibile (tileable) ─────────────────
  function rng(seed) {
    let s = seed >>> 0;
    return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  A.rng = rng;
  // griglia di valori casuali che si ripete ogni "period" celle
  function valueNoise(period, seed, periodY) {
    const px = period, py = periodY || period;
    const r = rng(seed), g = new Float32Array(px * py);
    for (let i = 0; i < g.length; i++) g[i] = r();
    const sm = t => t * t * (3 - 2 * t);
    return (x, y) => {
      const xi = Math.floor(x), yi = Math.floor(y), xf = sm(x - xi), yf = sm(y - yi);
      const x0 = ((xi % px) + px) % px, y0 = ((yi % py) + py) % py;
      const x1 = (x0 + 1) % px, y1 = (y0 + 1) % py;
      const a = g[y0 * px + x0], b = g[y0 * px + x1], c = g[y1 * px + x0], d = g[y1 * px + x1];
      return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
    };
  }
  // fbm su una tessera SIZE×SIZE che si ripete senza giunture
  function fbm(seed, base = 4, oct = 5, gain = 0.5) {
    const layers = [];
    for (let o = 0; o < oct; o++) layers.push({ n: valueNoise(base << o, seed + o * 131), f: (base << o) / SIZE, a: Math.pow(gain, o) });
    const norm = layers.reduce((s, l) => s + l.a, 0);
    return (x, y) => { let v = 0; for (const l of layers) v += l.n(x * l.f, y * l.f) * l.a; return v / norm; };
  }
  A.fbm = fbm;

  function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  A.canvas = canvas;
  function paint(fn) {
    const c = canvas(SIZE, SIZE), x = c.getContext('2d');
    const img = x.createImageData(SIZE, SIZE), d = img.data;
    for (let y = 0; y < SIZE; y++) for (let X = 0; X < SIZE; X++) {
      const i = (y * SIZE + X) * 4, p = fn(X, y);
      d[i] = p[0]; d[i + 1] = p[1]; d[i + 2] = p[2]; d[i + 3] = p[3] === undefined ? 255 : p[3];
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  // ── texture ──────────────────────────────────────
  const GEN = {
    // panno da tavolo: fibre fini + leggere macchie
    felt(o) {
      const c = rgb(o.color || '#1f6b45'), n = fbm(o.seed || 7, 4, 4), f = rng(o.seed || 7);
      return paint((x, y) => { const k = (n(x, y) - 0.5) * 0.16 + (f() - 0.5) * 0.12; return c.map(v => v * (1 + k)); });
    },
    // legno: anelli deformati dal rumore + venature
    wood(o) {
      const a = rgb(o.color || '#a0683a'), b = rgb(o.dark || A.shade(o.color || '#a0683a', -0.35)), n = fbm(o.seed || 3, 2, 4);
      // venature: rumore stirato in orizzontale (4 celle in x, 96 in y)
      const v1 = valueNoise(4, (o.seed || 3) + 9, 96), v2 = valueNoise(8, (o.seed || 3) + 10, 160), f = rng(o.seed || 3);
      const rings = o.rings || 11;
      return paint((x, y) => {
        const t = Math.sin((y / SIZE * rings + n(x, y) * (o.warp || 1.3)) * Math.PI * 2) * 0.5 + 0.5;
        const streak = (v1(x / SIZE * 4, y / SIZE * 96) - 0.5) * 0.3 + (v2(x / SIZE * 8, y / SIZE * 160) - 0.5) * 0.2 + (f() - 0.5) * 0.05;
        const k = Math.pow(t, 3) * (o.contrast || 0.36) + streak;
        return a.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, k)));
      });
    },
    // carta / cartoncino
    paper(o) {
      const c = rgb(o.color || '#fbf7ee'), n = fbm(o.seed || 5, 4, 5), f = rng(o.seed || 5);
      return paint((x, y) => { const k = (n(x, y) - 0.5) * 0.06 + (f() - 0.5) * 0.035; return c.map(v => v * (1 + k)); });
    },
    // erba: chiazze di toni diversi + filini
    grass(o) {
      const c = rgb(o.color || '#4f9a3c'), n = fbm(o.seed || 11, 4, 5), m = fbm((o.seed || 11) + 4, 16, 2), f = rng(o.seed || 11);
      return paint((x, y) => {
        const k = (n(x, y) - 0.5) * 0.35 + (m(x, y) - 0.5) * 0.25 + (f() - 0.5) * 0.12;
        return [c[0] * (1 + k * 1.1), c[1] * (1 + k * 0.8), c[2] * (1 + k * 1.2)];
      });
    },
    // pietra / cemento
    stone(o) {
      const c = rgb(o.color || '#8a8f98'), n = fbm(o.seed || 13, 4, 6, 0.55), f = rng(o.seed || 13);
      const m = fbm((o.seed || 13) + 5, 16, 3);
      return paint((x, y) => { const v = n(x, y); const k = (v - 0.5) * 0.32 + (m(x, y) - 0.5) * 0.14 + (f() - 0.5) * 0.12; return c.map(z => z * (1 + k)); });
    },
    // sabbia
    sand(o) {
      const c = rgb(o.color || '#e3c98e'), n = fbm(o.seed || 17, 2, 4), f = rng(o.seed || 17);
      return paint((x, y) => { const rip = Math.sin((y / SIZE * 9 + n(x, y) * 3) * Math.PI * 2) * 0.04; const k = rip + (n(x, y) - 0.5) * 0.12 + (f() - 0.5) * 0.18; return c.map(v => v * (1 + k)); });
    },
    // metallo spazzolato
    metal(o) {
      const c = rgb(o.color || '#9aa3ad'), f = rng(o.seed || 19), n = fbm(o.seed || 19, 4, 3);
      const rows = new Float32Array(SIZE).map(() => (f() - 0.5) * 0.14);
      return paint((x, y) => { const k = rows[y] + (f() - 0.5) * 0.08 + (n(x, y) - 0.5) * 0.12; return c.map(v => v * (1 + k)); });
    },
    // pelle / cuoio
    leather(o) {
      const c = rgb(o.color || '#6b3a22'), n = fbm(o.seed || 23, 16, 3), m = fbm((o.seed || 23) + 2, 4, 3), f = rng(o.seed || 23);
      return paint((x, y) => { const cell = Math.abs(n(x, y) - 0.5) < 0.04 ? -0.12 : 0; const k = cell + (m(x, y) - 0.5) * 0.2 + (f() - 0.5) * 0.06; return c.map(v => v * (1 + k)); });
    },
    // grana trasparente (da sovrapporre a tutto)
    grain(o) {
      const f = rng(o.seed || 29);
      return paint(() => { const v = f() * 255; return [v, v, v, 255]; });
    },
    // nuvole morbide in scala di grigi trasparente (cieli, nebbia, nebulose)
    clouds(o) {
      const n = fbm(o.seed || 31, 2, 6, 0.55);
      return paint((x, y) => { const v = Math.max(0, n(x, y) - 0.42) / 0.58; return [255, 255, 255, Math.pow(v, 1.3) * 255]; });
    },
  };

  const texCache = new Map();
  A.tex = (name, o = {}) => {
    const key = name + JSON.stringify(o);
    if (!texCache.has(key)) texCache.set(key, GEN[name](o));
    return texCache.get(key);
  };
  // pattern pronto per fillStyle: scale = quanti px CSS per pixel della tessera
  const patCache = new WeakMap();
  A.pat = (ctx, name, o = {}) => {
    let m = patCache.get(ctx);
    if (!m) { m = new Map(); patCache.set(ctx, m); }
    const key = name + JSON.stringify(o);
    if (!m.has(key)) {
      const p = ctx.createPattern(A.tex(name, o), 'repeat');
      const s = o.scale || 1;
      if (p.setTransform && typeof DOMMatrix !== 'undefined') p.setTransform(new DOMMatrix().scale(s, s));
      m.set(key, p);
    }
    return m.get(key);
  };
  // riempi un rettangolo con un materiale (offset per far "scorrere" la texture)
  A.fillTex = (ctx, name, o, x, y, w, h, ox = 0, oy = 0) => {
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    ctx.translate(ox, oy);
    ctx.fillStyle = A.pat(ctx, name, o);
    ctx.fillRect(x - ox, y - oy, w, h);
    ctx.restore();
  };

  // ── luci e ombre ─────────────────────────────────
  A.vignette = (ctx, W, H, k = 0.5, color = '0,0,0') => {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.hypot(W, H) * 0.62);
    g.addColorStop(0, `rgba(${color},0)`); g.addColorStop(1, `rgba(${color},${k})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  };
  // grana leggera su tutto lo schermo: toglie l'effetto "vettoriale"
  A.grain = (ctx, W, H, a = 0.05) => {
    ctx.save();
    ctx.globalAlpha = a;
    ctx.globalCompositeOperation = 'overlay';
    ctx.fillStyle = A.pat(ctx, 'grain', { scale: 0.5 });
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  };
  // luce morbida (additiva)
  A.glow = (ctx, x, y, r, color, a = 0.5) => {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, A.alpha(color, a)); g.addColorStop(1, A.alpha(color, 0));
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.restore();
  };
  // ombra a terra, ellittica e sfumata
  A.shadow = (ctx, x, y, rx, ry, a = 0.35) => {
    ctx.save();
    ctx.translate(x, y); ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    g.addColorStop(0, `rgba(0,0,0,${a})`); g.addColorStop(0.6, `rgba(0,0,0,${a * 0.45})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, rx, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  };
  // ombra portata per un disegno qualsiasi
  A.drop = (ctx, blur, dy, a, fn) => {
    ctx.save();
    ctx.shadowColor = `rgba(0,0,0,${a})`; ctx.shadowBlur = blur; ctx.shadowOffsetY = dy;
    fn(); ctx.restore();
  };

  // sfera lucida (biglie, palline, pedine, bolle): luce da in alto a sinistra
  A.ball = (ctx, x, y, r, color, o = {}) => {
    const c = color;
    const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
    g.addColorStop(0, A.shade(c, o.light === undefined ? 0.45 : o.light));
    g.addColorStop(0.45, c);
    g.addColorStop(1, A.shade(c, -0.5));
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    // riflesso dell'ambiente in basso
    const b = ctx.createRadialGradient(x, y + r * 0.6, 0, x, y + r * 0.6, r * 0.7);
    b.addColorStop(0, A.alpha(A.shade(c, 0.3), 0.35)); b.addColorStop(1, A.alpha(c, 0));
    ctx.fillStyle = b; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    if (o.spec !== false) {
      ctx.save();
      ctx.translate(x - r * 0.36, y - r * 0.42); ctx.rotate(-0.6); ctx.scale(1, 0.62);
      const s = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 0.38);
      s.addColorStop(0, 'rgba(255,255,255,.9)'); s.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = s; ctx.beginPath(); ctx.arc(0, 0, r * 0.38, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
  };
  // disco smussato (pedine, gettoni, bottoni) visto dall'alto con spessore
  A.disc = (ctx, x, y, r, color, o = {}) => {
    const h = o.depth === undefined ? r * 0.18 : o.depth;
    ctx.fillStyle = A.shade(color, -0.45);
    ctx.beginPath(); ctx.ellipse(x, y + h, r, r * (o.tilt || 1), 0, 0, Math.PI * 2); ctx.fill();
    const g = ctx.createLinearGradient(x, y - r, x, y + r);
    g.addColorStop(0, A.shade(color, 0.22)); g.addColorStop(1, A.shade(color, -0.18));
    ctx.fillStyle = g; ctx.beginPath(); ctx.ellipse(x, y, r, r * (o.tilt || 1), 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = A.alpha('#ffffff', 0.25); ctx.lineWidth = Math.max(1, r * 0.06);
    ctx.beginPath(); ctx.ellipse(x, y, r * 0.72, r * 0.72 * (o.tilt || 1), 0, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    ctx.strokeStyle = A.alpha('#000000', 0.18);
    ctx.beginPath(); ctx.ellipse(x, y, r * 0.72, r * 0.72 * (o.tilt || 1), 0, Math.PI * 0.05, Math.PI * 0.95); ctx.stroke();
  };
  // pannello in rilievo (cornici, pulsanti di gioco, piastrelle)
  A.panel = (ctx, x, y, w, h, r, color, o = {}) => {
    const d = o.depth === undefined ? Math.max(2, Math.min(w, h) * 0.06) : o.depth;
    ctx.fillStyle = A.shade(color, -0.4);
    ctx.beginPath(); ctx.roundRect(x, y + d, w, h, r); ctx.fill();
    const g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, A.shade(color, 0.18)); g.addColorStop(1, A.shade(color, -0.08));
    ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill();
    ctx.strokeStyle = A.alpha('#ffffff', o.gloss === undefined ? 0.28 : o.gloss); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(x + 1, y + 1, w - 2, h - 2, Math.max(0, r - 1)); ctx.stroke();
  };

  // pulsante disegnato sul canvas (Undo, Hint, Deal…): restituisce il rettangolo per il tocco
  A.button = (ctx, x, y, w, h, label, o = {}) => {
    const r = Math.min(h / 2, 14);
    const base = o.primary ? (o.color || '#f0b429') : 'rgba(255,255,255,0.13)';
    ctx.save();
    if (o.disabled) ctx.globalAlpha = 0.4;
    if (o.primary) {
      ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
      const g = ctx.createLinearGradient(x, y, x, y + h);
      g.addColorStop(0, A.shade(base, 0.2)); g.addColorStop(1, A.shade(base, -0.12));
      ctx.fillStyle = g;
    } else ctx.fillStyle = base;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = o.primary ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.16)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, r); ctx.stroke();
    ctx.fillStyle = o.primary ? (o.text || '#2a1a00') : '#fff';
    ctx.font = `750 ${o.size || Math.min(15, h * 0.4)}px ${(window.PP && PP.FONT) || 'system-ui, sans-serif'}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, x + w / 2, y + h / 2 + 1);
    if (o.badge) {
      ctx.fillStyle = '#ff4d5e'; ctx.beginPath(); ctx.arc(x + w - 4, y + 4, 9, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = `800 11px ${(window.PP && PP.FONT) || 'sans-serif'}`; ctx.fillText(o.badge, x + w - 4, y + 4.5);
    }
    ctx.restore();
    return { x, y, w, h, label, disabled: !!o.disabled };
  };
  A.hit = (p, b) => b && !b.disabled && p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

  // tavolo da gioco: panno con texture, luce dall'alto, bordi in ombra
  A.table = (ctx, W, H, color = '#1d6b46', o = {}) => {
    ctx.fillStyle = color; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = A.pat(ctx, o.material || 'felt', { color, scale: o.scale || 0.5 });
    ctx.fillRect(0, 0, W, H);
    const g = ctx.createRadialGradient(W / 2, H * 0.38, 0, W / 2, H * 0.38, Math.max(W, H) * 0.7);
    g.addColorStop(0, 'rgba(255,255,240,.13)'); g.addColorStop(1, 'rgba(255,255,240,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    A.vignette(ctx, W, H, o.vignette === undefined ? 0.55 : o.vignette);
  };

  // sprite in cache (disegni costosi ridisegnati solo quando cambia la scala)
  const spriteCache = new Map();
  A.sprite = (key, w, h, fn) => {
    const dpr = (window.PP && PP.dpr) || 1;
    const k = key + '@' + w + 'x' + h + '@' + dpr;
    let s = spriteCache.get(k);
    if (!s) {
      s = canvas(Math.ceil(w * dpr), Math.ceil(h * dpr));
      const x = s.getContext('2d'); x.scale(dpr, dpr); fn(x, w, h);
      spriteCache.set(k, s);
      if (spriteCache.size > 600) spriteCache.delete(spriteCache.keys().next().value);
    }
    return s;
  };
  A.drawSprite = (ctx, key, x, y, w, h, fn) => ctx.drawImage(A.sprite(key, w, h, fn), x, y, w, h);

  window.PP = window.PP || {};
  PP.art = A;
})();
