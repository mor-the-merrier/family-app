/*
 * Data layer. No DOM here, so it can be tested with Node and later driven by voice:
 * "started nursing on the right" is just store.startTimer(babyId, 'feeding', 'right') (see voice.js).
 *
 * Every record is a separate object, and one Firestore document when sharing is on
 * (see cloud.js). Writes are reported through onWrite.
 *
 *   members: { id, type, name, birthDate, color, createdAt }
 *   events:  { id, memberId, kind, side, note, amount, start, end }   what happened (end = null: running)
 *   tasks:   { id, area, kind, title, due, time, assigneeId, repeatDays, doneAt }
 *            area = a member id or 'home'; kind = 'task' | 'appointment' | 'buy' | 'bag'
 *            bag items also have: daily, packedFor (the daycare day it was packed for)
 */
import { ACTIONS, HOME, MEMBER_TYPES } from './types.js';

const KEY = 'family.v1';
export const COLLECTIONS = ['members', 'events', 'tasks'];
const newId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad = (n) => String(n).padStart(2, '0');

/** Local calendar date as YYYY-MM-DD. */
export function dayOf(time) {
  const d = new Date(time);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return dayOf(new Date(y, m - 1, d + n));
}

/**
 * The daycare day the bag is being packed for: from noon on it's the next day,
 * so what was packed in the evening is still checked in the morning. Skips Saturday.
 */
export function bagDay(time) {
  const d = new Date(time);
  if (d.getHours() >= 12) d.setDate(d.getDate() + 1);
  if (d.getDay() === 6) d.setDate(d.getDate() + 1);
  return dayOf(d);
}

/** updatedAt changes with every write, so ids and times are enough to compare. */
function sameRecords(a, b) {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => b[id] && b[id].updatedAt === a[id].updatedAt);
}

export const NIGHT = { from: 20, to: 8 }; // hours

export function isNight(time) {
  const h = new Date(time).getHours();
  return h >= NIGHT.from || h < NIGHT.to;
}

export class Store {
  constructor({ storage = null, now = () => Date.now() } = {}) {
    this.storage = storage;
    this.now = now;
    this.onChange = () => {}; // redraw
    this.onWrite = () => {}; // changes made on this phone: [{ coll, id }]
    this.state = { members: {}, events: {}, tasks: {} };
    const raw = storage && storage.getItem(KEY);
    if (raw) this.state = { ...this.state, ...JSON.parse(raw) };
  }

  // ---------- records ----------

  put(coll, record) {
    this.state[coll][record.id] = { ...record, updatedAt: this.now() };
    this.save([{ coll, id: record.id }]);
    return this.state[coll][record.id];
  }

  /** Null when the record is gone, e.g. deleted on another phone. */
  update(coll, id, changes) {
    const record = this.state[coll][id];
    return record ? this.put(coll, { ...record, ...changes }) : null;
  }

  remove(coll, id) {
    delete this.state[coll][id];
    this.save([{ coll, id }]);
  }

  save(ops) {
    if (this.storage) this.storage.setItem(KEY, JSON.stringify(this.state));
    this.onWrite(ops);
    this.onChange();
  }

  /** Data that came from the other phones: saved here, not reported back. */
  replaceLocal(collections) {
    if (Object.keys(collections).every((c) => sameRecords(this.state[c], collections[c]))) return;
    Object.assign(this.state, collections);
    if (this.storage) this.storage.setItem(KEY, JSON.stringify(this.state));
    this.onChange();
  }

  exportJSON() {
    return JSON.stringify(this.state, null, 2);
  }

  importJSON(json) {
    const data = JSON.parse(json);
    if (!data || COLLECTIONS.some((c) => !data[c] || typeof data[c] !== 'object')) {
      throw new Error('הקובץ לא נראה כמו גיבוי של האפליקציה');
    }
    const ops = COLLECTIONS.flatMap((coll) => [...new Set([...Object.keys(this.state[coll]), ...Object.keys(data[coll])])].map((id) => ({ coll, id })))
      // Records that didn't change don't need to be sent again.
      .filter(({ coll, id }) => !this.state[coll][id] || !data[coll][id] || this.state[coll][id].updatedAt !== data[coll][id].updatedAt);
    this.state = Object.fromEntries(COLLECTIONS.map((c) => [c, data[c]]));
    this.save(ops);
  }

  /** Runs a change to the log and returns a function that takes it back. */
  withUndo(change) {
    const before = { ...this.state.events };
    change();
    const after = { ...this.state.events };
    return () => {
      for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (before[id] === after[id]) continue;
        if (before[id]) this.put('events', before[id]);
        else this.remove('events', id);
      }
    };
  }

  // ---------- members ----------

  members() {
    return Object.values(this.state.members).sort((a, b) => a.createdAt - b.createdAt);
  }

  addMember({ type, name, birthDate = null, color }) {
    if (!MEMBER_TYPES[type]) throw new Error('סוג לא מוכר');
    if (!name || !name.trim()) throw new Error('חסר שם');
    return this.put('members', {
      id: newId('m'), type, name: name.trim(), birthDate: birthDate || null,
      color: color || MEMBER_TYPES[type].color, createdAt: this.now(),
    });
  }

  /** Changing the type (baby → toddler) keeps all the history. */
  updateMember(id, changes) {
    return this.update('members', id, changes);
  }

  /** Removes the member with their log and tasks; tasks they were responsible for stay, unassigned. */
  removeMember(id) {
    const ops = [{ coll: 'members', id }];
    delete this.state.members[id];
    for (const e of Object.values(this.state.events)) {
      if (e.memberId !== id) continue;
      delete this.state.events[e.id];
      ops.push({ coll: 'events', id: e.id });
    }
    for (const t of Object.values(this.state.tasks)) {
      if (t.area === id) delete this.state.tasks[t.id];
      else if (t.assigneeId === id) this.state.tasks[t.id] = { ...t, assigneeId: null, updatedAt: this.now() };
      else continue;
      ops.push({ coll: 'tasks', id: t.id });
    }
    this.save(ops);
  }

  // ---------- log ----------

  /** Newest first. */
  events(memberId, kind) {
    return Object.values(this.state.events)
      .filter((e) => e.memberId === memberId && (!kind || e.kind === kind))
      .sort((a, b) => b.start - a.start);
  }

  allRunning(memberId) {
    return this.events(memberId).filter((e) => ACTIONS[e.kind].mode === 'timer' && e.end === null);
  }

  running(memberId) {
    return this.allRunning(memberId)[0] || null;
  }

  /** Only one timer runs per member: starting to nurse ends the sleep, and so on. */
  startTimer(memberId, kind, side = null, at = this.now()) {
    this.stopTimer(memberId, at);
    return this.put('events', { id: newId('e'), memberId, kind, side, note: '', start: at, end: null });
  }

  stopTimer(memberId, at = this.now()) {
    // Two phones without internet can each start one: the older ends where the newer began.
    const [e, ...older] = this.allRunning(memberId);
    if (!e) return null;
    let end = e.start;
    for (const o of older) { this.put('events', { ...o, end }); end = o.start; }
    return this.put('events', { ...e, end: Math.max(e.start, at) });
  }

  /** Same button starts and stops. */
  toggleTimer(memberId, kind, side = null) {
    const e = this.running(memberId);
    if (e && e.kind === kind && e.side === side) return this.stopTimer(memberId);
    return this.startTimer(memberId, kind, side);
  }

  logMoment(memberId, kind, { note = '', amount = '', at = this.now() } = {}) {
    if (at > this.now()) throw new Error('השעה עוד לא הגיעה');
    return this.put('events', { id: newId('e'), memberId, kind, side: null, note, amount, start: at, end: at });
  }

  /** Fix a record by hand, e.g. when the timer was forgotten. */
  editEvent(id, changes) {
    if (!this.state.events[id]) throw new Error('הרישום נמחק בטלפון אחר');
    const next = { ...this.state.events[id], ...changes };
    if (!Number.isFinite(next.start)) throw new Error('חסרה שעת התחלה');
    if (next.start > this.now() || (next.end !== null && next.end > this.now())) throw new Error('השעה עוד לא הגיעה');
    if (next.end !== null && next.end < next.start) throw new Error('הסיום לפני ההתחלה');
    if (next.end === null) {
      const other = this.running(next.memberId);
      if (other && other.id !== id) throw new Error('כבר יש מדידה פעילה');
    }
    return this.put('events', next);
  }

  /** Doses given in the last two days, newest first, and the last time of each medicine. */
  medicines(memberId) {
    const doses = this.events(memberId, 'medicine').filter((e) => e.start > this.now() - 48 * 3600000);
    const last = doses.filter((e, i) => doses.findIndex((x) => x.note === e.note) === i);
    return { doses, last };
  }

  /** The side to offer next: the opposite of the last one. */
  nextSide(memberId) {
    const last = this.events(memberId, 'feeding').find((e) => e.end !== null);
    if (!last) return null;
    return last.side === 'right' ? 'left' : 'right';
  }

  // ---------- tasks and appointments ----------

  addTask({ area = HOME, kind = 'task', title, due = null, time = null, assigneeId = null, repeatDays = 0 }, id = newId('t')) {
    if (!title || !title.trim()) throw new Error('חסר תיאור');
    if (kind === 'appointment' && !due) throw new Error('חסר תאריך');
    if (repeatDays && !due) throw new Error('למשימה חוזרת צריך תאריך');
    return this.put('tasks', {
      id, area, kind, title: title.trim(), due: due || null, time: time || null,
      assigneeId: assigneeId || null, repeatDays: Number(repeatDays) || 0, doneAt: null, createdAt: this.now(),
    });
  }

  updateTask(id, changes) {
    return this.update('tasks', id, changes);
  }

  /** A repeating task gets its next occurrence, counted from the day it was done (or was due, if done early). */
  completeTask(id) {
    const t = this.state.tasks[id];
    if (!t || t.doneAt) return null;
    this.put('tasks', { ...t, doneAt: this.now() });
    if (!t.repeatDays) return null;
    const today = dayOf(this.now());
    const due = addDays(t.due > today ? t.due : today, t.repeatDays);
    // The id is fixed by the date, so two phones marking it done create one task, not two.
    return this.addTask({ ...t, due }, `${t.id.split('_')[0]}_${due}`);
  }

  openTasks(filter = () => true) {
    const key = (t) => `${t.due || '9999'} ${t.time || '99'} ${t.createdAt}`;
    return Object.values(this.state.tasks)
      .filter((t) => !t.doneAt && (t.kind === 'task' || t.kind === 'appointment') && filter(t))
      .sort((a, b) => (key(a) < key(b) ? -1 : 1));
  }

  // ---------- checklists ----------

  addItem({ area, kind, title, daily = false, due = null }) {
    if (!title || !title.trim()) throw new Error('חסר תיאור');
    return this.put('tasks', {
      id: newId('t'), area, kind, title: title.trim(), due: due || null, assigneeId: null,
      daily: !!daily, packedFor: null, doneAt: null, createdAt: this.now(),
    });
  }

  items(kind) {
    return Object.values(this.state.tasks).filter((t) => t.kind === kind && !t.doneAt).sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Things to buy: for one member, or for everyone. */
  toBuy(area) {
    return this.items('buy').filter((t) => !area || t.area === area);
  }

  /** The bag for the coming daycare day. One-time items go away once that day has passed. */
  bag(memberId) {
    const day = bagDay(this.now());
    const all = this.items('bag').filter((t) => t.area === memberId && (t.daily || !t.packedFor || t.packedFor >= day));
    return {
      day,
      now: all.filter((t) => t.daily || !t.due || t.due <= day).map((t) => ({ ...t, packed: t.packedFor === day })),
      later: all.filter((t) => !t.daily && t.due > day).sort((a, b) => (a.due < b.due ? -1 : 1)),
    };
  }

  togglePacked(id) {
    const t = this.state.tasks[id];
    if (!t) return null;
    const day = bagDay(this.now());
    return this.updateTask(id, { packedFor: t.packedFor === day ? null : day });
  }

  /** Everything due today or overdue, for the whole family. */
  today() {
    const day = dayOf(this.now());
    return this.openTasks((t) => t.due && t.due <= day);
  }
}
