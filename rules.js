// Правила учёта («учитель в центре»): ученики, уроки, пакеты, отмены, отчёты, согласия.
// Чистые функции над состоянием; всё хранится у репетитора (CloudStorage Telegram), здесь — только правила.
// Денег нет нигде: всё в занятиях. Остаток и долг не хранятся, а пересчитываются из пакетов и засчитанных уроков,
// поэтому «Простить» и «Вернуть» не могут разойтись с цифрами (и два устройства не накопят расхождение).
import { addDays, deviceTz, label, monday, shortDay, toTs, validTz, ymdOf } from './time.js';

export class Refused extends Error {}

export const STATUS = { booked: 'b', done: 'd', free: 'f', late: 'l', forgiven: 'g' };
/** Редакция текста согласия (texts.js → consentText). 1 — до 9.12.2026; 2 — «Кто видит» с Telegram, «Где хранится» всегда, данные с темами и оценками. */
export const CONSENT_VERSION = 2;
const CHARGED = new Set([STATUS.done, STATUS.late]);
const LIMIT = { name: 60, contact: 100, link: 300, text: 1000, topic: 200 };

export function emptyState(tz = deviceTz()) {
  return {
    v: 1,
    cfg: {
      tz: validTz(tz) ? tz : 'UTC', name: '', address: '', contact: '', minutes: 60, cancelHours: 24, keepMonths: 6,
      backupAt: 0, next: 1,
    },
    students: [], packages: [], lessons: [], reports: [],
  };
}

const nextId = (s) => s.cfg.next++;
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanText = (v, max) => String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);

export function student(s, id) {
  const st = s.students.find((x) => x.id === id);
  if (!st) throw new Refused('нет такого ученика');
  return st;
}
export function lesson(s, id) {
  const l = s.lessons.find((x) => x.id === id);
  if (!l) throw new Refused('нет такого урока');
  return l;
}

// ── настройки ────────────────────────────────────────────────────────────────
export function setSettings(s, f) {
  const c = s.cfg;
  if ('name' in f) c.name = clean(f.name, LIMIT.name);
  if ('address' in f) c.address = clean(f.address, 200);
  if ('contact' in f) c.contact = clean(f.contact, LIMIT.contact);
  if ('minutes' in f) {
    if (![30, 45, 60, 90, 120].includes(+f.minutes)) throw new Refused('длительность — 30, 45, 60, 90 или 120 мин');
    c.minutes = +f.minutes;
  }
  if ('cancelHours' in f) {
    if (!(+f.cancelHours >= 0 && +f.cancelHours <= 72)) throw new Refused('срок отмены — от 0 до 72 ч');
    c.cancelHours = Math.round(+f.cancelHours);
  }
  if ('keepMonths' in f) {
    if (!(+f.keepMonths >= 1 && +f.keepMonths <= 36)) throw new Refused('срок хранения — от 1 до 36 мес.');
    c.keepMonths = Math.round(+f.keepMonths);
  }
  if ('tz' in f) {
    if (!validTz(f.tz)) throw new Refused('неизвестный часовой пояс');
    c.tz = f.tz;
  }
}

// ── ученики ──────────────────────────────────────────────────────────────────
const REMIND = ['parent', 'child', 'both'];

function studentFields(st, f) {
  if ('name' in f) st.name = clean(f.name, LIMIT.name);
  if ('parent' in f) st.parent = clean(f.parent, LIMIT.contact);
  if ('child' in f) st.child = clean(f.child, LIMIT.contact);
  if ('link' in f) {
    const link = clean(f.link, LIMIT.link);
    if (link && !/^https:\/\/\S+$/i.test(link)) throw new Refused('ссылка на урок должна начинаться с https://');
    st.link = link;
  }
  if ('remind' in f) {
    if (!REMIND.includes(f.remind)) throw new Refused('кому напоминать: родителю, ученику или обоим');
    st.remind = f.remind;
  }
  if ('gradeChild' in f) st.gradeChild = Boolean(f.gradeChild); // «Слать оценку и ученику» — только в «Похвалу»
  if (!st.child && st.remind !== 'parent') st.remind = 'parent'; // К16: без контакта ученика — только родителю
}

export function addStudent(s, f, now) {
  const st = { id: 0, name: '', parent: '', child: '', link: '', remind: 'parent', gradeChild: false, consent: null, created: now };
  studentFields(st, f);
  if (!st.name) throw new Refused('нужно имя ученика');
  if (s.students.some((x) => x.name.toLowerCase() === st.name.toLowerCase())) throw new Refused('ученик с таким именем уже есть');
  st.id = nextId(s);
  s.students.push(st);
  return st.id;
}

export function updateStudent(s, id, f) {
  const st = student(s, id);
  const name = 'name' in f ? clean(f.name, LIMIT.name) : st.name;
  if (!name) throw new Refused('нужно имя ученика');
  if (s.students.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) throw new Refused('ученик с таким именем уже есть');
  studentFields(st, f);
}

/** К8: стирает всё об ученике — уроки, пакеты, отчёты. */
export function deleteStudent(s, id) {
  student(s, id);
  s.students = s.students.filter((x) => x.id !== id);
  s.packages = s.packages.filter((x) => x.sid !== id);
  s.lessons = s.lessons.filter((x) => x.sid !== id);
  s.reports = s.reports.filter((x) => x.sid !== id);
}

/** К12: отметка «Согласие получено» с датой, кто дал и на какую редакцию текста (v); null — снять (при отзыве).
 *  Отметку ставят после ответа на текущий текст, поэтому v по умолчанию — CONSENT_VERSION. */
export function setConsent(s, id, consent) {
  const st = student(s, id);
  if (!consent) {
    st.consent = null;
    return;
  }
  if (!['parent', 'self'].includes(consent.by)) throw new Refused('согласие дал родитель или сам ученик (16+)');
  const v = consent.v ?? CONSENT_VERSION;
  if (!Number.isInteger(v) || v < 1 || v > CONSENT_VERSION) throw new Refused('неизвестная редакция текста согласия');
  st.consent = { at: Math.floor(consent.at), by: consent.by, v };
}

/** Согласие дано на прежний текст — стоит отправить новый и обновить отметку. */
export const consentOutdated = (st) => Boolean(st.consent) && st.consent.v < CONSENT_VERSION;

// ── пакеты, остаток, долг ────────────────────────────────────────────────────
export function newPackage(s, sid, size, now) {
  student(s, sid);
  if (!(Number.isInteger(+size) && +size >= 1 && +size <= 100)) throw new Refused('пакет — от 1 до 100 занятий');
  const id = nextId(s);
  s.packages.push({ id, sid, size: +size, at: now });
  return id;
}

const byStart = (a, b) => a.start - b.start || a.id - b.id;

/**
 * Остаток и долг: засчитанные уроки по порядку занимают места в пакетах по порядку выдачи.
 * Не хватило мест — долг; новый пакет сначала гасит долг. «3 из 8 · пакет от …» — по незакрытым пакетам.
 */
export function balance(s, sid) {
  const pk = s.packages.filter((p) => p.sid === sid).sort((a, b) => a.at - b.at || a.id - b.id);
  const charged = s.lessons.filter((l) => l.sid === sid && CHARGED.has(l.st)).length;
  let rest = charged;
  let n = 0;
  let of = 0;
  let since = null;
  for (const p of pk) {
    const used = Math.min(p.size, rest);
    rest -= used;
    if (used < p.size) {
      n += p.size - used;
      of += p.size;
      if (since === null) since = p.at;
    }
  }
  return { n, of, since, ever: pk.length > 0, owed: rest, charged };
}

// ── уроки ────────────────────────────────────────────────────────────────────
/** Пересечения с уроками того же репетитора (отменённые не мешают). */
export function conflicts(s, start, min, exceptId = 0) {
  return s.lessons.filter((l) => l.id !== exceptId && (l.st === STATUS.booked || CHARGED.has(l.st))
    && l.start < start + min * 60 && start < l.start + l.min * 60).sort(byStart);
}

/** Дни повторов: тот же день недели и то же местное время — по календарю, летнее время не сдвигает урок. */
export function repeatStarts(ymd, hhmm, weeks, tz) {
  return Array.from({ length: Math.max(1, weeks) }, (_, i) => toTs(addDays(ymd, 7 * i), hhmm, tz));
}

/**
 * Добавить урок (и повторы). Пересечения — К1: без force вернёт их списком и ничего не добавит.
 * С force добавляет всё, пересечения — на совести репетитора (он видел предупреждение).
 */
export function addLessons(s, { sid, ymd, hhmm, min, weeks = 1, force = false }) {
  student(s, sid);
  if (![30, 45, 60, 90, 120].includes(+min)) throw new Refused('длительность — 30, 45, 60, 90 или 120 мин');
  if (!(Number.isInteger(+weeks) && +weeks >= 1 && +weeks <= 52)) throw new Refused('повторов — от 1 до 52 недель');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd) || !/^\d{2}:\d{2}$/.test(hhmm)) throw new Refused('нужны дата и время');
  const starts = repeatStarts(ymd, hhmm, +weeks, s.cfg.tz);
  const clash = starts.flatMap((t) => conflicts(s, t, +min));
  if (clash.length && !force) return { ids: [], clash };
  const ids = starts.map((start) => {
    const id = nextId(s);
    s.lessons.push({ id, sid, start, min: +min, st: STATUS.booked, at: 0 });
    return id;
  });
  return { ids, clash };
}

export function cancelPreview(s, id, now) {
  const l = lesson(s, id);
  const hours = s.cfg.cancelHours;
  return { late: l.start - now < hours * 3600, hours, freeUntil: l.start - hours * 3600 };
}

/** Перенос — только пока бесплатный (после срока урок можно только отменить, К3). */
export function moveLesson(s, id, { ymd, hhmm, force = false }, now) {
  const l = lesson(s, id);
  if (l.st !== STATUS.booked) throw new Refused('этот урок уже отмечен');
  if (cancelPreview(s, id, now).late) throw new Refused(`перенос — не позже чем за ${s.cfg.cancelHours} ч; урок можно только отменить`);
  const start = toTs(ymd, hhmm, s.cfg.tz);
  const clash = conflicts(s, start, l.min, id);
  if (clash.length && !force) return { moved: false, clash };
  l.start = start;
  l.at = now;
  return { moved: true, clash };
}

/** Удалить урок, добавленный по ошибке (только не отмеченный). */
export function deleteLesson(s, id) {
  const l = lesson(s, id);
  if (l.st !== STATUS.booked) throw new Refused('отмеченный урок не удаляется — сначала «Вернуть»');
  s.lessons = s.lessons.filter((x) => x.id !== id);
}

export function markDone(s, id, now) {
  const l = lesson(s, id);
  if (l.st !== STATUS.booked) throw new Refused('урок уже отмечен');
  if (l.start > now + 3600) throw new Refused('урок ещё не начался');
  l.st = STATUS.done;
  l.at = now;
}

/** «Урок проведён» из карточки: последний прошедший неотмеченный урок, иначе урок прямо сейчас. */
export function doneNow(s, sid, now) {
  student(s, sid);
  const open = s.lessons.filter((l) => l.sid === sid && l.st === STATUS.booked && l.start <= now + 3600).sort(byStart).pop();
  if (open) {
    markDone(s, open.id, now);
    return open.id;
  }
  const id = nextId(s);
  s.lessons.push({ id, sid, start: now, min: s.cfg.minutes, st: STATUS.done, at: now });
  return id;
}

/** К3: отменил ученик позже срока — урок засчитан; раньше срока или отменил репетитор — не списан. */
export function cancelLesson(s, id, by, now) {
  const l = lesson(s, id);
  if (l.st !== STATUS.booked) throw new Refused('этот урок уже отмечен');
  if (!['student', 'tutor'].includes(by)) throw new Refused('кто отменил: ученик или репетитор');
  const late = by === 'student' && cancelPreview(s, id, now).late;
  l.st = late ? STATUS.late : STATUS.free;
  l.at = now;
  return late ? 'late' : 'free';
}

export function forgive(s, id, now) {
  const l = lesson(s, id);
  if (l.st !== STATUS.late) throw new Refused('простить можно только позднюю отмену');
  l.st = STATUS.forgiven;
  l.at = now;
}

/** «Вернуть»: снять отметку, урок снова запланирован (если отметили по ошибке). */
export function undo(s, id, now) {
  const l = lesson(s, id);
  if (l.st === STATUS.booked) throw new Refused('урок и так не отмечен');
  l.st = STATUS.booked;
  l.at = now;
}

// ── отчёты ───────────────────────────────────────────────────────────────────
export function addReport(s, f, now) {
  student(s, f.sid);
  if (f.lid) lesson(s, f.lid);
  const r = {
    id: nextId(s), sid: f.sid, lid: f.lid || 0, at: now,
    topic: clean(f.topic, LIMIT.topic), grade: clean(f.grade, 60), note: cleanText(f.note, LIMIT.text),
    hw: cleanText(f.hw, LIMIT.text), due: f.due ? Math.floor(f.due) : 0,
    good: cleanText(f.good, LIMIT.text), repeat: cleanText(f.repeat, LIMIT.text), sent: 0,
  };
  if (!r.topic && !r.hw && !r.good) throw new Refused('нужна тема, домашка или «что получилось»');
  s.reports.push(r);
  return r.id;
}

/** Отчёт отправлен родителю («Поделиться» или «Скопировать» в шаблоне «Отчёт») — пункт «нет отчёта» уходит (К22). */
export function markSent(s, rid, now) {
  const r = s.reports.find((x) => x.id === rid);
  if (r && !r.sent) r.sent = now;
}

export function lastReport(s, sid) {
  return s.reports.filter((r) => r.sid === sid).sort((a, b) => a.at - b.at || a.id - b.id).pop() || null;
}

// ── обзоры ───────────────────────────────────────────────────────────────────
export function nextLesson(s, sid, now) {
  return s.lessons.filter((l) => l.sid === sid && l.st === STATUS.booked && l.start + l.min * 60 > now).sort(byStart)[0] || null;
}

/** Неделя с понедельника: по дням — уроки (все статусы, кроме удалённых). */
export function week(s, anyYmd) {
  const tz = s.cfg.tz;
  const mon = monday(anyYmd);
  const days = Array.from({ length: 7 }, (_, i) => ({ ymd: addDays(mon, i), lessons: [] }));
  const index = new Map(days.map((d, i) => [d.ymd, i]));
  for (const l of s.lessons) {
    const i = index.get(ymdOf(l.start, tz));
    if (i !== undefined) days[i].lessons.push(l);
  }
  days.forEach((d) => d.lessons.sort(byStart));
  return { mon, days };
}

/** «Нужно сделать» (без push, при открытии): неотмеченные уроки, уроки за неделю без отправленного отчёта, долг или остаток 0–1. */
export function todo(s, now) {
  const unmarked = s.lessons.filter((l) => l.st === STATUS.booked && l.start + l.min * 60 <= now).sort(byStart);
  // по ученику — один пункт: последний проведённый урок за неделю, пока отчёт по нему не отправлен
  const reported = new Set(s.reports.filter((r) => r.sent).map((r) => r.lid));
  const latest = new Map();
  for (const l of s.lessons) {
    if (l.st === STATUS.done && l.start >= now - 7 * 86400 && (!latest.has(l.sid) || byStart(latest.get(l.sid), l) < 0)) latest.set(l.sid, l);
  }
  const noReport = [...latest.values()].filter((l) => !reported.has(l.id)).sort(byStart);
  const low = s.students.map((st) => ({ st, b: balance(s, st.id) }))
    .filter(({ b }) => b.owed > 0 || (b.ever && b.n <= 1)).sort((a, b) => b.b.owed - a.b.owed || a.st.name.localeCompare(b.st.name, 'ru'));
  return { unmarked, noReport, low };
}

/** Итог месяца: засчитано уроков, поздние отмены, выдано занятий в пакетах, долги по ученикам (сейчас). */
export function month(s, ym) {
  const tz = s.cfg.tz;
  const inMonth = (ts) => ymdOf(ts, tz).startsWith(ym);
  const lessons = s.lessons.filter((l) => CHARGED.has(l.st) && inMonth(l.start)).length;
  const late = s.lessons.filter((l) => l.st === STATUS.late && inMonth(l.start)).length;
  const pk = s.packages.filter((p) => inMonth(p.at));
  const debts = s.students.map((st) => ({ name: st.name, sid: st.id, owed: balance(s, st.id).owed })).filter((d) => d.owed > 0)
    .sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name, 'ru'));
  return { lessons, late, packages: pk.length, added: pk.reduce((n, p) => n + p.size, 0), debts, totalDebt: debts.reduce((n, d) => n + d.owed, 0) };
}

const HISTORY = { d: 'урок проведён', l: 'отмена поздно (засчитан)', f: 'отмена вовремя', g: 'поздняя отмена прощена' };

/** История ученика (только просмотр): отмеченные уроки и пакеты, новые сверху. */
export function history(s, sid) {
  const tz = s.cfg.tz;
  const rows = s.lessons.filter((l) => l.sid === sid && l.st !== STATUS.booked).map((l) => ({ ts: l.start, what: HISTORY[l.st] }));
  rows.push(...s.packages.filter((p) => p.sid === sid).map((p) => ({ ts: p.at, what: `пакет ${p.size} ${plural(p.size, 'занятие', 'занятия', 'занятий')}` })));
  return rows.sort((a, b) => b.ts - a.ts).map((r) => ({ ...r, when: shortDay(r.ts, tz) }));
}

export function plural(n, one, few, many) {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  return b >= 2 && b <= 4 ? few : many;
}
export const lessonsWord = (n) => `${n} ${plural(n, 'урок', 'урока', 'уроков')}`;
export const classesWord = (n) => `${n} ${plural(n, 'занятие', 'занятия', 'занятий')}`;
export { label };
