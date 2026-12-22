import { ACTIONS, COLORS, HOME, MEMBER_TYPES, sallyLink } from './types.js';
import { Store, addDays, dayOf, isNight } from './store.js';
import { Cloud, firebaseAdapter, parseInvite } from './cloud.js';
import { EXAMPLES, answer, listen, runCommand } from './voice.js';

const store = new Store({ storage: window.localStorage });
const cloud = new Cloud(store, firebaseAdapter(), { storage: window.localStorage, onStatus: cloudChanged });
const view = document.getElementById('view');
const dialog = document.getElementById('dialog');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------- text ----------

const pad = (n) => String(n).padStart(2, '0');
const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const stopwatch = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${s >= 3600 ? Math.floor(s / 3600) + ':' : ''}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; };
const localInput = (t) => `${dayOf(t)}T${clock(t)}`;

function duration(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 60) return `${min} דק׳`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  const hours = h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
  return rest ? `${hours} ו-${rest} דק׳` : hours;
}

function dayText(day) {
  const today = dayOf(Date.now());
  if (day === today) return 'היום';
  if (day === addDays(today, 1)) return 'מחר';
  const [y, m, d] = day.split('-').map(Number);
  const text = new Date(y, m - 1, d).toLocaleDateString('he-IL', { day: 'numeric', month: 'long' });
  return day < today ? `באיחור, ${text}` : text;
}

function age(birthDate) {
  if (!birthDate) return '';
  const [y, m, d] = birthDate.split('-').map(Number);
  const now = new Date();
  const days = Math.floor((now - new Date(y, m - 1, d)) / 86400000);
  if (days < 0) return '';
  if (days < 14) return `גיל: ${days} ימים`;
  if (days < 84) return `גיל: ${Math.floor(days / 7)} שבועות`;
  const months = (now.getFullYear() - y) * 12 + now.getMonth() - (m - 1) - (now.getDate() < d ? 1 : 0);
  return months < 24 ? `גיל: ${months} חודשים` : `גיל: ${Math.floor(months / 12)}`;
}

const eventName = (e) => [ACTIONS[e.kind].label, e.side && ACTIONS[e.kind].sides[e.side], e.note, e.amount].filter(Boolean).join(', ');

const MIC = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

// ---------- pieces ----------

function areaChip(id) {
  if (id === HOME) return '<span class="chip" style="background:#A9DDBC">הבית</span>';
  const m = store.state.members[id];
  return m ? `<span class="chip" style="background:${esc(m.color)}">${esc(m.name)}</span>` : '';
}

function taskRow(t, chipFor) {
  const when = t.due ? [dayText(t.due), t.time].filter(Boolean).join(' ') : '';
  return `<div class="row">
    <input type="checkbox" data-act="done" data-id="${t.id}" aria-label="סימון ${esc(t.title)} כבוצע">
    <button class="row-main" data-act="edit-task" data-id="${t.id}"><span>${esc(t.title)}</span>${when ? `<small>${esc(when)}</small>` : ''}</button>
    ${areaChip(chipFor(t))}
  </div>`;
}

const taskCard = (title, tasks, chipFor) =>
  tasks.length ? `<section class="card"><h2>${title}</h2>${tasks.map((t) => taskRow(t, chipFor)).join('')}</section>` : '';

function listRow(t, { box, note = '', chip = '' }) {
  return `<div class="row">${box}<button class="row-main" data-act="edit-item" data-id="${t.id}"><span>${esc(t.title)}</span>${note ? `<small>${esc(note)}</small>` : ''}</button>${chip}</div>`;
}

const quickAdd = (kind, area) => `<form class="quick" data-kind="${kind}" data-area="${area}">
    <input name="title" data-keep="${kind}" aria-label="${ACTIONS[kind].placeholder}" placeholder="${ACTIONS[kind].placeholder}" maxlength="80" autocomplete="off" required>
    ${kind === 'bag' ? '<select name="daily" aria-label="כמה פעמים"><option value="1">כל יום</option><option value="">פעם אחת</option></select>' : ''}
    <button>הוספה</button></form>`;

function buyCard(area) {
  const list = store.toBuy(area === HOME ? undefined : area);
  return `<section class="card"><h2>לקנות</h2>${list.map((t) => listRow(t, {
    box: `<input type="checkbox" data-act="bought" data-id="${t.id}" aria-label="${esc(t.title)}, נקנה">`,
    note: t.sentAt ? 'הועבר לסאלי' : '',
    chip: `${area === HOME && t.area !== HOME ? areaChip(t.area) : ''}${t.sentAt ? '' : `<a class="sally" href="${esc(sallyLink([t.title]))}" target="_blank" rel="noopener" data-act="sally" data-id="${t.id}" aria-label="העברת ${esc(t.title)} לסאלי">לסאלי</a>`}`,
  })).join('')}${quickAdd('buy', area)}
    ${list.filter((t) => !t.sentAt).length > 1 ? `<button class="quiet" data-act="sally-many" data-area="${area}">העברת כמה פריטים לסאלי</button>` : ''}</section>`;
}

function bagCard(memberId) {
  const { day, now, later } = store.bag(memberId);
  const weekday = new Date(`${day}T12:00`).toLocaleDateString('he-IL', { weekday: 'long' });
  const left = now.filter((t) => !t.packed).length;
  return `<section class="card"><div class="line"><h2>לתיק ולגן, ${weekday}</h2><span class="muted">${!now.length ? '' : left ? `נשארו ${left}` : 'הכול מוכן'}</span></div>
    ${now.map((t) => listRow(t, { box: `<input type="checkbox" data-act="pack" data-id="${t.id}" aria-label="${esc(t.title)}, מוכן" ${t.packed ? 'checked' : ''}>`, note: t.daily ? '' : 'פעם אחת' })).join('')}
    ${later.map((t) => listRow(t, { box: '', note: dayText(t.due) })).join('')}
    ${quickAdd('bag', memberId)}</section>`;
}

function medicineCard(memberId) {
  const { doses, last } = store.medicines(memberId);
  if (!doses.length) return '';
  const today = dayOf(Date.now());
  return `<section class="card"><h2>תרופות שניתנו</h2>
    ${last.map((e) => `<div class="row"><span class="row-main">${esc(e.note)}<small>עבר מאז: ${live(e.start, 'since')}</small></span><button class="again" data-act="again" data-id="${e.id}">ניתן שוב</button></div>`).join('')}
    ${doses.map((e) => `<button class="log" data-act="edit-event" data-id="${e.id}"><b>${clock(e.start)}</b><span>${esc([e.note, e.amount].filter(Boolean).join(', '))}</span><span>${dayOf(e.start) === today ? 'היום' : dayOf(e.start) === addDays(today, -1) ? 'אתמול' : 'שלשום'}</span></button>`).join('')}</section>`;
}

const header = (color, title, side, status) => `<header class="hero" style="background:${esc(color)}">
  <a class="back" href="#/">היום</a>
  <div class="hero-line"><h1>${esc(title)}</h1><span>${side}</span></div><p>${status}</p></header>`;

/** Live text: refreshed every second without rebuilding the screen. */
const live = (start, kind = 'stopwatch') => `<span data-live="${kind}" data-start="${start}"></span>`;

// ---------- screens ----------

function homeScreen() {
  const members = store.members();
  const hour = new Date().getHours();
  const hello = hour < 5 ? 'לילה טוב' : hour < 12 ? 'בוקר טוב' : hour < 17 ? 'צהריים טובים' : hour < 21 ? 'ערב טוב' : 'לילה טוב';
  const running = members.map((m) => [m, store.running(m.id)]).filter(([, e]) => e);
  const today = store.today();
  const homeOpen = store.openTasks((t) => t.area === HOME).length;
  return `<div class="page">
    <div><h1>${hello}</h1><p class="muted">${new Date().toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })}</p></div>
    <nav class="people" aria-label="בני המשפחה">
      ${members.map((m) => `<a href="#/member/${m.id}"><b style="background:${esc(m.color)}">${esc([...m.name][0])}</b>${esc(m.name)}</a>`).join('')}
      <button data-act="add-member"><b class="add">+</b>הוספה</button>
    </nav>
    ${members.length ? '' : '<section class="card"><h2>מתחילים</h2><p>מוסיפים את בני המשפחה, וכל אחד מקבל דף משלו.</p></section>'}
    ${running.map(([m, e]) => `<section class="now" style="background:${esc(m.color)}"><div><span>${esc(m.name)}, ${esc(eventName(e))}</span><strong>${live(e.start)}</strong></div><button class="dark" data-act="stop" data-id="${m.id}">סיום</button></section>`).join('')}
    ${taskCard('מה יש היום', today, (t) => t.area)}
    ${members.length && !today.length ? '<section class="card"><h2>מה יש היום</h2><p>אין משימות או תורים להיום.</p></section>' : ''}
    <a class="house" href="#/home"><span><b>הבית</b>${homeOpen === 1 ? 'משימה פתוחה אחת' : `${homeOpen} משימות פתוחות`}</span></a>
    ${android ? `<button class="share" data-act="listening">${listeningText()}</button>` : ''}
    <button class="share" data-act="share">${shareText()}</button>
    <div class="tools"><button data-act="export">שמירת גיבוי</button><button data-act="import">טעינת גיבוי</button></div>
  </div>`;
}

function status(m) {
  if (m.type !== 'baby') {
    const n = store.today().filter((t) => t.area === m.id || t.assigneeId === m.id).length;
    return n === 0 ? 'אין דברים פתוחים להיום.' : n === 1 ? 'דבר אחד פתוח להיום.' : `${n} דברים פתוחים להיום.`;
  }
  const run = store.running(m.id);
  const parts = [];
  if (run) parts.push(`${ACTIONS[run.kind].label} עכשיו`);
  else {
    const slept = store.events(m.id, 'sleep')[0];
    if (slept) parts.push(`זמן ערות: ${live(slept.end, 'since')}`);
  }
  const fed = store.events(m.id, 'feeding').find((e) => e.end !== null);
  if (fed) parts.push(`מאז ההנקה האחרונה: ${live(fed.start, 'since')}`);
  return parts.join('. ') || 'עוד לא נרשם כלום.';
}

function actionButtons(m) {
  const run = store.running(m.id);
  const actions = MEMBER_TYPES[m.type].actions.map((id) => [id, ACTIONS[id]]);
  const sided = actions.filter(([, a]) => a.sides).map(([id, a]) => {
    const next = store.nextSide(m.id);
    const last = store.events(m.id, id).find((e) => e.end !== null);
    return `<div class="line"><h2>${a.label}</h2>${last ? `<span class="muted">בפעם הקודמת: ${a.sides[last.side]}, ${duration(last.end - last.start)}</span>` : ''}</div>
      <div class="grid">${Object.entries(a.sides).map(([side, label]) => {
        const on = run && run.kind === id && run.side === side;
        return `<button class="side ${on ? 'on' : side === next ? 'next' : ''}" data-act="timer" data-kind="${id}" data-side="${side}" aria-pressed="${!!on}"><b>${label}</b><span>${on ? `${live(run.start)}, לסיום` : side === next ? 'הצד הבא' : 'התחלה'}</span></button>`;
      }).join('')}</div>`;
  }).join('');
  const rest = actions.filter(([, a]) => !a.sides && a.mode !== 'list').map(([id, a]) => {
    const on = run && run.kind === id;
    let text = '';
    if (a.mode === 'timer') text = on ? `${live(run.start)}, לסיום` : a.startText;
    if (a.mode === 'moment') {
      const n = store.events(m.id, id).filter((e) => dayOf(e.start) === dayOf(Date.now())).length;
      text = n ? `${n} היום` : 'עוד לא היום';
    }
    if (a.mode === 'appointment') text = 'קביעת תור';
    return `<button class="action ${on ? 'on' : ''}" data-act="${a.mode}" data-kind="${id}"><b>${a.label}</b><span>${text}</span></button>`;
  }).join('');
  return `${sided}<div class="grid">${rest}</div>`;
}

function memberScreen(id) {
  const m = store.state.members[id];
  if (!m) return homeScreen();
  const has = (action) => MEMBER_TYPES[m.type].actions.includes(action);
  const log = store.events(id).filter((e) => e.kind !== 'medicine').filter((e) => e.end === null || dayOf(e.end) === dayOf(Date.now()));
  const open = store.openTasks((t) => t.area === id);
  const mine = store.openTasks((t) => t.area !== id && t.assigneeId === id);
  return `${header(m.color, m.name, age(m.birthDate), status(m))}<div class="page">
    ${MEMBER_TYPES[m.type].night ? `<a class="night-link" href="#/night/${id}">מעבר למצב לילה</a>` : ''}
    ${actionButtons(m)}
    ${has('medicine') ? medicineCard(id) : ''}
    ${taskCard('תורים קרובים', open.filter((t) => t.kind === 'appointment'), (t) => t.assigneeId)}
    ${has('bag') ? bagCard(id) : ''}
    ${has('buy') ? buyCard(id) : ''}
    ${taskCard('משימות', open.filter((t) => t.kind === 'task'), (t) => t.assigneeId)}
    ${taskCard('באחריותי', mine, (t) => t.area)}
    <button class="primary" data-act="add-task" data-area="${id}">משימה חדשה</button>
    ${log.length ? `<section class="card"><h2>נרשם היום</h2>${log.map((e) => `<button class="log" data-act="edit-event" data-id="${e.id}"><b>${clock(e.start)}</b><span>${esc(eventName(e))}</span><span>${e.end === null ? 'עכשיו' : e.end > e.start ? duration(e.end - e.start) : ''}</span></button>`).join('')}</section>` : ''}
    <button class="quiet" data-act="edit-member" data-id="${id}">עריכת הפרטים</button>
  </div>`;
}

/** One-handed, in the dark: only nursing and sleep. */
function nightScreen(id) {
  const m = store.state.members[id];
  if (!m) return homeScreen();
  const run = store.running(id);
  const fed = store.events(id, 'feeding').find((e) => e.end !== null);
  const next = store.nextSide(id);
  const sides = ACTIONS.feeding.sides;
  const on = (kind, side = null) => !!run && run.kind === kind && run.side === side;
  const [title, big, small] = run
    ? [`${eventName(run)}, עכשיו`, live(run.start), `התחיל ב-${clock(run.start)}`]
    : fed ? ['מאז תחילת ההנקה האחרונה', live(fed.start, 'hours'), `${sides[fed.side]}, ${duration(fed.end - fed.start)}`]
      : ['עוד לא נרשמה הנקה', '', ''];
  return `<div class="night"><div class="line"><span>${esc(m.name)}</span><button data-act="voice">${MIC}פקודה קולית</button><button data-act="leave-night" data-id="${id}">יציאה</button></div>
    <div class="night-now"><h1>${title}</h1><strong>${big}</strong><p>${small}</p></div>
    <div class="grid">${Object.entries(sides).map(([side, label]) => `<button class="${on('feeding', side) ? 'on' : side === next ? 'next' : ''}" data-act="timer" data-kind="feeding" data-side="${side}" aria-pressed="${on('feeding', side)}"><b>${label}</b><span>${on('feeding', side) ? 'לסיום' : side === next ? 'הצד הבא' : ''}</span></button>`).join('')}</div>
    <button class="night-sleep ${on('sleep') ? 'on' : ''}" data-act="timer" data-kind="sleep" aria-pressed="${on('sleep')}">${on('sleep') ? 'התעוררות' : 'שינה'}</button></div>`;
}

function houseScreen() {
  const today = dayOf(Date.now());
  const tasks = store.openTasks((t) => t.area === HOME);
  const group = (title, test) => taskCard(title, tasks.filter(test), (t) => t.assigneeId);
  const week = addDays(today, 7);
  return `${header('#A9DDBC', 'הבית', '', tasks.length === 0 ? 'אין משימות פתוחות.' : tasks.length === 1 ? 'משימה פתוחה אחת.' : `${tasks.length} משימות פתוחות.`)}<div class="page">
    ${group('היום', (t) => t.due && t.due <= today)}
    ${group('בשבוע הקרוב', (t) => t.due > today && t.due <= week)}
    ${group('בהמשך', (t) => t.due > week)}
    ${group('בלי תאריך', (t) => !t.due)}
    <button class="primary" data-act="add-task" data-area="${HOME}">משימה חדשה לבית</button>
    ${buyCard(HOME)}
  </div>`;
}

let stayInDay = false; // she left the night screen: don't push her back into it
let wasNight = isNight(Date.now());

function render() {
  sendTimers();
  wasNight = isNight(Date.now());
  if (!wasNight) stayInDay = false;
  const [, screen, id] = location.hash.split('/');
  const m = store.state.members[id];
  const auto = screen === 'member' && m && MEMBER_TYPES[m.type].night && wasNight && !stayInDay;
  const night = Boolean(m && (screen === 'night' || auto)); // classList.toggle flips when given undefined
  document.body.classList.toggle('night-hours', wasNight);
  document.body.classList.toggle('dark-mode', night);
  document.querySelector('meta[name=theme-color]').content = night || wasNight ? '#0C1311' : '#EDF3F1';
  // A half-typed list item survives the redraw.
  const typed = [...view.querySelectorAll('[data-keep]')].map((el) => [el.dataset.keep, el.value, el === document.activeElement]);
  view.innerHTML = night ? nightScreen(id) : screen === 'member' ? memberScreen(id) : screen === 'home' ? houseScreen() : homeScreen();
  for (const [name, value, focused] of typed) {
    const el = view.querySelector(`[data-keep="${name}"]`);
    if (!el) continue;
    el.value = value;
    if (focused) el.focus({ preventScroll: true });
  }
  tick();
}

function hours(ms) {
  const min = Math.max(0, Math.floor(ms / 60000));
  return `${Math.floor(min / 60)}:${pad(min % 60)}`;
}

function tick() {
  if (document.hidden) return; // drawn again when it is shown
  if (isNight(Date.now()) !== wasNight) { render(); return; } // 20:00 or 08:00 just passed
  for (const el of document.querySelectorAll('[data-live]')) {
    const ms = Date.now() - Number(el.dataset.start);
    el.textContent = el.dataset.live === 'since' ? duration(ms) : el.dataset.live === 'hours' ? hours(ms) : stopwatch(ms);
  }
}

// ---------- forms ----------

const field = (label, html) => `<label>${label}${html}</label>`;
const input = (name, type, value = '', extra = '') => `<input name="${name}" type="${type}" value="${esc(value)}" ${extra}>`;
const select = (name, options, value) => `<select name="${name}">${options.map(([v, l]) => `<option value="${esc(v)}" ${v === (value ?? '') ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;

/** Opens a form. `save` gets the values; an Error it throws is shown in the form. */
function openForm({ title, body, save, remove, removeText }) {
  dialog.innerHTML = `<form><h2>${esc(title)}</h2>${body}<p class="error" role="alert"></p>
    <button class="primary">שמירה</button><button type="button" class="quiet" data-close>ביטול</button>
    ${remove ? `<button type="button" class="danger" data-remove>${removeText || 'מחיקה'}</button>` : ''}</form>`;
  const form = dialog.querySelector('form');
  form.onsubmit = (ev) => {
    ev.preventDefault();
    try {
      save(Object.fromEntries(new FormData(form)));
      dialog.close();
    } catch (e) {
      form.querySelector('.error').textContent = e.message;
    }
  };
  form.querySelector('[data-close]').onclick = () => dialog.close();
  const del = form.querySelector('[data-remove]');
  if (del) del.onclick = () => {
    if (del.dataset.sure) { remove(); dialog.close(); } else { del.dataset.sure = '1'; del.textContent = 'למחוק? לחיצה נוספת לאישור'; }
  };
  dialog.showModal();
}

function memberForm(m) {
  const types = Object.entries(MEMBER_TYPES);
  openForm({
    title: m ? 'עריכת הפרטים' : 'את מי מוסיפים?',
    body: `<fieldset><legend class="sr">סוג</legend>${types.map(([id, t]) => `<label class="pick" style="background:${t.color}"><input type="radio" name="type" value="${id}" ${id === (m ? m.type : 'baby') ? 'checked' : ''}><span><b>${t.label}</b></span></label>`).join('')}</fieldset>
      ${field('שם', input('name', 'text', m?.name, 'required maxlength="30" autocomplete="off"'))}
      <div data-birth>${field('תאריך לידה', input('birthDate', 'date', m?.birthDate, `max="${dayOf(Date.now())}"`))}</div>
      <fieldset class="colors"><legend>צבע</legend>${COLORS.map((c, i) => `<label style="background:${c}"><input type="radio" name="color" value="${c}" aria-label="צבע ${i + 1}" ${c === (m ? m.color : MEMBER_TYPES.baby.color) ? 'checked' : ''}></label>`).join('')}</fieldset>`,
    save: (v) => {
      const data = { ...v, birthDate: MEMBER_TYPES[v.type].hasBirthDate ? v.birthDate || null : null };
      if (!m) location.hash = `#/member/${store.addMember(data).id}`;
      else if (!v.name.trim()) throw new Error('חסר שם');
      else store.updateMember(m.id, { ...data, name: v.name.trim() });
    },
    remove: m && (() => { store.removeMember(m.id); location.hash = '#/'; }),
    removeText: 'מחיקה עם כל הרישומים',
  });
  const form = dialog.querySelector('form');
  const sync = () => { form.querySelector('[data-birth]').hidden = !MEMBER_TYPES[form.elements.type.value].hasBirthDate; };
  for (const r of form.elements.type) r.onchange = () => { sync(); if (!m) form.elements.color.value = MEMBER_TYPES[r.value].color; };
  sync();
}

function taskForm(t) {
  const adults = store.members().filter((m) => m.type === 'adult').map((m) => [m.id, m.name]);
  const appointment = t.kind === 'appointment';
  openForm({
    title: t.id ? 'עריכה' : appointment ? 'תור חדש' : 'משימה חדשה',
    body: `${field(appointment ? 'איזה תור?' : 'מה צריך לעשות?', input('title', 'text', t.title, 'required maxlength="80" autocomplete="off"'))}
      <div class="grid">${field('תאריך', input('due', 'date', t.due, appointment ? 'required' : ''))}${field('שעה', input('time', 'time', t.time))}</div>
      ${field('באחריות', select('assigneeId', [['', 'עוד לא הוחלט'], ...adults], t.assigneeId))}
      ${appointment ? '' : field('חוזר', select('repeatDays', [['0', 'חד פעמי'], ['1', 'כל יום'], ['7', 'כל שבוע'], ['14', 'כל שבועיים'], ['30', 'כל 30 יום']], String(t.repeatDays || 0)))}`,
    save: (v) => {
      const data = { ...v, due: v.due || null, time: v.time || null, assigneeId: v.assigneeId || null, repeatDays: Number(v.repeatDays || 0) };
      if (!t.id) store.addTask({ ...data, area: t.area, kind: t.kind });
      else if (!v.title.trim()) throw new Error('חסר תיאור');
      else if (data.repeatDays && !data.due) throw new Error('למשימה חוזרת צריך תאריך');
      else store.updateTask(t.id, { ...data, title: v.title.trim() });
    },
    remove: t.id && (() => store.remove('tasks', t.id)),
  });
}

function eventForm(e) {
  const a = ACTIONS[e.kind];
  const timer = a.mode === 'timer';
  openForm({
    title: `תיקון: ${a.label}`,
    body: `${a.sides ? field('צד', select('side', Object.entries(a.sides), e.side)) : ''}
      ${field(timer ? 'התחלה' : 'מתי', input('start', 'datetime-local', localInput(e.start), 'required'))}
      ${timer ? field(e.end === null ? 'סיום (ריק: עדיין נמשך)' : 'סיום', input('end', 'datetime-local', e.end === null ? '' : localInput(e.end), e.end === null ? '' : 'required')) : ''}
      ${a.ask ? field(a.ask, input('note', 'text', e.note, 'required maxlength="60"')) : ''}
      ${a.askAmount ? field(a.askAmount, input('amount', 'text', e.amount, 'maxlength="40"')) : ''}`,
    save: (v) => {
      // Inputs hold whole minutes: keep the exact time when the field wasn't touched.
      const read = (text, old) => (!text ? null : old !== null && text === localInput(old) ? old : new Date(text).getTime());
      const start = read(v.start, e.start);
      store.editEvent(e.id, { start, end: timer ? read(v.end, e.end) : start, side: v.side ?? e.side, note: (v.note ?? e.note).trim(), amount: (v.amount ?? e.amount ?? '').trim() });
    },
    remove: () => store.remove('events', e.id),
  });
}

function itemForm(t) {
  const bag = t.kind === 'bag';
  openForm({
    title: ACTIONS[t.kind].label,
    body: `${field('מה?', input('title', 'text', t.title, 'required maxlength="80" autocomplete="off"'))}
      ${bag ? field('מתי', select('daily', [['1', 'כל יום'], ['', 'פעם אחת']], t.daily ? '1' : '')) + field('ליום מסוים (רק לפעם אחת)', input('due', 'date', t.due)) : ''}`,
    save: (v) => {
      if (!v.title.trim()) throw new Error('חסר תיאור');
      store.updateTask(t.id, { title: v.title.trim(), ...(bag || v.title.trim() === t.title ? {} : { sentAt: null }), ...(bag ? { daily: !!v.daily, due: v.daily ? null : v.due || null } : {}) });
    },
    remove: () => store.remove('tasks', t.id),
  });
}

/** WhatsApp doesn't report back, so this marks what was handed over, with an undo. */
function markSent(ids) {
  for (const id of ids) store.updateTask(id, { sentAt: Date.now() });
  toast('סומן כהועבר לסאלי', () => { for (const id of ids) store.updateTask(id, { sentAt: null }); });
}

function sallyForm(area) {
  const list = store.toBuy(area === HOME ? undefined : area).filter((t) => !t.sentAt);
  dialog.innerHTML = `<form><h2>מה להעביר לסאלי?</h2>
    <fieldset><legend class="sr">פריטים</legend>${list.map((t) => `<label class="check"><input type="checkbox" value="${t.id}">${esc(t.title)}</label>`).join('')}</fieldset>
    <p class="error" role="alert"></p>
    <button class="primary">פתיחת וואטסאפ</button><button type="button" class="quiet" data-close>ביטול</button></form>`;
  const form = dialog.querySelector('form');
  form.querySelector('[data-close]').onclick = () => dialog.close();
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const ids = [...form.querySelectorAll(':checked')].map((el) => el.value);
    if (!ids.length) { form.querySelector('.error').textContent = 'לא נבחרו פריטים'; return; }
    window.open(sallyLink(list.filter((t) => ids.includes(t.id)).map((t) => t.title)), '_blank', 'noopener');
    dialog.close();
    markSent(ids);
  };
  dialog.showModal();
}

function momentForm(memberId, kind, from = {}) {
  const a = ACTIONS[kind];
  const known = [...new Set(store.events(memberId, kind).map((e) => e.note))].slice(0, 20);
  openForm({
    title: a.label,
    body: field(a.ask, input('note', 'text', from.note, 'required maxlength="60" autocomplete="off" list="known"')) + `<datalist id="known">${known.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>`
      + (a.askAmount ? field(a.askAmount, input('amount', 'text', from.amount, 'maxlength="40" autocomplete="off"')) : '') + field('מתי', input('at', 'datetime-local', localInput(Date.now()), `required max="${localInput(Date.now())}"`)),
    save: (v) => store.logMoment(memberId, kind, { note: v.note.trim(), amount: (v.amount || '').trim(), at: new Date(v.at).getTime() }),
  });
}

// ---------- voice ----------

const VOICE_ERRORS = {
  'not-allowed': 'אין גישה למיקרופון. מאשרים בהגדרות האתר בכרום (הסמל ליד הכתובת) ומנסים שוב.',
  'no-speech': 'לא שמעתי כלום.',
  network: 'זיהוי הדיבור צריך אינטרנט.',
  language: 'זיהוי הדיבור בטלפון לא תומך בעברית.',
  unsupported: 'הדפדפן הזה לא תומך בזיהוי דיבור. בכרום זה עובד.',
};

let stopListening = () => {};

function voiceDialog() {
  dialog.innerHTML = `<form class="voice"><h2 data-title></h2><p data-heard aria-live="polite"></p>
    <div class="grid" data-sides hidden>${Object.entries(ACTIONS.feeding.sides).map(([side, label]) => `<button type="button" class="side" data-say="${side}"><b>${label}</b></button>`).join('')}</div>
    <button type="button" class="primary" data-again hidden>לנסות שוב</button>
    <p class="muted">אפשר לומר: ${EXAMPLES.map((e) => `"${e}"`).join(', ')}.</p>
    <button type="button" class="quiet" data-close>ביטול</button></form>`;
  const $ = (name) => dialog.querySelector(`[data-${name}]`);
  let waiting = null; // a nursing command that still needs a side

  const show = (title, heard, again) => {
    $('title').textContent = title;
    $('heard').textContent = heard;
    $('again').hidden = !again;
    $('sides').hidden = !waiting;
    dialog.querySelector('form').classList.toggle('listening', !again);
  };
  const act = (result, heard) => {
    if (result.needSide) {
      waiting = result.command;
      start('מאיזה צד?', heard);
      return;
    }
    if (!result.ok) { waiting = null; show(result.text, heard ? `שמעתי: "${heard}"` : '', true); return; }
    dialog.close();
    location.hash = `#/member/${result.memberId}`;
    render();
    setTimeout(() => toast(result.text, result.undo)); // after the page has changed, which hides messages
    speak(result.text);
  };
  const start = (title = 'אפשר לדבר', heard = '') => {
    stopListening();
    show(title, heard, false);
    stopListening = listen({
      onPartial: (text) => { $('heard').textContent = text; },
      onResult: (guesses) => act(answer(store, guesses, waiting), guesses[0]),
      onError: (code) => show(VOICE_ERRORS[code] || 'זיהוי הדיבור לא הצליח.', '', code !== 'unsupported'),
    });
  };

  dialog.querySelector('form').onsubmit = (ev) => ev.preventDefault();
  dialog.querySelector('form').onclick = (ev) => {
    const button = ev.target.closest('button');
    if (!button) return;
    if ('close' in button.dataset) dialog.close();
    if ('again' in button.dataset) { waiting = null; start(); }
    if (button.dataset.say) { stopListening(); act(runCommand(store, { ...waiting, side: button.dataset.say }), ''); }
  };
  dialog.addEventListener('close', () => stopListening(), { once: true });
  if (!dialog.open) dialog.showModal();
  start();
}

/** Says the result out loud, but not at night, when someone may be asleep. */
function speak(text) {
  if (isNight(Date.now()) || !window.speechSynthesis) return;
  const voice = speechSynthesis.getVoices().find((v) => /^(he|iw)/.test(v.lang));
  if (!voice) return;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  speechSynthesis.speak(u);
}

// ---------- the Android app ----------

const android = window.KoalasAndroid || null;
let pendingCommand = null; // { command, at }: waiting to hear a side
let lastUndo = null;

/** Called by the Android app, also with the screen off. Commands heard there run here. */
window.koalas = {
  command(guesses) {
    cloud.start();
    const waiting = pendingCommand && Date.now() - pendingCommand.at < 30000 ? pendingCommand.command : null;
    pendingCommand = null;
    const result = answer(store, guesses, waiting);
    if (result.needSide) {
      pendingCommand = { command: result.command, at: Date.now() };
      return { needSide: true, text: 'מאיזה צד?' };
    }
    if (result.ok) {
      lastUndo = result.undo || null;
      stayInDay = false;
      location.hash = `#/member/${result.memberId}`; // what will be on the screen when it is opened
    }
    return { ok: result.ok, text: result.text, canUndo: !!lastUndo, say: result.asked || !isNight(Date.now()) };
  },
  undo() {
    if (!lastUndo) return { text: 'אין מה לבטל' };
    lastUndo();
    lastUndo = null;
    return { text: 'הפקודה האחרונה בוטלה' };
  },
  /** The buttons on the lock screen's timer. */
  timer(what, memberId) {
    const run = store.running(memberId);
    if (run && what === 'stop') store.stopTimer(memberId);
    if (run && what === 'switch' && run.side) store.startTimer(memberId, run.kind, run.side === 'right' ? 'left' : 'right');
    cloud.start();
    return {};
  },
  androidChanged() {
    const button = document.querySelector('[data-act=listening]');
    if (button) button.textContent = listeningText();
    const now = dialog.open && dialog.querySelector('[data-listening-state]');
    if (now) now.textContent = JSON.parse(android.status()).state;
  },
};

let shownTimers = null;

/** Keeps the lock screen's timers the same as the running ones. */
function sendTimers() {
  if (!android || !android.timers) return; // an older version of the Android app
  const list = JSON.stringify(store.members().map((m) => [m, store.running(m.id)]).filter(([, e]) => e)
    .map(([m, e]) => ({ id: m.id, name: m.name, what: eventName(e), start: e.start, canSwitch: !!e.side })));
  if (list === shownTimers) return;
  shownTimers = list;
  android.timers(list);
}

const listeningText = () => (JSON.parse(android.status()).mode === 'off' ? 'הקשבה קולית: כבויה' : 'הקשבה קולית: פעילה');

function listeningDialog() {
  const s = JSON.parse(android.status());
  const modes = [['off', 'כבויה'], ['charging', 'רק כשהטלפון בטעינה'], ['always', 'תמיד']];
  const hours = s.battery.minutes / 60;
  dialog.innerHTML = `<form><h2>הקשבה קולית</h2>
    <p>אומרים "${esc(s.wake)}", מחכים לצפצוף, ואז את הפקודה. עובד גם כשהטלפון נעול.</p>
    <fieldset><legend class="sr">מתי להקשיב</legend>${modes.map(([id, label]) => `<label class="check"><input type="radio" name="mode" value="${id}" ${id === s.mode ? 'checked' : ''}><span>${label}</span></label>`).join('')}</fieldset>
    <p>מצב: <span data-listening-state>${esc(s.state)}</span></p>
    ${s.mode !== 'off' && s.battery.minutes >= 30 ? `<p>סוללה מאז השינוי האחרון: ${s.battery.percent}% ב-${hours.toFixed(1)} שעות.</p>` : ''}
    <details><summary>יומן, לבדיקת תקלות</summary><pre>${esc(s.diary)}</pre></details>
    <button type="button" class="primary" data-close>סיום</button></form>`;
  const form = dialog.querySelector('form');
  form.onsubmit = (ev) => ev.preventDefault();
  form.onchange = () => android.setMode(form.elements.mode.value);
  form.querySelector('[data-close]').onclick = () => { dialog.close(); render(); };
  if (!dialog.open) dialog.showModal();
}

/** The shortcut on the app's icon opens #/voice. */
function openVoice() {
  if (location.hash !== '#/voice') return;
  history.replaceState(null, '', '#/');
  voiceDialog();
}

// ---------- sharing ----------

function shareText() {
  if (cloud.status === 'off') return 'שיתוף עם עוד טלפון';
  if (cloud.status === 'error') return 'הסנכרון נעצר. לפרטים';
  if (Object.keys(cloud.pending).length && cloud.status !== 'connecting') return 'יש רישומים שמחכים לסנכרון';
  return { connecting: 'מתחבר לסנכרון', offline: 'אין חיבור. הרישום נשמר בטלפון', synced: 'מסונכרן' }[cloud.status];
}

function cloudChanged() {
  const button = document.querySelector('[data-act=share]');
  if (button) button.textContent = shareText();
  if (dialog.open && dialog.querySelector('[data-share-status]')) shareDialog();
}

const inviteLink = () => `${location.origin}${location.pathname}#/join/${cloud.hid}`;

function errorText(e) {
  if (e && e.code === 'permission-denied') return 'ל-Firebase אין הרשאות מתאימות. צריך לפרסם את firestore.rules.';
  if (e && /operation-not-allowed|admin-restricted/.test(e.code || '')) return 'צריך להפעיל כניסה אנונימית ב-Firebase: Authentication, Sign-in method, Anonymous.';
  return (e && e.message) || 'משהו השתבש';
}

function shareDialog() {
  const on = cloud.status !== 'off';
  dialog.innerHTML = `<form><h2>שיתוף עם עוד טלפון</h2>
    ${on ? `<p data-share-status>${shareText()}${cloud.phones ? `. טלפונים מחוברים: ${cloud.phones}` : ''}</p>
      <p>מי שמקבל את הקישור רואה ומשנה הכול, אז כדאי לשלוח אותו רק למשפחה.</p>
      <button type="button" class="primary" data-do="send">שליחת קישור הזמנה</button>
      <p>${backupText()}</p>
      <button type="button" class="quiet" data-do="backups">שחזור מגיבוי</button>`
    : `<p>כל מה שרשום כאן יעלה ל-Firebase שלך, וטלפון נוסף יוכל להצטרף עם קישור.</p>
      <button type="button" class="primary" data-do="create">התחלת שיתוף</button>
      <label>קיבלת קישור? אפשר להדביק אותו כאן<input name="invite" type="text" autocomplete="off" dir="ltr"></label>
      <button type="button" class="quiet" data-do="join">הצטרפות</button>`}
    <p class="error" role="alert">${cloud.status === 'error' ? esc(errorText(cloud.error)) : ''}</p>
    <button type="button" class="quiet" data-do="close">סגירה</button>
    ${on ? '<button type="button" class="danger" data-do="leave">הפסקת השיתוף בטלפון הזה</button>' : ''}</form>`;
  const form = dialog.querySelector('form');
  form.onsubmit = (ev) => ev.preventDefault();
  form.onclick = async (ev) => {
    const button = ev.target.closest('[data-do]');
    if (!button) return;
    const what = button.dataset.do;
    if (what === 'close') dialog.close();
    if (what === 'leave') {
      if (button.dataset.sure) { cloud.leave(); dialog.close(); render(); } else { button.dataset.sure = '1'; button.textContent = 'להפסיק? לחיצה נוספת לאישור'; }
    }
    if (what === 'send') {
      if (android) android.share(inviteLink());
      else if (navigator.share) navigator.share({ title: 'הקואלות', url: inviteLink() }).catch(() => {});
      else navigator.clipboard.writeText(inviteLink()).then(() => { button.textContent = 'הקישור הועתק'; });
    }
    if (what === 'join') {
      if (parseInvite(form.elements.invite.value)) joinDialog(form.elements.invite.value);
      else form.querySelector('.error').textContent = 'הקישור לא תקין';
    }
    if (what === 'backups') await busy(button, form, async () => restoreDialog(await cloud.listBackups()));
    if (what === 'create') await busy(button, form, () => cloud.create()) && shareDialog();
  };
  if (!dialog.open) dialog.showModal();
}

function backupText() {
  const { day, error } = cloud.backup;
  if (error) return `הגיבוי היומי לא נשמר. ${esc(errorText(error))}`;
  return day ? 'הגיבוי היומי של היום נשמר ב-Firebase.' : 'הגיבוי היומי יישמר כשהסנכרון יושלם.';
}

function restoreDialog(list) {
  const when = (b) => new Date(b.createdAt).toLocaleString('he-IL', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const what = ({ counts: c }) => `אנשים: ${c.members}, רישומים: ${c.events}, משימות וקניות: ${c.tasks}`;
  dialog.innerHTML = `<form><h2>שחזור מגיבוי</h2>
    ${list.length ? `<p>השחזור מחליף את הנתונים בכל המכשירים. לפני כן נשמר גיבוי של המצב הנוכחי, כך שאפשר לחזור גם אליו.</p>
    <fieldset><legend class="sr">גיבויים</legend>${list.map((b, i) => `<label class="check"><input type="radio" name="backup" value="${i}" ${i ? '' : 'checked'}><span>${esc(when(b))}<small>${b.key.includes('T') ? 'לפני שחזור. ' : ''}${what(b)}</small></span></label>`).join('')}</fieldset>` : '<p>עוד אין גיבויים.</p>'}
    <p class="error" role="alert"></p>
    ${list.length ? '<button type="button" class="primary" data-do="restore">שחזור</button>' : ''}
    <button type="button" class="quiet" data-do="close">ביטול</button></form>`;
  const form = dialog.querySelector('form');
  form.onsubmit = (ev) => ev.preventDefault();
  form.onchange = () => { const b = form.querySelector('[data-do=restore]'); delete b.dataset.sure; b.textContent = 'שחזור'; };
  form.onclick = async (ev) => {
    const button = ev.target.closest('[data-do]');
    if (!button) return;
    if (button.dataset.do === 'close') dialog.close();
    if (button.dataset.do !== 'restore') return;
    if (!button.dataset.sure) { button.dataset.sure = '1'; button.textContent = 'להחליף את הנתונים? לחיצה נוספת לאישור'; return; }
    if (await busy(button, form, () => cloud.restoreBackup(list[Number(form.elements.backup.value)]))) { dialog.close(); toast('הנתונים שוחזרו'); }
  };
}

/** Runs a slow action from a button. True if it worked; otherwise the form says why. */
async function busy(button, form, action) {
  const text = button.textContent;
  button.disabled = true;
  button.textContent = 'רגע';
  form.querySelector('.error').textContent = '';
  try {
    await action();
    return true;
  } catch (e) {
    console.warn(e);
    form.querySelector('.error').textContent = errorText(e);
    button.disabled = false;
    button.textContent = text;
    return false;
  }
}

function joinDialog(invite) {
  const hasData = store.members().length > 0;
  dialog.innerHTML = `<form><h2>הצטרפות למשפחה</h2>
    <p>${hasData ? 'מה ששמור בטלפון הזה יוחלף בנתונים המשותפים. אם צריך אותו, כדאי לשמור קודם גיבוי.' : 'הנתונים המשותפים יופיעו גם בטלפון הזה.'}</p>
    <p class="error" role="alert"></p>
    <button type="button" class="primary" data-do="join">הצטרפות</button>
    ${hasData ? '<button type="button" class="quiet" data-do="backup">שמירת גיבוי</button>' : ''}
    <button type="button" class="quiet" data-do="close">ביטול</button></form>`;
  const form = dialog.querySelector('form');
  form.onsubmit = (ev) => ev.preventDefault();
  form.onclick = async (ev) => {
    const button = ev.target.closest('[data-do]');
    if (!button) return;
    if (button.dataset.do === 'close') dialog.close();
    if (button.dataset.do === 'backup') exportBackup();
    if (button.dataset.do === 'join' && await busy(button, form, () => cloud.join(invite))) { dialog.close(); render(); }
  };
  if (!dialog.open) dialog.showModal();
}

/** An invite link was opened: #/join/CODE */
function openInvite() {
  if (!location.hash.startsWith('#/join/')) return;
  const code = parseInvite(location.href);
  history.replaceState(null, '', '#/');
  if (code && code !== cloud.hid) joinDialog(code);
}

// ---------- backup ----------

function exportBackup() {
  const name = `family-${dayOf(Date.now())}.json`;
  if (android) {
    toast(android.save(name, store.exportJSON()) ? 'הגיבוי נשמר בתיקיית ההורדות' : 'הגיבוי לא נשמר');
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([store.exportJSON()], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function importBackup() {
  openForm({
    title: 'טעינת גיבוי',
    body: `<p>הגיבוי יחליף את כל מה שיש עכשיו ${cloud.hid ? 'בכל הטלפונים המשותפים' : 'במכשיר הזה'}.</p>${field('קובץ', '<input name="file" type="file" accept="application/json" required>')}`,
    save: () => {
      dialog.querySelector('[name=file]').files[0].text().then((text) => store.importJSON(text)).catch(() => toast('לא הצלחתי לקרוא את הקובץ'));
    },
  });
}

let toastTimer;
function toast(text, undo) {
  const el = document.getElementById('toast');
  el.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>ביטול</button>' : ''}`;
  el.hidden = false;
  if (undo) el.querySelector('button').onclick = () => { undo(); el.hidden = true; };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

// ---------- events ----------

view.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const { act, id, kind, side, area } = el.dataset;
  const memberId = location.hash.split('/')[2];
  if (act === 'add-member') memberForm();
  if (act === 'edit-member') memberForm(store.state.members[id]);
  if (act === 'timer') store.toggleTimer(memberId, kind, side || null);
  if (act === 'stop') store.stopTimer(id);
  if (act === 'moment') {
    if (ACTIONS[kind].ask) momentForm(memberId, kind);
    else { const e = store.logMoment(memberId, kind); toast(`נרשם: ${ACTIONS[kind].label}`, () => store.remove('events', e.id)); }
  }
  if (act === 'appointment') taskForm({ area: memberId, kind: 'appointment', title: ACTIONS[kind].defaultTitle });
  if (act === 'add-task') taskForm({ area, kind: 'task' });
  if (act === 'edit-task') taskForm(store.state.tasks[id]);
  if (act === 'edit-event') eventForm(store.state.events[id]);
  if (act === 'leave-night') {
    stayInDay = true;
    if (location.hash === `#/member/${id}`) render();
    else location.hash = `#/member/${id}`;
  }
  if (act === 'edit-item') itemForm(store.state.tasks[id]);
  if (act === 'again') momentForm(memberId, 'medicine', store.state.events[id]);
  if (act === 'pack') store.togglePacked(id);
  if (act === 'sally') setTimeout(() => markSent([id])); // after the link has opened
  if (act === 'sally-many') sallyForm(area);
  if (act === 'bought') {
    store.updateTask(id, { doneAt: Date.now() });
    toast('סומן כנקנה', () => store.updateTask(id, { doneAt: null }));
  }
  if (act === 'done') {
    const next = store.completeTask(id);
    toast('סומן כבוצע', () => { if (next) store.remove('tasks', next.id); store.updateTask(id, { doneAt: null }); });
  }
  if (act === 'voice') voiceDialog();
  if (act === 'listening') listeningDialog();
  if (act === 'share') shareDialog();
  if (act === 'export') exportBackup();
  if (act === 'import') importBackup();
});

view.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const form = ev.target;
  const { kind, area } = form.dataset;
  const title = form.elements.title.value;
  if (!title.trim()) return;
  form.elements.title.value = '';
  form.elements.title.focus();
  store.addItem({ area, kind, title, daily: kind === 'bag' && !!form.elements.daily.value });
});

store.onChange = render;
window.addEventListener('hashchange', () => { openInvite(); openVoice(); document.getElementById('toast').hidden = true; render(); window.scrollTo(0, 0); });
// Another tab changed the data: load it so this one doesn't overwrite it.
window.addEventListener('storage', (e) => { if (e.key === 'family.household') location.reload(); else if (e.key === 'family.v1' && !cloud.hid) location.reload(); });
/** Opening the app at night goes straight to the baby (when there is only one). */
function openAtNight() {
  stayInDay = false;
  const babies = store.members().filter((m) => MEMBER_TYPES[m.type].night);
  const atHome = !location.hash || location.hash === '#/';
  if (isNight(Date.now()) && atHome && babies.length === 1 && !dialog.open) location.replace(`#/member/${babies[0].id}`);
}

let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  cloud.start(); // does nothing when already connected
  cloud.dailyBackup();
  if (Date.now() - hiddenAt > 5 * 60000) openAtNight(); // not after a quick look at another app
  render();
});
window.addEventListener('online', () => cloud.start());
document.getElementById('mic').innerHTML = MIC;
document.getElementById('mic').onclick = voiceDialog;
if (window.speechSynthesis) speechSynthesis.getVoices(); // starts loading them
setInterval(tick, 1000);
openInvite();
openVoice();
if (!dialog.open) openAtNight();
render();
cloud.start();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
if (navigator.storage?.persist) navigator.storage.persist();
