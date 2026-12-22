import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../js/store.js';
import { Cloud, parseInvite } from '../js/cloud.js';

const clone = (x) => JSON.parse(JSON.stringify(x));
const settle = () => new Promise((r) => setTimeout(r, 5));

/** A pretend Firestore. Each phone has a line that can be cut. */
function server() {
  const homes = {};
  const listeners = new Set();
  const notify = () => listeners.forEach((l) => l());
  return {
    homes,
    phone(uid) {
      const line = { online: true, reject: false };
      const waiting = [];
      const need = () => { if (!line.online) throw new Error('offline'); };
      line.adapter = {
        async signIn() { need(); return uid; },
        async createHousehold(hid, data) { need(); homes[hid] = { ...clone(data), members_: {}, events_: {}, tasks_: {}, backups_: {} }; },
        async getHousehold(hid) { need(); return homes[hid] || null; },
        async joinHousehold(hid, u) { need(); homes[hid].members.push(u); notify(); },
        async fetchAll(hid) { need(); const h = homes[hid]; return clone({ members: h.members_, events: h.events_, tasks: h.tasks_ }); },
        async getBackup(hid, key) { need(); return key in homes[hid].backups_; },
        async saveBackup(hid, key, meta, parts) {
          need();
          if (line.noBackup || key in homes[hid].backups_) throw new Error('permission-denied');
          homes[hid].backups_[key] = { ...clone(meta), createdAt: Date.now(), text: parts };
        },
        async listBackups(hid) { need(); return Object.entries(homes[hid].backups_).map(([key, { text, ...m }]) => ({ key, ...m })); },
        async readBackup(hid, key, count) { need(); const { text } = homes[hid].backups_[key]; assert.equal(text.length, count); return text; },
        async pruneBackups(hid, before) { need(); for (const k of Object.keys(homes[hid].backups_)) if (k < before) delete homes[hid].backups_[k]; },
        subscribe(hid, { onRecords, onHousehold }) {
          const push = () => {
            if (!line.online) return;
            for (const c of ['members', 'events', 'tasks']) onRecords(c, clone(homes[hid][`${c}_`]), true);
            onHousehold(homes[hid]);
          };
          line.push = push;
          listeners.add(push);
          setTimeout(push);
          return () => listeners.delete(push);
        },
        async commit(hid, ops) {
          if (line.reject) throw new Error('permission-denied');
          if (!line.online) await new Promise((r) => waiting.push(r));
          for (const { coll, id, data } of clone(ops)) {
            if (data) homes[hid][`${coll}_`][id] = data;
            else delete homes[hid][`${coll}_`][id];
          }
          setTimeout(notify);
        },
      };
      line.back = () => { line.online = true; waiting.splice(0).forEach((r) => r()); };
      return line;
    },
  };
}

function open(line, data = {}) {
  const storage = { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; }, removeItem: (k) => { delete data[k]; } };
  const store = new Store({ storage });
  return { store, data, line, cloud: new Cloud(store, line.adapter, { storage }) };
}

async function twoPhones() {
  const s = server();
  const a = open(s.phone('a'));
  const baby = a.store.addMember({ type: 'baby', name: 'נועם' });
  await a.cloud.create();
  const b = open(s.phone('b'));
  await b.cloud.join(`https://example.com/family-app/#/join/${a.cloud.hid}`);
  await settle();
  return { s, a, b, baby };
}

test('what one phone records shows on the other, both ways', async () => {
  const { a, b, baby } = await twoPhones();
  assert.equal(b.store.members()[0].name, 'נועם');
  a.store.startTimer(baby.id, 'feeding', 'right');
  await settle();
  assert.equal(b.store.running(baby.id).side, 'right');
  b.store.stopTimer(baby.id);
  await settle();
  assert.equal(a.store.running(baby.id), null);
  assert.deepEqual([a.cloud.status, a.cloud.phones], ['synced', 2]);
  assert.deepEqual(a.cloud.pending, {});
});

test('deleting on one phone deletes on the other', async () => {
  const { a, b, baby } = await twoPhones();
  const e = a.store.logMoment(baby.id, 'diaper');
  await settle();
  b.store.remove('events', e.id);
  await settle();
  assert.equal(a.store.events(baby.id).length, 0);
});

test('records made offline survive closing the app and go up later', async () => {
  const { s, a, b, baby } = await twoPhones();
  a.line.online = false;
  a.cloud.detach();
  const again = open(a.line, a.data); // reopened with no internet
  await again.cloud.start();
  assert.equal(again.cloud.status, 'offline');
  again.store.logMoment(baby.id, 'medicine', { note: 'א' });
  b.store.logMoment(baby.id, 'diaper');
  await settle();
  again.line.back();
  await again.cloud.start();
  await settle();
  for (const phone of [again, b]) assert.deepEqual(phone.store.events(baby.id).map((e) => e.kind).sort(), ['diaper', 'medicine']);
  assert.equal(Object.keys(s.homes[a.cloud.hid].events_).length, 2);
});

test('something deleted while this phone was closed goes away; a partial cache deletes nothing', async () => {
  const { a, b, baby } = await twoPhones();
  const e = a.store.logMoment(baby.id, 'diaper');
  await settle();
  b.cloud.receive('events', {}, false);
  assert.equal(b.store.events(baby.id).length, 1);
  b.cloud.detach();
  a.store.remove('events', e.id);
  await settle();
  const again = open(b.line, b.data);
  await again.cloud.start();
  await settle();
  assert.equal(again.store.events(baby.id).length, 0);
});

test('a refused upload keeps the record on the phone and reports it', async () => {
  const { a, baby } = await twoPhones();
  a.line.reject = true;
  a.store.logMoment(baby.id, 'diaper');
  await settle();
  a.line.push();
  assert.equal(a.store.events(baby.id).length, 1);
  assert.equal(a.cloud.status, 'error');
});

test('leaving keeps the data here and stops the updates', async () => {
  const { a, b, baby } = await twoPhones();
  b.cloud.leave();
  a.store.logMoment(baby.id, 'diaper');
  await settle();
  assert.equal(b.store.members().length, 1);
  assert.equal(b.store.events(baby.id).length, 0);
  assert.equal(b.cloud.status, 'off');
});

test('loading a backup replaces the data on both phones', async () => {
  const { a, b, baby } = await twoPhones();
  const backup = a.store.exportJSON();
  a.store.logMoment(baby.id, 'diaper');
  await settle();
  a.store.importJSON(backup);
  await settle();
  assert.equal(b.store.events(baby.id).length, 0);
  assert.equal(b.store.members().length, 1);
});

test('two phones that started timers offline: stopping closes both, without overlap', () => {
  let now = 1000;
  const store = new Store({ now: () => now });
  store.put('events', { id: 'x', memberId: 'm', kind: 'feeding', side: 'left', start: 100, end: null });
  store.put('events', { id: 'y', memberId: 'm', kind: 'sleep', side: null, start: 500, end: null });
  store.stopTimer('m');
  assert.deepEqual([store.state.events.x.end, store.state.events.y.end], [500, 1000]);
});

test('the same repeating task done on two phones comes back once', () => {
  const now = () => new Date(2026, 11, 22, 9).getTime();
  const a = new Store({ now });
  const t = a.addTask({ title: 'מצעים', due: '2026-12-22', repeatDays: 14 });
  const b = new Store({ now });
  b.replaceLocal(clone(a.state));
  assert.equal(a.completeTask(t.id).id, b.completeTask(t.id).id);
  const early = a.completeTask(a.openTasks()[0].id);
  assert.equal(early.due, '2027-01-19');
});

test('editing something the other phone deleted does not bring back half a record', () => {
  const store = new Store();
  assert.equal(store.updateTask('gone', { doneAt: null }), null);
  assert.equal(Object.keys(store.state.tasks).length, 0);
});

test('invite links', () => {
  const code = 'abcdefghjkmnpqrstuvwxy23';
  assert.equal(parseInvite(`https://x.github.io/family-app/#/join/${code}`), code);
  assert.equal(parseInvite(` ${code} `), code);
  assert.equal(parseInvite('https://x.github.io/family-app/'), null);
});

test('one backup a day, whoever opens first, and old ones go away', async () => {
  const { s, a, b, baby } = await twoPhones();
  const { backups_: saved } = s.homes[a.cloud.hid];
  assert.equal(Object.keys(saved).length, 1);
  const first = Date.now();
  for (let day = 1; day <= 20; day += 1) {
    a.store.now = b.store.now = () => first + day * 86400000;
    (day % 2 ? a : b).store.logMoment(baby.id, 'diaper');
    await settle();
  }
  assert.equal(Object.keys(saved).length, 15); // today and 14 days back
  assert.equal(Object.values(saved).at(-1).counts.events, 20);
});

test('restoring brings a deleted child back on both phones, and can be undone', async () => {
  const { a, b, baby } = await twoPhones();
  a.store.removeMember(baby.id);
  a.store.addMember({ type: 'adult', name: 'אבא' });
  await settle();
  assert.equal(b.store.members()[0].name, 'אבא');
  await b.cloud.restoreBackup((await b.cloud.listBackups())[0]);
  await settle();
  assert.deepEqual(a.store.members().map((m) => m.name), ['נועם']);
  const before = (await a.cloud.listBackups()).find((x) => x.key.includes('T'));
  await a.cloud.restoreBackup(before);
  await settle();
  assert.deepEqual(b.store.members().map((m) => m.name), ['אבא']);
});

test('a large history is split and comes back whole', async () => {
  const { s, a, b, baby } = await twoPhones();
  for (let i = 0; i < 2500; i += 1) a.store.state.events[`e${i}`] = { id: `e${i}`, memberId: baby.id, kind: 'medicine', note: 'סירופ', amount: '"5"', side: null, start: i, end: i, updatedAt: i };
  await a.cloud.saveBackup('2020-01-01');
  const saved = (await a.cloud.listBackups()).find((x) => x.key === '2020-01-01');
  assert.ok(saved.parts > 1);
  await b.cloud.restoreBackup(saved);
  assert.equal(b.store.events(baby.id).length, 2500);
  assert.ok(s.homes[a.cloud.hid].backups_['2020-01-01'].text.every((p) => p.length <= 250000));
});

test('a failed backup is reported and does not stop the sync', async () => {
  const s = server();
  const a = open(s.phone('a'));
  a.line.noBackup = true;
  a.store.addMember({ type: 'baby', name: 'נועם' });
  await a.cloud.create();
  await settle();
  assert.ok(a.cloud.backup.error);
  assert.equal(a.cloud.status, 'synced');
});
