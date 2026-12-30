'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const multer = require('multer');
const { isId, cleanModule, checkTargets } = require('./validate');
const { writeJson, readJson, moveDir } = require('./files');
const { readFigures } = require('./figures');
const { readLink, parseLink } = require('./links');
const { createCrawler } = require('./crawl');
const { createStudio, findPart } = require('./studio');
const { createTools } = require('./agent');

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/plain', '.json': 'text/plain',
};
const MAX_MB = 50; // Gemini reads PDF files up to 50MB
const MAX_BYTES = MAX_MB * 1024 * 1024;
const MAX_LINKS = 5;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Proxies such as nginx close a request that is silent for a minute, and reading a document takes longer.
// Until the answer is ready this sends a space now and then: JSON ignores spaces before the value.
// The status is then already sent as 200, so the page also looks for `error` in the answer.
const keepAlive = (every) => (req, res, next) => {
  const timer = setInterval(() => {
    if (!res.headersSent) {
      res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    }
    res.write(' ');
  }, every);
  res.on('close', () => clearInterval(timer));
  const { json } = res;
  res.json = (body) => {
    clearInterval(timer);
    return res.headersSent ? res.end(JSON.stringify(body)) : json.call(res, body);
  };
  next();
};

function createApp({ ai, store, dataDir, allowPrivateLinks = false, heartbeatMs = 15_000, crawl = createCrawler() }) {
  const dirs = {
    modules: path.join(dataDir, 'modules'),
    drafts: path.join(dataDir, 'drafts'),
    uploads: path.join(dataDir, 'uploads'),
    trash: path.join(dataDir, 'trash'),
  };
  const fileFor = (kind, id) => path.join(dirs[kind], `${id}.json`);

  async function loadModule(id) {
    const mod = await readJson(fileFor('modules', id));
    if (!mod) throw new HttpError(404, 'الوحدة غير موجودة / Module not found');
    return cleanModule(mod, id); // fills keys that older modules do not have
  }

  async function loadMaterials(id) {
    const dir = path.join(dirs.uploads, id);
    const names = await fs.readdir(dir).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
    return Promise.all(names.map(async (name) => ({
      name,
      mimeType: MIME[path.extname(name).toLowerCase()],
      data: await fs.readFile(path.join(dir, name)),
    })));
  }

  // One unreadable file is logged and skipped, so it cannot hide the others.
  async function listNames(kind) {
    const names = await fs.readdir(dirs[kind]).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
    const items = await Promise.all(names.filter((n) => n.endsWith('.json')).map(async (n) => {
      try {
        const { id, name } = await readJson(path.join(dirs[kind], n));
        return [{ id, name }];
      } catch (err) {
        console.error(`skipped ${kind}/${n}: ${err.message}`);
        return [];
      }
    }));
    return items.flat();
  }

  const listModules = () => listNames('modules');

  // Makes the draft's materials the approved ones. Without draft materials nothing changes.
  async function publishMaterials(id) {
    const draft = path.join(dirs.drafts, id);
    const live = path.join(dirs.uploads, id);
    const previous = path.join(dirs.drafts, `${id}.previous`);
    if (!(await fs.stat(draft).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e))))) return;
    await fs.mkdir(dirs.uploads, { recursive: true });
    await fs.rm(previous, { recursive: true, force: true });
    await moveDir(live, previous);
    try {
      await fs.rename(draft, live);
    } catch (err) {
      await moveDir(previous, live);
      throw err;
    }
    await fs.rm(previous, { recursive: true, force: true });
  }

  const toolboxFor = (moduleId) => createTools({
    store,
    moduleId,
    listModules,
    getModule: async (id) => (isId(id) ? loadModule(id) : null),
  });

  const studio = createStudio({ ai, dataDir, loadMaterials });

  const app = express();

  // Local-only app: reject DNS rebinding and cross-site requests.
  app.use((req, res, next) => {
    if (!LOCAL_HOSTS.has(req.hostname)) return res.status(403).json({ error: 'Forbidden host' });
    const origin = req.get('origin');
    if (origin && origin !== `${req.protocol}://${req.get('host')}`) {
      return res.status(403).json({ error: 'Forbidden origin' });
    }
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:");
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use(express.json({ limit: '1mb' }));

  app.param('id', (req, res, next, id) => {
    if (!isId(id)) return next(new HttpError(400, 'Invalid module id'));
    next();
  });

  app.get('/api/status', (req, res) => res.json({ ai: Boolean(ai), storage: store.kind }));

  // The models in order, and which one is working now.
  app.get('/api/agents', (req, res) => res.json(ai?.agents?.() || []));

  app.get('/api/modules', async (req, res) => res.json(await listModules()));

  app.get('/api/drafts', async (req, res) => res.json(await listNames('drafts')));

  app.get('/api/modules/:id/draft', async (req, res) => {
    const draft = await readJson(fileFor('drafts', req.params.id));
    if (!draft) throw new HttpError(404, 'المسودة غير موجودة / Draft not found');
    res.json(draft);
  });

  app.get('/api/modules/:id', async (req, res) => res.json(await loadModule(req.params.id)));

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_BYTES, files: 8 },
  });

  const slow = keepAlive(heartbeatMs);

  const requireAi = (req, res, next) => (ai ? next() : next(new HttpError(503,
    'ضع GEMINI_API_KEY في ملف .env ثم أعد التشغيل / Set GEMINI_API_KEY in .env')));

  // A typed name that matches a module or draft means that one; otherwise the module is new.
  async function findByName(name) {
    const same = (v) => v?.trim().toLowerCase() === name.toLowerCase();
    const known = [...await listModules(), ...await listNames('drafts')];
    return known.find((m) => same(m.id) || same(m.name?.ar) || same(m.name?.en))?.id;
  }

  async function newId(name) {
    // Deleted ids stay taken: their practice history must not appear in a new module.
    const deleted = await fs.readdir(dirs.trash).catch(() => []);
    const taken = new Set([...(await listModules()).map((m) => m.id), ...(await listNames('drafts')).map((m) => m.id), ...deleted]);
    const base = name.en.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-|-$/g, '') || 'module';
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    return id;
  }

  // The name is optional: without it, Gemini takes the name from the files.
  app.post('/api/analyze', requireAi, upload.array('files'), slow, async (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 120);
    const links = String(req.body?.links || '').split(/\s+/).filter(Boolean);
    if (links.length > MAX_LINKS) throw new HttpError(400, `${MAX_LINKS} روابط كحد أقصى / At most ${MAX_LINKS} links`);
    const whole = req.body?.whole === 'yes';
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    if (Boolean(username) !== Boolean(password)) {
      throw new HttpError(400, 'اكتب اسم المستخدم وكلمة المرور معًا / Enter both the user name and the password');
    }
    if ((whole || username) && links.length !== 1) {
      throw new HttpError(400, 'لقراءة سيستم كامل أو الدخول بحساب ضع رابطًا واحدًا / To read a whole system or to log in, enter one link');
    }
    // The login is used for this reading only. It is not saved, logged or sent to Gemini.
    const login = username ? { username, password } : null;
    res.json(await analyze(req.files, { name, links, whole, login, id: name && await findByName(name) }));
  });

  app.post('/api/modules/:id/analyze', requireAi, upload.array('files'), slow, async (req, res) => {
    res.json(await analyze(req.files, { id: req.params.id }));
  });

  // Reads a link as a page or a file, and in a browser when it needs one.
  async function readSource(link, { whole, login }, summary) {
    const options = { allowPrivate: allowPrivateLinks };
    const inBrowser = async () => {
      const { sources, summary: read } = await crawl(parseLink(link).href, { ...options, whole, login });
      if (whole) Object.assign(summary, read);
      return sources;
    };
    if (!whole && !login) {
      return readLink(link, options).catch((err) => { if (err.code === 'NEEDS_BROWSER') return inBrowser(); throw err; });
    }
    return inBrowser().catch((err) => { if (err.code === 'NOT_A_PAGE') return readLink(link, options); throw err; });
  }

  async function analyze(files = [], { id: knownId, name = '', links = [], whole = false, login = null }) {
    if (!files.length && !links.length) {
      throw new HttpError(400, 'أضف ملفًا أو رابطًا واحدًا على الأقل / Add at least one file or link');
    }
    const uploaded = files.map((f) => {
      // multer decodes names as latin1; restore UTF-8 (Arabic file names).
      const original = Buffer.from(f.originalname, 'latin1').toString('utf8');
      const ext = path.extname(original).toLowerCase();
      if (!MIME[ext]) throw new HttpError(415, `نوع غير مدعوم / Unsupported type: ${ext || original}`);
      return { title: path.basename(original, path.extname(original)), ext, data: f.buffer };
    });
    const system = {};
    const linked = [];
    for (const link of links) linked.push(...await readSource(link, { whole, login }, system));
    const sources = [...uploaded, ...linked];
    if (sources.reduce((sum, f) => sum + f.data.length, 0) > MAX_BYTES) {
      throw new HttpError(413, `مجموع الملفات والروابط أكبر من ${MAX_MB}MB / Files and links exceed ${MAX_MB}MB`);
    }
    const materials = sources.map(({ title, ext, data }, i) => {
      const stem = title.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60);
      return { name: `${i + 1}-${stem}${ext}`, mimeType: MIME[ext], data };
    });

    const found = await ai.analyze(materials, await readFigures(materials), name);
    if (name) found.name = { ...found.name, [/\p{Script=Arabic}/u.test(name) ? 'ar' : 'en']: name };
    const draft = cleanModule(found, knownId || '');
    const id = knownId || await newId(draft.name);
    draft.id = id;
    draft.agent = found.agent;
    if (system.screens) draft.system = system;

    // Kept apart from the approved materials until the draft is approved.
    const dir = path.join(dirs.drafts, id);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    await Promise.all(materials.map((m) => fs.writeFile(path.join(dir, m.name), m.data)));
    await writeJson(fileFor('drafts', id), draft);
    return draft;
  }

  app.post('/api/modules/:id/approve', async (req, res) => {
    const { id } = req.params;
    const mod = checkTargets(cleanModule(req.body, id));
    await publishMaterials(id);
    await writeJson(fileFor('modules', id), mod);
    await fs.rm(fileFor('drafts', id), { force: true });
    res.json(mod);
  });

  // Changes the text of an approved module. Its files and any waiting draft stay as they are.
  app.put('/api/modules/:id', async (req, res) => {
    const { id } = await loadModule(req.params.id);
    const mod = checkTargets(cleanModule(req.body, id));
    await writeJson(fileFor('modules', id), mod);
    res.json(mod);
  });

  // The places that belong to a module, and their names in the trash.
  const pieces = (id) => [
    [fileFor('modules', id), 'module.json'],
    [path.join(dirs.uploads, id), 'uploads'],
    [path.join(dataDir, 'generated', id), 'generated'],
    [fileFor('drafts', id), 'draft.json'],
    [path.join(dirs.drafts, id), 'draft'],
  ];

  // Deleting moves everything to data/trash, so it can be undone.
  app.delete('/api/modules/:id', async (req, res) => {
    const { id } = req.params;
    await loadModule(id);
    const bin = path.join(dirs.trash, id);
    await fs.rm(bin, { recursive: true, force: true }); // only an older deletion of the same id
    await fs.mkdir(bin, { recursive: true });
    for (const [place, name] of pieces(id)) await moveDir(place, path.join(bin, name));
    res.json({ id });
  });

  app.post('/api/modules/:id/restore', async (req, res) => {
    const { id } = req.params;
    const bin = path.join(dirs.trash, id);
    if (!(await readJson(path.join(bin, 'module.json')))) throw new HttpError(404, 'لا يوجد ما يُسترجع / Nothing to restore');
    if (await readJson(fileFor('modules', id))) throw new HttpError(409, 'توجد وحدة بنفس المعرّف / A module with this id exists');
    for (const [place, name] of pieces(id)) {
      await fs.mkdir(path.dirname(place), { recursive: true });
      await moveDir(path.join(bin, name), place);
    }
    await fs.rm(bin, { recursive: true, force: true });
    res.json({ id });
  });

  app.delete('/api/modules/:id/draft', async (req, res) => {
    const { id } = req.params;
    await fs.rm(fileFor('drafts', id), { force: true });
    await fs.rm(path.join(dirs.drafts, id), { recursive: true, force: true });
    res.json({ id });
  });

  const text = (value, label) => {
    if (typeof value !== 'string' || !value.trim() || value.length > 4000) {
      throw new HttpError(400, `${label}: 1-4000 حرف / characters`);
    }
    return value.trim();
  };

  const language = (value) => (value === 'en' ? 'en' : 'ar');

  app.post('/api/modules/:id/chat', requireAi, slow, async (req, res) => {
    const question = text(req.body?.question, 'question');
    const mod = await loadModule(req.params.id);
    const reply = await ai.chat(mod, await loadMaterials(mod.id), question, toolboxFor(mod.id), language(req.body.lang));
    await store.addChat({ moduleId: mod.id, question, answer: reply.answer, source: reply.source });
    res.json(reply);
  });

  app.post('/api/modules/:id/evaluate', requireAi, slow, async (req, res) => {
    const target = text(req.body?.target, 'target');
    const description = text(req.body?.description, 'description');
    const mod = await loadModule(req.params.id);
    const known = [...mod.fields.map((f) => f.name), ...mod.features.map((f) => f.name.en)];
    if (!known.includes(target)) throw new HttpError(400, 'حقل أو ميزة غير معروفة / Unknown target');
    const result = await ai.evaluate(mod, await loadMaterials(mod.id), target, description, toolboxFor(mod.id), language(req.body.lang));
    await store.addAttempt({ moduleId: mod.id, target, description, ...result });
    res.json(result);
  });

  app.get('/api/modules/:id/progress', async (req, res) => {
    res.json(await store.listAttempts(req.params.id));
  });

  app.get('/api/modules/:id/figures', async (req, res) => {
    res.json((await studio.figures(await loadModule(req.params.id))).figures);
  });

  app.get('/api/modules/:id/figures/:figure', async (req, res) => {
    const { dir, figures } = await studio.figures(await loadModule(req.params.id));
    const figure = figures.find((f) => f.id === req.params.figure);
    if (!figure) throw new HttpError(404, 'الصورة غير موجودة / Picture not found');
    res.sendFile(figure.id + figure.ext, { root: dir });
  });

  app.get('/api/modules/:id/guide', async (req, res) => {
    res.json(await studio.guide(await loadModule(req.params.id)));
  });

  app.post('/api/modules/:id/guide', requireAi, slow, async (req, res) => {
    res.json(await studio.makeGuide(await loadModule(req.params.id)));
  });

  app.get('/api/modules/:id/videos', async (req, res) => {
    res.json(await studio.videos(await loadModule(req.params.id)));
  });

  app.post('/api/modules/:id/videos', requireAi, slow, async (req, res) => {
    const part = text(req.body?.part, 'part');
    const mod = await loadModule(req.params.id);
    if (!findPart(mod, part)) throw new HttpError(400, 'هذا الجزء غير موجود / Unknown part');
    res.json(await studio.makeVideo(mod, part, language(req.body.lang)));
  });

  app.get('/api/modules/:id/videos/:key/audio', (req, res) => {
    if (!/^[0-9a-f]{16}$/.test(req.params.key)) throw new HttpError(400, 'Invalid video key');
    const { root, name } = studio.audioFile(req.params.id, req.params.key);
    res.sendFile(name, { root });
  });

  app.use((err, req, res, next) => {
    const status = err.status || (err instanceof multer.MulterError ? 413 : 500);
    const safe = err instanceof HttpError || err instanceof multer.MulterError || err.expose;
    if (status >= 500 || !safe) console.error(err.message);
    // Provider and database errors can carry internals: send a generic message.
    const message = safe
      ? err.message
      : 'حدث خطأ. راجع سجل الخادم / Something failed, see the server log';
    res.status(status).json({ error: message });
  });

  return app;
}

module.exports = { createApp };
