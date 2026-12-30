import { t, tx, lang, other, message, translatePage } from './i18n.js';
import { createPlayer } from './player.js';
import { createEditor } from './editor.js';
import './intro.js';
import './scene.js';

const $ = (selector) => document.querySelector(selector);
const root = document.documentElement;
const TABS = ['learn', 'guide', 'video', 'chat', 'practice', 'progress'];
const REQUIRED = { yes: 'required', no: 'optional', unknown: 'unknown' };

const state = {
  ai: false, modules: [], drafts: [], mod: null, tab: 'learn', draftId: null,
  figures: [], guide: null, videos: [], part: 'overview', voice: '', video: null, chats: new Map(), result: null, player: null, edit: null,
};

// All content goes in through textContent, so model output is never parsed as HTML.
function el(tag, props = {}, ...children) {
  const { data, attrs, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  Object.assign(node.dataset, data);
  for (const [name, value] of Object.entries(attrs || {})) node.setAttribute(name, value);
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}

// Text in the page language, with the other language under it.
const both = (value, tag = 'div') => [
  el(tag, { textContent: tx(value) }),
  value?.[lang()] && value?.[other()]
    ? el('div', { className: 'second', lang: other(), dir: 'auto', textContent: value[other()] }) : null,
];

// The page numbers steps itself, so a number written in the text would show twice.
const plain = (text) => (text || '').replace(/^\s*[\d\u0660-\u0669]+\s*[.):-]\s+/, '');
const step = (value) => ({ ar: plain(value.ar), en: plain(value.en) });

async function api(url, options) {
  const res = await fetch(url, options);
  const body = await res.json().catch(() => ({}));
  // A slow answer starts as 200 before it is known to have failed.
  if (!res.ok || body?.error) throw new Error(message(body?.error || `HTTP ${res.status}`));
  return body;
}
const post = (url, data = {}) =>
  api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
const urlOf = (path = '', id = state.mod.id) => `api/modules/${id}${path}`;

let toastTimer;
function toast(text, kind = 'error', action = null) {
  clearTimeout(toastTimer);
  Object.assign($('#toast'), { textContent: text, className: kind, hidden: !text });
  if (action) $('#toast').append(el('button', { className: 'small', textContent: action[0], onclick: () => { $('#toast').hidden = true; action[1](); } }));
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, action ? 20000 : 9000);
}

// Which agent is working, resting or ready.
let agentsAt = 0;
async function loadAgents() {
  agentsAt = Date.now();
  const list = await api('api/agents').catch(() => []);
  const active = list.find((a) => a.state === 'working');
  $('#busy-agent').textContent = active ? `Agent ${active.number}: ${active.model}` : '';
  const why = (a) => t(a.reason === 'missing' ? 'missing404' : a.reason);
  const back = (s) => (s < 90 ? t('seconds', { n: s }) : t('minutes', { n: Math.round(s / 60) }));
  $('#agent-list').replaceChildren(...list.map((a) => el('li', { className: a.state },
    el('strong', { dir: 'ltr', textContent: a.model }),
    el('span', { textContent: a.state !== 'resting' ? t(a.state) : a.reason === 'missing' ? why(a) : t('resting', { why: why(a), n: back(a.seconds) }) }),
    a.weak ? el('small', { textContent: t('weakAgent') }) : null)));
}
const doneBy = (agent) => (agent ? el('p', { className: 'soft', textContent: t('doneBy', { n: agent.number, model: agent.model }) }) : null);

// Several long tasks can run at once; the bar shows the latest one.
const running = [];
setInterval(() => {
  const job = running.at(-1);
  if (job && Date.now() - agentsAt > 1500) loadAgents();
  if (job) $('#busy-time').textContent = t('seconds', { n: Math.round((Date.now() - job.since) / 1000) });
}, 500);
function showBusy() {
  $('#busy').hidden = !running.length;
  $('#busy-text').textContent = running.length ? t(running.at(-1).label) : '';
  if (!running.length) { $('#busy-time').textContent = ''; $('#busy-agent').textContent = ''; }
}
async function run(button, label, task) {
  const job = { label, since: Date.now() };
  running.push(job);
  if (button) button.disabled = true;
  showBusy();
  try {
    await task();
  } catch (err) {
    if (err.name !== 'AbortError') toast(err.message);
  } finally {
    running.splice(running.indexOf(job), 1);
    if (button) button.disabled = false;
    showBusy();
  }
}

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// Animates between the page before and after `change`. `kind` selects the animation in style.css.
function transition(kind, change) {
  if (!document.startViewTransition || calm()) { change(); return Promise.resolve(); }
  root.dataset.motion = kind;
  const view = document.startViewTransition(change);
  view.finished.finally(() => { if (root.dataset.motion === kind) delete root.dataset.motion; });
  return view.ready.catch(() => {});
}

/* Side panel */

function renderSide() {
  const item = (m, current, onclick) => el('li', {}, el('button', {
    textContent: tx(m.name), onclick, attrs: current ? { 'aria-current': 'true' } : {},
  }));
  $('#modules').replaceChildren(...state.modules.map((m) =>
    item(m, state.mod?.id === m.id, () => openModule(m.id).catch((e) => toast(e.message)))));
  $('#known-names').replaceChildren(...state.modules.map((m) => el('option', { value: tx(m.name) })));
  $('#drafts-box').hidden = !state.drafts.length;
  $('#drafts').replaceChildren(...state.drafts.map((d) =>
    item(d, state.draftId === d.id, () => openDraft(d.id).catch((e) => toast(e.message)))));
  $('#status').textContent = t(state.ai ? 'aiOn' : 'aiOff');
  $('#status').classList.toggle('on', state.ai);
}

async function loadLists() {
  [state.modules, state.drafts] = await Promise.all([api('api/modules'), api('api/drafts')]);
  renderSide();
}

/* Module content, shared by the Learn tab and the draft preview */

const picture = (id, figures, { lazy = true } = {}) => {
  const figure = figures.find((f) => f.id === id);
  if (!figure) return null;
  const where = figure.page ? `${figure.file}, ${t('page')} ${figure.page}` : figure.file;
  const image = el('img', { src: urlOf(`/figures/${figure.id}`), alt: figure.caption || where, loading: lazy ? 'lazy' : 'eager' });
  return el('figure', {},
    el('button', { className: 'zoom', onclick: () => enlarge(image), attrs: { 'aria-label': figure.caption || where } }, image),
    el('figcaption', { dir: 'auto', textContent: figure.caption || where }));
};

function enlarge(image) {
  const dialog = el('dialog', { className: 'viewer', onclick: () => dialog.close(), onclose: () => dialog.remove() },
    el('img', { src: image.src, alt: image.alt }));
  document.body.append(dialog);
  dialog.showModal();
}

const videoButton = (part) => el('button', {
  className: 'quiet small', textContent: t('explainVideo'), onclick: () => explain(part),
});

const fact = (label, content) => (content ? el('div', { className: 'fact' }, el('dt', { textContent: t(label) }), el('dd', {}, content)) : null);
const factText = (value) => (tx(value) ? both(value) : null);

function fieldRow(f, withVideo) {
  return el('details', { className: 'fold field', data: { search: `${f.name} ${f.label.ar} ${f.label.en}`.toLowerCase() } },
    el('summary', {},
      el('span', { className: 'field-name' }, tx(f.label) || f.name),
      el('code', { textContent: f.name }),
      f.needsConfirmation ? el('span', { className: 'tag warn', textContent: t('confirm') }) : null,
      el('span', { className: `tag ${f.required}`, textContent: t(REQUIRED[f.required]) })),
    el('dl', {},
      fact('meaning', factText(f.meaning)), fact('effect', factText(f.effect)), fact('validation', factText(f.validation)),
      fact('type', f.type), fact('example', f.example && el('span', { dir: 'auto', textContent: f.example })),
      fact('source', f.source && el('span', { dir: 'auto', textContent: f.source }))),
    withVideo ? videoButton(`field:${f.name}`) : null);
}

function moduleContent(mod, { figures = [], withVideo = false } = {}) {
  const block = (key, ...content) => el('section', { className: 'block' }, el('h3', { textContent: t(key) }), ...content);
  const rows = mod.fields.map((f) => fieldRow(f, withVideo));
  const none = el('p', { className: 'soft', hidden: true, textContent: t('noField') });
  const search = el('input', {
    type: 'search', placeholder: t('findField'), ariaLabel: t('findField'),
    oninput: () => {
      const q = search.value.trim().toLowerCase();
      rows.forEach((r) => { r.hidden = !r.dataset.search.includes(q); });
      none.hidden = rows.some((r) => !r.hidden);
    },
  });
  return [
    mod.roles?.length ? block('roles', el('dl', { className: 'roles' }, mod.roles.map((r) =>
      el('div', {}, el('dt', { textContent: tx(r.name) }), el('dd', { textContent: tx(r.can) }))))) : null,
    mod.workflow.length ? block('workflow', el('ol', { className: 'flow' }, mod.workflow.map((s) => el('li', {}, both(step(s))))),
      withVideo ? videoButton('workflow') : null) : null,
    mod.features.length ? block('features', mod.features.map((f) => el('details', { className: 'fold feature' },
      el('summary', {}, el('span', { className: 'field-name' }, tx(f.name)), el('span', { className: 'soft', lang: other(), textContent: f.name[other()] })),
      both(f.howTo, 'p'),
      f.steps?.length ? el('ol', {}, f.steps.map((s) => el('li', {}, both(step(s))))) : null,
      picture(f.figure, figures),
      el('p', { className: 'soft', dir: 'auto', textContent: f.source }),
      withVideo ? videoButton(`feature:${f.name.en}`) : null))) : null,
    mod.rules?.length ? block('rules', el('ul', { className: 'rules' }, mod.rules.map((r) => el('li', {}, both(r.text))))) : null,
    mod.fields.length ? block('fields', search, rows, none) : null,
  ];
}

/* Drafts and editing */

// Asks before something that loses work. Resolves to true when confirmed.
function confirmFirst(question, action) {
  return new Promise((resolve) => {
    const dialog = el('dialog', { className: 'ask-first', onclose: () => { dialog.remove(); resolve(dialog.returnValue === 'yes'); } },
      el('p', { textContent: question }),
      el('form', { method: 'dialog', className: 'actions' },
        el('button', { value: 'no', className: 'quiet', textContent: t('cancel') }),
        el('button', { value: 'yes', className: 'primary danger', textContent: action })));
    document.body.append(dialog);
    dialog.showModal();
  });
}
const mayLeave = async () => {
  if (state.edit?.dirty && !await confirmFirst(t('loseChanges'), t('leave'))) return false;
  state.edit = null;
  return true;
};

function renderPreview() {
  const { data: draft } = state.edit;
  const unclear = (draft.fields || []).filter((f) => f.needsConfirmation);
  $('#preview').replaceChildren(el('div', { className: 'heading' }, el('h2', { textContent: tx(draft.name) }), both(draft.purpose, 'p')),
    ...(draft.agent?.weak ? [el('p', { className: 'notice', textContent: t('weakDraft') })] : []),
    ...[doneBy(draft.agent)].filter(Boolean),
    ...(unclear.length ? [el('div', { className: 'notice' }, el('strong', { textContent: t('toConfirm') }),
      el('p', { textContent: unclear.map((f) => tx(f.label) || f.name).join(lang() === 'ar' ? '، ' : ', ') }))] : []),
    ...moduleContent(draft).filter(Boolean));
}

// state.edit holds a draft waiting for approval, or a copy of an approved module being changed.
function renderEdit() {
  const { data, isDraft } = state.edit;
  $('#review-title').textContent = t(isDraft ? 'review' : 'editing');
  $('#review-text').textContent = t(isDraft ? 'reviewText' : 'editingText');
  $('#save').textContent = t(isDraft ? 'approve' : 'save');
  $('#cancel').hidden = isDraft;
  $('#discard').hidden = !isDraft;
  $('#review').classList.toggle('editing', !isDraft);
  if (isDraft) renderPreview(); else $('#preview').replaceChildren();
  let timer;
  $('#editor').replaceChildren(createEditor(data, () => {
    state.edit.dirty = true;
    clearTimeout(timer);
    if (isDraft) timer = setTimeout(() => { if (state.edit?.data === data) renderPreview(); }, 400);
  }));
}

function showEdit(edit) {
  state.edit = { dirty: false, ...edit };
  state.draftId = edit.isDraft ? edit.id : null;
  state.player?.destroy();
  state.player = null;
  transition('page', () => {
    $('#edit').open = !edit.isDraft;
    renderEdit();
    $('#review').hidden = false;
    $('#module').hidden = true;
    $('#welcome').hidden = true;
    renderSide();
  });
  window.scrollTo({ top: 0 });
}
async function openDraft(id) {
  if (!await mayLeave()) return;
  showEdit({ id, isDraft: true, data: await api(urlOf('/draft', id)) });
}

/* Module */

async function openModule(id, tab = 'learn') {
  if (!await mayLeave()) return;
  const [mod, figures, guide, videos] = await Promise.all([
    api(urlOf('', id)), api(urlOf('/figures', id)), api(urlOf('/guide', id)), api(urlOf('/videos', id))]);
  Object.assign(state, { mod, figures, guide, videos, tab, part: 'overview', video: null, result: null, draftId: null });
  await transition('page', () => {
    $('#review').hidden = true;
    $('#welcome').hidden = true;
    $('#module').hidden = false;
    renderSide();
    renderModule();
  });
}

function renderModule() {
  $('#title').textContent = tx(state.mod.name);
  $('#purpose').textContent = tx(state.mod.purpose);
  $('#tabs').replaceChildren($('#tabs .marker'), ...TABS.map((name) => el('button', {
    id: `tab-${name}`, textContent: t(name), onclick: () => showTab(name), data: { tab: name }, attrs: { role: 'tab' },
  })));
  renderPanel();
}

function moveMarker() {
  const active = $(`#tab-${state.tab}`);
  if (!active) return;
  $('#tabs').style.setProperty('--x', `${active.offsetLeft + 12}px`);
  $('#tabs').style.setProperty('--w', `${active.offsetWidth - 24}px`);
}

function renderPanel() {
  state.player?.destroy();
  state.player = null;
  document.querySelectorAll('#tabs button').forEach((b) => {
    b.ariaSelected = String(b.dataset.tab === state.tab);
    b.tabIndex = b.dataset.tab === state.tab ? 0 : -1;
  });
  moveMarker();
  $('#panel').setAttribute('aria-labelledby', `tab-${state.tab}`);
  $('#panel').className = state.tab;
  $('#panel').replaceChildren(...PANELS[state.tab]().flat(Infinity).filter(Boolean));
}

function showTab(name) {
  if (name === state.tab) return;
  const forward = TABS.indexOf(name) > TABS.indexOf(state.tab);
  state.tab = name;
  transition(forward ? 'forward' : 'back', renderPanel);
}

$('#tabs').onkeydown = (event) => {
  const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (!move) return;
  const next = TABS[(TABS.indexOf(state.tab) + move * (root.dir === 'rtl' ? -1 : 1) + TABS.length) % TABS.length];
  showTab(next);
  $(`#tab-${next}`).focus();
};

// Draws the result only if the person is still looking at the same module and tab.
const redrawIf = (id, tab) => { if (state.mod?.id === id && state.tab === tab && !state.edit) transition('page', renderPanel); };

const empty = (title, text, ...actions) => el('div', { className: 'empty' }, el('h3', { textContent: t(title) }), el('p', { textContent: t(text) }), ...actions);

const PANELS = {
  learn: () => moduleContent(state.mod, { figures: state.figures, withVideo: true }),
  guide: guidePanel,
  video: videoPanel,
  chat: chatPanel,
  practice: practicePanel,
  progress: progressPanel,
};

/* User guide */

function guidePanel() {
  const { mod, guide } = state;
  const make = el('button', { className: guide ? 'quiet' : 'primary', textContent: t(guide ? 'remakeGuide' : 'makeGuide') });
  make.onclick = () => run(make, 'guideMaking', async () => {
    const made = await post(urlOf('/guide', mod.id));
    if (state.mod?.id !== mod.id) return;
    state.guide = made;
    redrawIf(mod.id, 'guide');
  });
  if (!guide) return [empty('guideEmpty', 'guideEmptyText', make)];

  const section = (id, title, ...content) => ({ id, title, node: el('section', { id }, el('h3', { textContent: title }), ...content) });
  const show = (id) => picture(id, guide.figures, { lazy: false });
  const sections = [
    ...guide.sections.map((s, i) => section(`guide-${i}`, tx(s.title),
      tx(s.intro) ? el('p', { textContent: tx(s.intro) }) : null,
      show(s.figure),
      s.steps.length ? el('ol', { className: 'steps' }, s.steps.map((item) => el('li', {}, el('span', { textContent: tx(step(item.text)) }), show(item.figure)))) : null,
      s.tips.length ? el('div', { className: 'notice' }, el('strong', { textContent: t('tips') }),
        el('ul', {}, s.tips.map((tip) => el('li', { textContent: tx(tip) })))) : null)),
    guide.fields.length ? section('guide-fields', t('fieldTable'), el('div', { className: 'scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ['fields', 'meaning', 'required', 'example'].map((k) => el('th', { textContent: t(k) })))),
      el('tbody', {}, guide.fields.map((f) => el('tr', {},
        el('td', {}, el('strong', { textContent: tx(f.label) || f.name })),
        el('td', {}, el('div', { textContent: tx(f.meaning) }), tx(f.validation) ? el('div', { className: 'soft', textContent: tx(f.validation) }) : null),
        el('td', { textContent: t(REQUIRED[f.required]) }),
        el('td', { dir: 'auto', textContent: f.example }))))))) : null,
    guide.faq.length ? section('guide-faq', t('faq'), el('dl', { className: 'faq' }, guide.faq.map((q) =>
      el('div', {}, el('dt', { textContent: tx(q.question) }), el('dd', { textContent: tx(q.answer) }))))) : null,
    guide.moreFigures.some((id) => guide.figures.some((f) => f.id === id))
      ? section('guide-more', t('moreFigures'), el('div', { className: 'gallery' }, guide.moreFigures.map(show))) : null,
  ].filter(Boolean);

  return [
    el('div', { className: 'actions no-print' },
      el('button', { className: 'primary', textContent: t('savePdf'), onclick: () => printGuide() }), make),
    guide.agent?.weak ? el('p', { className: 'notice no-print', textContent: t('weakDraft') }) : null,
    guide.outdated ? el('p', { className: 'notice no-print', textContent: t('guideOld') }) : null,
    el('article', { className: 'book' },
      el('header', {}, el('h2', { textContent: tx(guide.title) || tx(mod.name) }), el('p', { textContent: tx(guide.intro) })),
      el('nav', { ariaLabel: t('contents') }, el('strong', { textContent: t('contents') }),
        el('ol', {}, sections.map((s) => el('li', {}, el('a', { href: `#${s.id}`, textContent: s.title }))))),
      sections.map((s) => s.node)),
  ];
}

async function printGuide() {
  await Promise.all([...document.querySelectorAll('.book img')].map((i) => i.decode().catch(() => {})));
  const title = document.title;
  document.title = `${tx(state.guide.title) || tx(state.mod.name)}`;
  window.print();
  document.title = title;
}

/* Videos */

function parts() {
  const { mod } = state;
  return [
    ['overview', t('overview')],
    ...(mod.workflow.length ? [['workflow', t('workflow')]] : []),
    ...mod.features.map((f) => [`feature:${f.name.en}`, tx(f.name), 'features']),
    ...mod.fields.map((f) => [`field:${f.name}`, tx(f.label) || f.name, 'fields']),
  ];
}
const partName = (part) => parts().find(([value]) => value === part)?.[1] || part;

// `selected` marks the option to show.
function options(list, selected) {
  const option = ([value, text]) => el('option', { value, textContent: text, selected: value === selected });
  return [
    ...list.filter(([, , group]) => !group).map(option),
    ...['features', 'fields'].map((group) => {
      const items = list.filter(([, , g]) => g === group);
      return items.length ? el('optgroup', { label: t(group) }, items.map(option)) : null;
    }),
  ];
}

// The language of the videos: the one chosen, or the language of the page.
const voiceLang = () => state.voice || lang();
const readyVideo = (part) => state.videos.find((v) => v.part === part && v.lang === voiceLang());

function explain(part) {
  state.part = part;
  state.video = readyVideo(part) || null;
  showTab('video');
  if (!state.video) makeVideo(part);
}

function makeVideo(part, button, spoken = voiceLang()) {
  const { id } = state.mod;
  return run(button, 'videoMaking', async () => {
    const video = await post(urlOf('/videos', id), { part, lang: spoken });
    if (state.mod?.id !== id) return;
    state.videos = [...state.videos.filter((v) => v.key !== video.key), video];
    state.video = video;
    state.part = part;
    redrawIf(id, 'video');
  });
}

function videoPanel() {
  const select = el('select', { onchange: () => { state.part = select.value; } }, options(parts(), state.part));
  const voice = el('select', { onchange: () => { state.voice = voice.value; remember('voice', voice.value); } },
    [['ar', 'العربية'], ['en', 'English']].map(([value, textContent]) => el('option', { value, textContent, selected: value === voiceLang() })));
  const make = el('button', { className: 'primary', textContent: t('makeVideo') });
  make.onclick = () => makeVideo(select.value, make);
  const stage = el('div', { className: 'stage' });
  if (state.video) mountPlayer(stage, state.video);
  return [
    el('div', { className: 'maker' }, el('label', {}, el('span', { textContent: t('videoPart') }), select),
      el('label', { className: 'voice' }, el('span', { textContent: t('voiceLang') }), voice), make),
    state.video ? stage : null,
    state.videos.length ? [el('h3', { textContent: t('videoReady') }), el('ul', { className: 'shelf' }, state.videos.map((v) =>
      el('li', {}, el('button', {
        attrs: v.key === state.video?.key ? { 'aria-current': 'true' } : {},
        onclick: () => { Object.assign(state, { video: v, part: v.part }); transition('page', renderPanel); },
      }, el('strong', { textContent: partName(v.part) }),
      el('span', { className: 'soft', textContent: `${v.lang === 'ar' ? 'العربية' : 'English'}, ${t('seconds', { n: Math.round(v.duration) })}` })))))]
      : el('p', { className: 'soft', textContent: t('videoEmpty') }),
  ];
}

async function mountPlayer(stage, video) {
  const { mod } = state;
  const player = await createPlayer(video, {
    figure: (id) => urlOf(`/figures/${id}`, mod.id),
    audio: `${urlOf(`/videos/${video.key}/audio`, mod.id)}?v=${encodeURIComponent(video.createdAt)}`,
  });
  if (!stage.isConnected || state.video !== video) { player.destroy(); return; }
  state.player = player;
  const fail = (e) => toast(e.message);
  const play = el('button', { className: 'primary', onclick: () => player.toggle().catch(fail) });
  const time = el('output', {});
  const seek = el('input', { type: 'range', min: 0, max: video.duration, step: 0.1, ariaLabel: t('position'), oninput: () => player.seek(Number(seek.value)) });
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const save = el('button', { className: 'quiet', textContent: t('download') });
  save.onclick = () => run(save, 'recording', async () => {
    play.disabled = true;
    try {
      const { blob, ext } = await player.record((share) => { save.textContent = `${Math.round(share * 100)}%`; });
      const link = el('a', { href: URL.createObjectURL(blob), download: `${mod.id}-${video.part.replace(/[^\p{L}\p{N}]+/gu, '-')}-${video.lang}.${ext}` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } finally {
      save.textContent = t('download');
      play.disabled = false;
    }
  });
  player.canvas.onclick = () => { if (!play.disabled) player.toggle().catch(fail); };
  player.onChange(({ time: now, playing }) => {
    play.textContent = t(playing ? 'pause' : 'play');
    seek.value = now;
    seek.style.setProperty('--done', `${(now / video.duration) * 100}%`);
    time.textContent = `${clock(now)} / ${clock(video.duration)}`;
  });
  const again = el('button', { className: 'quiet small', textContent: t('tryVoice') });
  again.onclick = () => makeVideo(video.part, again, video.lang);
  stage.append(player.canvas, el('div', { className: 'controls' }, play, seek, time, save),
    ...(video.audio ? [] : [el('p', { className: 'notice' }, t('noVoice'), ' ', again)]));
}

/* Ask */

function chatPanel() {
  const { id } = state.mod;
  const chats = state.chats.get(id) || [];
  const input = el('input', { name: 'question', required: true, maxLength: 4000, placeholder: t('askPlaceholder'), ariaLabel: t('askPlaceholder'), autocomplete: 'off' });
  const button = el('button', { className: 'primary', textContent: t('send') });
  const form = el('form', { className: 'ask' }, input, button);
  form.onsubmit = (event) => {
    event.preventDefault();
    const question = input.value;
    run(button, 'thinking', async () => {
      const answer = await post(urlOf('/chat', id), { question, lang: lang() });
      state.chats.set(id, [...(state.chats.get(id) || []), { question, ...answer }]);
      redrawIf(id, 'chat');
      if (state.mod?.id === id && state.tab === 'chat') $('#panel input')?.focus();
    });
  };
  return [
    chats.length ? null : el('p', { className: 'soft', textContent: t('chatEmpty') }),
    chats.map((c) => el('article', { className: 'talk' },
      el('p', { className: 'question', dir: 'auto', textContent: c.question }),
      el('div', { className: 'answer' },
        c.answer.split(/\n+/).filter(Boolean).map((line) => el('p', { dir: 'auto', textContent: line })),
        c.misunderstanding ? el('div', { className: 'notice' },
          el('p', {}, el('strong', { textContent: `${t('misunderstanding')}: ` }), c.misunderstanding),
          el('p', {}, el('strong', { textContent: `${t('correction')}: ` }), c.correction),
          el('p', {}, el('strong', { textContent: `${t('practise')}: ` }), c.practice)) : null,
        c.source ? el('p', { className: 'soft', dir: 'auto', textContent: `${t('source')}: ${c.source}` }) : null, doneBy(c.agent)))),
    form,
  ];
}

/* Practise */

function practicePanel() {
  const { id } = state.mod;
  const { result } = state;
  const targets = parts().filter(([, , group]) => group).map(([value, text, group]) => [value.slice(value.indexOf(':') + 1), text, group]);
  const target = el('select', {}, options(targets, result?.target));
  const description = el('textarea', { rows: 5, required: true, maxLength: 4000, dir: 'auto', value: result?.description || '' });
  const button = el('button', { className: 'primary', textContent: t('evaluate') });
  const form = el('form', {},
    el('label', {}, el('span', { textContent: t('target') }), target),
    el('label', {}, el('span', { textContent: t('describe') }), description), button);
  form.onsubmit = (event) => {
    event.preventDefault();
    const sent = { target: target.value, description: description.value };
    run(button, 'evaluating', async () => {
      const reply = await post(urlOf('/evaluate', id), { ...sent, lang: lang() });
      if (state.mod?.id !== id) return;
      state.result = { ...sent, ...reply };
      redrawIf(id, 'practice');
    });
  };
  return [form, result ? el('div', { className: 'result' },
    scoreBar(result.score),
    el('h4', { textContent: t('right') }), el('p', { dir: 'auto', textContent: result.correct }),
    el('h4', { textContent: t('missing') }), el('p', { dir: 'auto', textContent: result.missing }),
    el('h4', { textContent: t('better') }), both(result.better, 'p')) : null];
}

function scoreBar(score) {
  const bar = el('div', { className: 'score' }, el('b', { textContent: `${score}/100` }), el('span', { className: 'track' }, el('span')));
  bar.style.setProperty('--score', score / 100);
  return bar;
}

/* Progress */

function progressPanel() {
  const { id } = state.mod;
  const holder = el('div');
  api(urlOf('/progress', id)).then((attempts) => {
    if (!holder.isConnected) return;
    const names = new Map(parts().filter(([, , group]) => group).map(([value, text]) => [value.slice(value.indexOf(':') + 1), text]));
    const known = attempts.filter((a) => names.has(a.target));
    if (!known.length) { holder.append(el('p', { className: 'soft', textContent: t('progressEmpty') })); return; }
    const best = new Map();
    for (const a of known) {
      const old = best.get(a.target) || { score: 0, n: 0 };
      best.set(a.target, { score: Math.max(a.score, old.score), n: old.n + 1 });
    }
    holder.append(
      el('p', { className: 'lead', textContent: t('practised', { n: best.size, total: names.size }) }),
      el('ul', { className: 'scores' }, [...best].map(([target, { score, n }]) => el('li', {},
        el('strong', { textContent: names.get(target) }), scoreBar(score), el('span', { className: 'soft', textContent: t('attempts', { n }) })))));
  }).catch((e) => toast(e.message));
  return [holder];
}

/* Page controls */

function remember(key, value) {
  try { localStorage[key] = value; } catch { /* storage is blocked: lasts until reload */ }
}
function labelTheme() {
  $('#theme').ariaLabel = t(root.dataset.theme === 'dark' ? 'toLight' : 'toDark');
  $('#theme').title = $('#theme').ariaLabel;
}

function labelMotion() {
  $('#motion').ariaLabel = t(root.dataset.sky === 'still' ? 'startMotion' : 'stopMotion');
  $('#motion').title = $('#motion').ariaLabel;
}
$('#motion').onclick = () => {
  root.dataset.sky = root.dataset.sky === 'still' ? 'live' : 'still';
  remember('sky', root.dataset.sky);
  labelMotion();
};

$('#theme').onclick = async () => {
  const box = $('#theme').getBoundingClientRect();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await transition('theme', () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    remember('theme', root.dataset.theme);
    labelTheme();
  });
  if (root.dataset.motion !== 'theme') return;
  // The new theme opens as a circle from the button.
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
    { duration: 650, easing: 'cubic-bezier(.6, 0, .2, 1)', pseudoElement: '::view-transition-new(root)' });
};

function renderAll() {
  document.title = t('appName');
  translatePage();
  labelTheme();
  labelMotion();
  renderSide();
  showFiles();
  showBusy();
  if (state.edit) renderEdit();
  if (state.mod) renderModule();
}

$('#lang').onclick = () => {
  // Keep what is being typed when the page is drawn again in the other language.
  const typed = [...document.querySelectorAll('#panel input[name], #panel textarea')].map((n) => n.value);
  transition('lang', () => {
    root.lang = other();
    root.dir = root.lang === 'ar' ? 'rtl' : 'ltr';
    remember('lang', root.lang);
    renderAll();
    document.querySelectorAll('#panel input[name], #panel textarea').forEach((n, i) => { n.value = typed[i] ?? ''; });
  });
};

function showFiles() {
  const { files } = $('#analyze').elements.files;
  $('#file-names').textContent = files.length ? [...files].map((f) => f.name).join('\n') : t('dropFiles');
}

$('#analyze').onchange = showFiles;
$('#agents').addEventListener('beforetoggle', (e) => { if (e.newState === 'open') loadAgents(); });
const drop = $('.drop');
for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add('over'); });
for (const type of ['dragleave', 'drop']) drop.addEventListener(type, () => drop.classList.remove('over'));
drop.addEventListener('drop', (event) => {
  event.preventDefault();
  $('#analyze').elements.files.files = event.dataTransfer.files;
  showFiles();
});

$('#analyze').onsubmit = (event) => {
  event.preventDefault();
  const form = event.target;
  if (!form.elements.files.files.length && !form.elements.links.value.trim()) { toast(t('needSource')); return; }
  const data = new FormData();
  data.append('links', form.elements.links.value);
  for (const file of form.elements.files.files) data.append('files', file);
  data.append('name', form.elements.name.value);
  const whole = form.elements.whole.checked;
  if (whole) for (const key of ['whole', 'username', 'password']) data.append(key, form.elements[key].value);
  run(form.querySelector('button'), whole ? 'readingSystem' : 'analyzing', async () => {
    const draft = await api('api/analyze', { method: 'POST', body: data });
    form.reset();
    showFiles();
    await loadLists();
    if (draft.system) toast(t(draft.system.left ? 'systemLeft' : 'systemRead', { n: draft.system.screens, left: draft.system.left }), 'good');
    if (await mayLeave()) showEdit({ id: draft.id, isDraft: true, data: draft });
  });
};

$('#save').onclick = (event) => run(event.target, state.edit.isDraft ? 'approve' : 'saving', async () => {
  const { id, isDraft, data } = state.edit;
  if (isDraft) await post(urlOf('/approve', id), data);
  else await api(urlOf('', id), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  state.edit = null;
  await loadLists();
  await openModule(id);
  toast(t(isDraft ? 'approved' : 'saved'), 'good');
});
$('#cancel').onclick = () => openModule(state.edit.id).catch((e) => toast(e.message));
$('#discard').onclick = async (event) => {
  const { id } = state.edit;
  if (!await confirmFirst(t('askDeleteDraft'), t('delete'))) return;
  run(event.target, 'deleting', async () => {
    await api(urlOf('/draft', id), { method: 'DELETE' });
    await goHome();
  });
};
$('#edit-module').onclick = () => showEdit({ id: state.mod.id, isDraft: false, data: structuredClone(state.mod) });
$('#delete-module').onclick = async (event) => {
  const { id, name } = state.mod;
  if (!await confirmFirst(t('askDelete', { name: tx(name) }), t('delete'))) return;
  run(event.target, 'deleting', async () => {
    await api(urlOf('', id), { method: 'DELETE' });
    await goHome();
    toast(t('deleted', { name: tx(name) }), 'good', [t('undo'), () => run(null, 'saving', async () => {
      await post(urlOf('/restore', id));
      await loadLists();
      await openModule(id);
      toast(t('restored'), 'good');
    })]);
  });
};

async function goHome() {
  state.player?.destroy();
  Object.assign(state, { mod: null, edit: null, draftId: null, player: null });
  await loadLists();
  transition('page', () => {
    $('#review').hidden = true;
    $('#module').hidden = true;
    $('#welcome').hidden = false;
  });
}
addEventListener('beforeunload', (event) => { if (state.edit?.dirty) event.preventDefault(); });

// Fonts, a scrollbar or the window size can move the tabs.
new ResizeObserver(moveMarker).observe($('#tabs'));
document.fonts.addEventListener('loadingdone', moveMarker);

try { if (['ar', 'en'].includes(localStorage.voice)) state.voice = localStorage.voice; } catch { /* storage is blocked */ }
renderAll();
Promise.all([api('api/status').then(({ ai }) => { state.ai = ai; }), loadLists()]).then(renderSide).catch((e) => toast(e.message));
