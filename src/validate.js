'use strict';

const isId = (id) => typeof id === 'string' && /^[a-z0-9-]{1,50}$/.test(id);

const str = (v) => (typeof v === 'string' ? v.trim().slice(0, 2000) : '');
const list = (v) => (Array.isArray(v) ? v.slice(0, 200) : []);
const both = (v) => ({ ar: str(v?.ar), en: str(v?.en) });

function invalid(message) {
  return Object.assign(new Error(message), { status: 422, expose: true });
}

// Rebuilds a module from untrusted input (model output or browser), keeping known keys only.
function cleanModule(input, id) {
  const mod = {
    id,
    name: both(input?.name),
    purpose: both(input?.purpose),
    roles: list(input?.roles).map((r) => ({ name: both(r?.name), can: both(r?.can) })),
    workflow: list(input?.workflow).map(both),
    rules: list(input?.rules).map((r) => ({ text: both(r?.text), source: str(r?.source) })),
    features: list(input?.features).map((f) => ({
      name: both(f?.name),
      howTo: both(f?.howTo),
      steps: list(f?.steps).map(both),
      figure: str(f?.figure),
      source: str(f?.source),
    })),
    fields: list(input?.fields).map((f) => ({
      name: str(f?.name),
      label: both(f?.label),
      type: str(f?.type),
      meaning: both(f?.meaning),
      required: ['yes', 'no'].includes(f?.required) ? f.required : 'unknown',
      validation: both(f?.validation),
      example: str(f?.example),
      effect: both(f?.effect),
      source: str(f?.source),
      needsConfirmation: Boolean(f?.needsConfirmation),
    })),
  };
  if (!mod.name.ar && !mod.name.en) {
    throw invalid('الوحدة بلا اسم / Module has no name');
  }
  return mod;
}

// Practice and progress identify a field or feature by this name, so it must exist and be unique.
function checkTargets(mod) {
  const seen = new Set();
  for (const name of [...mod.fields.map((f) => f.name), ...mod.features.map((f) => f.name.en)]) {
    if (!name) {
      throw invalid('كل حقل يحتاج name وكل ميزة تحتاج name.en / Every field needs name and every feature needs name.en');
    }
    if (seen.has(name)) throw invalid(`اسم مكرر / Duplicate name: ${name}`);
    seen.add(name);
  }
  return mod;
}

// Adds what a second reading found. It never changes or removes what is already there.
function mergeModule(base, extra) {
  const key = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const add = (current, found, name) => {
    const seen = new Set(current.map((x) => key(name(x))));
    return [...current, ...found.filter((x) => {
      const k = key(name(x));
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    })];
  };
  return {
    ...base,
    roles: add(base.roles, extra.roles, (r) => r.name.en),
    rules: add(base.rules, extra.rules, (r) => r.text.en),
    features: add(base.features, extra.features, (f) => f.name.en),
    fields: add(base.fields, extra.fields, (f) => f.name),
  };
}

// Keeps known keys only, and each existing picture once.
function cleanGuide(input, figures) {
  const unused = new Set(figures.map((f) => f.id));
  const figure = (v) => (unused.delete(v) ? v : ''); // a picture appears once, where it is first needed
  return {
    title: both(input?.title),
    intro: both(input?.intro),
    sections: list(input?.sections).map((s) => ({
      title: both(s?.title),
      intro: both(s?.intro),
      figure: figure(s?.figure),
      steps: list(s?.steps).map((t) => ({ text: both(t?.text), figure: figure(t?.figure) })),
      tips: list(s?.tips).map(both),
    })),
    faq: list(input?.faq).map((q) => ({ question: both(q?.question), answer: both(q?.answer) })),
  };
}

function cleanScript(input, figures) {
  const ids = new Set(figures.map((f) => f.id));
  return {
    title: str(input?.title).slice(0, 120),
    scenes: list(input?.scenes).slice(0, 8).map((s) => ({
      heading: str(s?.heading).slice(0, 90),
      narration: str(s?.narration).slice(0, 600),
      points: list(s?.points).map(str).filter(Boolean).slice(0, 4).map((p) => p.slice(0, 110)),
      figure: ids.has(s?.figure) ? s.figure : '',
    })).filter((s) => s.narration),
  };
}

module.exports = { mergeModule, cleanGuide, cleanScript, isId, cleanModule, checkTargets };
