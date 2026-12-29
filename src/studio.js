'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { writeJson, readJson } = require('./files');
const { readFigures } = require('./figures');
const { sceneTimes, silentTimes } = require('./speech');

const hash = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p).update('\0');
  return h.digest('hex').slice(0, 16);
};

// A part of a module that can have its own video. Returns null when the part does not exist.
function findPart(mod, part) {
  if (part === 'overview') {
    return { name: mod.name, purpose: mod.purpose, roles: mod.roles, features: mod.features.map((f) => f.name) };
  }
  if (part === 'workflow') return mod.workflow.length ? { workflow: mod.workflow, rules: mod.rules } : null;
  const [kind, ...rest] = String(part).split(':');
  const name = rest.join(':');
  if (kind === 'feature') return mod.features.find((f) => f.name.en === name) || null;
  if (kind === 'field') return mod.fields.find((f) => f.name === name) || null;
  return null;
}

// Makes and keeps the user guide, the videos and the pictures of each module.
function createStudio({ ai, dataDir, loadMaterials }) {
  const jobs = new Map(); // the same request twice at once runs once
  const once = (key, task) => {
    if (!jobs.has(key)) jobs.set(key, task().finally(() => jobs.delete(key)));
    return jobs.get(key);
  };
  const root = (id) => path.join(dataDir, 'generated', id);
  const guideFile = (id) => path.join(root(id), 'guide.json');
  const videoDir = (id) => path.join(root(id), 'videos');

  async function snapshot(mod) {
    const materials = await loadMaterials(mod.id);
    const materialsKey = hash(...materials.flatMap((m) => [m.name, m.data]));
    return { materials, materialsKey, version: hash(materialsKey, JSON.stringify(mod)) };
  }

  // Pictures are cut out once for each set of materials.
  const figuresOf = (id, { materials, materialsKey }) => once(`figures ${id} ${materialsKey}`, async () => {
    const parent = path.join(root(id), 'figures');
    const dir = path.join(parent, materialsKey);
    const saved = await readJson(path.join(dir, 'index.json'));
    if (saved) return { dir, figures: saved };
    await fs.rm(parent, { recursive: true, force: true });
    const figures = await readFigures(materials, dir);
    await writeJson(path.join(dir, 'index.json'), figures);
    return { dir, figures };
  });

  async function saveVideo(mod, part, lang, snap) {
    const { figures } = await figuresOf(mod.id, snap);
    const script = await ai.script(mod, snap.materials, figures, findPart(mod, part), lang);
    const texts = script.scenes.map((s) => s.narration);
    let wav = null;
    let times = silentTimes(texts);
    try {
      wav = await ai.speak(texts.join('\n\n'));
      times = sceneTimes(wav, texts);
    } catch (err) {
      // The video still works with captions; the page offers to try the voice again.
      console.error(`voice: ${err.message}`);
      wav = null;
    }
    const key = hash(part, lang);
    if (wav) {
      await fs.mkdir(videoDir(mod.id), { recursive: true });
      await fs.writeFile(path.join(videoDir(mod.id), `${key}.wav`), wav);
    }
    const video = {
      key, part, lang, version: snap.version, title: script.title, agent: script.agent, audio: Boolean(wav), duration: times.duration,
      createdAt: new Date().toISOString(),
      scenes: script.scenes.map((s, i) => ({ ...s, start: times.starts[i], end: times.starts[i + 1] ?? times.duration })),
    };
    await writeJson(path.join(videoDir(mod.id), `${key}.json`), video);
    return video;
  }

  return {
    async figures(mod) {
      return figuresOf(mod.id, await snapshot(mod));
    },

    async guide(mod) {
      const saved = await readJson(guideFile(mod.id));
      if (!saved) return null;
      const { version, materialsKey } = await snapshot(mod);
      // Picture ids belong to one set of materials.
      const figures = saved.materialsKey === materialsKey ? saved.figures : [];
      return { ...saved, figures, outdated: saved.version !== version };
    },

    makeGuide: (mod) => once(`guide ${mod.id}`, async () => {
      const snap = await snapshot(mod);
      const { figures } = await figuresOf(mod.id, snap);
      const guide = await ai.guide(mod, snap.materials, figures);
      const used = new Set(guide.sections.flatMap((s) => [s.figure, ...s.steps.map((t) => t.figure)]));
      const saved = {
        ...guide,
        // Taken from the approved module, so the reference is complete whatever the model wrote.
        fields: mod.fields,
        moreFigures: figures.filter((f) => !used.has(f.id)).map((f) => f.id),
        figures,
        version: snap.version,
        materialsKey: snap.materialsKey,
        createdAt: new Date().toISOString(),
      };
      await writeJson(guideFile(mod.id), saved);
      return { ...saved, outdated: false };
    }),

    async videos(mod) {
      const { version } = await snapshot(mod);
      const names = await fs.readdir(videoDir(mod.id)).catch((e) => (e.code === 'ENOENT' ? [] : Promise.reject(e)));
      const videos = await Promise.all(names.filter((n) => n.endsWith('.json'))
        .map((n) => readJson(path.join(videoDir(mod.id), n)).catch(() => null)));
      return videos.filter((v) => v?.version === version);
    },

    makeVideo: (mod, part, lang) =>
      once(`video ${mod.id} ${part} ${lang}`, async () => saveVideo(mod, part, lang, await snapshot(mod))),

    audioFile: (id, key) => ({ root: videoDir(id), name: `${key}.wav` }),
  };
}

module.exports = { createStudio, findPart };
