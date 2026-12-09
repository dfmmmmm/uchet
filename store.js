// Хранение у репетитора: CloudStorage Telegram — до 1024 ключей, значение до 4096 знаков, ключ из A-Za-z0-9_-.
// Данные делятся на «корзины»: настройки, ученики с пакетами, уроки и отчёты по месяцам. Правка переписывает
// только изменённые корзины. Корзина пишется атомарно: сначала куски нового поколения, потом заголовок, потом
// старые куски удаляются — обрыв посередине оставляет прежние данные целыми (К9). Перед записью сверяются
// заголовки: если другое устройство успело записать своё, сохранение не затирает его, а просит обновить.
import { CONSENT_VERSION, emptyState, STATUS } from './rules.js';

export const LIMITS = { keys: 1024, value: 4096, key: 128 };
export const CHUNK = 4000;
const KEY_RE = /^[A-Za-z0-9_-]{1,128}$/;
const BATCH = 64;

export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // conflict | full | corrupt | io | timeout | unsupported
  }
}

/** Куски не длиннее size знаков UTF-16; суррогатная пара (эмодзи) не разрывается. */
export function split(str, size = CHUNK) {
  const out = [];
  let i = 0;
  while (i < str.length) {
    let j = Math.min(i + size, str.length);
    if (j < str.length) {
      const c = str.charCodeAt(j - 1);
      if (c >= 0xd800 && c <= 0xdbff) j -= 1;
    }
    out.push(str.slice(i, j));
    i = j;
  }
  return out.length ? out : [''];
}

const monthKey = (ts) => {
  const d = new Date(ts * 1000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const ORDER = (b) => (b === 'cfg' ? 0 : b === 'stu' ? 1 : 2); // счётчик номеров — первым, ученики — до уроков

/** Состояние → корзины (имя → JSON). */
export function toBuckets(state) {
  const m = new Map();
  m.set('cfg', JSON.stringify({ v: state.v, cfg: state.cfg }));
  m.set('stu', JSON.stringify({ students: state.students, packages: state.packages }));
  for (const [list, field, prefix] of [[state.lessons, 'start', 'L'], [state.reports, 'at', 'R']]) {
    const groups = new Map();
    for (const x of list) {
      const k = prefix + monthKey(x[field]);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(x);
    }
    for (const [k, v] of groups) m.set(k, JSON.stringify(v.sort((a, b) => a.id - b.id)));
  }
  return m;
}

export function fromBuckets(m) {
  const head = JSON.parse(m.get('cfg'));
  const stu = m.has('stu') ? JSON.parse(m.get('stu')) : {};
  const state = { v: head.v, cfg: head.cfg, students: stu.students, packages: stu.packages, lessons: [], reports: [] };
  for (const [k, v] of m) {
    if (/^L\d{6}$/.test(k)) state.lessons.push(...JSON.parse(v));
    else if (/^R\d{6}$/.test(k)) state.reports.push(...JSON.parse(v));
  }
  return normalize(state);
}

const isInt = (x) => Number.isInteger(x) && x >= 0;
const str = (x, d = '') => (typeof x === 'string' ? x : d);

/**
 * Проверка и починка формы данных (при загрузке и из файла копии): лишние поля отбрасываются, недостающие
 * заполняются; записи без ученика (обрыв записи между корзинами) убираются; счётчик номеров — больше любого номера.
 */
export function normalize(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== 1 || !raw.cfg || typeof raw.cfg !== 'object') throw new StoreError('corrupt', 'не похоже на данные учёта');
  for (const k of ['students', 'packages', 'lessons', 'reports']) if (!Array.isArray(raw[k])) throw new StoreError('corrupt', 'не похоже на данные учёта');
  const base = emptyState(str(raw.cfg.tz, 'UTC'));
  const c = raw.cfg;
  const cfg = {
    ...base.cfg,
    name: str(c.name), address: str(c.address), contact: str(c.contact),
    minutes: [30, 45, 60, 90, 120].includes(c.minutes) ? c.minutes : base.cfg.minutes,
    cancelHours: isInt(c.cancelHours) && c.cancelHours <= 72 ? c.cancelHours : base.cfg.cancelHours,
    keepMonths: isInt(c.keepMonths) && c.keepMonths >= 1 && c.keepMonths <= 36 ? c.keepMonths : base.cfg.keepMonths,
    backupAt: isInt(c.backupAt) ? c.backupAt : 0,
    next: isInt(c.next) ? c.next : 1,
  };
  const seen = new Set();
  const uniq = (x) => isInt(x.id) && x.id > 0 && !seen.has(x.id) && seen.add(x.id);
  const students = raw.students.filter((x) => x && uniq(x) && typeof x.name === 'string' && x.name).map((x) => ({
    id: x.id, name: x.name, parent: str(x.parent), child: str(x.child), link: str(x.link),
    remind: ['parent', 'child', 'both'].includes(x.remind) && x.child ? x.remind : 'parent', gradeChild: Boolean(x.gradeChild),
    // v — редакция текста согласия; у отметок до появления редакций — 1.
    consent: x.consent && isInt(x.consent.at) && ['parent', 'self'].includes(x.consent.by)
      ? { at: x.consent.at, by: x.consent.by, v: isInt(x.consent.v) && x.consent.v >= 1 && x.consent.v <= CONSENT_VERSION ? x.consent.v : 1 } : null,
    created: isInt(x.created) ? x.created : 0,
  }));
  const sids = new Set(students.map((x) => x.id));
  const own = (x) => x && uniq(x) && sids.has(x.sid);
  const packages = raw.packages.filter((x) => own(x) && Number.isInteger(x.size) && x.size >= 1 && x.size <= 100 && isInt(x.at))
    .map((x) => ({ id: x.id, sid: x.sid, size: x.size, at: x.at }));
  const statuses = new Set(Object.values(STATUS));
  const lessons = raw.lessons.filter((x) => own(x) && isInt(x.start) && Number.isInteger(x.min) && x.min > 0 && statuses.has(x.st))
    .map((x) => ({ id: x.id, sid: x.sid, start: x.start, min: x.min, st: x.st, at: isInt(x.at) ? x.at : 0 }));
  const lids = new Set(lessons.map((x) => x.id));
  const reports = raw.reports.filter((x) => own(x) && isInt(x.at)).map((x) => ({
    id: x.id, sid: x.sid, lid: lids.has(x.lid) ? x.lid : 0, at: x.at, topic: str(x.topic), grade: str(x.grade), note: str(x.note),
    hw: str(x.hw), due: isInt(x.due) ? x.due : 0, good: str(x.good), repeat: str(x.repeat),
    sent: isInt(x.sent) ? x.sent : 0,
  }));
  for (const list of [students, packages, lessons, reports]) for (const x of list) cfg.next = Math.max(cfg.next, x.id + 1);
  return { v: 1, cfg, students, packages, lessons, reports };
}

async function getMany(a, keys) {
  const out = {};
  const parts = [];
  for (let i = 0; i < keys.length; i += BATCH) parts.push(keys.slice(i, i + BATCH));
  for (const got of await Promise.all(parts.map((p) => a.get(p)))) {
    for (const [k, v] of Object.entries(got || {})) if (typeof v === 'string' && v !== '') out[k] = v; // нет ключа — пустая строка
  }
  return out;
}
async function inParallel(items, n, f) {
  for (let i = 0; i < items.length; i += n) await Promise.all(items.slice(i, i + n).map(f));
}

export class Store {
  constructor(adapter) {
    this.a = adapter;
    this.gens = new Map(); // корзина → поколение
    this.counts = new Map(); // корзина → число кусков
    this.saved = new Map(); // корзина → записанный JSON
    this.keys = new Set();
    this.orphans = [];
  }

  /** Всё за один проход: список ключей, затем значения пачками параллельно (К10). Пусто — null. */
  async load() {
    const keys = await this.a.keys();
    const values = await getMany(this.a, keys);
    const buckets = new Map();
    const gens = new Map();
    const counts = new Map();
    const used = new Set();
    for (const k of keys) {
      if (!k.startsWith('h_') || !(k in values)) continue;
      const b = k.slice(2);
      const m = /^(\d+):(\d+)$/.exec(values[k]);
      if (!m) throw new StoreError('corrupt', `испорчен заголовок ${b}`);
      const gen = +m[1];
      const n = +m[2];
      let text = '';
      for (let i = 0; i < n; i++) {
        const ck = `c_${b}_${gen}_${i}`;
        if (!(ck in values)) throw new StoreError('corrupt', `не хватает части данных ${b}`);
        text += values[ck];
        used.add(ck);
      }
      used.add(k);
      buckets.set(b, text);
      gens.set(b, gen);
      counts.set(b, n);
    }
    this.keys = new Set(keys);
    this.orphans = keys.filter((k) => !used.has(k)); // куски недописанных или старых поколений
    this.gens = gens;
    this.counts = counts;
    if (!buckets.has('cfg')) {
      this.saved = new Map();
      return null;
    }
    let state;
    try {
      state = fromBuckets(buckets);
    } catch (e) {
      throw e instanceof StoreError ? e : new StoreError('corrupt', 'данные не читаются');
    }
    this.saved = buckets;
    return state;
  }

  /** Уборка осиротевших кусков (К8: удалённое не должно оставаться в хранилище). */
  async gc() {
    if (!this.orphans.length) return;
    const list = this.orphans;
    this.orphans = [];
    await this.a.remove(list);
    list.forEach((k) => this.keys.delete(k));
  }

  /** Записать изменённые корзины. Вернёт true, если что-то записано. */
  async save(state) {
    const next = toBuckets(state);
    const changed = [...next.keys()].filter((b) => this.saved.get(b) !== next.get(b)).sort((x, y) => ORDER(x) - ORDER(y) || x.localeCompare(y));
    const gone = [...this.saved.keys()].filter((b) => !next.has(b));
    if (!changed.length && !gone.length) return false;
    const touched = [...changed, ...gone];
    const now = await getMany(this.a, touched.map((b) => `h_${b}`));
    for (const b of touched) {
      const v = now[`h_${b}`];
      const g = v ? +v.split(':')[0] : null;
      if (g !== (this.gens.has(b) ? this.gens.get(b) : null)) throw new StoreError('conflict', 'данные изменились на другом устройстве');
    }
    const plan = changed.map((b) => ({ b, gen: (this.gens.get(b) || 0) + 1, parts: split(next.get(b)) }));
    const adding = plan.reduce((n, p) => n + p.parts.length + (this.gens.has(p.b) ? 0 : 1), 0);
    if (this.keys.size + adding > LIMITS.keys) throw new StoreError('full', 'хранилище Telegram заполнено');
    for (const p of plan) {
      const chunks = p.parts.map((v, i) => [`c_${p.b}_${p.gen}_${i}`, v]);
      await inParallel(chunks, 8, ([k, v]) => this.a.set(k, v));
      chunks.forEach(([k]) => this.keys.add(k));
      await this.a.set(`h_${p.b}`, `${p.gen}:${p.parts.length}`);
      this.keys.add(`h_${p.b}`);
      const old = this.gens.has(p.b) ? Array.from({ length: this.counts.get(p.b) }, (_, i) => `c_${p.b}_${this.gens.get(p.b)}_${i}`) : [];
      this.gens.set(p.b, p.gen);
      this.counts.set(p.b, p.parts.length);
      this.saved.set(p.b, next.get(p.b));
      if (old.length) await this.drop(old);
    }
    for (const b of gone) {
      const old = Array.from({ length: this.counts.get(b) || 0 }, (_, i) => `c_${b}_${this.gens.get(b)}_${i}`);
      await this.drop([`h_${b}`]); // сначала заголовок: без него куски уже ничего не значат
      this.gens.delete(b);
      this.counts.delete(b);
      this.saved.delete(b);
      await this.drop(old);
    }
    return true;
  }

  async drop(keys) {
    if (!keys.length) return;
    await this.a.remove(keys);
    keys.forEach((k) => this.keys.delete(k));
  }

  /** Стереть всё (настройки → «Стереть все данные»). */
  async wipe() {
    const keys = await this.a.keys();
    if (keys.length) await this.a.remove(keys);
    this.keys = new Set();
    this.gens = new Map();
    this.counts = new Map();
    this.saved = new Map();
    this.orphans = [];
  }

  /** Заменить всё (восстановление из копии): записать заново и убрать всё прежнее. */
  async replace(state) {
    await this.wipe();
    await this.save(state);
  }

  usage() {
    return { keys: this.keys.size, chars: [...this.saved.values()].reduce((n, v) => n + v.length, 0) };
  }
}

/**
 * Очередь сохранения: экран обновляется сразу, запись идёт фоном, одна за раз; если за время записи
 * данные снова поменялись — пишется самое свежее. Сбой — статус «не сохранено» и повтор (К9).
 */
export class Saver {
  constructor(store, onStatus = () => {}) {
    this.store = store;
    this.onStatus = onStatus;
    this.latest = null;
    this.failed = null;
    this.running = false;
    this.waiters = [];
  }

  request(state) {
    this.latest = state;
    this.failed = null;
    if (!this.running) this.run();
    return this.idle();
  }

  retry() {
    if (this.failed) this.request(this.failed);
    return this.idle();
  }

  idle() {
    return this.running ? new Promise((r) => this.waiters.push(r)) : Promise.resolve(!this.failed);
  }

  async run() {
    this.running = true;
    this.onStatus('saving');
    while (this.latest) {
      const st = this.latest;
      this.latest = null;
      try {
        await this.store.save(st);
      } catch (e) {
        this.failed = this.latest || st;
        this.latest = null;
        this.onStatus('error', e);
        break;
      }
    }
    this.running = false;
    if (!this.failed) this.onStatus('saved');
    const ok = !this.failed;
    this.waiters.splice(0).forEach((r) => r(ok));
  }
}

// ── резервная копия файлом (К11) ─────────────────────────────────────────────
export const BACKUP_FORMAT = 'tutor-m1-backup';

export function exportBackup(state, now) {
  return JSON.stringify({ format: BACKUP_FORMAT, v: 1, at: now, state });
}

/** Разобрать копию. Испорченная — понятная ошибка, текущие данные не трогаются. */
export function parseBackup(text) {
  let doc;
  try {
    doc = JSON.parse(String(text).trim());
  } catch (e) {
    throw new StoreError('corrupt', 'Файл повреждён или это не копия учёта.');
  }
  if (!doc || doc.format !== BACKUP_FORMAT || doc.v !== 1) throw new StoreError('corrupt', 'Это не копия учёта репетитора.');
  try {
    return { at: isInt(doc.at) ? doc.at : 0, state: normalize(doc.state) };
  } catch (e) {
    throw new StoreError('corrupt', 'Копия повреждена: данные не читаются.');
  }
}

// ── хранилища ────────────────────────────────────────────────────────────────
/** В памяти, с теми же ограничениями, что CloudStorage; для тестов — сбои по счётчику вызовов. */
export class MemoryAdapter {
  constructor() {
    this.map = new Map();
    this.calls = 0;
    this.failAt = Infinity;
    this.peak = 0;
  }

  tick() {
    this.calls += 1;
    if (this.calls >= this.failAt) throw new StoreError('io', 'нет связи');
  }

  async keys() {
    this.tick();
    return [...this.map.keys()];
  }

  async get(keys) {
    this.tick();
    const out = {};
    for (const k of keys) out[k] = this.map.has(k) ? this.map.get(k) : '';
    return out;
  }

  async set(k, v) {
    this.tick();
    if (!KEY_RE.test(k)) throw new StoreError('io', `ключ не по правилам Telegram: ${k}`);
    if (typeof v !== 'string' || v.length > LIMITS.value) throw new StoreError('io', `значение длиннее ${LIMITS.value} знаков`);
    if (!this.map.has(k) && this.map.size >= LIMITS.keys) throw new StoreError('full', 'больше 1024 ключей');
    this.map.set(k, v);
    this.peak = Math.max(this.peak, this.map.size);
  }

  async remove(keys) {
    this.tick();
    keys.forEach((k) => this.map.delete(k));
  }
}

/** Показ в обычном браузере: те же правила, данные — в localStorage этого браузера (только выдуманные). */
export class LocalAdapter extends MemoryAdapter {
  constructor(prefix = 'tutor-demo:') {
    super();
    this.prefix = prefix;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith(prefix)) this.map.set(k.slice(prefix.length), localStorage.getItem(k));
    }
  }

  async set(k, v) {
    await super.set(k, v);
    localStorage.setItem(this.prefix + k, v);
  }

  async remove(keys) {
    await super.remove(keys);
    keys.forEach((k) => localStorage.removeItem(this.prefix + k));
  }
}

/** CloudStorage Telegram через свой мост (tg.js). */
export class CloudAdapter {
  constructor(tg) {
    this.tg = tg;
  }

  async keys() {
    const r = await this.tg.invoke('getStorageKeys', {});
    return Array.isArray(r) ? r : [];
  }

  async get(keys) {
    if (!keys.length) return {};
    const r = await this.tg.invoke('getStorageValues', { keys });
    return r && typeof r === 'object' ? r : {};
  }

  async set(key, value) {
    await this.tg.invoke('saveStorageValue', { key, value });
  }

  async remove(keys) {
    if (keys.length) await this.tg.invoke('deleteStorageValues', { keys });
  }
}
