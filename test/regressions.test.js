'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { fileStore, sqlStore } = require('../src/store');
const { createGemini } = require('../src/gemini');

const MOD = { name: { ar: 'م', en: 'M' }, fields: [{ name: 'qty' }], features: [{ name: { ar: 'أ', en: 'Send' } }] };
const reply = (value) => async () => ({ text: typeof value === 'string' ? value : JSON.stringify(value) });

let dir;
let server;
let base;
let generate;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'teacher-'));
  generate = reply(MOD);
  const ai = createGemini({ retryDelays: [] }, { models: { generateContent: (request) => generate(request) } });
  const app = createApp({ ai, store: fileStore(dir), dataDir: dir });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterEach(async () => {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const get = (url) => fetch(base + url);
const send = (url, body) => fetch(base + url, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const analyze = (name, content) => {
  const form = new FormData();
  form.append('files', new Blob([content]), name);
  return fetch(`${base}/modules/m/analyze`, { method: 'POST', body: form });
};
const approve = (mod = MOD) => send('/modules/m/approve', mod);
const materialsSeenByChat = async () => {
  let seen;
  generate = async (request) => { seen = JSON.stringify(request.contents); return { text: '{"answer":"a"}' }; };
  assert.strictEqual((await send('/modules/m/chat', { question: 'q' })).status, 200);
  generate = reply(MOD);
  return seen;
};

test('re-analysis leaves approved materials in use until approval', async () => {
  await analyze('old.txt', 'OLD-TEXT');
  await approve();
  assert.strictEqual((await analyze('new.txt', 'NEW-TEXT')).status, 200);
  const before = await materialsSeenByChat();
  assert.ok(before.includes('OLD-TEXT') && !before.includes('NEW-TEXT'));

  assert.strictEqual((await approve()).status, 200);
  const after = await materialsSeenByChat();
  assert.ok(after.includes('NEW-TEXT') && !after.includes('OLD-TEXT'));
  assert.deepStrictEqual(await fs.readdir(path.join(dir, 'drafts')), []);
});

test('approving again without a new draft keeps the materials', async () => {
  await analyze('old.txt', 'OLD-TEXT');
  await approve();
  await approve();
  assert.ok((await materialsSeenByChat()).includes('OLD-TEXT'));
});

test('drafts can be listed and reopened until approved', async () => {
  await analyze('a.txt', 'x');
  assert.deepStrictEqual(await (await get('/drafts')).json(), [{ id: 'm', name: MOD.name }]);
  assert.strictEqual((await (await get('/modules/m/draft')).json()).fields[0].name, 'qty');
  await approve();
  assert.deepStrictEqual(await (await get('/drafts')).json(), []);
  assert.strictEqual((await get('/modules/m/draft')).status, 404);
});

test('provider errors never reach the browser', async () => {
  await approve();
  for (const [status, expected] of [[403, 502], [429, 429], [undefined, 502]]) {
    generate = async () => { throw Object.assign(new Error('INTERNAL project 123'), { status }); };
    const res = await send('/modules/m/chat', { question: 'q' });
    assert.strictEqual(res.status, expected);
    assert.ok(!(await res.text()).includes('INTERNAL'));
  }
});

test('a reply without a valid score is not saved', async () => {
  await approve();
  for (const score of [undefined, null, '', 'high']) {
    generate = reply({ score });
    assert.strictEqual((await send('/modules/m/evaluate', { target: 'qty', description: 'd' })).status, 502);
  }
  assert.deepStrictEqual(await (await get('/modules/m/progress')).json(), []);
  for (const [score, expected] of [['85', 85], [0, 0], [140, 100]]) {
    generate = reply({ score });
    const res = await send('/modules/m/evaluate', { target: 'qty', description: 'd' });
    assert.strictEqual((await res.json()).score, expected);
  }
});

test('reply JSON is found inside extra text, and non-objects are rejected', async () => {
  await approve();
  generate = reply('Here you go:\n```json\n{"answer":"a"}\n```\nBye');
  assert.strictEqual((await (await send('/modules/m/chat', { question: 'q' })).json()).answer, 'a');
  for (const bad of ['null', '[]', '"x"', 'sorry']) {
    generate = reply(bad);
    assert.strictEqual((await send('/modules/m/chat', { question: 'q' })).status, 502);
  }
});

test('approve requires unique, non-empty target names', async () => {
  const bad = [
    { ...MOD, features: [{ name: { ar: 'أ', en: '' } }] },
    { ...MOD, fields: [{ name: ' ' }] },
    { ...MOD, fields: [{ name: 'qty' }, { name: 'qty ' }] },
    { ...MOD, fields: [{ name: 'Send' }] },
  ];
  for (const mod of bad) assert.strictEqual((await approve(mod)).status, 422);
  assert.strictEqual((await approve()).status, 200);
});

test('one corrupt module does not hide the others', async () => {
  await approve();
  await fs.writeFile(path.join(dir, 'modules', 'bad.json'), '{"id":');
  const res = await get('/modules');
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual((await res.json()).map((m) => m.id), ['m']);
});

test('sql store survives connection errors and fits source to its column', async () => {
  const inputs = {};
  let pool;
  class ConnectionPool extends EventEmitter {
    constructor() { super(); pool = this; }
    async connect() { return this; }
    request() {
      return {
        input(name, value) { inputs[name] = value; return this; },
        batch: async () => {},
        query: async () => ({ recordset: [] }),
      };
    }
  }
  const store = await sqlStore({}, { ConnectionPool });
  assert.doesNotThrow(() => pool.emit('error', new Error('connection lost')));
  await store.addChat({ moduleId: 'm', question: 'q', answer: 'a', source: 'x'.repeat(900) });
  assert.strictEqual(inputs.source.length, 500);
});
