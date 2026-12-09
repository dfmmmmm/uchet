// Тексты для родителя и ученика и заготовка согласия родителя.
// Деньги не упоминаются нигде (К4). Ученику по умолчанию — без остатка, долга, правила отмены и оценки (К16).
// Имена не склоняются (их не угадать): «Миша — урок ср, 10 дек». Пустые поля не оставляют пустых скобок (К6).
import { addDays, dayLabel, hhmmOf, label, monday, weekLabel, ymdOf } from './time.js';
import { balance, cancelPreview, classesWord, lastReport, lesson, nextLesson, student, Refused, STATUS } from './rules.js';

const when = (ts, tz) => `${dayLabel(ymdOf(ts, tz))} в ${hhmmOf(ts, tz)}`;
const day = (ts, tz) => dayLabel(ymdOf(ts, tz));
const join = (...parts) => parts.filter(Boolean).join(' ');
const dot = (s) => (s && !/[.!?…]$/.test(s) ? `${s}.` : s);
/** «осталось 3 из 8 занятий», «осталось 1 из 1 занятия»; пусто — «занятия в пакете закончились». */
const leftLine = (b) => (b.n > 0 ? `осталось ${b.n} из ${b.of} ${b.of % 10 === 1 && b.of % 100 !== 11 ? 'занятия' : 'занятий'}` : 'занятия в пакете закончились');

/** Уроки ученика на неделю для «Расписания»: эта неделя, если в ней ещё есть уроки, иначе следующая. */
function weekLessons(s, sid, now) {
  const tz = s.cfg.tz;
  const mon = monday(ymdOf(now, tz));
  for (const m of [mon, addDays(mon, 7)]) {
    const end = addDays(m, 7);
    const list = s.lessons.filter((l) => l.sid === sid && l.st === STATUS.booked && l.start > now
      && ymdOf(l.start, tz) >= m && ymdOf(l.start, tz) < end).sort((a, b) => a.start - b.start);
    if (list.length) return { mon: m, list };
  }
  return { mon, list: [] };
}

function context(s, sid, now, opts = {}) {
  const st = student(s, sid);
  const les = opts.lid ? lesson(s, opts.lid) : nextLesson(s, sid, now);
  const rep = opts.rid ? s.reports.find((r) => r.id === opts.rid && r.sid === sid) || null : lastReport(s, sid);
  return { s, st, tz: s.cfg.tz, now, les: les && les.st === STATUS.booked && les.start > now ? les : null, rep, b: balance(s, sid), moveTo: opts.moveTo || 0,
    cal: (lid) => (opts.calUrl ? `Добавить в календарь: ${opts.calUrl(lid)}` : '') };
}

function reportLessonDay(c) {
  const l = c.rep.lid && c.s.lessons.find((x) => x.id === c.rep.lid);
  return day(l ? l.start : c.rep.at, c.tz);
}

const PARENT = [
  {
    id: 'report', title: 'Отчёт после урока',
    need: (c) => (c.rep ? '' : 'Отчётов пока нет'),
    text: (c) => join(
      `Здравствуйте! ${c.st.name} — урок ${reportLessonDay(c)} проведён.`,
      c.rep.topic && `Тема: ${dot(c.rep.topic)}`,
      c.rep.grade && `Оценка: ${dot(c.rep.grade)}`,
      c.rep.note && `Комментарий: ${dot(c.rep.note)}`,
      c.rep.hw && `Домашнее задание: ${c.rep.hw.replace(/[.]$/, '')}${c.rep.due ? ` (срок ${day(c.rep.due, c.tz)})` : ''}.`,
      c.b.ever && `Осталось занятий в пакете: ${c.b.n}.`,
      c.b.owed > 0 && `Проведено сверх пакета: ${classesWord(c.b.owed)}.`,
    ),
  },
  {
    id: 'left', title: 'Остаток',
    need: (c) => (c.b.ever ? '' : 'Пакетов пока не было'),
    text: (c) => join(`${c.st.name}: ${leftLine(c.b)}.`, c.b.owed > 0 && `Проведено сверх пакета: ${classesWord(c.b.owed)}.`),
  },
  {
    id: 'debt', title: 'Нужен новый пакет',
    need: (c) => (c.b.owed > 0 || (c.b.ever && c.b.n <= 1) ? '' : 'Долга нет, занятий хватает'),
    text: (c) => join(
      c.b.owed > 0 ? `${c.st.name}: проведено сверх пакета ${classesWord(c.b.owed)}.` : `${c.st.name}: ${leftLine(c.b)}.`,
      'Нужен новый пакет занятий.',
    ),
  },
  {
    id: 'week', title: 'Расписание недели',
    need: (c) => (weekLessons(c.s, c.st.id, c.now).list.length ? '' : 'На неделе уроков нет'),
    text: (c) => {
      const w = weekLessons(c.s, c.st.id, c.now);
      return join(`Расписание на ${weekLabel(w.mon)} (${c.st.name}): ${w.list.map((l) => label(l.start, c.tz)).join('; ')}.`,
        c.st.link && `Ссылка: ${c.st.link}`, c.cal(w.list[0].id));
    },
  },
  {
    id: 'rule', title: 'Правило поздней отмены',
    need: () => '',
    text: (c) => `Напоминаю правило: отмена без списания — не позднее чем за ${c.s.cfg.cancelHours} ч до урока; позже урок засчитывается.`,
  },
  {
    id: 'move', title: 'Перенос',
    need: (c) => (c.les ? '' : 'Нет запланированных уроков'),
    text: (c) => `Предлагаю перенести урок (${c.st.name}) с ${label(c.les.start, c.tz)} на ${c.moveTo ? label(c.moveTo, c.tz) : '…'}. Подходит?`,
  },
  {
    id: 'remind', title: 'Напоминание об уроке',
    need: (c) => (c.les ? '' : 'Нет запланированных уроков'),
    text: (c) => {
      const p = cancelPreview(c.s, c.les.id, c.now);
      return join(`Напоминаю: ${c.st.name} — урок ${when(c.les.start, c.tz)}.`, c.st.link && `Ссылка: ${c.st.link}`,
        !p.late && `Отмена без списания — до ${label(p.freeUntil, c.tz)}.`, c.cal(c.les.id));
    },
  },
];

const CHILD = [
  {
    id: 'remind', title: 'Напоминание об уроке',
    need: (c) => (c.les ? '' : 'Нет запланированных уроков'),
    text: (c) => join(`Привет, ${c.st.name}! Урок ${when(c.les.start, c.tz)}.`, c.st.link && `Ссылка: ${c.st.link}`, c.cal(c.les.id)),
  },
  {
    id: 'link', title: 'Ссылка на урок',
    need: (c) => (c.st.link ? '' : 'Ссылка не указана'),
    text: (c) => `Ссылка на наши занятия: ${c.st.link} Сохрани, она постоянная.`,
  },
  {
    id: 'homework', title: 'Домашка и срок',
    need: (c) => (c.rep && c.rep.hw ? '' : 'Домашки в последнем отчёте нет'),
    text: (c) => join(`Домашка: ${dot(c.rep.hw)}`, c.rep.due && `Сдать до ${day(c.rep.due, c.tz)}.`),
  },
  {
    id: 'praise', title: 'Похвала / что повторить',
    need: (c) => (c.rep && (c.rep.good || c.rep.repeat) ? '' : 'Заполните «что получилось» в отчёте'),
    text: (c) => join(
      c.rep.good && `Хорошая работа сегодня: ${dot(c.rep.good)}`,
      c.rep.repeat && `Повтори к следующему разу: ${dot(c.rep.repeat)}`,
      c.st.gradeChild && c.rep.grade && `Оценка: ${dot(c.rep.grade)}`,
    ),
  },
];

function build(list, c) {
  return list.map((t) => {
    const why = t.need(c);
    return { id: t.id, title: t.title, ok: !why, why, text: why ? '' : t.text(c) };
  });
}

/** Шаблоны родителю: [{id, title, ok, why, text}]. opts: {lid, rid, moveTo, calUrl(lid) — ссылка «В календарь»}. */
export function parentTexts(s, sid, now, opts) {
  return build(PARENT, context(s, sid, now, opts));
}

/** Шаблоны ученику — только если у ученика указан контакт (К16). */
export function childTexts(s, sid, now, opts) {
  const c = context(s, sid, now, opts);
  return c.st.child ? build(CHILD, c) : [];
}

/** Заготовка согласия (краткая форма, редакция CONSENT_VERSION). Без имени и адреса репетитора не собирается (ст. 5 п. 5, К12).
 *  Абзац «Где хранится» — всегда, репетитор его не снимает. */
export function consentText(s, sid) {
  const st = student(s, sid);
  const { name, address, contact, keepMonths } = s.cfg;
  if (!name || !address) throw new Refused('Заполните в настройках своё имя и адрес — без адреса согласие отправлять нельзя');
  return [
    `Здравствуйте! Я, ${[name, address, contact].filter(Boolean).join(', ')}, веду занятия с вашим ребёнком (${st.name}).`,
    'Зачем: вести учёт занятий — расписание, остаток занятий, темы и домашку.',
    'Какие данные: имя ребёнка и его контакт (если есть), ваше имя и контакт; расписание, темы, домашние задания и оценки.',
    'Кто видит: я и Telegram как платформа хранения; вам я отправляю отчёты и напоминания в этом чате.',
    'Где хранится: данные хранятся в Telegram (серверы вне Беларуси), защита там может быть ниже; вы с этим согласны.',
    `Срок: пока идут занятия и ${keepMonths} мес. после.`,
    'Как отозвать: напишите мне — в течение 15 дней удалю или исправлю данные.',
    'Если не согласны, занятия продолжатся, но без учёта в приложении.',
    'Ответьте «Согласен» (от себя и за ребёнка младше 16 лет; с 16 лет ребёнок отвечает сам).',
  ].filter(Boolean).join('\n');
}

/**
 * Ссылка «Поделиться» в Telegram (core.telegram.org/api/links). Есть ник получателя — сразу его чат с черновиком
 * (t.me/<ник>?text=), иначе — окно выбора чата (t.me/share/url). Сам текст никуда, кроме Telegram, не уходит.
 */
export function shareLink(text, contact) {
  const nick = usernameOf(contact);
  if (nick) return `https://t.me/${nick}?text=${encodeURIComponent(text)}`;
  return `https://t.me/share/url?url=${encodeURIComponent(text)}`;
}

/** Ник Telegram из «@masha_k», «t.me/masha_k», «https://t.me/masha_k»; телефон и прочее — не ник. */
export function usernameOf(contact) {
  const m = String(contact || '').trim().match(/^(?:@|(?:https?:\/\/)?(?:t\.me|telegram\.me)\/)([A-Za-z][A-Za-z0-9_]{3,31})\/?$/);
  return m ? m[1] : '';
}

/** «Вставить из буфера»: из буфера берём только ник или ссылку на профиль → «@ник». Остальное (телефон, текст,
 *  ссылки на группы и сообщения) — '' и подсказка; в буфер мы ничего не пишем и никуда его не отправляем. */
export function nickFromPaste(raw) {
  const nick = usernameOf(String(raw ?? '').replace(/[​-‍﻿]/g, ''));
  return nick ? `@${nick}` : '';
}
