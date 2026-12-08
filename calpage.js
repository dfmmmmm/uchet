// Страница «В календарь»: открывается по ссылке из Mini App или из сообщения репетитора во внешнем браузере.
// Данные урока — в части адреса после #: она не уходит на сервер. Страница ничего не загружает из сети
// и ничего не отправляет; файл .ics собирается здесь же, в браузере.
import { eventText, googleUrl, parseCalHash, timesWord, toIcs } from './cal.js';
import { copyText, h, fill, toast } from './ui.js';
import { label, hhmmOf } from './time.js';

const $app = document.getElementById('app');
const ev = parseCalHash(location.hash);
const ua = navigator.userAgent;
const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const android = /Android/.test(ua);

function download() {
  const text = toIcs(ev, `m1-${ev.s}-${ev.m}-${ev.w}@tutor-m1`, Math.floor(Date.now() / 1000));
  const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
  const a = h('a', { href: url, download: 'urok.ics' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

if (!ev) {
  fill($app, h('h1', {}, 'Ссылка не открылась'), h('p', { class: 'muted' }, 'Похоже, ссылка обрезана. Попросите репетитора прислать её ещё раз.'));
} else {
  const ics = h('button', { class: 'btn wide', type: 'button', onclick: download }, ios ? 'Добавить в Календарь' : 'Скачать файл .ics');
  const google = h('a', { class: 'btn wide light', href: googleUrl(ev), target: '_blank', rel: 'noopener noreferrer' }, 'Google Календарь');
  fill($app,
    h('h1', {}, ev.t),
    h('div', { class: 'card' },
      h('p', {}, `${label(ev.s, ev.z)}–${hhmmOf(ev.s + ev.m * 60, ev.z)}`),
      ev.w > 1 ? h('p', { class: 'muted' }, `Каждую неделю, ${timesWord(ev.w)}`) : null,
      ev.l ? h('p', { class: 'small' }, 'Ссылка на урок: ', h('a', { href: ev.l, target: '_blank', rel: 'noopener noreferrer' }, ev.l)) : null,
      h('p', { class: 'muted small' }, `Время — по часовому поясу ${ev.z}. Будильники: за сутки и за 2 часа (в файле .ics).`)),
    android ? [google, ics] : [ics, google],
    h('p', { class: 'muted small' }, 'Google Календарь ставит свои напоминания — проверьте их в событии.'),
    h('button', { class: 'btn wide light', type: 'button', onclick: () => copyText(eventText(ev)).then((ok) => toast(ok ? 'Текст события скопирован.' : 'Не удалось скопировать.')) }, 'Скопировать текст события'),
    h('p', { class: 'muted small' }, 'Если урок перенесут, удалите старое событие и добавьте по новой ссылке.'));
}
