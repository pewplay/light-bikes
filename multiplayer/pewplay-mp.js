/*!
 * PewPlay Multiplayer — modulo generico per giochi online a più giocatori.
 * https://www.pewplay.com · https://github.com/pewplay/pewplay-game-template
 * Copyright (c) 2026 PewPlay · MIT License (vedi LICENSE)
 *
 * Funzioni:
 *   - stanza privata con codice (crea / entra)
 *   - partita pubblica: entri in coda e aspetti un avversario
 *   - stato condiviso, canale per giocatore, eventi
 *   - pulizia automatica quando qualcuno si disconnette
 *   - NESSUNA chat: i giocatori non possono scambiarsi testo libero
 *
 * Uso (script normali, niente moduli: il gioco resta apribile con doppio clic):
 *
 *   <script src="multiplayer/firebase-config.js"></script>
 *   <script src="multiplayer/pewplay-mp.js"></script>
 *   const mp = await PewPlayMP.connect({ game: 'ping-pong-multiplayer' });
 *   const room = await mp.createRoom({ max: 2 });     // oppure mp.joinRoom('ABC123')
 *   // oppure: const room = await mp.quickMatch({ max: 2 });
 *   room.on('full', () => start());
 *   room.on('state', s => draw(s));
 *   room.on('event', e => { if (e.type === 'goal') ... });
 *   room.on('player-left', p => showMessage('Opponent left'));
 *   room.setState({ ball: { x, y } });   // stato condiviso (di solito lo scrive l'host)
 *   room.setMine({ paddle: y });          // dati solo miei, gli altri li leggono
 *   room.send('goal', { by: room.slot }); // evento una tantum
 *   room.on('direct', open => ...);       // collegamento diretto aperto/chiuso (solo 2 giocatori)
 *   room.sendDirect({ k: 's', ... }) || room.setState(...);  // diretto se possibile, altrimenti Firebase
 *   room.on('direct-message', msg => ...);
 *   room.leave();
 *
 * La configurazione Firebase sta in firebase-config.js (non è un segreto: la proteggono
 * le regole in database.rules.json, vedi multiplayer/README.md).
 * L'SDK Firebase viene caricato da gstatic.com solo quando un giocatore sceglie
 * l'online: il multiplayer funziona comunque solo con internet.
 */
(function (global) {
'use strict';

// Versioni dell'SDK Firebase provate in ordine: se una non si carica (versione inesistente,
// file non raggiungibile: il browser lo segnala come errore CORS) si passa alla successiva.
const SDK_BASE = 'https://www.gstatic.com/firebasejs/';
const SDK_VERSIONS = ['12.0.0', '11.0.0', '10.14.1'];
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // niente 0/O, 1/I
const CODE_LENGTH = 6;
// Collegamento diretto tra i due giocatori (WebRTC): Firebase serve solo a presentarli.
// I server STUN pubblici (gratuiti) dicono a ogni browser il suo indirizzo di rete: non vedono i dati
// di gioco. Se il collegamento diretto non riesce, tutto continua a passare da Firebase.
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun.cloudflare.com:3478' }];
const ICE_WAIT = 2500; // ms massimi per raccogliere gli indirizzi prima di mandare l'offerta
const QUEUE_MAX_AGE = 2 * 60 * 1000; // ignora annunci in coda più vecchi di 2 minuti
const EVENT_KEEP = 50;               // eventi tenuti nel database per stanza

let fb = null; // SDK caricato una volta sola, solo quando serve

async function loadSdk() {
  if (fb) return fb;
  let lastError = null;
  for (const v of SDK_VERSIONS) {
    const base = SDK_BASE + v + '/';
    try {
      const [app, auth, db] = await Promise.all([
        import(base + 'firebase-app.js'),
        import(base + 'firebase-auth.js'),
        import(base + 'firebase-database.js'),
      ]);
      fb = { ...app, ...auth, ...db, sdkVersion: v };
      return fb;
    } catch (e) {
      lastError = e;
      console.warn('PewPlay MP: SDK Firebase ' + v + ' non caricato, provo il successivo', e);
    }
  }
  throw Object.assign(new Error('PewPlay MP: SDK Firebase non raggiungibile'), { code: 'sdk', cause: lastError });
}

/** Spiega in console perché la connessione non riesce (dominio, chiave, regole). */
function explain(e) {
  const msg = String((e && (e.code || e.message)) || e);
  const host = location.hostname || '(file locale)';
  let hint = '';
  if (/sdk/.test(msg)) hint = 'l\'SDK da gstatic.com non si carica (rete, blocco contenuti o versione).';
  else if (/requests-from-referer|referer|API_KEY|api-key|unauthorized-domain|operation-not-allowed|admin-restricted/i.test(msg)) {
    hint = 'la chiave API o l\'accesso anonimo non accettano il dominio "' + host + '": aggiungilo in Firebase (Authentication → Settings → Authorized domains) e nei referrer della chiave API.';
  } else if (/PERMISSION_DENIED|permission_denied/i.test(msg)) hint = 'le regole del database rifiutano la scrittura (database.rules.json non pubblicate?).';
  else if (/app-check|appCheck/i.test(msg)) hint = 'App Check è attivo ma questo dominio non è registrato.';
  console.warn('PewPlay MP: connessione non riuscita su ' + host + (hint ? ' — ' + hint : ''), e);
}

function randomCode() {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += CODE_CHARS[b % CODE_CHARS.length];
  return s;
}

/** Normalizza un codice digitato dall'utente: maiuscole, solo lettere/numeri. */
function normalizeCode(text) {
  return String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

class Emitter {
  constructor() { this._h = {}; }
  on(type, fn) { (this._h[type] = this._h[type] || []).push(fn); return () => this.off(type, fn); }
  off(type, fn) { this._h[type] = (this._h[type] || []).filter(f => f !== fn); }
  emit(type, payload) { for (const fn of (this._h[type] || []).slice()) { try { fn(payload); } catch (e) { console.error(e); } } }
}

/**
 * Collega il gioco al server multiplayer.
 * @param {{ game: string, config?: object, name?: string }} opts
 *   game: identificatore del gioco (di solito il nome del repo, minuscolo)
 */
async function connect(opts) {
  const game = String(opts && opts.game || '').toLowerCase();
  if (!/^[a-z0-9-]{1,64}$/.test(game)) throw new Error('PewPlay MP: "game" non valido');
  const config = (opts && opts.config) || global.PEWPLAY_FIREBASE_CONFIG;
  if (!config || !config.databaseURL || /YOUR_/.test(config.apiKey || '')) {
    throw new Error('PewPlay MP: configura multiplayer/firebase-config.js');
  }

  let f, app, auth, db, user;
  try {
    f = await loadSdk();
    app = f.getApps().find(a => a.name === 'pewplay-mp') || f.initializeApp(config, 'pewplay-mp');
    auth = f.getAuth(app);
    db = f.getDatabase(app);
    user = auth.currentUser || (await f.signInAnonymously(auth)).user;
  } catch (e) { explain(e); throw e; }
  const uid = user.uid;

  const roomPath = code => `rooms/${game}/${code}`;
  const r = path => f.ref(db, path);
  const TS = () => f.serverTimestamp();
  // Differenza tra il mio orologio e quello del server (per confrontare i tempi).
  let offset = 0;
  f.onValue(r('.info/serverTimeOffset'), s => { offset = s.val() || 0; });
  const serverNow = () => Date.now() + offset;

  async function createRoom({ max = 2, isPublic = false } = {}) {
    max = Math.max(2, Math.min(8, max | 0));
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = randomCode();
      // Crea il meta solo se la stanza non esiste (transazione = niente collisioni).
      const res = await f.runTransaction(r(roomPath(code) + '/meta'), cur => {
        if (cur) return; // occupato: annulla
        return { host: uid, max, public: !!isPublic, created: TS(), status: 'open' };
      }, { applyLocally: false });
      if (!res.committed) continue;
      await f.update(r(roomPath(code)), {
        'slots/0': { uid, joined: TS() },
        [`members/${uid}`]: '0',
      });
      const room = new Room(code, '0', true);
      // L'host che si disconnette chiude la stanza per tutti.
      await f.onDisconnect(r(roomPath(code))).remove();
      await room._start();
      return room;
    }
    throw new Error('PewPlay MP: impossibile creare la stanza, riprova');
  }

  async function joinRoom(rawCode) {
    const code = normalizeCode(rawCode);
    if (code.length < 4) throw Object.assign(new Error('Codice non valido'), { code: 'invalid-code' });
    const metaSnap = await f.get(r(roomPath(code) + '/meta'));
    const meta = metaSnap.val();
    if (!meta) throw Object.assign(new Error('Stanza non trovata'), { code: 'not-found' });
    if (meta.status === 'ended') throw Object.assign(new Error('Partita finita'), { code: 'ended' });
    if (meta.host === uid) throw Object.assign(new Error('Sei già l\'host di questa stanza'), { code: 'own-room' });

    for (let s = 1; s < meta.max; s++) {
      const slot = String(s);
      const res = await f.runTransaction(r(`${roomPath(code)}/slots/${slot}`), cur => {
        if (cur && cur.uid !== uid) return; // occupato
        return { uid, joined: TS() };
      }, { applyLocally: false }).catch(() => ({ committed: false }));
      if (!res.committed) continue;
      await f.set(r(`${roomPath(code)}/members/${uid}`), slot);
      const base = roomPath(code);
      // Se mi disconnetto libero il posto.
      await f.onDisconnect(r(`${base}/slots/${slot}`)).remove();
      await f.onDisconnect(r(`${base}/members/${uid}`)).remove();
      await f.onDisconnect(r(`${base}/players/${uid}`)).remove();
      const room = new Room(code, slot, false);
      await room._start();
      return room;
    }
    throw Object.assign(new Error('Stanza piena'), { code: 'full' });
  }

  /**
   * Partita pubblica: entra nella stanza in attesa da più tempo; se non c'è, ne crea una
   * e aspetta in coda. La Promise si risolve subito con la stanza: ascolta 'full'.
   * Se due giocatori premono Quick match quasi insieme, ognuno crea la sua stanza: chi è
   * arrivato dopo se ne accorge (controllo ripetuto mentre aspetta), entra nella stanza
   * dell'altro e la sua stanza emette 'moved' con la nuova stanza (la lobby la segue da sola).
   * L'annuncio in coda viene rinnovato mentre si aspetta, così chi aspetta da tanto resta visibile.
   */
  async function quickMatch({ max = 2 } = {}) {
    max = Math.max(2, Math.min(8, max | 0));
    const q = f.query(r(`queue/${game}`), f.orderByChild('t'), f.limitToFirst(20));
    const fresh = v => v && v.max === max && typeof v.t === 'number' && serverNow() - v.t < QUEUE_MAX_AGE;
    // Solo stanze ancora aperte (non piene, non chiuse): niente attese in stanze morte.
    async function tryJoin(offer) {
      try {
        const meta = (await f.get(r(roomPath(offer.code) + '/meta'))).val();
        if (!meta || meta.status !== 'open' || meta.host === uid) return null;
        return await joinRoom(offer.code);
      } catch (e) { return null; /* già presa o chiusa: prossima */ }
    }
    const offers = [];
    (await f.get(q)).forEach(child => { const v = child.val(); if (child.key !== uid && fresh(v)) offers.push(v); });
    offers.sort((x, y) => x.t - y.t);
    for (const offer of offers) { const joined = await tryJoin(offer); if (joined) return joined; }

    const room = await createRoom({ max, isPublic: true });
    const qRef = r(`queue/${game}/${uid}`);
    const announce = () => f.set(qRef, { code: room.code, t: f.serverTimestamp(), max });
    await announce();
    await f.onDisconnect(qRef).remove();
    let timers = [], done = false;
    const waiting = () => !done && !room.closed && !room._wasFull && room.playerCount < 2;
    const unqueue = () => {
      if (done) return;
      done = true;
      timers.forEach(clearInterval); timers = [];
      f.remove(qRef).catch(() => {}); f.onDisconnect(qRef).cancel().catch(() => {});
    };
    room.on('full', unqueue);
    room.on('closed', unqueue);
    room._onLeave.push(unqueue);
    // Chi aspetta rinnova l'annuncio: resta visibile anche dopo QUEUE_MAX_AGE.
    timers.push(setInterval(() => { if (waiting()) announce().catch(() => {}); }, 30000));
    // Partenza contemporanea: chi è arrivato dopo (t più alto, a parità l'uid maggiore) cede.
    let checking = false;
    const check = async () => {
      if (checking || !waiting()) return;
      checking = true;
      try {
        const snap = await f.get(q);
        let mine = null;
        snap.forEach(c => { if (c.key === uid) mine = c.val(); });
        if (!mine || typeof mine.t !== 'number') return;
        const older = [];
        snap.forEach(c => {
          const v = c.val();
          if (c.key !== uid && fresh(v) && v.code !== room.code && (v.t < mine.t || (v.t === mine.t && c.key < uid))) older.push(v);
        });
        older.sort((x, y) => x.t - y.t);
        for (const offer of older) {
          if (!waiting()) return;
          const other = await tryJoin(offer);
          if (!other) continue;
          if (!waiting()) { other.leave(); return; } // nel frattempo qualcuno è entrato da me
          unqueue();
          room.emit('moved', other);   // prima di leave(): la lobby passa alla nuova stanza
          await room.leave();
          return;
        }
      } catch (e) { /* riprova al prossimo giro */ } finally { checking = false; }
    };
    setTimeout(check, 700);
    timers.push(setInterval(check, 3000));
    return room;
  }

  class Room extends Emitter {
    constructor(code, slot, isHost) {
      super();
      this.code = code;
      this.slot = slot;           // '0' = host, '1', '2', …
      this.isHost = isHost;
      this.uid = uid;
      this.players = {};          // slot → { uid, joined }
      this.state = null;
      this.max = 2;
      this.closed = false;
      this._off = [];
      this._onLeave = [];
      this._base = roomPath(code);
      this._wasFull = false;
      this.direct = false;        // true quando il collegamento diretto è aperto
      this._pc = null;
      this._dc = {};
    }

    async _start() {
      const base = this._base;
      const presence = r(`${base}/presence/${uid}`);
      await f.set(presence, f.serverTimestamp());
      await f.onDisconnect(presence).remove();

      this._off.push(f.onValue(r(`${base}/meta`), s => {
        const meta = s.val();
        if (!meta) return this._closed('host-left');
        this.max = meta.max;
        if (meta.status === 'ended') this._closed('ended');
      }));
      this._off.push(f.onValue(r(`${base}/slots`), s => {
        const next = s.val() || {};
        const before = this.players;
        this.players = next;
        for (const k of Object.keys(next)) if (!before[k]) this.emit('player-joined', { slot: k, ...next[k] });
        for (const k of Object.keys(before)) if (!next[k]) this.emit('player-left', { slot: k, ...before[k] });
        const full = Object.keys(next).length >= this.max;
        if (full && !this._wasFull) {
          this._wasFull = true;
          this._startDirect();
          if (this.isHost) f.update(r(`${base}/meta`), { status: 'full' }).catch(() => {});
          this.emit('full', this.players);
        } else if (!full && this._wasFull) {
          this._wasFull = false;
          if (this.isHost) f.update(r(`${base}/meta`), { status: 'open' }).catch(() => {});
        }
      }));
      this._off.push(f.onValue(r(`${base}/state`), s => { this.state = s.val(); this.emit('state', this.state); }));
      this._off.push(f.onValue(r(`${base}/players`), s => this.emit('players-data', s.val() || {})));
      const startedAt = serverNow() - 5000;
      this._off.push(f.onChildAdded(r(`${base}/events`), s => {
        const e = s.val();
        if (!e || e.t < startedAt) return;
        if (typeof e.type === 'string' && e.type.indexOf('rtc-') === 0) {
          if (e.from !== uid) this._onSignal(e);
          if (this.isHost) this._trimEvents();
          return;
        }
        this.emit('event', { id: s.key, ...e, mine: e.from === uid });
        if (this.isHost) this._trimEvents();
      }));
    }

    get playerCount() { return Object.keys(this.players).length; }
    get isFull() { return this.playerCount >= this.max; }

    /** Aggiorna (merge) lo stato condiviso. */
    setState(patch) { return f.update(r(`${this._base}/state`), patch); }
    /** Sostituisce tutto lo stato condiviso. */
    replaceState(value) { return f.set(r(`${this._base}/state`), value); }
    /** Dati che scrivo solo io (es. posizione della mia racchetta). */
    setMine(value) { return f.set(r(`${this._base}/players/${uid}`), value); }
    /** Evento una tantum: { type, data }. Niente testo libero tra giocatori. */
    send(type, data = null) {
      return f.push(r(`${this._base}/events`), { from: uid, type: String(type).slice(0, 32), t: TS(), d: data });
    }
    /** Ascolta i dati di un altro giocatore. */
    watchPlayer(otherUid, fn) {
      const off = f.onValue(r(`${this._base}/players/${otherUid}`), s => fn(s.val()));
      this._off.push(off);
      return off;
    }
    /** Solo l'host: segna la partita come iniziata (la stanza sparisce dalla coda). */
    markPlaying() { return this.isHost ? f.update(r(`${this._base}/meta`), { status: 'playing' }) : Promise.resolve(); }

    // ── collegamento diretto (WebRTC, solo stanze da 2) ──
    _startDirect() {
      if (this._pc || this.closed || this.max !== 2 || typeof RTCPeerConnection === 'undefined') return;
      let pc;
      try { pc = this._pc = new RTCPeerConnection({ iceServers: ICE_SERVERS }); } catch (e) { return; }
      const setup = ch => {
        this._dc[ch.label] = ch;
        ch.onopen = () => this._directState();
        ch.onclose = () => this._directState();
        ch.onmessage = ev => {
          let msg = null;
          try { msg = JSON.parse(ev.data); } catch (e) { return; }
          if (msg && typeof msg === 'object') this.emit('direct-message', msg);
        };
      };
      if (this.isHost) {
        setup(pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 })); // stato continuo: meglio perso che in ritardo
        setup(pc.createDataChannel('sure', { ordered: true }));                     // messaggi che devono arrivare
      } else pc.ondatachannel = ev => setup(ev.channel);
      pc.onconnectionstatechange = () => this._directState();
      if (this.isHost) {
        (async () => {
          try {
            await pc.setLocalDescription(await pc.createOffer());
            await this._gathered();
            if (!this.closed) await this.send('rtc-offer', { sdp: pc.localDescription.sdp });
          } catch (e) { console.warn('PewPlay MP: collegamento diretto non disponibile, si usa Firebase', e); }
        })();
      }
    }
    _gathered() {
      const pc = this._pc;
      return new Promise(res => {
        if (!pc || pc.iceGatheringState === 'complete') return res();
        const t = setTimeout(res, ICE_WAIT);
        pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); res(); } });
      });
    }
    async _onSignal(e) {
      if (!this._pc) this._startDirect();
      const pc = this._pc;
      if (!pc || !e.d || typeof e.d.sdp !== 'string') return;
      try {
        if (e.type === 'rtc-offer' && !this.isHost && pc.signalingState === 'stable' && !pc.remoteDescription) {
          await pc.setRemoteDescription({ type: 'offer', sdp: e.d.sdp });
          await pc.setLocalDescription(await pc.createAnswer());
          await this._gathered();
          if (!this.closed) await this.send('rtc-answer', { sdp: pc.localDescription.sdp });
        } else if (e.type === 'rtc-answer' && this.isHost && pc.signalingState === 'have-local-offer') {
          await pc.setRemoteDescription({ type: 'answer', sdp: e.d.sdp });
        }
      } catch (err) { console.warn('PewPlay MP: collegamento diretto non riuscito, si usa Firebase', err); }
    }
    _directState() {
      const pc = this._pc;
      const ok = name => this._dc[name] && this._dc[name].readyState === 'open';
      const open = !!pc && !this.closed && ok('fast') && ok('sure') && !/failed|closed|disconnected/.test(pc.connectionState || '');
      if (open !== this.direct) { this.direct = open; this.emit('direct', open); }
    }
    _stopDirect() {
      try { if (this._pc) this._pc.close(); } catch (e) { /* già chiuso */ }
      this._pc = null; this._dc = {};
      if (this.direct) { this.direct = false; this.emit('direct', false); }
    }
    /**
     * Manda un messaggio direttamente all'altro giocatore (senza passare da Firebase).
     * Ritorna false se il collegamento diretto non è aperto: allora usa setState/setMine/send.
     * reliable: false (predefinito) = veloce, può andare perso o arrivare fuori ordine (stato continuo);
     * reliable: true = arriva sempre e in ordine (colpi, eventi).
     */
    sendDirect(msg, opts) {
      const ch = this._dc[opts && opts.reliable ? 'sure' : 'fast'];
      if (!this.direct || !ch || ch.readyState !== 'open') return false;
      try { ch.send(JSON.stringify(msg)); return true; } catch (e) { return false; }
    }
    /**
     * Misura del collegamento diretto (getStats): { direct, rtt (ms), candidate: 'host'|'srflx'|'prflx'|'relay',
     * bytesSent, bytesReceived }. Senza collegamento diretto: { direct: false, rtt: null }.
     */
    async netStats() {
      const pc = this._pc;
      if (!pc || !this.direct || !pc.getStats) return { direct: false, rtt: null };
      const rep = await pc.getStats();
      let pair = null; const byId = {};
      rep.forEach(x => { byId[x.id] = x; if (x.type === 'transport' && x.selectedCandidatePairId) pair = x.selectedCandidatePairId; });
      let cp = pair ? byId[pair] : null;
      if (!cp) rep.forEach(x => { if (x.type === 'candidate-pair' && (x.nominated || x.selected) && x.state === 'succeeded') cp = cp || x; });
      if (!cp) return { direct: true, rtt: null };
      const loc = byId[cp.localCandidateId];
      return {
        direct: true,
        rtt: cp.currentRoundTripTime != null ? Math.round(cp.currentRoundTripTime * 1000) : null,
        candidate: loc ? loc.candidateType : null,
        bytesSent: cp.bytesSent, bytesReceived: cp.bytesReceived,
      };
    }
    async _trimEvents() {
      if (this._trimming) return;
      this._trimming = true;
      try {
        const snap = await f.get(r(`${this._base}/events`));
        const keys = [];
        snap.forEach(c => { keys.push(c.key); });
        if (keys.length > EVENT_KEEP) {
          const del = {};
          for (const k of keys.slice(0, keys.length - EVENT_KEEP)) del[k] = null;
          await f.update(r(`${this._base}/events`), del);
        }
      } catch (e) { /* non grave */ }
      this._trimming = false;
    }

    _closed(reason) {
      if (this.closed) return;
      this.closed = true;
      this._stopDirect();
      this._off.forEach(off => off());
      this._off = [];
      this.emit('closed', { reason });
    }

    /** Esce dalla stanza (l'host la chiude per tutti). */
    async leave() {
      this._onLeave.forEach(fn => fn());
      const base = this._base;
      try {
        if (this.isHost) {
          await f.remove(r(base));
          await f.onDisconnect(r(base)).cancel();
        } else {
          await f.update(r(base), {
            [`slots/${this.slot}`]: null,
            [`members/${uid}`]: null,
            [`players/${uid}`]: null,
            [`presence/${uid}`]: null,
          });
        }
      } catch (e) { /* già chiusa */ }
      this._closed('left');
    }
  }

  return { uid, game, createRoom, joinRoom, quickMatch, normalizeCode };
}

global.PewPlayMP = { connect, normalizeCode, version: '1.4.0' };
})(typeof window !== 'undefined' ? window : globalThis);
