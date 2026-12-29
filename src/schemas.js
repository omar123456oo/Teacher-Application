'use strict';

// JSON schemas that Gemini must follow, so a long reply is always valid and complete.
const object = (properties) => ({
  type: 'object', properties, required: Object.keys(properties), propertyOrdering: Object.keys(properties),
});
const array = (items) => ({ type: 'array', items });
const text = { type: 'string' };
const both = object({ ar: text, en: text });

const moduleSchema = object({
  name: both,
  purpose: both,
  roles: array(object({ name: both, can: both })),
  workflow: array(both),
  rules: array(object({ text: both, source: text })),
  features: array(object({ name: both, howTo: both, steps: array(both), figure: text, source: text })),
  fields: array(object({
    name: text, label: both, type: text, meaning: both, required: { type: 'string', enum: ['yes', 'no', 'unknown'] },
    validation: both, example: text, effect: both, source: text, needsConfirmation: { type: 'boolean' },
  })),
});

const guideSchema = object({
  title: both,
  intro: both,
  sections: array(object({
    title: both, intro: both, figure: text, steps: array(object({ text: both, figure: text })), tips: array(both),
  })),
  faq: array(object({ question: both, answer: both })),
});

const scriptSchema = object({
  title: text,
  scenes: array(object({ heading: text, narration: text, points: array(text), figure: text })),
});

module.exports = { moduleSchema, guideSchema, scriptSchema };
