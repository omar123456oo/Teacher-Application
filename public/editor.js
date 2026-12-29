import { t, tx } from './i18n.js';

// An editing form for a module. It changes the given object directly.
const make = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
};

const FIELDS = {
  roles: { item: { name: 'both', can: 'both' }, title: (x) => tx(x.name) },
  workflow: { item: 'both', title: tx },
  features: { item: { name: 'both', howTo: 'both', steps: 'steps' }, title: (x) => tx(x.name) },
  rules: { item: { text: 'both' }, title: (x) => tx(x.text) },
  fields: {
    item: { name: 'code', label: 'both', required: 'required', needsConfirmation: 'check', type: 'text', meaning: 'both', effect: 'both', validation: 'both', example: 'text' },
    title: (x) => tx(x.label) || x.name,
  },
};
const LABELS = {
  name: 'editName', can: 'editCan', howTo: 'editHowTo', steps: 'editSteps', text: 'editText', label: 'editLabel', code: 'editCode',
  required: 'required', needsConfirmation: 'confirm', type: 'type', meaning: 'meaning', effect: 'effect', validation: 'validation', example: 'example', purpose: 'editPurpose',
};

const blankBoth = () => ({ ar: '', en: '' });
const blank = (shape) => (shape === 'both' ? blankBoth() : Object.fromEntries(Object.entries(shape).map(([k, kind]) =>
  [k, kind === 'both' ? blankBoth() : kind === 'steps' ? [] : kind === 'check' ? false : kind === 'required' ? 'unknown' : ''])));

export function createEditor(mod, onChange) {
  const text = (value, set, props = {}) => {
    const box = make('textarea', { rows: 1, value: value || '', maxLength: 2000, ...props });
    box.oninput = () => { set(box.value); onChange(); };
    return box;
  };
  const both = (value) => make('div', { className: 'pair' },
    text(value.ar, (v) => { value.ar = v; }, { dir: 'rtl', lang: 'ar', placeholder: 'عربي', ariaLabel: 'عربي' }),
    text(value.en, (v) => { value.en = v; }, { dir: 'ltr', lang: 'en', placeholder: 'English', ariaLabel: 'English' }));
  const row = (label, control) => make('div', { className: 'edit-row', role: 'group', ariaLabel: label }, make('span', { textContent: label }), control);

  // The buttons that move or remove one item of a list.
  const tools = (list, i, redraw) => {
    const button = (key, sign, act, disabled = false) => make('button', {
      type: 'button', className: 'quiet tool', textContent: sign, title: t(key), ariaLabel: t(key), disabled,
      onclick: (e) => { e.preventDefault(); act(); onChange(); redraw(); },
    });
    return make('span', { className: 'tools' },
      button('moveUp', '↑', () => list.splice(i - 1, 0, ...list.splice(i, 1)), i === 0),
      button('moveDown', '↓', () => list.splice(i + 1, 0, ...list.splice(i, 1)), i === list.length - 1),
      button('remove', '×', () => list.splice(i, 1)));
  };

  // Plain lines of text in both languages.
  function lines(list) {
    const holder = make('div', { className: 'lines' });
    const draw = (focus) => {
      holder.replaceChildren(...list.map((value, i) => make('div', { className: 'line' }, both(value), tools(list, i, draw))),
        make('button', { type: 'button', className: 'quiet small', textContent: t('add'), onclick: () => { list.push(blankBoth()); onChange(); draw(true); } }));
      if (focus === true) holder.querySelector('.line:last-of-type textarea')?.focus();
    };
    draw();
    return holder;
  }

  function control(item, key, kind) {
    if (kind === 'both') { item[key] ||= blankBoth(); return both(item[key]); }
    if (kind === 'steps') { item[key] ||= []; return lines(item[key]); }
    if (kind === 'check') return make('input', { type: 'checkbox', checked: item[key], onchange: (e) => { item[key] = e.target.checked; onChange(); } });
    if (kind === 'required') {
      const select = make('select', { onchange: () => { item[key] = select.value; onChange(); } },
        ...[['yes', 'required'], ['no', 'optional'], ['unknown', 'unknown']].map(([value, k]) => make('option', { value, textContent: t(k), selected: item[key] === value })));
      return select;
    }
    return text(item[key], (v) => { item[key] = v; }, { dir: kind === 'code' ? 'ltr' : 'auto' });
  }

  function group(name) {
    const { item: shape, title } = FIELDS[name];
    mod[name] ||= [];
    const list = mod[name];
    const heading = make('h3');
    const body = make('div');
    const draw = (openLast) => {
      heading.textContent = `${t(name)} (${list.length})`;
      const items = shape === 'both' ? [lines(list)] : list.map((item, i) => {
        const caption = make('span', { className: 'field-name', textContent: title(item) || t('newItem') });
        const fold = make('details', { className: 'fold', open: openLast === true && i === list.length - 1 },
          make('summary', {}, caption, tools(list, i, draw)),
          ...Object.entries(shape).map(([key, kind]) => row(t(LABELS[kind === 'code' ? 'code' : key]), control(item, key, kind))));
        fold.oninput = () => { caption.textContent = title(item) || t('newItem'); };
        return fold;
      });
      body.replaceChildren(...items, ...(shape === 'both' ? [] : [make('button', {
        type: 'button', className: 'quiet small', textContent: t('add'), onclick: () => { list.push(blank(shape)); onChange(); draw(true); },
      })]));
      if (openLast === true) body.querySelector('details:last-of-type textarea')?.focus();
    };
    draw();
    return make('section', { className: 'block' }, heading, body);
  }

  mod.name ||= blankBoth();
  mod.purpose ||= blankBoth();
  return make('div', { className: 'editor' },
    row(t('editName'), both(mod.name)), row(t('editPurpose'), both(mod.purpose)), ...Object.keys(FIELDS).map(group));
}
