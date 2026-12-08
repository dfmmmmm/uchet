// Связь с Telegram своими силами (без скрипта telegram.org, К15) по протоколу Mini Apps:
// core.telegram.org/api/web-events и исходник telegram-web-app.js.
// Внутри Telegram данные идут только в CloudStorage через клиент Telegram; никаких запросов в сеть страница не делает.

const PARAMS = (() => {
  const hash = location.hash.slice(1);
  const q = new URLSearchParams(hash.includes('=') ? hash.slice(hash.indexOf('?') + 1 || 0) : '');
  const keys = ['tgWebAppData', 'tgWebAppVersion', 'tgWebAppPlatform', 'tgWebAppThemeParams'];
  const out = {};
  for (const k of keys) {
    const v = q.get(k);
    if (v !== null) {
      out[k] = v;
      try {
        sessionStorage.setItem(`__tg__${k}`, v);
      } catch (e) {
        /* sessionStorage может быть закрыт */
      }
    } else {
      try {
        const saved = sessionStorage.getItem(`__tg__${k}`);
        if (saved !== null) out[k] = saved;
      } catch (e) {
        /* нет — значит нет */
      }
    }
  }
  if (q.get('tgWebAppVersion') !== null) history.replaceState(null, '', `${location.pathname}${location.search}#/`); // дальше # — наши экраны
  return out;
})();

const transport = () => Boolean(window.TelegramWebviewProxy || (window.external && 'notify' in window.external) || window.parent !== window);
export const inTelegram = Boolean(PARAMS.tgWebAppVersion) && transport();
export const version = PARAMS.tgWebAppVersion || '0';
export const platform = PARAMS.tgWebAppPlatform || 'unknown';

export function atLeast(v) {
  const a = version.split('.').map(Number);
  const b = String(v).split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

export function theme() {
  try {
    return JSON.parse(PARAMS.tgWebAppThemeParams || '{}');
  } catch (e) {
    return {};
  }
}

/** Отправить событие клиенту Telegram — так же, как telegram-web-app.js на каждой платформе. */
export function post(type, data) {
  if (!inTelegram) return;
  const payload = data === undefined ? '' : data;
  if (window.TelegramWebviewProxy) window.TelegramWebviewProxy.postEvent(type, JSON.stringify(payload));
  else if (window.external && 'notify' in window.external) window.external.notify(JSON.stringify({ eventType: type, eventData: payload }));
  else window.parent.postMessage(JSON.stringify({ eventType: type, eventData: payload }), 'https://web.telegram.org');
}

const handlers = new Map();
export function on(type, f) {
  if (!handlers.has(type)) handlers.set(type, []);
  handlers.get(type).push(f);
}
function receive(type, data) {
  (handlers.get(type) || []).forEach((f) => {
    try {
      f(data || {});
    } catch (e) {
      console.error(e);
    }
  });
}
window.Telegram = { WebView: { receiveEvent: receive } };
window.TelegramGameProxy_receiveEvent = receive;
window.TelegramGameProxy = { receiveEvent: receive };
window.addEventListener('message', (e) => {
  if (e.source !== window.parent || typeof e.data !== 'string') return;
  try {
    const m = JSON.parse(e.data);
    if (m && typeof m.eventType === 'string') receive(m.eventType, m.eventData);
  } catch (err) {
    /* чужое сообщение */
  }
});

// ── вызовы с ответом: CloudStorage (6.9+) и DeviceStorage (9.0+) ──────────────
const pending = new Map();
const TIMEOUT = 10000;
const reqId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

function waitFor(id, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      const e = new Error(`Telegram не ответил (${label})`);
      e.code = 'timeout';
      reject(e);
    }, TIMEOUT);
    pending.set(id, { resolve, reject, timer });
  });
}
function settle(id, err, res) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  clearTimeout(p.timer);
  if (err) {
    const e = new Error(`Telegram: ${err}`);
    e.code = 'io';
    p.reject(e);
  } else p.resolve(res);
}
on('custom_method_invoked', (d) => settle(d.req_id, d.error, d.result));
on('device_storage_key_saved', (d) => settle(d.req_id, null, true));
on('device_storage_key_received', (d) => settle(d.req_id, null, d.value));
on('device_storage_cleared', (d) => settle(d.req_id, null, true));
on('device_storage_failed', (d) => settle(d.req_id, d.error || 'UNKNOWN_ERROR'));

/** CloudStorage: saveStorageValue, getStorageValues, getStorageKeys, deleteStorageValues. */
export function invoke(method, params) {
  if (!inTelegram || !atLeast('6.9')) {
    const e = new Error('Обновите Telegram: этой версии нужна новее');
    e.code = 'unsupported';
    return Promise.reject(e);
  }
  const id = reqId();
  const done = waitFor(id, method);
  post('web_app_invoke_custom_method', { req_id: id, method, params: params || {} });
  return done;
}

/** Кэш на устройстве (DeviceStorage, 9.0+) — чтобы показать данные сразу и без связи. Нет — просто без кэша. */
export const device = {
  ok: () => inTelegram && atLeast('9.0'),
  get(key) {
    const id = reqId();
    const done = waitFor(id, 'device get');
    post('web_app_device_storage_get_key', { req_id: id, key });
    return done;
  },
  set(key, value) {
    const id = reqId();
    const done = waitFor(id, 'device set');
    post('web_app_device_storage_save_key', { req_id: id, key, value });
    return done;
  },
  remove(key) {
    return this.set(key, null);
  },
};

// ── прочее ────────────────────────────────────────────────────────────────────
export const ready = () => post('web_app_ready');
export const expand = () => post('web_app_expand');
export const requestTheme = () => post('web_app_request_theme');
export const backButton = (visible) => inTelegram && atLeast('6.1') && post('web_app_setup_back_button', { is_visible: Boolean(visible) });

/** Ссылка t.me внутри Telegram (выбор чата, чат по нику). Вне Telegram — обычный переход. */
export function openTelegramLink(url) {
  const a = new URL(url);
  if (!['t.me', 'telegram.me'].includes(a.hostname.toLowerCase()) || a.protocol !== 'https:') throw new Error('не ссылка Telegram');
  if (inTelegram) post('web_app_open_tg_link', { path_full: a.pathname + a.search });
  else window.open(a.href, '_blank', 'noopener');
}

/** Внешняя ссылка (Meet и т. п.) — во внешнем браузере. */
export function openLink(url) {
  const a = new URL(url);
  if (a.protocol !== 'https:' && a.protocol !== 'http:') throw new Error('ссылка не http(s)');
  if (inTelegram) post('web_app_open_link', { url: a.href });
  else window.open(a.href, '_blank', 'noopener');
}
