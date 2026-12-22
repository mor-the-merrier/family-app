import test from 'node:test';
import assert from 'node:assert/strict';
import { Store, addDays, bagDay, dayOf, isNight } from '../js/store.js';
import { ACTIONS, MEMBER_TYPES, sallyLink } from '../js/types.js';

const MIN = 60_000;
function setup() {
  let time = new Date(2026, 11, 22, 9, 0).getTime();
  const data = {};
  const storage = { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
  const store = new Store({ storage, now: () => time });
  const baby = store.addMember({ type: 'baby', name: ' נועם ' });
  return { store, storage, baby, pass: (min) => { time += min * MIN; }, now: () => time };
}

test('every member type uses known actions', () => {
  for (const t of Object.values(MEMBER_TYPES)) for (const a of t.actions) assert.ok(ACTIONS[a], a);
});

test('nursing: start, stop, and the next side', () => {
  const { store, baby, pass } = setup();
  assert.equal(store.nextSide(baby.id), null);
  store.toggleTimer(baby.id, 'feeding', 'right');
  pass(14);
  const e = store.toggleTimer(baby.id, 'feeding', 'right');
  assert.equal(e.end - e.start, 14 * MIN);
  assert.equal(store.running(baby.id), null);
  assert.equal(store.nextSide(baby.id), 'left');
});

test('switching side or falling asleep ends the running timer', () => {
  const { store, baby, pass } = setup();
  store.toggleTimer(baby.id, 'feeding', 'right');
  pass(10);
  store.toggleTimer(baby.id, 'feeding', 'left');
  pass(5);
  store.toggleTimer(baby.id, 'sleep');
  assert.equal(store.running(baby.id).kind, 'sleep');
  const lengths = store.events(baby.id, 'feeding').map((e) => (e.end - e.start) / MIN);
  assert.deepEqual(lengths, [5, 10]);
});

test('a forgotten timer can be fixed, but not into nonsense', () => {
  const { store, baby, pass, now } = setup();
  const e = store.startTimer(baby.id, 'feeding', 'left');
  pass(120);
  assert.equal(store.editEvent(e.id, { end: e.start + 15 * MIN }).end, e.start + 15 * MIN);
  assert.throws(() => store.editEvent(e.id, { end: e.start - MIN }));
  assert.throws(() => store.editEvent(e.id, { end: now() + MIN }));
  store.startTimer(baby.id, 'sleep');
  assert.throws(() => store.editEvent(e.id, { end: null }));
});

test('baby becomes a toddler and keeps the history', () => {
  const { store, baby } = setup();
  store.logMoment(baby.id, 'medicine', { note: 'ויטמין D' });
  store.updateMember(baby.id, { type: 'toddler' });
  assert.equal(store.events(baby.id).length, 1);
});

test('a repeating task comes back; a one-time task does not', () => {
  const { store } = setup();
  const day = dayOf(store.now());
  const next = store.completeTask(store.addTask({ title: 'מצעים', due: day, repeatDays: 14 }).id);
  assert.equal(next.due, addDays(day, 14));
  assert.equal(next.doneAt, null);
  assert.equal(store.completeTask(store.addTask({ title: 'מגירה' }).id), null);
});

test('today shows due and overdue, in time order', () => {
  const { store, baby } = setup();
  const day = dayOf(store.now());
  store.addTask({ title: 'ערב', due: day, time: '18:00' });
  store.addTask({ title: 'תור', kind: 'appointment', area: baby.id, due: day, time: '11:30' });
  store.addTask({ title: 'באיחור', due: addDays(day, -1) });
  store.addTask({ title: 'מחר', due: addDays(day, 1) });
  store.addTask({ title: 'מתישהו' });
  assert.deepEqual(store.today().map((t) => t.title), ['באיחור', 'תור', 'ערב']);
});

test('removing a member cleans up after them', () => {
  const { store, baby } = setup();
  const dad = store.addMember({ type: 'adult', name: 'אבא' });
  store.logMoment(baby.id, 'diaper');
  store.addTask({ title: 'של הבית', assigneeId: dad.id });
  store.addTask({ title: 'של אבא', area: dad.id });
  store.removeMember(dad.id);
  assert.deepEqual(store.openTasks().map((t) => [t.title, t.assigneeId]), [['של הבית', null]]);
  store.removeMember(baby.id);
  assert.equal(Object.keys(store.state.events).length, 0);
});

test('data survives a reload and a backup', () => {
  const { store, storage, baby } = setup();
  assert.equal(new Store({ storage }).members()[0].name, 'נועם');
  const other = new Store();
  other.importJSON(store.exportJSON());
  assert.equal(other.members()[0].id, baby.id);
  assert.throws(() => other.importJSON('{}'));
});

test('addDays crosses months', () => assert.equal(addDays('2026-12-22', 14), '2027-01-05'));

test('medicines: two days of doses, and the last time of each', () => {
  const { store, baby, pass, now } = setup();
  store.logMoment(baby.id, 'medicine', { note: 'א' });
  pass(49 * 60);
  store.logMoment(baby.id, 'medicine', { note: 'א', amount: '1' });
  store.logMoment(baby.id, 'medicine', { note: 'ב' });
  pass(6 * 60);
  store.logMoment(baby.id, 'medicine', { note: 'א', amount: '2' });
  const { doses, last } = store.medicines(baby.id);
  assert.equal(doses.length, 3);
  assert.equal(last.find((e) => e.note === 'א').amount, '2');
  assert.throws(() => store.logMoment(baby.id, 'medicine', { note: 'א', at: now() + MIN }));
});

test('the bag is packed for the next daycare day, and never for Saturday', () => {
  assert.equal(bagDay(new Date(2026, 11, 22, 8, 0)), '2026-12-22');
  assert.equal(bagDay(new Date(2026, 11, 22, 20, 0)), '2026-12-23');
  assert.equal(bagDay(new Date(2026, 11, 25, 20, 0)), '2026-12-27'); // Friday evening
  assert.equal(bagDay(new Date(2026, 11, 26, 9, 0)), '2026-12-27'); // Saturday
});

test('packed in the evening stays packed in the morning, then fills up again', () => {
  const { store, baby, pass } = setup(); // Tuesday 09:00
  const daily = store.addItem({ area: baby.id, kind: 'bag', title: 'בגדים', daily: true });
  const once = store.addItem({ area: baby.id, kind: 'bag', title: 'חולצה לבנה' });
  store.addItem({ area: baby.id, kind: 'bag', title: 'עוגה', due: '2026-12-24' });
  assert.deepEqual(store.bag(baby.id).later.map((t) => t.title), ['עוגה']);
  pass(11 * 60); // 20:00
  store.togglePacked(daily.id);
  store.togglePacked(once.id);
  pass(11 * 60); // 07:00
  assert.deepEqual(store.bag(baby.id).now.map((t) => t.packed), [true, true]);
  pass(6 * 60); // 13:00, packing for Thursday
  assert.deepEqual(store.bag(baby.id).now.map((t) => [t.title, t.packed]), [['בגדים', false], ['עוגה', false]]);
});

test('things to buy are collected for the whole house and stay out of the tasks', () => {
  const { store, baby } = setup();
  store.addItem({ area: baby.id, kind: 'buy', title: 'טיטולים' });
  store.addItem({ area: 'home', kind: 'buy', title: 'נורות' });
  assert.equal(store.toBuy().length, 2);
  assert.deepEqual(store.toBuy(baby.id).map((t) => t.title), ['טיטולים']);
  assert.equal(store.openTasks().length, 0);
});

test('night is from 20:00 until 08:00', () => {
  const at = (h, m) => isNight(new Date(2026, 11, 22, h, m));
  assert.deepEqual([at(19, 59), at(20, 0), at(3, 0), at(7, 59), at(8, 0)], [false, true, true, true, false]);
});

test('the Sally link carries the items, one per line', () => {
  const url = new URL(sallyLink(['טיטולים', 'חלב & דבש']));
  assert.equal(url.searchParams.get('text'), 'טיטולים\nחלב & דבש');
});
