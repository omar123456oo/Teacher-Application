'use strict';
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');
const { createApp } = require('../src/app');
const { fileStore } = require('../src/store');
const { createGemini } = require('../src/gemini');
const { cleanModule, mergeModule } = require('../src/validate');
const { sceneTimes } = require('../src/speech');
const { createAgents } = require('../src/agents');
const { readLink, isPrivate } = require('../src/links');

const b = (s) => ({ ar: `ع ${s}`, en: s });
const MOD = { name: b('Sales Orders'), fields: [{ name: 'qty', label: b('Quantity') }], features: [{ name: b('Send') }] };
const GUIDE = {
  title: b('Guide'),
  sections: [{ title: b('One'), figure: 'f1', steps: [{ text: b('Click'), figure: 'f1' }, { text: b('x'), figure: 'f99' }] }],
};
const SCRIPT = { title: 'T', scenes: [{ heading: 'A', narration: 'a'.repeat(50), figure: 'f1' }, { heading: 'B', narration: 'b'.repeat(50), figure: 'no' }] };

// Speech is noise with a silent gap.
function wav(seconds, gapAt) {
  const rate = 24000;
  const data = Buffer.alloc(seconds * rate * 2);
  for (let i = 0; i < seconds * rate; i += 1) {
    const at = i / rate;
    if (at < gapAt || at > gapAt + 0.6) data.writeInt16LE(Math.round(Math.sin(i / 5) * 8000), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

// One A4 page with a large picture and a caption under it.
async function pdf() {
  const canvas = createCanvas(200, 100);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, 200, 100);
  const jpeg = await canvas.encode('jpeg');
  const text = 'q 400 0 0 200 100 500 cm /I Do Q BT /F 12 Tf 200 485 Td (Figure 1 - Orders) Tj ET';
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 800]/Contents 4 0 R/Resources<</XObject<</I 5 0 R>>/Font<</F 6 0 R>>>>>>',
    `<</Length ${text.length}>>stream\n${text}\nendstream`,
    Buffer.concat([Buffer.from(`<</Type/XObject/Subtype/Image/Width 200/Height 100/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpeg.length}>>stream\n`), jpeg, Buffer.from('\nendstream')]),
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  return Buffer.concat([Buffer.from('%PDF-1.4\n'),
    ...objects.flatMap((o, i) => [Buffer.from(`${i + 1} 0 obj`), Buffer.from(o), Buffer.from('endobj\n')]),
    Buffer.from('trailer<</Size 7/Root 1 0 R>>\n%%EOF')]);
}

let dir;
let server;
let base;
let reply;
let speak;
let requests;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'teacher-'));
  reply = () => MOD;
  speak = async () => ({ output_audio: { data: wav(6, 2.6).toString('base64') } });
  requests = [];
  const client = {
    files: { upload: async () => ({ uri: 'u', state: 'ACTIVE' }) },
    models: { generateContent: async (r) => { requests.push(r); return { text: JSON.stringify(reply(r)) }; } },
  };
  const ai = createGemini({ retryDelays: [1] }, client, { interactions: { create: (r) => speak(r) } });
  const app = createApp({ ai, store: fileStore(dir), dataDir: dir });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterEach(async () => {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const get = (url) => fetch(base + url);
const send = (url, body = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const upload = (data, name, moduleName) => {
  const form = new FormData();
  form.append('files', new Blob([data]), name);
  if (moduleName !== undefined) form.append('name', moduleName);
  return fetch(`${base}/analyze`, { method: 'POST', body: form });
};
async function publish() {
  const draft = await (await upload(await pdf(), 'story.pdf')).json();
  assert.strictEqual((await send(`/modules/${draft.id}/approve`, draft)).status, 200);
  return `/modules/${draft.id}`;
}

test('without a name, the module is named from its files and gets its own id', async () => {
  const first = await (await upload('x', 'a.txt', '')).json();
  const second = await (await upload('x', 'a.txt', ' ')).json();
  assert.deepStrictEqual([first.id, second.id], ['sales-orders', 'sales-orders-2']);
  assert.deepStrictEqual(first.name, MOD.name);
});

test('a typed name is kept in its own language and sent to Gemini', async () => {
  const draft = await (await upload('x', 'a.txt', 'طلبات العملاء')).json();
  assert.deepStrictEqual(draft.name, { ar: 'طلبات العملاء', en: 'Sales Orders' });
  assert.ok(JSON.stringify(requests[0].contents).includes('طلبات العملاء'));
});

test('typing the name of an existing module updates it', async () => {
  const first = await (await upload('x', 'a.txt', '')).json();
  await send(`/modules/${first.id}/approve`, first);
  assert.strictEqual((await (await upload('y', 'b.txt', 'sales orders')).json()).id, 'sales-orders');
});

test('pictures inside a PDF are cut out with their captions', async () => {
  const url = await publish();
  const figures = await (await get(`${url}/figures`)).json();
  assert.deepStrictEqual(figures, [{ id: 'f1', file: '1-story.pdf', page: 1, caption: 'Figure 1 - Orders', ext: '.webp' }]);
  const image = await get(`${url}/figures/f1`);
  assert.strictEqual(image.headers.get('content-type'), 'image/webp');
  assert.strictEqual(Buffer.from(await image.arrayBuffer()).toString('latin1', 8, 12), 'WEBP');
  assert.strictEqual((await get(`${url}/figures/f2`)).status, 404);
});

test('a damaged PDF still gives a module, without pictures', async () => {
  assert.strictEqual((await upload('not a pdf', 'bad.pdf')).status, 200);
});

test('the guide shows each picture once, lists every field, and knows when it is outdated', async () => {
  const url = await publish();
  assert.strictEqual(await (await get(`${url}/guide`)).json(), null);
  reply = () => GUIDE;
  const guide = await (await send(`${url}/guide`)).json();
  assert.deepStrictEqual([guide.sections[0].figure, ...guide.sections[0].steps.map((s) => s.figure)], ['f1', '', '']);
  assert.deepStrictEqual(guide.fields.map((f) => f.name), ['qty']);
  assert.strictEqual((await (await get(`${url}/guide`)).json()).outdated, false);
  await send(`${url}/approve`, { ...MOD, name: b('Changed') });
  assert.strictEqual((await (await get(`${url}/guide`)).json()).outdated, true);
});

test('a video has timed scenes and a voice, and is kept', async () => {
  const url = await publish();
  reply = () => SCRIPT;
  const video = await (await send(`${url}/videos`, { part: 'field:qty', lang: 'en' })).json();
  assert.strictEqual(video.audio, true);
  assert.deepStrictEqual(video.scenes.map((s) => s.figure), ['f1', '']);
  assert.ok(Math.abs(video.scenes[1].start - 2.9) < 0.1, `scene starts in the pause: ${video.scenes[1].start}`);
  assert.strictEqual((await get(`${url}/videos/${video.key}/audio`)).headers.get('content-type'), 'audio/wav');
  assert.strictEqual((await (await get(`${url}/videos`)).json()).length, 1);
  assert.strictEqual((await send(`${url}/videos`, { part: 'field:none' })).status, 400);
  assert.strictEqual((await get(`${url}/videos/..%2F..%2Fx/audio`)).status, 400);
});

test('a video without a voice still works', async () => {
  const url = await publish();
  reply = () => SCRIPT;
  speak = async () => { throw Object.assign(new Error('quota'), { status: 429 }); };
  const video = await (await send(`${url}/videos`, { part: 'overview', lang: 'ar' })).json();
  assert.strictEqual(video.audio, false);
  assert.ok(video.duration >= 8 && video.scenes[1].end === video.duration);
});

test('when an agent is busy the next one works, and the busy one is skipped for a while', async () => {
  const url = await publish();
  requests = [];
  reply = (r) => {
    if (r.model === 'gemini-3.5-flash-lite') throw Object.assign(new Error('busy'), { status: 503 });
    return { answer: 'a' };
  };
  const { agent } = await (await send(`${url}/chat`, { question: 'q' })).json();
  assert.deepStrictEqual(agent, { number: 2, model: 'gemini-3.5-flash', weak: false, tried: 2 });
  await send(`${url}/chat`, { question: 'q' });
  assert.deepStrictEqual(requests.map((r) => r.model), ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash']);
  const [first, second] = await (await get('/agents')).json();
  assert.deepStrictEqual([first.state, first.reason, second.state], ['resting', 'busy', 'ready']);
});

test('the weak agent extracts only when all others fail, and its draft says so', async () => {
  reply = (r) => {
    if (r.model !== 'gemini-3.1-flash-lite') throw Object.assign(new Error('busy'), { status: 503 });
    return MOD;
  };
  const draft = await (await upload('x', 'a.txt')).json();
  assert.strictEqual(draft.agent.weak, true);
  assert.strictEqual(draft.agent.tried, 7);
});

test('a broken long reply is asked for again', async () => {
  const url = await publish();
  let n = 0;
  reply = () => { n += 1; return n === 1 ? null : GUIDE; };
  assert.strictEqual((await send(`${url}/guide`)).status, 200);
});

test('editing changes the text and keeps the files and a waiting draft', async () => {
  const url = await publish();
  await upload('new', 'new.txt', 'Sales Orders');
  const put = (body) => fetch(base + url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.strictEqual((await put({ ...MOD, name: b('Renamed') })).status, 200);
  assert.strictEqual((await (await get(url)).json()).name.en, 'Renamed');
  assert.strictEqual((await (await get(`${url}/figures`)).json()).length, 1);
  assert.strictEqual((await get(`${url}/draft`)).status, 200);
  assert.strictEqual((await put({ ...MOD, fields: [{ name: '' }] })).status, 422);
  assert.strictEqual((await fetch(`${base}/modules/none`, { method: 'PUT' })).status, 404);
});

test('a deleted module can be restored with its files, and its id is not reused', async () => {
  const url = await publish();
  const remove = (u) => fetch(base + u, { method: 'DELETE' });
  assert.strictEqual((await remove(url)).status, 200);
  assert.strictEqual((await get(url)).status, 404);
  assert.deepStrictEqual(await (await get('/modules')).json(), []);
  assert.strictEqual((await remove(url)).status, 404);
  assert.strictEqual((await (await upload('x', 'a.txt', '')).json()).id, 'sales-orders-2');
  assert.strictEqual((await send(`${url}/restore`)).status, 200);
  assert.strictEqual((await (await get(`${url}/figures`)).json()).length, 1);
  assert.strictEqual((await send(`${url}/restore`)).status, 404);
  assert.strictEqual((await remove('/modules/sales-orders-2/draft')).status, 200);
  assert.deepStrictEqual(await (await get('/drafts')).json(), []);
});

test('links are read as materials, with or without files', async () => {
  const site = http.createServer((req, res) => {
    if (req.url === '/pic.png') { res.setHeader('content-type', 'image/png'); res.end(createCanvas(400, 200).toBuffer('image/png')); return; }
    if (req.url === '/old') { res.writeHead(302, { location: '/page' }); res.end(); return; }
    if (req.url === '/empty') { res.setHeader('content-type', 'text/html'); res.end('<div id=app></div>'); return; }
    if (req.url === '/login') { res.writeHead(401); res.end(); return; }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<title>Orders help</title><nav>MENU</nav><main><h1>Orders</h1><ol><li>Press Save</li></ol><table><tr><td>Qty</td><td>number</td></tr></table>
      <p>${'شرح '.repeat(80)}</p><img src="/pic.png" alt="Order screen"><script>evil()</script></main>`);
  });
  await new Promise((resolve) => { site.listen(0, '127.0.0.1', resolve); });
  const at = `http://127.0.0.1:${site.address().port}`;
  const withLinks = (app, links) => {
    const form = new FormData();
    form.append('links', links);
    return fetch(`${app}/analyze`, { method: 'POST', body: form });
  };
  try {
    assert.strictEqual((await withLinks(base, `${at}/page`)).status, 422); // local addresses are off by default
    assert.strictEqual((await withLinks(base, 'file:///etc/passwd')).status, 400);
    assert.strictEqual((await withLinks(base, '')).status, 400);

    const [page, picture] = await readLink(`${at}/old`, { allowPrivate: true });
    const text = page.data.toString();
    assert.strictEqual(page.title, 'Orders help');
    for (const part of ['# Orders', '- Press Save', 'Qty | number', '[Order screen]', `Link: ${at}/page`]) assert.ok(text.includes(part), part);
    assert.ok(!text.includes('MENU') && !text.includes('evil'));
    assert.deepStrictEqual([picture.title, picture.ext], ['Order screen', '.png']);
    await assert.rejects(readLink(`${at}/empty`, { allowPrivate: true }), { status: 422 });
    await assert.rejects(readLink(`${at}/login`, { allowPrivate: true }), /login/);

    const app = createApp({ ai: { analyze: async (m) => ({ ...MOD, purpose: b(m.map((x) => x.name).join()) }) }, store: fileStore(dir), dataDir: dir, allowPrivateLinks: true });
    const other = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const draft = await (await withLinks(`http://127.0.0.1:${other.address().port}/api`, `${at}/page`)).json();
    other.close();
    assert.strictEqual(draft.purpose.en, '1-Orders_help.txt,2-Order_screen.png');
  } finally {
    site.close();
  }
});

test('local and reserved addresses are recognised in every form', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) assert.ok(isPrivate(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) assert.ok(!isPrivate(a), a);
});

test('an agent that hangs is dropped, and quota errors stay clear', async () => {
  const quiet = createAgents(['a', 'b'], { waits: [] });
  const done = await quiet.run(async (model) => {
    if (model === 'a') throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    return 1;
  });
  assert.strictEqual(done.agent.model, 'b');
  assert.strictEqual(quiet.status()[0].reason, 'timeout');
  const full = createAgents(['a', 'b'], { waits: [] });
  await assert.rejects(full.run(async () => { throw Object.assign(new Error('x'), { status: 429 }); }), { status: 429 });
});

test('the second reading only adds what is new', () => {
  const base1 = cleanModule(MOD, 'm');
  const merged = mergeModule(base1, cleanModule({ ...MOD, fields: [{ name: 'QTY' }, { name: 'price' }, { name: '' }] }, 'm'));
  assert.deepStrictEqual(merged.fields.map((f) => f.name), ['qty', 'price']);
  assert.strictEqual(merged.fields[0].label.en, 'Quantity');
});

test('scene times stay in order without pauses', () => {
  const { starts, duration } = sceneTimes(wav(4, 99), ['aa', 'bb', 'cc']);
  assert.strictEqual(duration, 4);
  assert.ok(starts[0] === 0 && starts[1] < starts[2] && starts[2] < 4);
});

test('accepts uploads up to 50MB in total and refuses more', async () => {
  const mb = (n) => 'x'.repeat(n * 1024 * 1024);
  assert.strictEqual((await upload(mb(49), 'big.txt')).status, 200);
  assert.strictEqual((await upload(mb(51), 'huge.txt')).status, 413);
});

test('a slow answer sends something regularly, so a proxy does not give up', async () => {
  let fail = false;
  const slow = { analyze: async () => {
    await new Promise((resolve) => { setTimeout(resolve, 400); });
    if (fail) throw Object.assign(new Error('busy / busy'), { status: 429, expose: true });
    return MOD;
  } };
  const other = createApp({ ai: slow, store: fileStore(dir), dataDir: dir, heartbeatMs: 50 }).listen(0, '127.0.0.1');
  await new Promise((resolve) => { other.once('listening', resolve); });
  // Closes the connection like nginx: when nothing arrives for a while, not when the whole answer is slow.
  const ask = () => new Promise((resolve, reject) => {
    const form = 'links=&name=';
    const boundary = 'x';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="a.txt"\r\n\r\n${form}\r\n--${boundary}--\r\n`;
    const req = http.request({ port: other.address().port, host: '127.0.0.1', path: '/api/analyze', method: 'POST', timeout: 200,
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve(JSON.parse(text)));
    });
    req.on('timeout', () => req.destroy(new Error('504')));
    req.on('error', reject);
    req.end(body);
  });
  try {
    assert.strictEqual((await ask()).name.en, 'Sales Orders');
    fail = true;
    assert.strictEqual((await ask()).error, 'busy / busy');
  } finally {
    other.close();
  }
});
