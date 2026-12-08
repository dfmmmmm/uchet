// «В календарь» без сервера: данные урока кладутся в ссылку после #
// (эта часть адреса на сервер не уходит), статичная страница cal.html собирает из неё событие:
// iPhone — файл .ics с повтором по неделям и будильниками за сутки (26 ч) и за 2 часа; Android — ссылка
// добавления события в Google Календарь (будильники ставит сам календарь).
import { plural, STATUS } from './rules.js';
import { hhmmOf, label, local } from './time.js';

/** «6 раз», «4 раза». */
export const timesWord = (n) => `${n} ${plural(n, 'раз', 'раза', 'раз')}`;

export const ALARMS = [26 * 60, 120]; // минут до урока: «за сутки» = 26 ч (чтобы перенос ещё был бесплатным) и за 2 часа

/** Событие для урока: повтор — сколько ещё уроков этого ученика идут подряд раз в неделю в то же время. */
export function lessonEvent(s, lid, title = eventTitle(s)) {
  const tz = s.cfg.tz;
  const l = s.lessons.find((x) => x.id === lid);
  if (!l) throw new Error('нет такого урока');
  const st = s.students.find((x) => x.id === l.sid);
  const p0 = local(l.start, tz);
  const hhmm = hhmmOf(l.start, tz);
  // только уроки в тот же день недели и в то же время (у ученика может быть и среда, и пятница)
  const later = s.lessons.filter((x) => x.sid === l.sid && x.st === STATUS.booked && x.start > l.start && x.min === l.min
    && hhmmOf(x.start, tz) === hhmm && local(x.start, tz).wd === p0.wd).sort((a, b) => a.start - b.start);
  let weeks = 1;
  let prev = l.start;
  for (const x of later) {
    if (Math.round((x.start - prev) / 86400) !== 7) break;
    weeks += 1;
    prev = x.start;
  }
  return { t: title, s: l.start, m: l.min, w: weeks, z: tz, l: (st && st.link) || '' };
}

const b64u = {
  enc(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(s) {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  },
};

/** Ссылка на cal.html с событием после #. base — адрес cal.html рядом с Mini App. */
export function calUrl(base, ev) {
  return `${base}#e=${b64u.enc(JSON.stringify(ev))}`;
}

export function parseCalHash(hash) {
  const m = /(?:^#?|&)e=([A-Za-z0-9_-]+)/.exec(hash || '');
  if (!m) return null;
  try {
    const ev = JSON.parse(b64u.dec(m[1]));
    const ok = ev && typeof ev.t === 'string' && Number.isInteger(ev.s) && Number.isInteger(ev.m) && ev.m > 0 && ev.m <= 600
      && Number.isInteger(ev.w) && ev.w >= 1 && ev.w <= 52 && typeof ev.z === 'string' && (!ev.l || /^https:\/\/\S+$/.test(ev.l));
    return ok ? { t: ev.t.slice(0, 120), s: ev.s, m: ev.m, w: ev.w, z: ev.z, l: ev.l || '' } : null;
  } catch (e) {
    return null;
  }
}

const utc = (ts) => new Date(ts * 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
/** Местное время по поясу урока: повтор раз в неделю держит 17:00 и после перевода часов. */
const loc = (ts, tz) => {
  const p = local(ts, tz);
  const two = (n) => String(n).padStart(2, '0');
  return `${p.y}${two(p.m)}${two(p.d)}T${two(p.hh)}${two(p.mm)}00`;
};
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Строки длиннее 75 байт переносятся (RFC 5545), не разрывая символ. */
function fold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (enc.encode(cur + ch).length > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = ch;
    } else cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/** Файл .ics: одно событие, повтор раз в неделю (если w > 1), будильники за сутки и за 2 часа. */
export function toIcs(ev, uid, stamp) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//tutor-m1//RU', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${utc(stamp)}`, `DTSTART;TZID=${ev.z}:${loc(ev.s, ev.z)}`, `DTEND;TZID=${ev.z}:${loc(ev.s + ev.m * 60, ev.z)}`,
    `SUMMARY:${esc(ev.t)}`,
  ];
  if (ev.w > 1) lines.push(`RRULE:FREQ=WEEKLY;COUNT=${ev.w}`);
  if (ev.l) lines.push(`URL:${ev.l}`, `DESCRIPTION:${esc(`Ссылка на урок: ${ev.l}`)}`);
  for (const min of ALARMS) {
    const trig = min % 1440 === 0 ? `-P${min / 1440}D` : min % 60 === 0 ? `-PT${min / 60}H` : `-PT${min}M`;
    lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(ev.t)}`, `TRIGGER:${trig}`, 'END:VALARM');
  }
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** Ссылка «добавить событие» Google Календаря (формат не описан официально, но общепринят). */
export function googleUrl(ev) {
  const q = new URLSearchParams({ action: 'TEMPLATE', text: ev.t, dates: `${loc(ev.s, ev.z)}/${loc(ev.s + ev.m * 60, ev.z)}`, ctz: ev.z });
  if (ev.l) q.set('details', `Ссылка на урок: ${ev.l}`);
  if (ev.w > 1) q.set('recur', `RRULE:FREQ=WEEKLY;COUNT=${ev.w}`);
  return `https://calendar.google.com/calendar/render?${q}`;
}

/** Название события — без имени ребёнка: «Урок (репетитор Ольга Н.)». */
export function eventTitle(s) {
  return s.cfg.name ? `Урок (репетитор ${s.cfg.name})` : 'Урок';
}

/** «Скопировать текст события» — когда ссылкой нельзя (до выкладки или календарь не открылся). */
export function eventText(ev) {
  const end = hhmmOf(ev.s + ev.m * 60, ev.z);
  return [`${ev.t}: ${label(ev.s, ev.z)}–${end}`, ev.w > 1 ? `каждую неделю, ${timesWord(ev.w)}` : '', ev.l ? `ссылка: ${ev.l}` : '']
    .filter(Boolean).join(', ') + '.';
}
