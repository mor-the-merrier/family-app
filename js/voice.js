/*
 * Voice commands: Hebrew text → a command → an action in the store.
 *
 * understand() only reads the text, and runCommand() only touches the store, so both are
 * tested without a microphone. To add commands, extend both and the examples below.
 * When a sentence isn't clear, nothing is recorded: a wrong record is worse than asking again.
 */
import { ACTIONS, MEMBER_TYPES } from './types.js';

export const EXAMPLES = ['התחלתי להניק בימין', 'עברתי לשמאל', 'סיימתי להניק', 'הנקתי 10 דקות משמאל', 'נרדם לפני 5 דקות', 'קם עכשיו', 'מתי הייתה ההנקה האחרונה'];

const NUMBERS = {
  דקה: 1, שתי: 2, שתיים: 2, שלוש: 3, ארבע: 4, חמש: 5, שש: 6, שבע: 7, שמונה: 8, תשע: 9, עשר: 10,
  'חמש עשרה': 15, עשרים: 20, 'עשרים וחמש': 25, שלושים: 30, ארבעים: 40, חמישים: 50,
};

/** Looks for a word that starts with one of these, with an optional prefix letter. */
const has = (text, stems) => new RegExp(` [ושהלבמ]?(?:${stems})`).test(text);
/** The same, for whole words only. */
const word = (text, words) => new RegExp(` [וש]?(?:${words}) `).test(text);

function minutesIn(text) {
  if (/רבע שעה/.test(text)) return 15;
  if (/חצי שעה/.test(text)) return 30;
  if (/שעה וחצי/.test(text)) return 90;
  if (/שעה ורבע/.test(text)) return 75;
  if (/שעתיים/.test(text)) return 120;
  let m = text.match(/ (\d{1,3}) (?:דקות|דקה|דק)/);
  if (m) return Number(m[1]);
  const names = Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join('|');
  m = text.match(new RegExp(` (${names}) דקות`));
  if (m) return NUMBERS[m[1]];
  if (/ דקה /.test(text)) return 1;
  return / שעה /.test(text) ? 60 : null;
}

/**
 * → { action: 'start', kind, side, ago } | { action: 'stop', kind, ago } | { action: 'switch', side, ago }
 *   | { action: 'log', kind, side, minutes } | { action: 'ask', about } | { action: 'unknown', why }
 * side is null when it wasn't said.
 */
export function understand(said) {
  const text = ` ${String(said || '').replace(/[\u0591-\u05C7]/g, '').replace(/[.,!?"׳״'\-־]/g, ' ').replace(/\s+/g, ' ').trim()} `;
  const unknown = (why = '') => ({ action: 'unknown', why });
  const sides = [...text.matchAll(/ (?:ו|ש)?[במלה]?(ימין|ימינה|ימני|ימנית|שמאל|שמאלה|שמאלי|שמאלית)(?= )/g)].map((m) => (m[1].startsWith('ימ') ? 'right' : 'left'));
  const nursing = has(text, 'הנק|הניק|להניק|מניק|תניק|ינק|יונק|ינוק|אוכל|אכול|אכל|אכלה');

  if (word(text, 'מתי') && nursing) return { action: 'ask', about: 'last' };
  if (/ [במ]?איזה צד /.test(text)) return { action: 'ask', about: 'side' };
  if (word(text, 'מתי|כמה|איזה|האם|למה') || word(text, 'לא')) return unknown();
  if (/ \d{1,2}:\d{2} | ב?שעה \d/.test(text)) return unknown('clock');

  let ago = 0;
  if (word(text, 'לפני')) {
    ago = minutesIn(text);
    if (ago === null) return unknown('clock');
  }
  const minutes = ago ? null : minutesIn(text);
  const stop = has(text, 'סיימ|סיים|סיום|גמר|נגמר|הפסק|הפסיק|תפסיק|עצור|עצר|תעצר');
  const sleeping = has(text, 'נרדמ|נרדם|ישן|ישנה|ישון|שינה');

  if (has(text, 'עבר|החלפ|החליף|מחליפ|תחליפ') && (sides.length || / צד /.test(text))) return { action: 'switch', side: sides.at(-1) || null, ago };
  if (new Set(sides).size > 1) return unknown();
  const side = sides[0] || null;

  if (word(text, 'התעורר|התעוררה|מתעורר|מתעוררת|קם|קמה|ער|ערה') || (stop && sleeping)) return { action: 'stop', kind: 'sleep', ago };
  if (stop) return { action: 'stop', kind: nursing || side ? 'feeding' : null, ago };
  if (sleeping && (nursing || side)) return unknown();
  if (sleeping) return minutes ? { action: 'log', kind: 'sleep', side: null, minutes } : { action: 'start', kind: 'sleep', side: null, ago };
  if (nursing && minutes) return { action: 'log', kind: 'feeding', side, minutes };
  if (word(text, 'הנקתי|ינק|ינקה|אכל|אכלה') && !ago) return unknown('minutes'); // finished, but for how long?
  if (nursing || (side && text.trim().split(' ').length <= 3)) return { action: 'start', kind: 'feeding', side, ago };
  return unknown();
}

/** Letters only, with doubled yod/vav as one: the recognizer may write איתי as איתיי. */
const plain = (s) => ` ${s.replace(/[.,!?"׳״'\-־]/g, ' ').replace(/יי/g, 'י').replace(/וו/g, 'ו').replace(/\s+/g, ' ').trim()} `;

/** Finds a family member's name in the sentence and takes it out, so it isn't read as part of the command. */
export function findName(said, members) {
  const byLength = [...members].sort((a, b) => b.name.length - a.name.length);
  for (const m of byLength) {
    const name = plain(m.name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const at = name && new RegExp(` [ושלה]?${name}(?= )`);
    if (at && at.test(plain(said))) return { memberId: m.id, rest: plain(said).replace(at, '').trim() };
  }
  return { memberId: null, rest: said };
}

/** The first of the recognizer's guesses that makes sense, with the member it named (or null). */
export function understandAny(guesses, members = []) {
  const read = (said) => {
    const { memberId, rest } = findName(said, members);
    return { ...understand(rest), memberId };
  };
  const all = guesses.map(read);
  return all.find((c) => c.action !== 'unknown') || all[0] || { action: 'unknown', why: '' };
}

const WHY = {
  clock: 'שעה מדויקת עוד לא נתמכת. אפשר לומר למשל "לפני 10 דקות".',
  minutes: 'כמה זמן? אפשר לומר למשל "הנקתי 10 דקות מימין".',
  '': 'לא הבנתי, אז לא רשמתי כלום.',
};

export function lengthText(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const minutesText = m === 1 ? 'דקה' : `${m} דקות`;
  if (!h) return minutesText;
  const hours = h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
  return m ? `${hours} ו-${minutesText}` : hours;
}

/**
 * Carries out a command for the baby that was named, or for the only one.
 * → { ok, text, memberId, undo } | { needSide: true, command }
 */
export function runCommand(store, command) {
  const fail = (text) => ({ ok: false, text });
  if (command.action === 'unknown') return fail(WHY[command.why]);
  const forBaby = (m) => MEMBER_TYPES[m.type].actions.includes('feeding');
  const named = command.memberId && store.state.members[command.memberId];
  if (named && !forBaby(named)) return fail(`הנקה ושינה נרשמות רק לתינוק, ו${named.name} לא מוגדר כתינוק. לא רשמתי כלום.`);
  const babies = named ? [named] : store.members().filter(forBaby);
  if (!babies.length) return fail('עוד לא הוספת תינוק. מוסיפים במסך "היום" ואז אפשר לדבר.');
  if (babies.length > 1) return fail('יש יותר מתינוק אחד. צריך לומר גם את השם.');
  const { id, name } = babies[0];
  const { sides } = ACTIONS.feeding;
  const now = store.now();
  const at = now - (command.ago || 0) * 60000;
  const agoText = command.ago ? `, לפני ${lengthText(command.ago)}` : '';
  const running = store.running(id);
  const done = (text, change) => ({ ok: true, text: `${name}. ${text}`, memberId: id, undo: store.withUndo(change) });

  if (command.action === 'ask') {
    const last = store.events(id, 'feeding').find((e) => e.end !== null);
    if (!last) return { ok: true, text: 'עוד לא נרשמה הנקה.', memberId: id };
    if (command.about === 'side') return { ok: true, text: `הצד הבא: ${sides[store.nextSide(id)]}.`, memberId: id };
    return { ok: true, text: `ההנקה האחרונה התחילה לפני ${lengthText(Math.round((now - last.start) / 60000))}, צד ${sides[last.side]}.`, memberId: id };
  }

  if (command.action === 'switch') {
    const side = command.side || (running && running.kind === 'feeding' ? (running.side === 'right' ? 'left' : 'right') : null);
    if (!side) return { needSide: true, command };
    return runCommand(store, { action: 'start', kind: 'feeding', side, ago: command.ago, memberId: id });
  }

  if (command.action === 'stop') {
    if (!running || (command.kind && running.kind !== command.kind)) {
      return fail(command.kind === 'sleep' ? 'אין שינה פעילה, אז לא רשמתי כלום.' : 'אין הנקה פעילה, אז לא רשמתי כלום.');
    }
    if (at < running.start) return fail('הסיום יוצא לפני ההתחלה, אז לא רשמתי כלום.');
    const minutes = Math.round((at - running.start) / 60000);
    return done(`${running.kind === 'sleep' ? 'השינה הסתיימה' : 'ההנקה הסתיימה'}, ${minutes ? lengthText(minutes) : 'פחות מדקה'}.`, () => store.stopTimer(id, at));
  }

  if (command.kind === 'feeding' && !command.side) return { needSide: true, command };
  const what = command.kind === 'sleep' ? 'שינה' : `הנקה, צד ${sides[command.side]}`;

  if (command.action === 'log') {
    if (running) return fail('יש מדידה פעילה. צריך לסיים אותה קודם.');
    return done(`נרשם: ${what}, ${lengthText(command.minutes)}.`, () => {
      store.startTimer(id, command.kind, command.side, now - command.minutes * 60000);
      store.stopTimer(id);
    });
  }

  if (running && running.kind === command.kind && running.side === command.side) return { ok: true, text: `${what}: כבר נמדד.`, memberId: id };
  if (running && running.start > at) return fail('יש מדידה שהתחילה אחרי השעה הזו, אז לא רשמתי כלום.');
  return done(`התחיל: ${what}${agoText}.`, () => store.startTimer(id, command.kind, command.side, at));
}

/**
 * From what was heard to a result. `waiting` is a nursing command that was still missing a side:
 * hearing only a side completes it.
 */
export function answer(store, guesses, waiting = null) {
  const command = understandAny(guesses, store.members());
  const full = waiting && command.action === 'start' && command.side ? { ...waiting, side: command.side } : command;
  // An answer to a question is worth saying out loud even at night: it was asked for.
  return { ...runCommand(store, full), asked: full.action === 'ask' };
}

/**
 * Listens to one sentence with the browser's recognizer (in Chrome, the audio goes to Google).
 * Returns a function that stops listening.
 */
export function listen({ onPartial, onResult, onError }) {
  if (window.KoalasAndroid) return listenOnAndroid({ onPartial, onResult, onError });
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) { onError('unsupported'); return () => {}; }
  const r = new Recognition();
  r.lang = 'he-IL';
  r.interimResults = true;
  r.maxAlternatives = 5;
  let finished = false;
  let guesses = null;
  const finish = (fn, value) => { if (!finished) { finished = true; fn(value); } };
  r.onresult = (ev) => {
    const result = ev.results[ev.results.length - 1];
    if (!result.isFinal) { onPartial(result[0].transcript); return; }
    // Wait for the recognizer to close, so a follow-up question can open it again.
    guesses = Array.from(result, (x) => x.transcript);
    setTimeout(() => finish(onResult, guesses), 1000);
  };
  r.onerror = (ev) => { if (!guesses) finish(onError, ev.error); };
  r.onend = () => (guesses ? finish(onResult, guesses) : finish(onError, 'no-speech'));
  try { r.start(); } catch (e) { finish(onError, 'failed'); }
  return () => { finished = true; r.abort(); };
}

/** Inside the Android app the phone's recognizer is used; it calls back through window.koalas. */
function listenOnAndroid({ onPartial, onResult, onError }) {
  let finished = false;
  window.koalas.partly = (text) => { if (!finished) onPartial(text); };
  window.koalas.heard = (guesses, error) => {
    if (finished) return;
    finished = true;
    if (error) onError(error);
    else onResult(guesses);
  };
  window.KoalasAndroid.listen();
  return () => {
    if (finished) return;
    finished = true;
    window.KoalasAndroid.stopListening();
  };
}
