import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../js/store.js';
import { EXAMPLES, lengthText, runCommand, understand, understandAny } from '../js/voice.js';

const MIN = 60_000;
const short = (said) => {
  const c = understand(said);
  return [c.action, c.kind || c.about || c.why, c.side, c.ago || c.minutes].filter(Boolean).join(' ');
};

test('what is said → what is meant', () => {
  const cases = {
    'התחלתי להניק בימין': 'start feeding right',
    'התחלתי להניק מצד שמאל': 'start feeding left',
    'אני מניקה בצד ימין.': 'start feeding right',
    'הנקה שמאל': 'start feeding left',
    'הוא יונק מימין': 'start feeding right',
    ימין: 'start feeding right',
    'התחלתי להניק': 'start feeding',
    'התחלתי להניק בשמאל לפני 10 דקות': 'start feeding left 10',
    'התחלתי להניק בשמאל לפני עשר דקות': 'start feeding left 10',
    'התחלתי להניק מימין לפני רבע שעה': 'start feeding right 15',
    'עברתי לשמאל': 'switch left',
    'סיימתי ימין ועברתי לשמאל': 'switch left',
    'החלפתי צד': 'switch',
    'סיימתי להניק': 'stop feeding',
    'סיימתי': 'stop',
    'הוא סיים לאכול לפני 5 דקות': 'stop feeding 5',
    'הנקתי 10 דקות מימין': 'log feeding right 10',
    'היא ינקה חצי שעה משמאל': 'log feeding left 30',
    'הוא נרדם': 'start sleep',
    'נרדמה לפני חמש עשרה דקות': 'start sleep 15',
    'ישן שעה וחצי': 'log sleep 90',
    'התעוררה': 'stop sleep',
    'הוא התעורר לפני 5 דקות': 'stop sleep 5',
    'מתי הייתה ההנקה האחרונה?': 'ask last',
    'מתי הוא אכל': 'ask last',
    'מאיזה צד עכשיו': 'ask side',
  };
  for (const [said, meant] of Object.entries(cases)) assert.equal(short(said), meant, said);
});

test('when it is not clear, nothing is guessed', () => {
  for (const said of ['', 'מה שלומך', 'לא התחלתי להניק בימין', 'החלפתי חיתול', 'הנקתי מימין ומשמאל', 'צריך לקנות חלב', 'הוא ער או ישן מימין', 'תפנה ימינה ברמזור הבא בבקשה']) {
    assert.ok(['unknown', 'stop'].includes(understand(said).action), said);
    if (!said.includes('ער')) assert.equal(understand(said).action, 'unknown', said);
  }
  assert.equal(short('הנקתי מימין'), 'unknown minutes');
  assert.equal(short('התחלתי להניק מימין ב 3:10'), 'unknown clock');
  assert.equal(short('התחלתי להניק מימין לפני הצהריים'), 'unknown clock');
});

test('the examples on the screen all work', () => {
  for (const e of EXAMPLES) assert.notEqual(understand(e).action, 'unknown', e);
});

test('a wrong first guess of the recognizer is skipped', () => {
  assert.equal(understandAny(['התחלתי לנגן בינתיים', 'התחלתי להניק בימין']).side, 'right');
});

function setup() {
  let time = new Date(2026, 11, 22, 9).getTime();
  const store = new Store({ now: () => time });
  const say = (said) => runCommand(store, understandAny([said], store.members()));
  return { store, say, pass: (m) => { time += m * MIN; }, now: () => time };
}

test('a whole feeding by voice', () => {
  const { store, say, pass, now } = setup();
  assert.equal(say('התחלתי להניק בימין').ok, false); // no baby yet
  const baby = store.addMember({ type: 'baby', name: 'נועם' });
  assert.equal(say('התחלתי להניק').needSide, true);
  assert.equal(say('התחלתי להניק בימין לפני 5 דקות').memberId, baby.id);
  assert.equal(store.running(baby.id).start, now() - 5 * MIN);
  pass(5);
  say('החלפתי צד');
  assert.equal(store.running(baby.id).side, 'left');
  assert.match(say('התחלתי להניק בשמאל').text, /כבר נמדד/);
  assert.equal(store.events(baby.id).length, 2);
  pass(8);
  assert.equal(say('סיימתי להניק').text, 'נועם. ההנקה הסתיימה, 8 דקות.');
  assert.deepEqual(store.events(baby.id).map((e) => (e.end - e.start) / MIN), [8, 10]);
  assert.equal(say('סיימתי להניק').ok, false);
  assert.match(say('מתי הייתה ההנקה האחרונה').text, /לפני 8 דקות, צד שמאל/);
  assert.match(say('איזה צד').text, /ימין/);
});

test('undo puts everything back, including the timer that was ended', () => {
  const { store, say, pass } = setup();
  const baby = store.addMember({ type: 'baby', name: 'נועם' });
  say('נרדם');
  pass(30);
  const result = say('התחלתי להניק בימין');
  assert.equal(store.running(baby.id).kind, 'feeding');
  result.undo();
  assert.equal(store.running(baby.id).kind, 'sleep');
  assert.equal(store.events(baby.id).length, 1);
});

test('times that contradict what is recorded are refused', () => {
  const { store, say, pass } = setup();
  const baby = store.addMember({ type: 'baby', name: 'נועם' });
  say('נרדם');
  pass(3);
  assert.equal(say('התעורר לפני 10 דקות').ok, false);
  assert.equal(say('התחלתי להניק בימין לפני 10 דקות').ok, false);
  assert.equal(say('הנקתי 10 דקות מימין').ok, false);
  assert.equal(store.running(baby.id).kind, 'sleep');
});

test('lengths in words', () => {
  assert.deepEqual([1, 10, 60, 90, 121].map(lengthText), ['דקה', '10 דקות', 'שעה', 'שעה ו-30 דקות', 'שעתיים ו-דקה']);
});

test('names: the baby by name, others refused, two babies need one', () => {
  const { store, say, pass } = setup();
  const itai = store.addMember({ type: 'baby', name: 'איתי' });
  const maya = store.addMember({ type: 'toddler', name: 'מאיה' });
  assert.equal(say('איתי נרדם עכשיו').memberId, itai.id);
  pass(20);
  assert.equal(say('איתיי קם עכשיו').text, 'איתי. השינה הסתיימה, 20 דקות.');
  assert.equal(say('התחלתי להניק את איתי בימין').memberId, itai.id);
  assert.equal(say('סיימתי להניק').ok, true);
  assert.equal(say('מאיה נרדמה').ok, false);
  assert.equal(store.events(maya.id).length, 0);
  const noam = store.addMember({ type: 'baby', name: 'נועם' });
  assert.match(say('נרדם עכשיו').text, /את השם/);
  assert.equal(say('נועם נרדם').memberId, noam.id);
  assert.equal(store.running(itai.id), null);
});

test('a name that looks like a command word is not read as one', () => {
  const { store, say } = setup();
  const baby = store.addMember({ type: 'baby', name: 'ימין' });
  assert.equal(say('ימין נרדם').memberId, baby.id);
  assert.equal(store.running(baby.id).kind, 'sleep');
});
