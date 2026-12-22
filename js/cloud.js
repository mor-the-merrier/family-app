/*
 * Sharing between phones, through Cloud Firestore.
 *
 *   households/{hid}                              { members: [uid], createdAt }
 *   households/{hid}/{members|events|tasks}/{id}  one document per record
 *
 * Sign-in is anonymous. The long random household code in the invite link is what
 * lets a phone join, so the link should be sent only to people who should see everything.
 *
 *   households/{hid}/backups/{key}                a full copy: { createdAt, parts, counts }
 *   households/{hid}/backupParts/{key}_{n}        its data, in pieces (a document holds up to 1 MB)
 *
 * Once a day the first phone to open saves a backup; key is the date. A restore first
 * saves the current data too, with the time added to the key.
 *
 * The phone's own copy always works. Each write is also marked as pending until the
 * server confirms it, so nothing is lost offline or if the app closes in the middle.
 *
 * The logic talks to an adapter, so tests can run without Firebase.
 */
import { COLLECTIONS, addDays, dayOf } from './store.js';

const HOUSEHOLD_KEY = 'family.household';
const PENDING_KEY = 'family.pending';
const KEEP_DAYS = 14;
const PART = 250000; // characters; Hebrew takes 2 bytes each

function newCode() {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32 characters, no look-alikes
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => chars[b % 32]).join('');
}

/** Accepts the full invite link or only the code. */
export function parseInvite(text) {
  const m = String(text || '').trim().match(/(?:^|#\/join\/)([a-z0-9]{16,40})$/i);
  return m ? m[1].toLowerCase() : null;
}

export class Cloud {
  constructor(store, adapter, { storage, onStatus = () => {} }) {
    this.store = store;
    this.adapter = adapter;
    this.storage = storage;
    this.onStatus = onStatus;
    this.hid = storage.getItem(HOUSEHOLD_KEY);
    this.pending = JSON.parse(storage.getItem(PENDING_KEY) || '{}');
    this.status = this.hid ? 'connecting' : 'off'; // off | connecting | offline | synced | error
    this.error = null;
    this.phones = 0;
    this.counter = 0;
    this.connected = false;
    this.unsubscribe = null;
    this.complete = new Set(); // collections fully received from the server
    this.backup = { day: null, error: null, retryAt: 0, busy: false };
    store.onWrite = (ops) => this.write(ops);
  }

  setStatus(status, error = null) {
    if (this.status === status && this.error === error) return;
    this.status = status;
    this.error = error;
    this.onStatus();
  }

  savePending() {
    this.storage.setItem(PENDING_KEY, JSON.stringify(this.pending));
  }

  // ---------- connecting ----------

  /** Called when the app opens, and again when the internet comes back. */
  async start() {
    if (!this.hid || this.connected || this.starting) return;
    this.starting = true;
    try {
      await this.adapter.signIn();
      if (this.hid) this.attach();
    } catch (e) {
      console.warn('Sync unavailable', e);
      this.setStatus('offline', e);
    } finally {
      this.starting = false;
    }
  }

  async create() {
    const uid = await this.adapter.signIn();
    const hid = newCode();
    await this.adapter.createHousehold(hid, { members: [uid], createdAt: new Date().toISOString() });
    this.setHousehold(hid);
    // Everything already on this phone goes up.
    this.markPending(COLLECTIONS.flatMap((coll) => Object.keys(this.store.state[coll]).map((id) => ({ coll, id }))));
    this.attach();
  }

  /** The household's data replaces what is on this phone. */
  async join(invite) {
    const hid = parseInvite(invite);
    if (!hid) throw new Error('הקישור לא תקין');
    const uid = await this.adapter.signIn();
    const household = await this.adapter.getHousehold(hid);
    if (!household) throw new Error('לא נמצאה משפחה עם הקישור הזה');
    if (!household.members.includes(uid)) await this.adapter.joinHousehold(hid, uid);
    const state = await this.adapter.fetchAll(hid);
    this.detach();
    this.setHousehold(hid);
    this.store.replaceLocal(state);
    this.attach();
  }

  /** Stops sharing on this phone only. It keeps its copy. */
  leave() {
    this.detach();
    this.setHousehold(null);
    this.setStatus('off');
  }

  setHousehold(hid) {
    this.hid = hid;
    if (hid) this.storage.setItem(HOUSEHOLD_KEY, hid);
    else this.storage.removeItem(HOUSEHOLD_KEY);
    this.pending = {};
    this.savePending();
  }

  attach() {
    this.connected = true;
    this.complete.clear();
    this.backup = { day: null, error: null, retryAt: 0, busy: false };
    this.setStatus('connecting');
    this.send(Object.keys(this.pending)); // before listening, so newer local edits aren't overwritten
    this.unsubscribe = this.adapter.subscribe(this.hid, {
      onRecords: (coll, docs, complete) => this.receive(coll, docs, complete),
      onHousehold: (data) => { this.phones = data ? data.members.length : 0; this.onStatus(); },
      onError: (e) => { console.warn('Sync stopped', e); this.detach(); this.setStatus('error', e); },
    });
  }

  detach() {
    if (this.unsubscribe) this.unsubscribe();
    this.unsubscribe = null;
    this.connected = false;
  }

  // ---------- records ----------

  write(ops) {
    if (!this.hid) return;
    this.markPending(ops);
    if (this.connected) this.send(ops.map((op) => `${op.coll}/${op.id}`));
  }

  markPending(ops) {
    for (const { coll, id } of ops) this.pending[`${coll}/${id}`] = `${Date.now()}.${++this.counter}`;
    this.savePending();
  }

  /** Sends the current version of these records; a record that is gone is deleted. */
  async send(keys) {
    if (!keys.length) return;
    const marks = keys.map((key) => [key, this.pending[key]]);
    const hid = this.hid;
    const ops = keys.map((key) => {
      const [coll, id] = key.split('/');
      return { coll, id, data: this.store.state[coll][id] || null };
    });
    try {
      await this.adapter.commit(hid, ops);
      if (this.hid !== hid) return;
      for (const [key, mark] of marks) if (this.pending[key] === mark) delete this.pending[key];
      this.savePending();
      this.onStatus();
    } catch (e) {
      console.warn('Upload failed', e);
      if (this.hid === hid) this.setStatus('error', e);
    }
  }

  /**
   * `docs` is the whole collection. `complete` is false when it came from the phone's
   * cache, which may be missing records, so then nothing is deleted.
   */
  receive(coll, docs, complete) {
    const mine = this.store.state[coll];
    const next = complete ? { ...docs } : { ...mine, ...docs };
    for (const key of Object.keys(this.pending)) {
      const [c, id] = key.split('/');
      if (c !== coll) continue;
      if (mine[id]) next[id] = mine[id];
      else delete next[id];
    }
    this.store.replaceLocal({ [coll]: next });
    if (this.status !== 'error') this.setStatus(complete ? 'synced' : 'offline');
    if (complete) this.complete.add(coll);
    this.dailyBackup();
  }

  // ---------- backups ----------

  /** Saves today's backup if no phone has yet. Safe to call often. */
  async dailyBackup() {
    const b = this.backup;
    const day = dayOf(this.store.now());
    if (!this.connected || this.complete.size < COLLECTIONS.length || b.busy || b.day === day || this.store.now() < b.retryAt) return;
    if (this.isEmpty()) return;
    b.busy = true;
    const hid = this.hid;
    try {
      if (!await this.adapter.getBackup(hid, day)) {
        try {
          await this.saveBackup(day);
        } catch (e) {
          if (!await this.adapter.getBackup(hid, day)) throw e; // otherwise another phone was first
        }
        // An old backup that wasn't deleted is no reason to report a failure.
        await this.adapter.pruneBackups(hid, addDays(day, -KEEP_DAYS)).catch((e) => console.warn('Old backups stay', e));
      }
      b.day = day;
      b.error = null;
    } catch (e) {
      console.warn('Backup failed', e);
      b.error = e;
      b.retryAt = this.store.now() + 10 * 60000;
    } finally {
      b.busy = false;
      this.onStatus();
    }
  }

  isEmpty() {
    return COLLECTIONS.every((c) => !Object.keys(this.store.state[c]).length);
  }

  saveBackup(key) {
    const { state } = this.store;
    const text = JSON.stringify(state);
    const parts = [];
    for (let i = 0; i < text.length; i += PART) parts.push(text.slice(i, i + PART));
    const counts = Object.fromEntries(COLLECTIONS.map((c) => [c, Object.keys(state[c]).length]));
    return this.adapter.saveBackup(this.hid, key, { parts: parts.length, counts }, parts);
  }

  /** Newest first: [{ key, createdAt, parts, counts }] */
  async listBackups() {
    return (await this.adapter.listBackups(this.hid)).sort((a, b) => b.createdAt - a.createdAt);
  }

  /** Puts a backup back on all the phones, after saving what is there now. */
  async restoreBackup({ key, parts }) {
    const text = (await this.adapter.readBackup(this.hid, key, parts)).join('');
    const d = new Date(this.store.now());
    const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join('') + String(d.getMilliseconds()).padStart(3, '0');
    if (!this.isEmpty()) await this.saveBackup(`${dayOf(d)}T${time}`);
    this.store.importJSON(text);
  }
}

// ---------- Firebase ----------

// Not a secret: it identifies the project. Access is decided by firestore.rules.
const CONFIG = {
  apiKey: 'AIzaSyB63PFbSBQpjaXmUY-ATsZDD09J6PIA8P0',
  authDomain: 'more-the-merrier.firebaseapp.com',
  projectId: 'more-the-merrier',
  storageBucket: 'more-the-merrier.firebasestorage.app',
  messagingSenderId: '623659560479',
  appId: '1:623659560479:web:92a3f3a8d3eba5438aef2a',
};
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1/';

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => { s.remove(); reject(new Error('אין חיבור לאינטרנט')); };
    document.head.appendChild(s);
  });
}

/** Firestore waits forever when offline; for a button press, give up and say so. */
function withTimeout(promise) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('אין תשובה מהשרת. כדאי לבדוק את החיבור ולנסות שוב')), 15000); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function firebaseAdapter() {
  let ready = null;
  let db;

  async function load() {
    for (const name of ['app', 'auth', 'firestore']) await loadScript(`${SDK}firebase-${name}-compat.js`);
    const { firebase } = window;
    if (!firebase.apps.length) firebase.initializeApp(CONFIG);
    db = firebase.firestore();
    await db.enablePersistence({ synchronizeTabs: true }).catch((e) => console.warn('No offline cache', e.code));
  }

  const home = (hid) => db.collection('households').doc(hid);

  return {
    async signIn() {
      ready = ready || load();
      try { await ready; } catch (e) { ready = null; throw e; }
      const auth = window.firebase.auth();
      const user = await new Promise((resolve) => { const stop = auth.onAuthStateChanged((u) => { stop(); resolve(u); }); });
      return (user || (await withTimeout(auth.signInAnonymously())).user).uid;
    },

    createHousehold: (hid, data) => withTimeout(home(hid).set(data)),

    async getHousehold(hid) {
      const snap = await withTimeout(home(hid).get({ source: 'server' }));
      return snap.exists ? snap.data() : null;
    },

    joinHousehold: (hid, uid) => withTimeout(home(hid).update({ members: window.firebase.firestore.FieldValue.arrayUnion(uid) })),

    async fetchAll(hid) {
      const snaps = await withTimeout(Promise.all(COLLECTIONS.map((c) => home(hid).collection(c).get({ source: 'server' }))));
      return Object.fromEntries(COLLECTIONS.map((c, i) => [c, Object.fromEntries(snaps[i].docs.map((d) => [d.id, d.data()]))]));
    },

    async getBackup(hid, key) {
      return (await withTimeout(home(hid).collection('backups').doc(key).get({ source: 'server' }))).exists;
    },

    saveBackup(hid, key, meta, parts) {
      const createdAt = window.firebase.firestore.FieldValue.serverTimestamp();
      const batch = db.batch(); // all of it or nothing
      batch.set(home(hid).collection('backups').doc(key), { ...meta, createdAt });
      parts.forEach((text, n) => batch.set(home(hid).collection('backupParts').doc(`${key}_${n}`), { text, createdAt }));
      return withTimeout(batch.commit());
    },

    async listBackups(hid) {
      const snap = await withTimeout(home(hid).collection('backups').get({ source: 'server' }));
      return snap.docs.map((d) => ({ key: d.id, ...d.data(), createdAt: d.data().createdAt.toMillis() }));
    },

    async readBackup(hid, key, count) {
      const refs = Array.from({ length: count }, (_, n) => home(hid).collection('backupParts').doc(`${key}_${n}`));
      const snaps = await withTimeout(Promise.all(refs.map((ref) => ref.get({ source: 'server' }))));
      if (snaps.some((s) => !s.exists)) throw new Error('הגיבוי הזה לא שלם');
      return snaps.map((s) => s.data().text);
    },

    async pruneBackups(hid, before) {
      const id = window.firebase.firestore.FieldPath.documentId();
      const old = await withTimeout(home(hid).collection('backups').where(id, '<', before).get({ source: 'server' }));
      for (const d of old.docs) {
        const batch = db.batch();
        for (let n = 0; n < d.data().parts; n += 1) batch.delete(home(hid).collection('backupParts').doc(`${d.id}_${n}`));
        batch.delete(d.ref);
        await withTimeout(batch.commit());
      }
    },

    subscribe(hid, { onRecords, onHousehold, onError }) {
      const stops = COLLECTIONS.map((coll) => home(hid).collection(coll).onSnapshot(
        { includeMetadataChanges: true },
        (snap) => onRecords(coll, Object.fromEntries(snap.docs.map((d) => [d.id, d.data()])), !snap.metadata.fromCache),
        onError,
      ));
      stops.push(home(hid).onSnapshot((d) => onHousehold(d.exists ? d.data() : null), onError));
      return () => stops.forEach((stop) => stop());
    },

    async commit(hid, ops) {
      const batches = [];
      for (let i = 0; i < ops.length; i += 400) { // a batch holds up to 500 writes
        const batch = db.batch();
        for (const { coll, id, data } of ops.slice(i, i + 400)) {
          const ref = home(hid).collection(coll).doc(id);
          if (data) batch.set(ref, JSON.parse(JSON.stringify(data)));
          else batch.delete(ref);
        }
        batches.push(batch.commit());
      }
      await Promise.all(batches);
    },
  };
}
