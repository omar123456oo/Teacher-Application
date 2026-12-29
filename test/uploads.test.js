'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createGemini } = require('../src/gemini');
const { createTools } = require('../src/agent');

const pdf = (text) => ({ name: '1-سري.pdf', mimeType: 'application/pdf', data: Buffer.from(text) });
const toolbox = createTools({ store: { listAttempts: async () => [] }, moduleId: 'm' });
const toolCall = {
  functionCalls: [{ id: '1', name: 'get_attempts', args: {} }],
  candidates: [{ content: { role: 'model', parts: [] } }],
};

function setup({ upload, replies = [] } = {}) {
  const log = { uploads: [], requests: [] };
  const client = {
    files: {
      upload: async (request) => {
        log.uploads.push(request);
        if (upload) return upload();
        return { name: 'files/x', uri: `uri-${log.uploads.length}`, state: 'ACTIVE' };
      },
      get: async () => ({ name: 'files/x', uri: 'uri-ready', state: 'ACTIVE' }),
    },
    models: {
      generateContent: async (request) => {
        log.requests.push(JSON.stringify(request.contents));
        const next = replies.shift();
        if (next instanceof Error) throw next;
        return next || { text: '{"answer":"a"}' };
      },
    },
  };
  const gemini = createGemini({}, client);
  return { log, chat: (...materials) => gemini.chat({}, materials, 'q', toolbox) };
}

test('a file is uploaded once across agent steps and questions', async () => {
  const { log, chat } = setup({ replies: [toolCall] });
  await chat(pdf('A'));
  await Promise.all([chat(pdf('A')), chat(pdf('A'))]);
  assert.strictEqual(log.uploads.length, 1);
  assert.strictEqual(log.requests.length, 4);
  assert.ok(log.requests.every((r) => r.includes('uri-1') && !r.includes('inlineData')));
  assert.ok(!JSON.stringify(log.uploads[0].config).includes('سري'));
  await chat(pdf('B'));
  assert.strictEqual(log.uploads.length, 2);
});

test('waits until Gemini has processed the file', async () => {
  const { log, chat } = setup({ upload: () => ({ name: 'files/x', uri: 'early', state: 'PROCESSING' }) });
  await chat(pdf('A'));
  assert.ok(log.requests[0].includes('uri-ready'));
});

test('sends the bytes directly when the upload fails', async () => {
  const { log, chat } = setup({ upload: () => { throw new Error('down'); } });
  assert.strictEqual((await chat(pdf('A'))).answer, 'a');
  assert.ok(log.requests[0].includes(Buffer.from('A').toString('base64')));
});

test('uploads again after expiry or when Gemini rejects the file', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const gone = Object.assign(new Error('file not found'), { status: 403 });
  const { log, chat } = setup({ replies: [null, null, gone] });
  await chat(pdf('A'));
  t.mock.timers.tick(48 * 60 * 60 * 1000);
  await chat(pdf('A'));
  assert.strictEqual(log.uploads.length, 2);
  assert.strictEqual((await chat(pdf('A'))).agent.tried, 2); // the next agent gets a fresh upload
  assert.strictEqual(log.uploads.length, 3);
});
