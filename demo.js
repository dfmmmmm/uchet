// Показ в обычном браузере — только на выдуманных данных, хранятся в этом браузере (localStorage).
// Все имена, адрес, ники и ссылки придуманы.
import * as R from './rules.js';
import { addDays, monday, toTs, ymdOf } from './time.js';

export function demoState(now, tz) {
  const s = R.emptyState(tz);
  R.setSettings(s, { name: 'Ольга Н.', address: 'г. Минск, ул. Выдуманная, 1', contact: '@olga_demo' });
  const ago = (days) => now - days * 86400;
  const today = ymdOf(now, tz);
  const mon = monday(today);
  const kids = {};
  for (const [name, parent, child, link, consentDays, by] of [
    ['Миша', '@misha_mama_demo', '@misha_demo', 'https://meet.google.com/abc-defg-hij', 15, 'parent'],
    ['Аня', '@anya_papa_demo', '', 'https://meet.google.com/klm-nopq-rst', 7, 'parent'],
    ['Дима', '@dima_mama_demo', '@dima_demo', '', 0, null],
    ['Соня', '@sonya_demo', '@sonya_demo', 'https://meet.google.com/uvw-xyza-bcd', 4, 'self'],
  ]) {
    kids[name] = R.addStudent(s, { name, parent, child, link }, ago(30));
    if (by) R.setConsent(s, kids[name], { at: ago(consentDays), by });
  }
  R.updateStudent(s, kids['Миша'], { remind: 'both' });
  R.newPackage(s, kids['Миша'], 8, ago(21));
  R.newPackage(s, kids['Аня'], 8, ago(28));
  R.newPackage(s, kids['Соня'], 8, ago(2));

  // прошлые уроки: проведены
  const past = { 'Миша': 5, 'Аня': 7, 'Дима': 1 };
  for (const [name, n] of Object.entries(past)) {
    for (let i = n; i >= 1; i--) {
      const ymd = addDays(today, -3 * i - (name === 'Аня' ? 1 : 0));
      const { ids: [lid] } = R.addLessons(s, { sid: kids[name], ymd, hhmm: name === 'Аня' ? '18:30' : '17:00', min: 60, force: true });
      R.markDone(s, lid, toTs(ymd, '20:00', tz));
    }
  }
  const last = s.lessons.filter((l) => l.sid === kids['Миша']).sort((a, b) => b.start - a.start)[0];
  R.addReport(s, {
    sid: kids['Миша'], lid: last.id, topic: 'Обыкновенные дроби, сложение', grade: 'хорошо', note: 'ошибки при общем знаменателе',
    hw: 'задачи 14–19', due: toTs(addDays(today, 2), '20:00', tz), good: 'сложение дробей', repeat: 'общий знаменатель',
  }, last.start + 3600);

  // эта и следующая неделя: запланированы
  const plan = [['Миша', 2, '17:00'], ['Аня', 2, '18:30'], ['Соня', 3, '16:00'], ['Дима', 4, '19:00'], ['Миша', 4, '17:00']];
  for (const [name, wd, hhmm] of plan) R.addLessons(s, { sid: kids[name], ymd: addDays(mon, wd), hhmm, min: 60, weeks: 4, force: true });
  // вчерашний урок Сони не отмечен — попадёт в «Нужно сделать»
  R.addLessons(s, { sid: kids['Соня'], ymd: addDays(today, -1), hhmm: '16:00', min: 60, force: true });
  s.cfg.backupAt = ago(16); // копии давно не было — видно напоминание
  return s;
}
