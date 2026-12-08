// Время в часовом поясе репетитора, без библиотек: Intl знает пояса и летнее время.
// Метка времени — секунды UTC. Дата без времени — строка 'YYYY-MM-DD' (день по часам репетитора).

export const DAYS = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];
export const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
export const MONTHS_FULL = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
const formats = new Map();

export function validTz(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch (e) {
    return false;
  }
}

export function deviceTz() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (e) {
    return 'UTC';
  }
}

/** Части местного времени: год, месяц 1–12, день, часы, минуты, день недели 0 = пн. */
export function local(ts, tz) {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short',
    });
    formats.set(tz, f);
  }
  const o = {};
  for (const p of f.formatToParts(new Date(ts * 1000))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, hh: +o.hour % 24, mm: +o.minute, ss: +o.second, wd: WD[o.weekday] };
}

/** Местные дата и время → метка. Несуществующее время (час перевода весной) сдвигается вперёд. */
export function toTs(ymd, hhmm, tz) {
  const [y, m, d] = ymd.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const want = Date.UTC(y, m - 1, d, hh, mm) / 1000;
  let ts = want;
  for (let i = 0; i < 4; i++) {
    const p = local(ts, tz);
    const got = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) / 1000;
    if (got === want) return ts;
    ts += want - got;
  }
  return ts;
}

const pad = (n) => String(n).padStart(2, '0');
export const ymdOf = (ts, tz) => {
  const p = local(ts, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
};
export const hhmmOf = (ts, tz) => {
  const p = local(ts, tz);
  return `${pad(p.hh)}:${pad(p.mm)}`;
};
/** Сдвиг даты на n дней — по календарю, не по 86400 с: летнее время не ломает недели. */
export function addDays(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
export function weekday(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}
export const monday = (ymd) => addDays(ymd, -weekday(ymd));
export const ymOf = (ts, tz) => ymdOf(ts, tz).slice(0, 7);

/** «ср, 9 дек, 17:00» */
export function label(ts, tz) {
  const p = local(ts, tz);
  return `${DAYS[p.wd]}, ${p.d} ${MONTHS[p.m - 1]}, ${pad(p.hh)}:${pad(p.mm)}`;
}
/** «ср, 9 дек» */
export function dayLabel(ymd) {
  const [, m, d] = ymd.split('-').map(Number);
  return `${DAYS[weekday(ymd)]}, ${d} ${MONTHS[m - 1]}`;
}
/** «чт 03.12» — для истории */
export function shortDay(ts, tz) {
  const p = local(ts, tz);
  return `${DAYS[p.wd]} ${pad(p.d)}.${pad(p.m)}`;
}
/** «7–13 дек» */
export function weekLabel(mon) {
  const sun = addDays(mon, 6);
  const [, m1, d1] = mon.split('-').map(Number);
  const [, m2, d2] = sun.split('-').map(Number);
  return m1 === m2 ? `${d1}–${d2} ${MONTHS[m2 - 1]}` : `${d1} ${MONTHS[m1 - 1]} – ${d2} ${MONTHS[m2 - 1]}`;
}
