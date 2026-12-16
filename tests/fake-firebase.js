// Finto SDK Firebase (app + auth + Realtime Database) per provare il multiplayer tra due pagine senza rete.
// Semantica RTDB fedele: null, array vuoti e oggetti vuoti vengono ELIMINATI in transito e gli array
// con buchi tornano come oggetti con chiavi numeriche (è il comportamento vero di Firebase).
// Guasti di rete simulabili da test: window.__FAKE_FB__ = { delay: ms, jitter: ms, duplicate: 0..1, seed: n }
const bc = new BroadcastChannel('fakefb');
const DB = {};
const listeners = [];
const uid = 'u' + Math.random().toString(36).slice(2, 8);
const OPTS = (typeof window !== 'undefined' && window.__FAKE_FB__) || {};
let _seed = (OPTS.seed || 12345) >>> 0;
const rnd = () => { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; };
function norm(v) {
  if (v === null || v === undefined) return undefined;
  if (Array.isArray(v)) {
    const o = {}; v.forEach((x, i) => { const n = norm(x); if (n !== undefined) o[i] = n; });
    const ks = Object.keys(o); if (!ks.length) return undefined;
    return ks.every((k, i) => +k === i) ? ks.map(k => o[k]) : o;
  }
  if (typeof v === 'object') {
    const o = {}; for (const k in v) { const n = norm(v[k]); if (n !== undefined) o[k] = n; }
    return Object.keys(o).length ? o : undefined;
  }
  return v;
}
const clone = v => { const n = norm(v === undefined ? null : JSON.parse(JSON.stringify(v))); return n === undefined ? null : n; };
const split = p => p.split('/').filter(Boolean);
function getP(path) { let o = DB; for (const k of split(path)) { if (o == null || typeof o !== 'object') return null; o = o[k]; } return o === undefined ? null : o; }
function setP(path, val) {
  const ks = split(path); let o = DB;
  for (let i = 0; i < ks.length - 1; i++) { if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {}; o = o[ks[i]]; }
  const last = ks[ks.length - 1];
  if (val === null || val === undefined) delete o[last]; else o[last] = val;
}
function ts(v) { if (v && typeof v === 'object') { if (v['.sv'] === 'timestamp') return Date.now(); const o = Array.isArray(v) ? [] : {}; for (const k in v) o[k] = ts(v[k]); return o; } return v; }
let pending = false;
function schedule() { if (!pending) { pending = true; setTimeout(() => { pending = false; fire(); }, 0); } }
function snap(path, v, key) { return { key: key || split(path).pop(), val: () => clone(v), exists: () => v != null, forEach(fn) { if (v && typeof v === 'object') for (const k of Object.keys(v)) fn(snap(path + '/' + k, v[k], k)); } }; }
function fire() {
  for (const l of listeners.slice()) {
    if (l.off) continue;
    if (l.type === 'value') { const v = l.path === '.info/serverTimeOffset' ? 0 : getP(l.path); const s = JSON.stringify(v); if (s !== l.last) { l.last = s; l.cb(snap(l.path, v)); } }
    else { const o = getP(l.path) || {}; for (const k of Object.keys(o)) if (!l.seen.has(k)) { l.seen.add(k); l.cb(snap(l.path + '/' + k, o[k], k)); } }
  }
}
function send(msg) {
  const delay = (OPTS.delay || 0) + (OPTS.jitter ? rnd() * OPTS.jitter : 0);
  const deliver = () => bc.postMessage(msg);
  if (delay > 0) setTimeout(deliver, delay); else deliver();
  if (OPTS.duplicate && rnd() < OPTS.duplicate) setTimeout(deliver, delay + 5 + rnd() * 40);
}
function apply(path, val, broadcast) { const v = ts(clone(val)); setP(path, v); if (broadcast) send({ path, v }); schedule(); }
// Initial sync: a page that loads the SDK late (guest joining) must receive
// the existing DB before its first get()/transaction, or joinRoom reads a
// missing room meta under CPU load. get/runTransaction await this sync.
let syncDone; const syncReady = new Promise(r => { syncDone = r; });
setTimeout(() => syncDone(), 700);
function mergeDeep(dst, src) {
  for (const k of Object.keys(src)) {
    if (src[k] && typeof src[k] === 'object' && dst[k] && typeof dst[k] === 'object' && !Array.isArray(src[k])) mergeDeep(dst[k], src[k]);
    else if (!(k in dst)) dst[k] = src[k];
  }
}
bc.onmessage = m => {
  const d = m.data;
  if (d.req) { bc.postMessage({ full: DB }); return; }
  if (d.full) { mergeDeep(DB, d.full); syncDone(); schedule(); return; }
  setP(d.path, d.v); schedule();
};
bc.postMessage({ req: 1 });
function listen(type, ref, cb) { const l = { type, path: ref.path, cb, seen: new Set() }; listeners.push(l); schedule(); return () => { l.off = true; }; }
// onDisconnect: come Firebase vero, alla chiusura della pagina le rimozioni registrate vengono eseguite.
const disconnectOps = new Map();
if (typeof window !== 'undefined') {
  const runDisconnect = () => { for (const [path, val] of disconnectOps) { const v = ts(clone(val)); setP(path, v); bc.postMessage({ path, v }); } disconnectOps.clear(); };
  window.addEventListener('pagehide', runDisconnect);
  window.addEventListener('beforeunload', runDisconnect);
}
export const initializeApp = (c, name) => ({ name });
export const getApps = () => [];
export const getAuth = () => ({ currentUser: null });
export const signInAnonymously = async () => { await new Promise(r => setTimeout(r, 60)); return { user: { uid } }; };
export const getDatabase = () => ({});
export const ref = (db, path) => ({ path });
export const onValue = (r, cb) => listen('value', r, cb);
export const onChildAdded = (r, cb) => listen('child', r, cb);
export const set = async (r, v) => apply(r.path, v, true);
export const update = async (r, o) => { for (const k of Object.keys(o)) apply(r.path + '/' + k, o[k], true); };
export const remove = async r => apply(r.path, null, true);
export const get = async r => { await syncReady; return snap(r.path, clone(getP(r.path))); };
export const push = async (r, v) => { const k = 'e' + Date.now() + Math.random().toString(36).slice(2, 6); apply(r.path + '/' + k, v, true); return { key: k }; };
export const runTransaction = async (r, fn) => { await syncReady; const nv = fn(clone(getP(r.path))); if (nv === undefined) return { committed: false }; apply(r.path, nv, true); return { committed: true }; };
export const onDisconnect = r => ({
  remove: async () => { disconnectOps.set(r.path, null); },
  set: async v => { disconnectOps.set(r.path, v); },
  update: async o => { for (const k of Object.keys(o)) disconnectOps.set(r.path + '/' + k, o[k]); },
  cancel: async () => { disconnectOps.delete(r.path); },
});
export const serverTimestamp = () => ({ '.sv': 'timestamp' });
export const query = r => r;
export const orderByChild = () => 0;
export const limitToFirst = () => 0;
