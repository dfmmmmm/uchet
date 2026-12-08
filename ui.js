// Мелочи интерфейса: элементы только через textContent (никакого innerHTML), окна снизу, всплывающие подсказки.

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = Boolean(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  return fill(el, ...kids);
}

/** Заменить содержимое: вложенные списки раскрываются, пустое (null, false) пропускается, строки — только текстом. */
export function fill(el, ...kids) {
  el.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false)
    .map((k) => (k instanceof Node ? k : document.createTextNode(String(k)))));
  return el;
}

export function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3000);
}

/** Окно снизу. Закрывается тапом мимо, Esc, кнопкой «Назад» Telegram и при смене экрана. */
export function sheet(...kids) {
  closeSheets();
  const back = h('div', { class: 'sheet-back', onclick: (e) => e.target === back && back.remove() },
    h('div', { class: 'sheet', role: 'dialog' }, ...kids));
  document.body.append(back);
  return () => back.remove();
}
export function closeSheets() {
  const open = document.querySelectorAll('.sheet-back');
  open.forEach((s) => s.remove());
  return open.length > 0;
}
if (typeof document !== 'undefined') document.addEventListener('keydown', (e) => e.key === 'Escape' && closeSheets());

/** Кнопка, которая на время действия выключена: второе нажатие не сделает дубль. */
export function action(label, cls, run) {
  const b = h('button', { class: `btn ${cls || ''}`, type: 'button' }, label);
  b.addEventListener('click', async () => {
    if (b.disabled) return;
    b.disabled = true;
    try {
      await run(b);
    } catch (e) {
      toast(e.message || 'Не получилось.');
    } finally {
      b.disabled = false;
    }
  });
  return b;
}

/** В буфер обмена: обычный способ, иначе — через выделение текста. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const ta = h('textarea', { readonly: true, class: 'offscreen' }, text);
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (err) {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
