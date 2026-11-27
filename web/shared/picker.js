// A searchable picker: a sheet that slides up on phones and a panel on
// larger screens. Grouped list, live search (ignores accents and case), an
// optional action at the top (such as "use my location"), keyboard and
// touch friendly. Used for choosing a city and choosing an earthquake.

let styled = false;

const CSS = `
.pk-backdrop { position: fixed; inset: 0; z-index: 50; background: rgba(10, 12, 14, 0.45); display: flex; align-items: flex-end; justify-content: center; }
.pk-sheet { background: var(--paper, var(--bg, #f3f4f1)); color: var(--ink, #16191b); width: 100%; max-width: 520px; height: min(82vh, 720px); height: min(82svh, 720px); display: flex; flex-direction: column; border-top: 1px solid var(--rule, #d3d8d0); border-radius: 10px 12px 0 0; padding-bottom: env(safe-area-inset-bottom); animation: pk-up 0.18s ease-out; }
@keyframes pk-up { from { transform: translateY(32px); } to { transform: none; } }
@media (prefers-reduced-motion: reduce) { .pk-sheet { animation: none; } }
@media (min-width: 700px) { .pk-backdrop { align-items: center; } .pk-sheet { height: min(78vh, 640px); border: 1px solid var(--rule, #d3d8d0); border-radius: 6px 8px 6px 7px; } }
.pk-head { display: flex; align-items: center; gap: 10px; padding: 14px 16px 8px; }
.pk-head h2 { margin: 0; font-size: 17px; flex: 1; }
.pk-close { border: 0; background: none; color: var(--ink-2, #4a5157); width: 36px; height: 36px; border-radius: 4px; cursor: pointer; display: grid; place-items: center; }
.pk-search { margin: 0 16px 8px; height: 44px; border: 1px solid var(--rule, #d3d8d0); border-radius: 4px; background: var(--paper-2, transparent); color: inherit; padding: 0 12px; font: inherit; font-size: 16px; }
.pk-action { margin: 4px 16px 6px; display: flex; align-items: center; gap: 12px; padding: 12px; border: 1px solid var(--rule, #d3d8d0); border-radius: 5px 4px 6px 4px; background: none; color: inherit; text-align: start; cursor: pointer; font: inherit; }
.pk-action b { display: block; font-size: 15px; }
.pk-action span { display: block; font-size: 13px; color: var(--ink-3, #7b838a); }
.pk-action svg { flex: none; color: var(--p, #d23b2e); }
.pk-list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 0 10px; overscroll-behavior: contain; }
.pk-group { font-size: 12px; color: var(--ink-3, #7b838a); padding: 12px 16px 4px; position: sticky; top: 0; background: var(--paper, var(--bg, #f3f4f1)); }
.pk-item { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; width: 100%; padding: 11px 16px; border: 0; border-bottom: 1px solid var(--rule, #d3d8d0); background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
.pk-item:hover, .pk-item:focus-visible { background: var(--paper-2, rgba(0,0,0,0.04)); outline: none; }
.pk-item.selected { font-weight: 650; }
.pk-item small { color: var(--ink-3, #7b838a); font-size: 13px; white-space: nowrap; }
.pk-empty { padding: 18px 16px; color: var(--ink-3, #7b838a); }
`;

const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const PIN = '<svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M11 20.2c-.4-.5-6.3-6.6-6.3-11A6.3 6.3 0 0 1 11 2.9a6.3 6.3 0 0 1 6.3 6.3c0 4.4-5.9 10.5-6.3 11Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="11" cy="9.1" r="2.3" fill="currentColor"/></svg>';
const X = '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3.5 3.6 14.4 14.5M14.5 3.5 3.6 14.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

/**
 * groups: [{ label, items: [{ id, label, sub, keywords }] }]
 * (keywords: extra text the search matches but the list doesn't show)
 * action: { label, sub, onClick } shown above the list (optional)
 * Returns a function that closes the picker.
 */
export function openPicker({ title, placeholder, groups, selected = null, action = null, closeLabel = 'Close', emptyLabel = 'Nothing matches.', onPick }) {
  if (!styled) {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    styled = true;
  }
  const back = document.createElement('div');
  back.className = 'pk-backdrop';
  back.innerHTML = `<div class="pk-sheet" role="dialog" aria-modal="true">
    <div class="pk-head"><h2></h2><button type="button" class="pk-close">${X}</button></div>
    <input class="pk-search" type="search" autocomplete="off" spellcheck="false">
    ${action ? `<button type="button" class="pk-action">${PIN}<div><b></b><span></span></div></button>` : ''}
    <div class="pk-list"></div></div>`;
  const sheet = back.firstElementChild;
  sheet.setAttribute('aria-label', title);
  back.querySelector('h2').textContent = title;
  back.querySelector('.pk-close').setAttribute('aria-label', closeLabel);
  const input = back.querySelector('.pk-search');
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  if (action) {
    back.querySelector('.pk-action b').textContent = action.label;
    back.querySelector('.pk-action span').textContent = action.sub || '';
  }
  const list = back.querySelector('.pk-list');

  const close = () => {
    back.remove();
    document.removeEventListener('keydown', onKey);
    document.body.style.overflow = '';
  };
  const pick = (id) => {
    close();
    onPick(id);
  };

  const render = () => {
    const q = fold(input.value.trim());
    list.innerHTML = '';
    let shown = 0;
    for (const g of groups) {
      const items = g.items.filter((it) => !q || fold(`${it.label} ${it.sub || ''} ${it.keywords || ''} ${g.label}`).includes(q));
      if (!items.length) continue;
      if (g.label) {
        const h = document.createElement('div');
        h.className = 'pk-group';
        h.textContent = g.label;
        list.appendChild(h);
      }
      for (const it of items) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `pk-item${it.id === selected ? ' selected' : ''}`;
        b.dataset.id = it.id;
        const name = document.createElement('span');
        name.textContent = it.label;
        b.appendChild(name);
        if (it.sub) {
          const s = document.createElement('small');
          s.textContent = it.sub;
          b.appendChild(s);
        }
        list.appendChild(b);
        shown++;
      }
    }
    if (!shown) {
      const e = document.createElement('div');
      e.className = 'pk-empty';
      e.textContent = emptyLabel;
      list.appendChild(e);
    }
  };

  const onKey = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter' && document.activeElement === input) {
      const first = list.querySelector('.pk-item');
      if (first) pick(first.dataset.id);
    }
  };

  back.addEventListener('click', (e) => {
    if (e.target === back) close();
    const item = e.target.closest('.pk-item');
    if (item) pick(item.dataset.id);
  });
  back.querySelector('.pk-close').addEventListener('click', close);
  if (action) {
    back.querySelector('.pk-action').addEventListener('click', () => {
      close();
      action.onClick();
    });
  }
  input.addEventListener('input', () => {
    render();
    list.scrollTop = 0;
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(back);
  document.body.style.overflow = 'hidden';
  render();
  // Phones: don't pop the keyboard over the list; desktops: type straight away.
  if (matchMedia('(pointer: fine)').matches) input.focus();
  const sel = list.querySelector('.pk-item.selected');
  if (sel) sel.scrollIntoView({ block: 'center' });
  return close;
}
