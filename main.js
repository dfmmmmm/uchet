// Mini App «Учёт репетитора» («учитель в центре»): экраны репетитора.
// Данные — только в CloudStorage Telegram этого репетитора (store.js); страница не делает запросов в сеть (К7, К15, К23).
// Родителю и ученику уходит только текст: «Поделиться» (ссылка t.me) или «Скопировать».
// Вне Telegram — только показ на выдуманных данных (demo.js), они хранятся в этом браузере.
import * as R from './rules.js';
import * as T from './texts.js';
import * as tg from './tg.js';
import { CloudAdapter, LIMITS, LocalAdapter, Saver, Store, exportBackup, normalize, parseBackup } from './store.js';
import { calUrl, eventText, lessonEvent, timesWord } from './cal.js';
import { demoState } from './demo.js';
import { action, cap, closeSheets, copyText, fill, h, sheet, toast } from './ui.js';
import { DAYS, MONTHS, MONTHS_FULL, addDays, dayLabel, deviceTz, hhmmOf, label, shortDay, toTs, validTz, weekLabel, ymOf, ymdOf } from './time.js';

const DAY = 86400;
const BACKUP_DAYS = 14;
const CACHE_KEY = 'm1_state';
const ROOTS = new Set(['/', '/students', '/month']);
const STATUS_WORD = { d: 'проведён', l: 'поздняя отмена', f: 'отменён', g: 'прощён' };
const CAL_BASE = new URL('cal.html', `${location.origin}${location.pathname}`).href;

const $root = document.getElementById('app');
const now = () => Math.floor(Date.now() / 1000);
// ro: 'loading' — показ из кэша, пока грузится облако; 'offline' — нет связи с Telegram; 'corrupt' — данные не читаются.
const app = { s: null, store: null, saver: null, demo: false, ro: null, conflict: false, status: 'saved', error: null, navs: 0 };

const tz = () => app.s.cfg.tz;
const today = () => ymdOf(now(), tz());
const dm = (ts) => {
  const ymd = ymdOf(ts, tz());
  return `${+ymd.slice(8)} ${MONTHS[+ymd.slice(5, 7) - 1]}`;
};
const byName = (a, b) => a.name.localeCompare(b.name, 'ru');
const calLink = (lid) => calUrl(CAL_BASE, lessonEvent(app.s, lid));
const plainBtn = (text, onclick, cls = 'light') => h('button', { class: `btn ${cls}`, type: 'button', onclick }, text);

// ── изменения и сохранение ───────────────────────────────────────────────────
/** Применить изменение к данным и поставить запись в очередь. Вернёт [удалось, результат]. */
function change(fn, redraw = true) {
  if (app.ro) {
    toast(app.ro === 'loading' ? 'Загружаю данные из Telegram — подождите секунду.' : 'Нет связи с Telegram — сейчас только просмотр.');
    return [false];
  }
  if (app.conflict) {
    toast('Сначала обновите данные: они изменились на другом устройстве.');
    return [false];
  }
  let out;
  try {
    out = fn(app.s);
  } catch (e) {
    if (e instanceof R.Refused) {
      toast(cap(e.message));
      return [false];
    }
    throw e;
  }
  app.saver.request(app.s);
  if (redraw) render();
  return [true, out];
}

function onStatus(status, err) {
  app.status = status;
  app.error = err || null;
  if (status === 'error' && err && err.code === 'conflict') app.conflict = true;
  if (status === 'saved') cacheSoon();
  drawBanners();
}

let cacheTimer = 0;
/** Кэш на телефоне (DeviceStorage): следующий запуск покажет данные сразу и без связи (К9, К10). */
function cacheSoon() {
  if (app.demo || !tg.device.ok()) return;
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => tg.device.set(CACHE_KEY, JSON.stringify(app.s)).catch(() => {}), 1000);
}

function saveErrorText(e) {
  if (e && e.code === 'full') return 'Место в хранилище Telegram закончилось. Сделайте копию и удалите учеников, которые больше не занимаются.';
  return 'Не сохранено: нет связи с Telegram. Введённое не потеряно — нажмите «Повторить».';
}

/** Перед уходом в чат Telegram — дописать сохранение (приложение может свернуться). */
async function share(text, contact) {
  if (app.saver) await app.saver.idle();
  tg.openTelegramLink(T.shareLink(text, contact));
}

async function copy(text, what = 'Текст скопирован.') {
  const ok = await copyText(text);
  toast(ok ? what : 'Не удалось скопировать — выделите текст и скопируйте вручную.');
  return ok;
}

// ── переходы ─────────────────────────────────────────────────────────────────
function route() {
  const raw = location.hash.slice(1) || '/';
  const [path, q] = raw.split('?');
  return { path: path || '/', q: new URLSearchParams(q || ''), parts: (path || '/').split('/').filter(Boolean) };
}
function go(path) {
  app.navs += 1;
  location.hash = path;
}
function replace(path) {
  history.replaceState(null, '', `#${path}`);
  render();
}
function parentOf(parts) {
  const [a, b] = parts;
  if (['send', 'report', 'consent'].includes(a) || (a === 'student' && parts[2])) return `/student/${b}`;
  if (a === 'student' || a === 'students') return '/students';
  if (a === 'backup' || a === 'settings') return '/month';
  return '/';
}
/** «Назад» (кнопка Telegram или ‹): закрыть окно снизу, иначе вернуться на прошлый экран. */
function back() {
  if (closeSheets()) return;
  const before = location.hash;
  if (app.navs > 0) {
    app.navs -= 1;
    history.back();
    setTimeout(() => location.hash === before && replace(parentOf(route().parts)), 400);
  } else replace(parentOf(route().parts));
}

// ── каркас экрана ────────────────────────────────────────────────────────────
function render() {
  if (!app.s) return;
  closeSheets();
  const r = route();
  const [a, b, c] = r.parts;
  const id = Number(b);
  let view;
  try {
    if (!a) view = weekScreen(r.q);
    else if (a === 'students' && b === 'new') view = studentForm(0);
    else if (a === 'students') view = studentsScreen();
    else if (a === 'student' && c === 'edit') view = studentForm(id);
    else if (a === 'student') view = cardScreen(id);
    else if (a === 'add') view = addLessonScreen(r.q);
    else if (a === 'send') view = sendScreen(id, r.q);
    else if (a === 'report') view = reportScreen(id, r.q);
    else if (a === 'consent') view = consentScreen(id);
    else if (a === 'cal') view = calScreen(id, r.q);
    else if (a === 'month') view = monthScreen(r.q);
    else if (a === 'backup') view = backupScreen();
    else if (a === 'settings') view = settingsScreen();
    else view = weekScreen(r.q);
  } catch (e) {
    if (!(e instanceof R.Refused)) throw e;
    view = { title: 'Не найдено', body: [h('p', { class: 'muted' }, cap(e.message)), plainBtn('На неделю', () => replace('/'), 'wide light')] };
  }
  fill($root, nav(view.title, r.path), h('div', { id: 'banners' }), view.body);
  drawBanners();
  tg.backButton(!ROOTS.has(r.path));
}

function nav(title, path) {
  const root = ROOTS.has(path);
  return h('div', { class: 'nav' },
    h('div', { class: 'top' },
      !root && !tg.inTelegram ? h('button', { class: 'icon', type: 'button', 'aria-label': 'Назад', onclick: back }, '‹') : null,
      h('h1', { class: 'grow' }, title),
      h('span', { id: 'status', class: 'who' }),
      root ? h('span', { class: 'who' }, app.s.cfg.name) : null,
      path === '/settings' ? null : h('button', { class: 'icon', type: 'button', 'aria-label': 'Настройки', onclick: () => go('/settings') }, '⚙')),
    root ? h('div', { class: 'tabs', role: 'tablist' }, [['/', 'Неделя'], ['/students', 'Ученики'], ['/month', 'Итог']].map(([p, t]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(p === path), onclick: () => p !== path && replace(p) }, t))) : null);
}

function banner(text, button, run, cls = '') {
  return h('div', { class: `banner ${cls}`, role: 'status' }, text, button ? action(button, 'light', run) : null);
}

function drawBanners() {
  const box = document.getElementById('banners');
  const status = document.getElementById('status');
  if (status) status.textContent = app.status === 'saving' ? 'сохраняю…' : app.status === 'error' ? 'не сохранено' : '';
  if (!box) return;
  const list = [];
  if (app.demo) list.push(banner('Показ на выдуманных данных: всё хранится только в этом браузере.', 'Сбросить показ', resetDemo));
  if (app.ro === 'loading') list.push(banner('Загружаю данные из Telegram…'));
  if (app.ro === 'offline') list.push(banner('Нет связи с Telegram — показаны данные, сохранённые на телефоне; менять нельзя.', 'Повторить', boot, 'bad'));
  if (app.ro === 'corrupt') list.push(banner('Данные в Telegram не читаются. Восстановите их из резервной копии.', 'Резервная копия', () => go('/backup'), 'bad'));
  if (app.conflict) list.push(banner('Данные изменились на другом устройстве. Обновите — последнее изменение здесь не сохранится.', 'Обновить', reloadCloud, 'bad'));
  else if (app.status === 'error') list.push(banner(saveErrorText(app.error), 'Повторить', () => app.saver.retry(), 'bad'));
  fill(box, list);
}

let uid = 0;
function field(text, input, hint) {
  uid += 1;
  input.id = `f${uid}`;
  return [h('label', { for: input.id }, text), input, hint ? h('p', { class: 'muted small' }, hint) : null];
}
function seg(options, value, onPick) {
  const box = h('div', { class: 'seg', role: 'group' });
  const draw = (v) => fill(box, options.map(([val, text]) => h('button', {
    type: 'button', 'aria-pressed': String(val === v), onclick: () => {
      draw(val);
      onPick(val);
    },
  }, text)));
  draw(value);
  return box;
}
/** Поле контакта: подсказка, как взять ник, и кнопка «Вставить из буфера» (только по тапу, только ник или t.me-ссылка). */
const PASTE_HOW = 'Откройте профиль человека в Telegram → скопируйте имя пользователя или ссылку → вернитесь и нажмите «Вставить из буфера».';
function contactField(text, input, hint, how = true) {
  const paste = action('Вставить из буфера', 'light paste', async () => {
    let raw;
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) throw new Error('нет буфера');
      raw = await navigator.clipboard.readText();
    } catch (e) {
      return toast('Нет доступа к буферу — вставьте вручную: долгое нажатие в поле → «Вставить».');
    }
    if (!String(raw || '').trim()) return toast('Буфер пуст. Скопируйте имя пользователя (@ник) в профиле Telegram.');
    const nick = T.nickFromPaste(raw);
    if (!nick) return toast('В буфере не ник Telegram. Нужно имя пользователя (@ник) или ссылка t.me/ник из профиля.');
    input.value = nick;
    return toast(`Вставлено: ${nick}`);
  });
  return [...field(text, input, null), paste, h('p', { class: 'muted small' }, [how ? PASTE_HOW : '', hint || ''].filter(Boolean).join(' '))];
}
function check(text, value, onChange) {
  const input = h('input', { type: 'checkbox', checked: value });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'check' }, input, h('span', {}, text));
}
const card = (...kids) => h('div', { class: 'card' }, ...kids);
const row = (k, v) => h('div', { class: 'item' }, h('span', { class: 'grow sub' }, k), h('span', {}, v));
const stat = (n, l, bad) => h('div', { class: `stat${bad ? ' bad' : ''}` }, h('div', { class: 'n' }, String(n)), h('div', { class: 'l' }, l));

function balanceBadge(b) {
  if (b.owed > 0) return h('span', { class: 'badge bad' }, `долг ${b.owed}`);
  if (!b.ever) return null;
  return h('span', { class: `badge${b.n <= 1 ? ' warn' : ''}` }, `остаток ${b.n}`);
}

function clashNote(clash) {
  const s = app.s;
  return h('div', { class: 'note bad' }, 'На это время уже есть урок: ',
    [...new Map(clash.map((l) => [l.id, l])).values()].slice(0, 5)
      .map((l) => `${R.student(s, l.sid).name}, ${label(l.start, tz())}`).join('; '), '.');
}

// ── 1. Неделя ────────────────────────────────────────────────────────────────
function weekScreen(q) {
  const s = app.s;
  const t = now();
  const td = today();
  const sel = /^\d{4}-\d{2}-\d{2}$/.test(q.get('d') || '') ? q.get('d') : td;
  const w = R.week(s, sel);
  const day = w.days.find((d) => d.ymd === sel);
  const strip = h('div', { class: 'days' },
    h('button', { class: 'day arrow', type: 'button', 'aria-label': 'Прошлая неделя', onclick: () => replace(`/?d=${addDays(sel, -7)}`) }, '‹'),
    w.days.map((d, i) => h('button', {
      class: `day${d.lessons.length ? ' dot' : ''}${d.ymd === td ? ' today' : ''}`, type: 'button',
      'aria-selected': String(d.ymd === sel), 'aria-label': dayLabel(d.ymd), onclick: () => replace(`/?d=${d.ymd}`),
    }, h('div', { class: 'dow' }, DAYS[i]), h('div', { class: 'd' }, String(+d.ymd.slice(8))))),
    h('button', { class: 'day arrow', type: 'button', 'aria-label': 'Следующая неделя', onclick: () => replace(`/?d=${addDays(sel, 7)}`) }, '›'));
  const active = day.lessons.filter((l) => l.st !== R.STATUS.free).length;
  const td2 = R.todo(s, t);
  const items = [
    ...td2.unmarked.map((l) => todoItem(`Не отмечен урок: ${R.student(s, l.sid).name} · ${shortDay(l.start, tz())}, ${hhmmOf(l.start, tz())}`, () => lessonSheet(l.id))),
    ...td2.low.filter(({ b }) => b.owed === 0).map(({ st, b }) => todoItem(`Пакет заканчивается: ${st.name} · остаток ${b.n}`, () => go(`/student/${st.id}`))),
    ...td2.noReport.map((l) => {
      const rep = s.reports.find((r) => r.lid === l.id);
      return todoItem(`Нет отчёта: ${R.student(s, l.sid).name} · урок ${dayLabel(ymdOf(l.start, tz()))}`,
        () => go(rep ? `/send/${l.sid}?to=parent&t=report&rid=${rep.id}` : `/report/${l.sid}?lid=${l.id}`));
    }),
    ...td2.low.filter(({ b }) => b.owed > 0).map(({ st, b }) => todoItem(`Долг в занятиях: ${st.name} · ${b.owed}`, () => go(`/student/${st.id}`))),
  ];
  const notes = [];
  if (!s.cfg.name || !s.cfg.address) notes.push(h('div', { class: 'note' }, 'Заполните своё имя и адрес — они нужны для согласия родителей. ', plainBtn('Настройки', () => go('/settings'))));
  if (s.students.length && t - s.cfg.backupAt > BACKUP_DAYS * DAY) {
    notes.push(h('div', { class: 'note' }, s.cfg.backupAt ? `Резервной копии не было ${Math.floor((t - s.cfg.backupAt) / DAY)} дн.` : 'Резервную копию ещё не делали.',
      ' Данные хранятся только у вас — сохраните копию. ', plainBtn('Сделать копию', () => go('/backup'))));
  }
  return {
    title: 'Неделя',
    body: [
      h('p', { class: 'muted small' }, weekLabel(w.mon)),
      strip,
      notes,
      h('h2', {}, `${sel === td ? 'Сегодня, ' : ''}${dayLabel(sel)} · ${R.lessonsWord(active)}`),
      card(day.lessons.length ? h('div', { class: 'list' }, day.lessons.map((l) => lessonItem(l))) : h('p', { class: 'muted' }, 'Уроков нет.')),
      plainBtn('Добавить урок', () => go(`/add?d=${sel < td ? td : sel}`), 'wide'),
      h('h2', {}, 'Нужно сделать'),
      card(items.length ? h('div', { class: 'list' }, items) : h('p', { class: 'muted' }, 'Всё сделано.')),
    ],
  };
}

function todoItem(text, onclick) {
  return h('button', { class: 'item', type: 'button', onclick }, h('span', { class: 'grow' }, text), h('span', { class: 'muted' }, '›'));
}

function lessonItem(l) {
  const s = app.s;
  const st = R.student(s, l.sid);
  let tag;
  if (l.st !== R.STATUS.booked) tag = h('span', { class: `badge${l.st === R.STATUS.done ? ' ok' : ''}` }, STATUS_WORD[l.st]);
  else if (l.start + l.min * 60 <= now()) tag = h('span', { class: 'badge warn' }, 'не отмечен');
  else tag = balanceBadge(R.balance(s, l.sid));
  return h('button', { class: 'item', type: 'button', onclick: () => lessonSheet(l.id) },
    h('span', { class: 'time' }, hhmmOf(l.start, tz())),
    h('span', { class: 'grow' }, h('div', { class: 'name' }, st.name), h('div', { class: 'sub' }, [`${l.min} мин`, st.link ? 'ссылка' : ''].filter(Boolean).join(' · '))),
    tag);
}

/** Окно урока: отметить, отменить, перенести, в календарь, отправить, удалить; у отмеченного — отчёт, простить, вернуть. */
function lessonSheet(lid) {
  const s = app.s;
  const l = R.lesson(s, lid);
  const st = R.student(s, l.sid);
  const t = now();
  const p = R.cancelPreview(s, lid, t);
  let line;
  if (l.st !== R.STATUS.booked) line = `${cap(STATUS_WORD[l.st])}${l.at ? ` · отмечено ${shortDay(l.at, tz())}` : ''}`;
  else if (l.start + l.min * 60 <= t) line = 'Урок прошёл, но не отмечен.';
  else if (!p.late) line = `Отмена без списания — до ${label(p.freeUntil, tz())}.`;
  else line = `До урока меньше ${p.hours} ч: если отменит ученик, урок засчитается.`;
  const btns = [];
  if (l.st === R.STATUS.booked) {
    if (l.start <= t + 3600) {
      btns.push(action('Урок проведён', '', () => {
        if (change((x) => R.markDone(x, lid, now()))[0]) afterDone(l.sid, lid);
      }));
    }
    btns.push(plainBtn('Отменить', () => cancelSheet(lid)));
    if (!p.late) btns.push(plainBtn('Перенести', () => moveSheet(lid)));
    if (l.start > t) btns.push(plainBtn('В календарь', () => go(`/cal/${lid}`)));
    btns.push(plainBtn('Отправить', () => go(`/send/${l.sid}?lid=${lid}`)));
  } else {
    if (l.st === R.STATUS.done) {
      const rep = s.reports.find((r) => r.lid === lid);
      btns.push(rep ? plainBtn('Отправить отчёт', () => go(`/send/${l.sid}?to=parent&t=report&rid=${rep.id}`), '')
        : plainBtn('Написать отчёт', () => go(`/report/${l.sid}?lid=${lid}`), ''));
    }
    if (l.st === R.STATUS.late) btns.push(action('Простить', 'light', () => change((x) => R.forgive(x, lid, now()))));
    btns.push(action('Вернуть (снять отметку)', 'light', () => change((x) => R.undo(x, lid, now()))));
  }
  btns.push(plainBtn('Карточка ученика', () => go(`/student/${l.sid}`)));
  if (l.st === R.STATUS.booked) btns.push(plainBtn('Удалить урок', () => deleteLessonSheet(lid), 'danger'));
  sheet(h('h1', {}, st.name), h('p', {}, `${cap(label(l.start, tz()))}–${hhmmOf(l.start + l.min * 60, tz())}`),
    h('p', { class: 'muted small' }, line), h('div', { class: 'btns' }, btns));
}

function afterDone(sid, lid) {
  const s = app.s;
  const b = R.balance(s, sid);
  sheet(h('h1', {}, 'Урок отмечен'),
    h('p', {}, b.owed > 0 ? `Сверх пакета: ${R.classesWord(b.owed)}.` : b.ever ? `Осталось в пакете: ${b.n}.` : 'Пакетов у ученика пока не было.'),
    h('div', { class: 'btns' }, plainBtn('Написать отчёт', () => go(`/report/${sid}?lid=${lid}`), ''), plainBtn('Позже', () => closeSheets())));
}

function cancelSheet(lid) {
  const p = R.cancelPreview(app.s, lid, now());
  const run = (by) => {
    const [ok, res] = change((x) => R.cancelLesson(x, lid, by, now()), false);
    if (!ok) return;
    render();
    toast(res === 'late' ? 'Отменено поздно: урок засчитан. «Простить» вернёт его.' : 'Урок отменён, не списан.');
    afterChangeSheet(lid, 'Урок отменён.');
  };
  sheet(h('h1', {}, 'Отменить урок'),
    h('div', { class: `note${p.late ? ' bad' : ' ok'}` }, p.late
      ? `До урока меньше ${p.hours} ч. Если отменил ученик — урок засчитается (спишется из пакета); «Простить» потом вернёт его.`
      : `Отмена вовремя (раньше чем за ${p.hours} ч) — урок не списывается.`),
    h('div', { class: 'btns' }, action('Отменил ученик', p.late ? 'danger' : '', () => run('student')), action('Отменил я', 'light', () => run('tutor'))));
}

function moveSheet(lid) {
  const l = R.lesson(app.s, lid);
  const d = h('input', { type: 'date', value: ymdOf(l.start, tz()) });
  const tm = h('input', { type: 'time', value: hhmmOf(l.start, tz()), step: 300 });
  const out = h('div');
  const run = (force) => {
    if (!d.value || !tm.value) return toast('Укажите дату и время.');
    let res;
    const [ok] = change((x) => {
      res = R.moveLesson(x, lid, { ymd: d.value, hhmm: tm.value, force }, now());
    }, false);
    if (!ok) return undefined;
    if (!res.moved) return fill(out, clashNote(res.clash), action('Всё равно перенести', '', () => run(true)));
    render();
    return afterChangeSheet(lid, `Урок перенесён на ${label(R.lesson(app.s, lid).start, tz())}.`);
  };
  sheet(h('h1', {}, 'Перенести урок'), field('Дата', d), field('Время', tm), out,
    h('div', { class: 'btns' }, action('Перенести', '', () => run(false))));
}

/** К21: события в чужих календарях сами не меняются — подсказать отправить заново и удалить старое. */
function afterChangeSheet(lid, what) {
  const l = app.s.lessons.find((x) => x.id === lid);
  const sid = l ? l.sid : 0;
  const alive = l && l.st === R.STATUS.booked && l.start > now();
  sheet(h('h1', {}, what),
    h('div', { class: 'note' }, alive ? 'Если урок есть в календаре родителя или ученика, отправьте новую ссылку «В календарь», а старое событие пусть удалят вручную.'
      : 'Если урок есть в календаре родителя или ученика, попросите удалить это событие вручную.'),
    h('div', { class: 'btns' },
      alive ? plainBtn('В календарь', () => go(`/cal/${lid}?moved=1`), '') : null,
      sid ? plainBtn('Написать родителю', () => go(`/send/${sid}?to=parent${alive ? `&t=remind&lid=${lid}` : '&t=week'}`)) : null,
      plainBtn('Готово', () => closeSheets())));
}

function deleteLessonSheet(lid) {
  const l = R.lesson(app.s, lid);
  const future = l.start > now();
  const sid = l.sid;
  sheet(h('h1', {}, 'Удалить урок?'), h('p', { class: 'muted' }, 'Для урока, добавленного по ошибке. Отменённый урок лучше «Отменить» — он останется в истории.'),
    h('div', { class: 'btns' }, action('Удалить', 'danger', () => {
      if (!change((x) => R.deleteLesson(x, lid), false)[0]) return;
      render();
      toast('Урок удалён.');
      if (future) {
        sheet(h('h1', {}, 'Урок удалён'), h('div', { class: 'note' }, 'Если урок есть в календаре родителя или ученика, попросите удалить это событие вручную.'),
          h('div', { class: 'btns' }, plainBtn('Написать родителю', () => go(`/send/${sid}?to=parent&t=week`)), plainBtn('Готово', () => closeSheets())));
      }
    }), plainBtn('Не удалять', () => closeSheets())));
}

// ── 2. Добавить урок ─────────────────────────────────────────────────────────
function addLessonScreen(q) {
  const s = app.s;
  if (!s.students.length) {
    return { title: 'Добавить урок', body: [h('p', { class: 'muted' }, 'Сначала добавьте ученика.'), plainBtn('Добавить ученика', () => go('/students/new'), 'wide')] };
  }
  const list = [...s.students].sort(byName);
  const want = Number(q.get('sid'));
  const sel = h('select', {}, list.map((x) => {
    const b = R.balance(s, x.id);
    const tail = b.owed > 0 ? ` · долг ${b.owed}` : b.ever ? ` · остаток ${b.n}` : '';
    return h('option', { value: x.id, selected: x.id === want }, `${x.name}${tail}`);
  }));
  const ymd = /^\d{4}-\d{2}-\d{2}$/.test(q.get('d') || '') ? q.get('d') : today();
  const d = h('input', { type: 'date', value: ymd });
  const tm = h('input', { type: 'time', step: 300, value: '' });
  let min = s.cfg.minutes;
  const mins = [...new Set([45, 60, 90, s.cfg.minutes])].sort((a, b) => a - b);
  let repeat = true;
  const weeks = h('input', { type: 'number', min: 2, max: 52, value: 8, inputmode: 'numeric' });
  const weeksBox = h('div', {}, field('Сколько недель', weeks));
  const out = h('div');
  const run = (force) => {
    if (!d.value || !tm.value) return toast('Укажите дату и время.');
    const n = repeat ? Number(weeks.value) : 1;
    let res;
    const [ok] = change((x) => {
      res = R.addLessons(x, { sid: Number(sel.value), ymd: d.value, hhmm: tm.value, min, weeks: n, force });
    }, false);
    if (!ok) return undefined;
    if (!res.ids.length) return fill(out, clashNote(res.clash), action('Всё равно добавить', '', () => run(true)));
    toast(res.ids.length > 1 ? `Добавлено: ${R.lessonsWord(res.ids.length)}.` : 'Урок добавлен.');
    return replace(`/?d=${d.value}`);
  };
  return {
    title: 'Добавить урок',
    body: [
      field('Ученик', sel),
      h('div', { class: 'grid2' }, h('div', {}, field('Дата', d)), h('div', {}, field('Время', tm))),
      h('label', {}, 'Длительность, мин'),
      seg(mins.map((m) => [m, String(m)]), min, (v) => (min = v)),
      check('Повторять каждую неделю', repeat, (v) => {
        repeat = v;
        weeksBox.hidden = !v;
      }),
      weeksBox,
      out,
      action('Добавить', 'wide', () => run(false)),
    ],
  };
}

// ── 3. Ученики ───────────────────────────────────────────────────────────────
function studentsScreen() {
  const s = app.s;
  const list = [...s.students].sort(byName);
  return {
    title: 'Ученики',
    body: [
      card(list.length ? h('div', { class: 'list' }, list.map((st) => {
        const b = R.balance(s, st.id);
        return h('button', { class: 'item', type: 'button', onclick: () => go(`/student/${st.id}`) },
          h('span', { class: 'grow' }, h('div', { class: 'name' }, st.name),
            st.consent ? h('div', { class: 'sub' }, `Согласие ${dm(st.consent.at)}`) : h('span', { class: 'badge bad' }, 'нет согласия')),
          b.owed > 0 ? h('span', { class: 'badge bad' }, `долг ${b.owed}`) : b.ever ? h('span', { class: `badge${b.n <= 1 ? ' warn' : ''}` }, `${b.n} из ${b.of}`) : null);
      })) : h('p', { class: 'muted' }, 'Учеников пока нет.')),
      plainBtn('Добавить ученика', () => go('/students/new'), 'wide'),
    ],
  };
}

function studentForm(id) {
  const s = app.s;
  const st = id ? R.student(s, id) : null;
  const name = h('input', { value: st ? st.name : '', maxlength: 60, autocomplete: 'off' });
  const parent = h('input', { value: st ? st.parent : '', maxlength: 100, placeholder: '@ник', autocomplete: 'off' });
  const child = h('input', { value: st ? st.child : '', maxlength: 100, placeholder: '@ник (если есть)', autocomplete: 'off' });
  const link = h('input', { value: st ? st.link : '', maxlength: 300, placeholder: 'https://…', inputmode: 'url', autocomplete: 'off' });
  let remind = st ? st.remind : 'parent';
  let gradeChild = st ? st.gradeChild : false;
  const save = () => {
    const f = { name: name.value, parent: parent.value, child: child.value, link: link.value.trim(), remind, gradeChild };
    if (id) {
      if (change((x) => R.updateStudent(x, id, f), false)[0]) replace(`/student/${id}`);
      return;
    }
    const [ok, newId] = change((x) => R.addStudent(x, f, now()), false);
    if (!ok) return;
    replace(`/student/${newId}`);
    sheet(h('h1', {}, 'Ученик добавлен'), h('p', {}, 'Отправьте родителю согласие: без него учёт вести нельзя. Когда придёт ответ «Согласен», поставьте отметку.'),
      h('div', { class: 'btns' }, plainBtn('Согласие', () => go(`/consent/${newId}`), ''), plainBtn('Позже', () => closeSheets())));
  };
  return {
    title: id ? 'Изменить ученика' : 'Новый ученик',
    body: [
      field('Имя ученика', name),
      contactField('Родитель — контакт в Telegram', parent, 'Ник вводится один раз: дальше «Поделиться» сразу откроет его чат. Без ника — каждый раз выбор чата.'),
      contactField('Ученик — контакт в Telegram (необязательно)', child, 'Ник — так же, как у родителя. Без контакта ученика кнопка «Отправить ученику» скрыта.', false),
      field('Ссылка на урок (Meet, Zoom…)', link),
      h('label', {}, 'Кому слать по умолчанию'),
      seg([['parent', 'родителю'], ['child', 'ученику'], ['both', 'обоим']], remind, (v) => (remind = v)),
      h('p', { class: 'muted small' }, 'Без контакта ученика — только родителю.'),
      check('Слать оценку и ученику (только в «Похвале»)', gradeChild, (v) => (gradeChild = v)),
      h('p', { class: 'muted small' }, 'Не вносите здоровье, диагнозы, поведение и другие особые данные.'),
      action('Сохранить', 'wide', save),
    ],
  };
}

// ── 4. Карточка ученика ──────────────────────────────────────────────────────
function cardScreen(id) {
  const s = app.s;
  const st = R.student(s, id);
  const b = R.balance(s, id);
  const next = R.nextLesson(s, id, now());
  const hist = R.history(s, id);
  const histBox = h('div', { class: 'list' });
  const drawHist = (all) => fill(histBox, (all ? hist : hist.slice(0, 8)).map((x) => h('div', { class: 'item' }, h('span', { class: 'sub' }, x.when), h('span', {}, x.what))),
    !all && hist.length > 8 ? h('button', { class: 'item', type: 'button', onclick: () => drawHist(true) }, h('span', { class: 'grow muted' }, `Показать всё (${hist.length})`)) : null);
  drawHist(false);
  const remindSeg = st.child
    ? seg([['parent', 'родителю'], ['child', 'ученику'], ['both', 'обоим']], st.remind, (v) => change((x) => R.updateStudent(x, id, { remind: v })))
    : h('p', {}, 'родителю', h('span', { class: 'muted small' }, ' (контакта ученика нет)'));
  return {
    title: st.name,
    body: [
      h('div', { class: 'stats' }, stat(b.of ? `${b.n} из ${b.of}` : b.n, 'остаток'), stat(b.owed, 'долг', b.owed > 0), stat(b.charged, 'проведено')),
      h('div', { class: 'btns' },
        action('Урок проведён', '', () => {
          const [ok, lid] = change((x) => R.doneNow(x, id, now()));
          if (ok) afterDone(id, lid);
        }),
        plainBtn('Выдать пакет', () => packageSheet(id)),
        plainBtn('Родителю', () => go(`/send/${id}?to=parent`)),
        st.child ? plainBtn('Ученику', () => go(`/send/${id}?to=child`)) : null),
      h('h2', {}, 'Уроки'),
      card(h('p', {}, next ? `Следующий: ${label(next.start, tz())}` : 'Впереди уроков нет.'),
        h('div', { class: 'btns' }, plainBtn('Добавить урок', () => go(`/add?sid=${id}`)), next ? plainBtn('В календарь', () => go(`/cal/${next.id}`)) : null,
          plainBtn('Отчёт', () => go(`/report/${id}`)))),
      h('h2', {}, 'Контакты'),
      card(h('div', { class: 'list' },
        row('Родитель', st.parent || 'не указан'),
        row('Ученик', st.child || 'нет'),
        row('Ссылка на урок', st.link ? h('span', { class: 'link-box' }, st.link) : 'не указана')),
      plainBtn('Изменить', () => go(`/student/${id}/edit`), 'light wide')),
      h('h2', {}, 'Кому слать по умолчанию'),
      remindSeg,
      st.child ? check('Слать оценку и ученику (только в «Похвале»)', st.gradeChild, (v) => change((x) => R.updateStudent(x, id, { gradeChild: v }))) : null,
      h('h2', {}, 'Согласие'),
      card(st.consent ? h('p', {}, `Получено ${dm(st.consent.at)} · дал ${st.consent.by === 'self' ? 'сам ученик' : 'родитель'}`,
        R.consentOutdated(st) ? h('span', { class: 'muted' }, ' · на прежний текст') : null)
        : h('p', {}, h('span', { class: 'badge bad' }, 'нет согласия')),
      plainBtn(st.consent ? 'Согласие' : 'Отправить согласие', () => go(`/consent/${id}`), 'light wide')),
      h('h2', {}, 'История'),
      card(hist.length ? histBox : h('p', { class: 'muted' }, 'Пока пусто.')),
      plainBtn('Удалить ученика', () => deleteStudentSheet(id), 'danger wide'),
    ],
  };
}

function packageSheet(sid) {
  const s = app.s;
  const last = s.packages.filter((p) => p.sid === sid).sort((a, b) => b.at - a.at || b.id - a.id)[0];
  const b = R.balance(s, sid);
  const num = h('input', { type: 'number', min: 1, max: 100, value: last ? last.size : 8, inputmode: 'numeric' });
  sheet(h('h1', {}, 'Выдать пакет'),
    seg([4, 8, 12, 16].map((n) => [n, String(n)]), last ? last.size : 8, (v) => (num.value = v)),
    field('Занятий в пакете', num),
    b.owed > 0 ? h('p', { class: 'muted small' }, `Сначала погасит долг: ${R.classesWord(b.owed)}.`) : null,
    h('div', { class: 'btns' }, action('Выдать', '', () => {
      if (change((x) => R.newPackage(x, sid, Number(num.value), now()))[0]) toast('Пакет выдан.');
    })));
}

function deleteStudentSheet(id) {
  const st = R.student(app.s, id);
  sheet(h('h1', {}, `Удалить: ${st.name}?`),
    h('p', {}, 'Сотрутся все уроки, пакеты, отчёты и отметка согласия этого ученика. Это не отменить.'),
    h('div', { class: 'note' }, 'В файлах резервных копий, которые вы сохраняли раньше, эти данные останутся — удалите старые файлы и сохраните новую копию.'),
    h('div', { class: 'btns' }, action('Удалить всё о нём', 'danger', () => {
      if (!change((x) => R.deleteStudent(x, id), false)[0]) return;
      replace('/students');
      toast('Ученик удалён.');
    }), plainBtn('Не удалять', () => closeSheets())));
}

// ── 5. Отправить родителю / ученику ──────────────────────────────────────────
function sendScreen(id, q) {
  const s = app.s;
  const st = R.student(s, id);
  const to = q.get('to') === 'child' && st.child ? 'child' : q.get('to') === 'parent' || !st.child ? 'parent' : st.remind === 'child' ? 'child' : 'parent';
  const lid = Number(q.get('lid')) || 0;
  const rid = Number(q.get('rid')) || 0;
  const les = lid ? R.lesson(s, lid) : R.nextLesson(s, id, now());
  let moveTo = 0;
  const opts = () => ({ lid: lid || undefined, rid: rid || undefined, moveTo, calUrl: calLink });
  const list = () => (to === 'child' ? T.childTexts(s, id, now(), opts()) : T.parentTexts(s, id, now(), opts()));
  const first = list();
  let tpl = (first.find((x) => x.id === q.get('t')) || first.find((x) => x.ok) || first[0]).id;
  const contact = to === 'child' ? st.child : st.parent;
  const nick = T.usernameOf(contact);
  const box = h('div');
  const preview = h('textarea', { class: 'preview', rows: 7 });
  const moveBox = h('div');
  const after = h('div');
  const repId = () => rid || (R.lastReport(s, id) || {}).id || 0;
  const sent = () => {
    if (!app.ro && !app.conflict && tpl === 'report' && to === 'parent' && repId()) change((x) => R.markSent(x, repId(), now()), false);
    if (tpl === 'remind' && to === 'parent' && st.remind === 'both' && st.child) {
      fill(after, h('div', { class: 'note' }, 'Напоминания этому ученику — обоим: отправьте и ученику. ',
        plainBtn('Ученику', () => replace(`/send/${id}?to=child&t=remind${lid ? `&lid=${lid}` : ''}`))));
    }
  };
  const draw = () => {
    const items = list();
    const cur = items.find((x) => x.id === tpl);
    fill(box, h('div', { class: 'list' }, items.map((x) => h('button', {
      class: 'item tpl', type: 'button', 'aria-selected': String(x.id === tpl), disabled: !x.ok,
      onclick: () => {
        tpl = x.id;
        draw();
      },
    }, h('span', { class: 'grow' }, h('div', {}, x.title), x.ok ? null : h('div', { class: 'sub' }, x.why))))));
    preview.value = cur.ok ? cur.text : '';
    preview.disabled = !cur.ok;
    fill(moveBox, tpl === 'move' && les ? moveInputs() : null);
    fill(after);
  };
  const moveInputs = () => {
    const d = h('input', { type: 'date', value: ymdOf(les.start, tz()) });
    const tm = h('input', { type: 'time', step: 300, value: hhmmOf(les.start, tz()) });
    const upd = () => {
      moveTo = d.value && tm.value ? toTs(d.value, tm.value, tz()) : 0;
      const cur = list().find((x) => x.id === 'move');
      preview.value = cur.ok ? cur.text : '';
    };
    d.addEventListener('change', upd);
    tm.addEventListener('change', upd);
    return [h('p', { class: 'muted small' }, 'На какое время предложить:'), h('div', { class: 'grid2' }, h('div', {}, field('Дата', d)), h('div', {}, field('Время', tm)))];
  };
  draw();
  return {
    title: to === 'child' ? 'Отправить ученику' : 'Отправить родителю',
    body: [
      h('p', { class: 'muted' }, st.name),
      st.child ? h('div', { class: 'tabs', role: 'tablist' }, [['parent', 'Родителю'], ['child', 'Ученику']].map(([k, t]) => h('button', {
        type: 'button', role: 'tab', 'aria-selected': String(k === to),
        onclick: () => k !== to && replace(`/send/${id}?to=${k}${lid ? `&lid=${lid}` : ''}${rid ? `&rid=${rid}` : ''}`),
      }, t))) : null,
      st.consent ? null : h('div', { class: 'note bad' }, 'Согласия нет. Сначала отправьте родителю согласие и дождитесь ответа «Согласен». ',
        plainBtn('Согласие', () => go(`/consent/${id}`))),
      card(box),
      moveBox,
      h('label', {}, 'Текст (можно поправить)'),
      preview,
      to === 'child' ? h('p', { class: 'muted small' }, st.gradeChild ? 'Ученику не отправляются остаток, долг и правило отмены; оценка — только в «Похвале».'
        : 'Ученику не отправляются остаток, долг, правило отмены и оценка.') : null,
      h('div', { class: 'btns' },
        action('Поделиться', '', async () => {
          if (!preview.value.trim()) return toast('Текста нет.');
          sent();
          return share(preview.value, contact);
        }),
        action('Скопировать', 'light', async () => {
          if (!preview.value.trim()) return toast('Текста нет.');
          if (await copy(preview.value)) sent();
          return undefined;
        })),
      h('p', { class: 'muted small' }, nick ? `«Поделиться» откроет чат @${nick} с готовым текстом.` : '«Поделиться» откроет выбор чата Telegram.'),
      after,
    ],
  };
}

// ── отчёт после урока ────────────────────────────────────────────────────────
function reportScreen(id, q) {
  const s = app.s;
  const st = R.student(s, id);
  const done = s.lessons.filter((l) => l.sid === id && l.st === R.STATUS.done).sort((a, b) => b.start - a.start).slice(0, 12);
  const reported = new Set(s.reports.map((r) => r.lid));
  const want = Number(q.get('lid')) || (done.find((l) => !reported.has(l.id)) || {}).id || 0;
  const les = h('select', {}, done.map((l) => h('option', { value: l.id, selected: l.id === want }, `${label(l.start, tz())}${reported.has(l.id) ? ' · отчёт есть' : ''}`)),
    h('option', { value: 0, selected: !want }, 'без урока'));
  const topic = h('input', { maxlength: 200 });
  const grade = h('input', { maxlength: 60, placeholder: 'например, 4 или «хорошо»' });
  const note = h('textarea', { maxlength: 1000 });
  const hw = h('textarea', { maxlength: 1000 });
  const due = h('input', { type: 'date' });
  const good = h('textarea', { maxlength: 1000 });
  const rep = h('textarea', { maxlength: 1000 });
  const save = () => {
    const f = {
      sid: id, lid: Number(les.value), topic: topic.value, grade: grade.value, note: note.value, hw: hw.value,
      due: due.value ? toTs(due.value, '12:00', tz()) : 0, good: good.value, repeat: rep.value,
    };
    const [ok, rid] = change((x) => R.addReport(x, f, now()), false);
    if (ok) replace(`/send/${id}?to=parent&t=report&rid=${rid}`);
  };
  return {
    title: 'Отчёт после урока',
    body: [
      h('p', { class: 'muted' }, st.name),
      field('Урок', les),
      field('Тема', topic),
      field('Оценка (родителю; ученику — только если включено)', grade),
      field('Комментарий', note, 'Не пишите о здоровье, диагнозах, поведении и других особых данных.'),
      field('Домашнее задание', hw),
      field('Срок домашки', due),
      field('Что получилось (для ученика)', good),
      field('Что повторить (для ученика)', rep),
      action('Сохранить и отправить', 'wide', save),
    ],
  };
}

// ── 8. Согласие родителя ─────────────────────────────────────────────────────
function consentScreen(id) {
  const s = app.s;
  const st = R.student(s, id);
  let text = '';
  let err = '';
  try {
    text = T.consentText(s, id);
  } catch (e) {
    if (!(e instanceof R.Refused)) throw e;
    err = e.message;
  }
  const date = h('input', { type: 'date', value: today() });
  let by = st.consent ? st.consent.by : 'parent';
  const outdated = R.consentOutdated(st);
  const form = (label) => [field('Дата ответа «Согласен»', date), h('label', {}, 'Согласие дал'),
    seg([['parent', 'родитель'], ['self', 'сам ученик (16+)']], by, (v) => (by = v)),
    action(label, 'wide', () => {
      if (!date.value) return toast('Укажите дату.');
      if (change((x) => R.setConsent(x, id, { at: toTs(date.value, '12:00', tz()), by }))[0]) toast('Отметка поставлена.');
      return undefined;
    })];
  const mark = st.consent
    ? [h('p', {}, `Согласие получено ${dm(st.consent.at)} · дал ${st.consent.by === 'self' ? 'сам ученик' : 'родитель'} · редакция текста ${st.consent.v}.`),
      outdated ? h('div', { class: 'note' }, 'Согласие получено на прежний текст. Отправьте новый текст и, когда придёт ответ «Согласен», обновите отметку.') : null,
      ...(outdated ? form('Обновить отметку') : []),
      action('Снять отметку (согласие отозвано)', 'light wide', () => {
        if (!change((x) => R.setConsent(x, id, null))[0]) return;
        sheet(h('h1', {}, 'Отметка снята'), h('p', {}, 'Если согласие отозвано, данные ученика нужно удалить (в течение 15 дней). Удалить ученика сейчас?'),
          h('div', { class: 'btns' }, plainBtn('Удалить ученика', () => deleteStudentSheet(id), 'danger'), plainBtn('Не сейчас', () => closeSheets())));
      })]
    : form('Согласие получено');
  return {
    title: 'Согласие родителя',
    body: [
      h('p', { class: 'muted' }, st.name),
      err ? h('div', { class: 'note bad' }, err, ' ', plainBtn('Настройки', () => go('/settings'))) : card(h('div', { class: 'preview' }, text)),
      text ? h('div', { class: 'btns' }, action('Отправить родителю', '', () => share(text, st.parent)), action('Скопировать', 'light', () => copy(text))) : null,
      h('p', { class: 'muted small' }, 'Дождитесь ответа «Согласен» и поставьте отметку ниже.'),
      h('h2', {}, 'Отметка в карточке'),
      card(mark),
      h('h2', {}, 'Правила'),
      card(h('ul', { class: 'small' },
        h('li', {}, 'Адрес обязателен: контакт его не заменяет. Без адреса согласие не отправляется.'),
        h('li', {}, 'Ответ «Согласен» остаётся в вашем чате — не удаляйте его. Родитель может удалить его у себя — сделайте скриншот; отметка с датой и редакцией текста хранится в карточке.'),
        h('li', {}, 'Ученику 16 лет и старше согласие даёт он сам: «Согласие дал — сам ученик».'),
        h('li', {}, 'Не вносите здоровье, диагнозы, поведение, религию и другие особые данные.'),
        h('li', {}, `Срок хранения после занятий — ${s.cfg.keepMonths} мес.; меняется в настройках.`))),
    ],
  };
}

// ── 9. В календарь ───────────────────────────────────────────────────────────
function calScreen(lid, q) {
  const s = app.s;
  const l = R.lesson(s, lid);
  const st = R.student(s, l.sid);
  const ev = lessonEvent(s, lid);
  const url = calUrl(CAL_BASE, ev);
  const text = `${eventText(ev)}\nДобавить в календарь: ${url}`;
  const mainFor = (who) => (st.remind === who || st.remind === 'both' ? '' : 'light');
  return {
    title: 'В календарь',
    body: [
      h('p', { class: 'muted' }, st.name),
      q.get('moved') ? h('div', { class: 'note' }, 'Урок изменился: отправьте ссылку заново, а старое событие пусть удалят вручную.') : null,
      card(h('div', { class: 'list' },
        row('Событие', ev.t),
        row('Когда', `${label(ev.s, ev.z)}–${hhmmOf(ev.s + ev.m * 60, ev.z)}`),
        row('Повтор', ev.w > 1 ? `каждую неделю, ${timesWord(ev.w)}` : 'без повтора'),
        row('Часовой пояс', ev.z),
        row('Ссылка', ev.l ? h('span', { class: 'link-box' }, ev.l) : 'не указана'),
        row('Будильник', 'за сутки · за 2 часа'))),
      h('p', { class: 'muted small' }, 'В событии нет имени ребёнка, оценок и остатка.'),
      h('p', { class: 'muted small' }, 'После переноса или отмены урока отправьте ссылку заново и попросите удалить старое событие.'),
      h('div', { class: 'btns' },
        action('Мне в календарь', 'light', () => tg.openLink(url)),
        action('Родителю', mainFor('parent'), () => share(text, st.parent)),
        st.child ? action('Ученику', mainFor('child'), () => share(text, st.child)) : null),
      action('Скопировать текст события', 'light wide', () => copy(text)),
    ],
  };
}

// ── 6. Итог месяца ───────────────────────────────────────────────────────────
function monthScreen(q) {
  const cur = ymOf(now(), tz());
  const ym = /^\d{4}-\d{2}$/.test(q.get('m') || '') ? q.get('m') : cur;
  const [y, mo] = ym.split('-').map(Number);
  const shift = (n) => {
    const k = y * 12 + (mo - 1) + n;
    return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
  };
  const m = R.month(app.s, ym);
  return {
    title: 'Итог',
    body: [
      h('div', { class: 'row' },
        plainBtn('‹ раньше', () => replace(`/month?m=${shift(-1)}`)),
        h('div', { class: 'grow center' }, h('div', { class: 'name' }, `${cap(MONTHS_FULL[mo - 1])} ${y}`), ym === cur ? h('div', { class: 'muted small' }, 'месяц идёт') : null),
        ym < cur ? plainBtn('позже ›', () => replace(`/month?m=${shift(1)}`)) : h('span', { class: 'btn light ghost', 'aria-hidden': 'true' }, 'позже ›')),
      h('div', { class: 'stats two' },
        stat(m.lessons, 'уроков проведено'), stat(m.added, 'занятий в пакетах'),
        stat(m.totalDebt, 'должны занятий (сейчас)', m.totalDebt > 0), stat(m.late, 'поздние отмены')),
      m.debts.length ? [h('h2', {}, 'Долги сейчас'), card(h('div', { class: 'list' }, m.debts.map((d) => h('button', { class: 'item', type: 'button', onclick: () => go(`/student/${d.sid}`) },
        h('span', { class: 'grow name' }, d.name), h('span', {}, `должен ${R.classesWord(d.owed)}`)))))] : null,
      h('h2', {}, 'Ещё'),
      h('div', { class: 'btns' }, plainBtn('Резервная копия', () => go('/backup')), plainBtn('Настройки', () => go('/settings'))),
    ],
  };
}

// ── 7. Резервная копия ───────────────────────────────────────────────────────
const backupText = () => exportBackup(app.s, now());
const backupName = () => `uchet-${today()}.json`;
function markBackup() {
  if (change((x) => {
    x.cfg.backupAt = now();
  })[0]) toast('Отмечено: копия сделана.');
}

function saveFile() {
  const url = URL.createObjectURL(new Blob([backupText()], { type: 'application/json' }));
  const a = h('a', { href: url, download: backupName() });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  sheet(h('h1', {}, 'Файл сохранился?'),
    h('p', { class: 'muted' }, 'В Telegram на телефоне файл иногда не сохраняется. Тогда — «Поделиться файлом» или «Скопировать текст копии».'),
    h('div', { class: 'btns' }, action('Да, сохранён', '', () => markBackup()), plainBtn('Нет', () => closeSheets())));
}

async function shareFile() {
  const file = new File([backupText()], backupName(), { type: 'application/json' });
  try {
    await navigator.share({ files: [file], title: 'Копия учёта' });
    markBackup();
  } catch (e) {
    if (e && e.name !== 'AbortError') toast('Не получилось поделиться файлом — скопируйте текст копии.');
  }
}

function restoreFrom(text) {
  let doc;
  try {
    doc = parseBackup(text);
  } catch (e) {
    toast(e.message); // испорченная копия — понятная ошибка, текущие данные не тронуты (К11)
    return;
  }
  const st = doc.state;
  const n = st.students.length;
  sheet(h('h1', {}, 'Восстановить из копии?'),
    h('p', {}, `Копия от ${doc.at ? label(doc.at, st.cfg.tz) : 'неизвестной даты'}: ${n} ${R.plural(n, 'ученик', 'ученика', 'учеников')}, ${R.lessonsWord(st.lessons.length)}, отчётов: ${st.reports.length}.`),
    h('div', { class: 'note bad' }, 'Всё, что сейчас в приложении, заменится данными из копии.'),
    h('div', { class: 'btns' }, action('Заменить мои данные', 'danger', () => replaceAll(st)), plainBtn('Отмена', () => closeSheets())));
}

async function replaceAll(state) {
  if (app.ro === 'loading' || app.ro === 'offline') return toast('Нет связи с Telegram — восстановить сейчас нельзя.');
  await app.saver.idle();
  app.saver = new Saver(app.store, onStatus);
  app.s = state;
  app.ro = null;
  app.conflict = false;
  try {
    await app.store.replace(state);
    cacheSoon();
    toast('Данные восстановлены из копии.');
  } catch (e) {
    app.saver.request(state); // запись не прошла — данные в памяти, «Повторить» допишет
  }
  return replace('/');
}

function backupScreen() {
  const s = app.s;
  const t = now();
  const days = s.cfg.backupAt ? Math.floor((t - s.cfg.backupAt) / DAY) : -1;
  const ago = days < 0 ? 'ещё не было' : days === 0 ? 'сегодня' : `${days} ${R.plural(days, 'день', 'дня', 'дней')} назад`;
  const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File(['{}'], 'x.json', { type: 'application/json' })] });
  const picker = h('input', { type: 'file', accept: '.json,.txt,application/json,text/plain', class: 'offscreen' });
  picker.addEventListener('change', async () => {
    const f = picker.files[0];
    picker.value = '';
    if (!f) return;
    if (f.size > 5e6) return toast('Файл слишком большой — это не копия учёта.');
    return restoreFrom(await f.text());
  });
  const u = app.store.usage();
  const ok = !app.ro || app.ro === 'corrupt';
  return {
    title: 'Резервная копия',
    body: [
      card(h('div', { class: 'name' }, 'Данные только у вас'),
        h('p', {}, app.demo ? 'В показе они хранятся только в этом браузере.' : 'Они хранятся в вашем Telegram, не на нашем сервере. Если потерять аккаунт или удалить приложение, данные не вернуть. Сохраняйте копию файлом.')),
      card(h('div', { class: 'list' }, row('Последняя копия', ago)), h('p', { class: 'muted small' }, `Напомним, если копии не было ${BACKUP_DAYS} дней.`)),
      h('div', { class: 'note' }, 'Файл содержит имена детей и родителей — храните его в надёжном месте.'),
      app.ro === 'corrupt' ? null : [
        action('Сохранить файл', 'wide', saveFile),
        canShare ? action('Поделиться файлом', 'light wide', shareFile) : null,
        action('Скопировать текст копии', 'light wide', async () => {
          if (await copy(backupText(), 'Текст копии скопирован. Вставьте его в заметки или в «Избранное» Telegram.')) markBackup();
        }),
      ],
      h('h2', {}, 'Восстановить'),
      picker,
      ok ? [action('Загрузить файл', 'light wide', () => picker.click()), action('Вставить текст копии', 'light wide', pasteSheet)] : h('p', { class: 'muted' }, 'Нет связи с Telegram.'),
      h('p', { class: 'muted small' }, app.demo ? `Занято в браузере: ${u.keys} из ${LIMITS.keys} ключей.` : `Занято в хранилище Telegram: ${u.keys} из ${LIMITS.keys} ключей.`),
    ],
  };
}

function pasteSheet() {
  const ta = h('textarea', { rows: 6, placeholder: 'Вставьте сюда текст копии' });
  sheet(h('h1', {}, 'Вставить текст копии'), ta, h('div', { class: 'btns' }, action('Проверить копию', '', () => restoreFrom(ta.value)), plainBtn('Отмена', () => closeSheets())));
}

// ── Настройки ────────────────────────────────────────────────────────────────
function settingsScreen() {
  const c = app.s.cfg;
  const name = h('input', { value: c.name, maxlength: 60, autocomplete: 'off' });
  const address = h('input', { value: c.address, maxlength: 200, autocomplete: 'off' });
  const contact = h('input', { value: c.contact, maxlength: 100, placeholder: '@ник или телефон', autocomplete: 'off' });
  let minutes = c.minutes;
  const cancel = h('input', { type: 'number', min: 0, max: 72, value: c.cancelHours, inputmode: 'numeric' });
  const keep = h('input', { type: 'number', min: 1, max: 36, value: c.keepMonths, inputmode: 'numeric' });
  const zone = h('input', { value: c.tz, autocomplete: 'off', spellcheck: 'false' });
  const save = () => {
    if (!validTz(zone.value.trim())) return toast(`Часовой пояс не найден. Пример: ${deviceTz()}`);
    if (change((x) => R.setSettings(x, {
      name: name.value, address: address.value, contact: contact.value, minutes, cancelHours: Number(cancel.value), keepMonths: Number(keep.value), tz: zone.value.trim(),
    }), false)[0]) {
      toast('Сохранено.');
      back();
    }
    return undefined;
  };
  return {
    title: 'Настройки',
    body: [
      field('Ваше имя (как в согласии)', name),
      field('Адрес (обязателен для согласия)', address, 'Контакт адрес не заменяет.'),
      field('Ваш контакт', contact),
      h('label', {}, 'Длительность урока по умолчанию, мин'),
      seg([30, 45, 60, 90, 120].map((m) => [m, String(m)]), minutes, (v) => (minutes = v)),
      field('Отмена без списания — не позже чем за, ч', cancel),
      field('Хранить данные после занятий, мес.', keep),
      field('Часовой пояс', zone, `На этом устройстве: ${deviceTz()}. Все времена — по поясу из настроек.`),
      action('Сохранить', 'wide', save),
      h('h2', {}, 'Данные'),
      h('p', { class: 'muted small' }, app.demo ? 'Показ: данные выдуманные и хранятся только в этом браузере.'
        : 'Данные хранятся только в вашем Telegram (облачное хранилище Telegram для этого приложения); наш сервер их не получает.'),
      plainBtn('Резервная копия', () => go('/backup'), 'light wide'),
      plainBtn('Стереть все данные', wipeSheet, 'danger wide'),
    ],
  };
}

function wipeSheet() {
  sheet(h('h1', {}, 'Стереть все данные?'),
    h('p', {}, 'Сотрутся все ученики, уроки, пакеты, отчёты и настройки. Сначала сохраните резервную копию.'),
    h('div', { class: 'btns' }, action('Стереть всё', 'danger', wipeAll), plainBtn('Отмена', () => closeSheets())));
}

async function wipeAll() {
  if (app.ro === 'loading' || app.ro === 'offline') return toast('Нет связи с Telegram — стереть сейчас нельзя.');
  await app.saver.idle();
  try {
    await app.store.wipe();
  } catch (e) {
    return toast('Не удалось стереть: нет связи с Telegram.');
  }
  app.s = R.emptyState(app.s.cfg.tz);
  app.saver = new Saver(app.store, onStatus);
  app.ro = null;
  app.conflict = false;
  if (tg.device.ok()) tg.device.remove(CACHE_KEY).catch(() => {});
  toast('Все данные стёрты.');
  return replace('/');
}

// ── запуск ───────────────────────────────────────────────────────────────────
const THEME = {
  bg_color: '--bg', secondary_bg_color: '--bg2', section_bg_color: '--card', text_color: '--text', hint_color: '--hint',
  link_color: '--link', button_color: '--btn', button_text_color: '--btn-text', destructive_text_color: '--danger', accent_text_color: '--accent',
};
function applyTheme(p) {
  if (!p || typeof p !== 'object' || !p.bg_color) return;
  const root = document.documentElement;
  const hex = p.bg_color.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  root.dataset.theme = 0.299 * r + 0.587 * g + 0.114 * b < 128 ? 'dark' : 'light';
  if (!p.section_bg_color) root.style.setProperty('--card', p.bg_color);
  for (const [k, v] of Object.entries(THEME)) if (/^#[0-9a-f]{6}$/i.test(p[k] || '')) root.style.setProperty(v, p[k]);
}

function outside() {
  fill($root,
    h('h1', {}, 'Учёт репетитора'),
    card(h('p', {}, 'Это приложение открывается внутри Telegram: данные хранятся в вашем Telegram, а не на нашем сервере.'),
      h('p', { class: 'muted small' }, 'Откройте его через бота в Telegram.')),
    h('a', { class: 'btn wide light', href: '?demo#/' }, 'Показать на выдуманных данных'),
    h('p', { class: 'muted small' }, 'Показ хранит выдуманные данные только в этом браузере.'));
}

function fatal(text, retry) {
  fill($root, h('h1', {}, 'Учёт репетитора'), h('div', { class: 'note bad' }, text), retry ? action('Повторить', 'wide', retry) : null);
}

async function startDemo() {
  app.demo = true;
  app.store = new Store(new LocalAdapter());
  app.saver = new Saver(app.store, onStatus);
  let s = null;
  try {
    s = await app.store.load();
  } catch (e) {
    await app.store.wipe();
  }
  app.s = s || demoState(now(), deviceTz());
  if (!s) await app.saver.request(app.s);
  render();
}

async function resetDemo() {
  await app.saver.idle();
  await app.store.wipe();
  app.saver = new Saver(app.store, onStatus);
  app.s = demoState(now(), deviceTz());
  await app.saver.request(app.s);
  replace('/');
}

async function boot() {
  if (!tg.atLeast('6.9')) return fatal(`Обновите Telegram: приложению нужна версия 6.9 или новее (сейчас ${tg.version}).`);
  app.store = new Store(new CloudAdapter(tg));
  if (!app.s && tg.device.ok()) {
    try {
      const raw = await tg.device.get(CACHE_KEY);
      if (raw) {
        app.s = normalize(JSON.parse(raw));
        app.ro = 'loading';
        render();
      }
    } catch (e) {
      /* кэша нет или он испорчен — ждём облако */
    }
  }
  try {
    const loaded = await app.store.load();
    app.s = loaded || R.emptyState(deviceTz());
    if (!loaded && tg.device.ok()) tg.device.remove(CACHE_KEY).catch(() => {});
    app.ro = null;
    app.conflict = false;
    app.saver = new Saver(app.store, onStatus);
    app.store.gc().catch(() => {});
    cacheSoon();
  } catch (e) {
    if (e.code === 'corrupt') {
      app.s = R.emptyState(deviceTz());
      app.saver = new Saver(app.store, onStatus);
      app.ro = 'corrupt';
    } else if (app.s) app.ro = 'offline';
    else return fatal('Нет связи с Telegram: данные не загрузились.', boot);
  }
  return render();
}

async function reloadCloud() {
  app.conflict = false;
  app.ro = null;
  app.s = null;
  await boot();
  toast('Данные обновлены.');
}

window.addEventListener('hashchange', render);
tg.on('back_button_pressed', back);
tg.on('theme_changed', (d) => applyTheme(d && d.theme_params));
applyTheme(tg.theme());
if (tg.inTelegram) {
  tg.ready();
  tg.expand();
  boot();
} else if (new URLSearchParams(location.search).has('demo')) startDemo();
else outside();
