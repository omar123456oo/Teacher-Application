'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { fileStore } = require('../src/store');
const { createGemini } = require('../src/gemini');
const { createTools } = require('../src/agent');

const ai = {
  analyze: async () => ({ name: { ar: 'مبيعات', en: 'Sales' }, fields: [{ name: 'qty', required: 'maybe' }], junk: 1 }),
  chat: async () => ({ answer: 'ok', source: 'a.txt' }),
  evaluate: async () => ({ score: 80, correct: 'c', missing: 'm', better: { ar: 'أ', en: 'a' } }),
};

let dir;
let server;
let base;

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'teacher-'));
  const app = createApp({ ai, store: fileStore(dir), dataDir: dir });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const send = (url, body, headers = {}) => fetch(base + url, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
});
const upload = (name) => {
  const form = new FormData();
  form.append('files', new Blob(['qty is required']), name);
  return fetch(`${base}/api/modules/sales/analyze`, { method: 'POST', body: form });
};

test('analyze keeps a draft unpublished until approved', async () => {
  const res = await upload('متطلبات.txt');
  assert.strictEqual(res.status, 200);
  const draft = await res.json();
  assert.strictEqual(draft.fields[0].required, 'unknown');
  assert.strictEqual(draft.junk, undefined);
  assert.strictEqual((await fetch(`${base}/api/modules/sales`)).status, 404);
  assert.deepStrictEqual(await fs.readdir(path.join(dir, 'drafts', 'sales')), ['1-متطلبات.txt']);

  assert.strictEqual((await send('/api/modules/sales/approve', draft)).status, 200);
  assert.deepStrictEqual(await fs.readdir(path.join(dir, 'uploads', 'sales')), ['1-متطلبات.txt']);
  assert.strictEqual((await (await fetch(`${base}/api/modules`)).json())[0].id, 'sales');
});

test('chat, evaluate and progress', async () => {
  assert.strictEqual((await send('/api/modules/sales/chat', { question: 'q' })).status, 200);
  const res = await send('/api/modules/sales/evaluate', { target: 'qty', description: 'the quantity' });
  assert.strictEqual((await res.json()).score, 80);
  const progress = await (await fetch(`${base}/api/modules/sales/progress`)).json();
  assert.strictEqual(progress[0].target, 'qty');
});

test('rejects bad input', async () => {
  assert.strictEqual((await upload('run.exe')).status, 415);
  assert.strictEqual((await fetch(`${base}/api/modules/..%2Fx`)).status, 400);
  assert.strictEqual((await send('/api/modules/sales/chat', { question: '' })).status, 400);
  assert.strictEqual((await send('/api/modules/sales/approve', {})).status, 422);
  const crossSite = await send('/api/modules/sales/chat', { question: 'q' }, { Origin: 'http://evil.example' });
  assert.strictEqual(crossSite.status, 403);
});

test('AI routes answer 503 without a key', async () => {
  const app = createApp({ ai: null, store: fileStore(dir), dataDir: dir });
  const other = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const res = await fetch(`http://127.0.0.1:${other.address().port}/api/modules/sales/chat`, { method: 'POST' });
  other.close();
  assert.strictEqual(res.status, 503);
});

const toolbox = () => createTools({
  store: fileStore(dir), moduleId: 'sales', listModules: async () => [{ id: 'sales' }], getModule: async () => null,
});
const call = (name) => ({ functionCalls: [{ id: '1', name, args: {} }], candidates: [{ content: { role: 'model', parts: [] } }] });

test('agent runs a tool, then answers with the correction', async () => {
  const seen = [];
  const replies = [call('list_modules'), { text: '```json\n{"answer":"a","misunderstanding":"x"}\n```' }];
  const client = { models: { generateContent: async (req) => { seen.push([...req.contents]); return replies.shift(); } } };
  const out = await createGemini({}, client).chat({ id: 'sales' }, [], 'q', toolbox());
  assert.strictEqual(out.misunderstanding, 'x');
  assert.deepStrictEqual(out.steps, ['list_modules']);
  assert.deepStrictEqual(seen[1][2].parts[0].functionResponse.response, { output: [{ id: 'sales' }] });
});

test('agent stops when the model never answers', async () => {
  const client = { models: { generateContent: async () => call('delete_all') } };
  await assert.rejects(createGemini({}, client).chat({}, [], 'q', toolbox()), { status: 502 });
});
