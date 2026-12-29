import { t } from './i18n.js';

// Draws a video on a canvas from its scenes, in time with its recorded voice.
const W = 1280;
const H = 720;
const INK = '#ffffff';
const SOFT = '#b9c6f2';
const PEN = '#ffd23f';
const FPS = 30;

const clamp = (v) => Math.min(1, Math.max(0, v));
const ease = (v) => 1 - (1 - clamp(v)) ** 3;
const smooth = (v) => { const x = clamp(v); return x * x * (3 - 2 * x); };

function wrap(ctx, text, width) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  return line ? [...lines, line] : lines;
}

// Captions show a few words at a time, each for a share of the scene that fits its length.
function captionAt(scene, time) {
  const words = scene.narration.split(/\s+/);
  const groups = [];
  for (let i = 0; i < words.length; i += 9) groups.push(words.slice(i, i + 9).join(' '));
  if (groups.length > 1 && groups.at(-1).split(' ').length < 3) groups.splice(-2, 2, groups.slice(-2).join(' '));
  let left = clamp((time - scene.start) / (scene.end - scene.start)) * scene.narration.length;
  for (const group of groups) {
    if (left <= group.length + 1) return group;
    left -= group.length + 1;
  }
  return groups.at(-1);
}

function drawScene(ctx, video, index, time, images) {
  const scene = video.scenes[index];
  const rtl = video.lang === 'ar';
  const at = time - scene.start;
  const share = clamp(at / (scene.end - scene.start));
  const image = images.get(scene.figure);
  const start = rtl ? W - 72 : 72;
  const side = rtl ? -1 : 1;

  ctx.fillStyle = '#16245c';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#1d2f78';
  ctx.beginPath();
  const lean = 60 * Math.sin(time / 6);
  ctx.moveTo(rtl ? 0 : W, 0);
  ctx.lineTo(rtl ? 520 + lean : W - 520 - lean, 0);
  ctx.lineTo(rtl ? 300 - lean : W - 300 + lean, H);
  ctx.lineTo(rtl ? 0 : W, H);
  ctx.fill();

  ctx.direction = rtl ? 'rtl' : 'ltr';
  ctx.textAlign = 'start';
  ctx.textBaseline = 'alphabetic';

  // Heading, with a highlighter stroke drawn under it.
  ctx.font = '700 46px Alexandria, sans-serif';
  const heading = wrap(ctx, scene.heading, W - 160).slice(0, 2);
  heading.forEach((line, i) => {
    const y = 100 + i * 60;
    const shown = ease((at - 0.1 - i * 0.2) / 0.7);
    const width = ctx.measureText(line).width + 20;
    ctx.fillStyle = PEN;
    ctx.globalAlpha = 0.9;
    ctx.fillRect(rtl ? start + 10 - width * shown : start - 10, y + 4, width * shown, 12);
    ctx.globalAlpha = shown;
    ctx.fillStyle = INK;
    ctx.fillText(line, start, y - 14 * (1 - shown) * -1);
    ctx.globalAlpha = 1;
  });

  const top = 100 + heading.length * 60;
  const bottom = 590;
  let textWidth = W - 200;

  if (image) {
    // The picture arrives from the far side, then the view moves slowly closer.
    const boxW = scene.points.length ? 740 : W - 144;
    const boxH = bottom - top;
    const scale = Math.min(boxW / image.width, boxH / image.height);
    const [w, h] = [image.width * scale, image.height * scale];
    const arrive = ease((at - 0.35) / 0.8);
    const x = (rtl ? 72 : W - 72 - w) + -side * -90 * (1 - arrive);
    const y = top + (boxH - h) / 2;
    const zoom = 1 + 0.16 * smooth((share - 0.2) / 0.7);
    ctx.save();
    ctx.globalAlpha = arrive;
    ctx.shadowColor = 'rgba(4, 10, 40, .55)';
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 14;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.clip();
    ctx.drawImage(image, x - (w * (zoom - 1)) / 2, y - (h * (zoom - 1)) / 3, w * zoom, h * zoom);
    ctx.restore();
    textWidth = W - 72 * 2 - 48 - w;
  }

  // Points appear one after the other while the voice speaks.
  const size = image ? 27 : 36;
  ctx.font = `600 ${size}px "IBM Plex Sans Arabic", sans-serif`;
  const blocks = textWidth > 220 ? scene.points.map((p) => wrap(ctx, p, textWidth - 34)) : [];
  const lineHeight = size * 1.5;
  const height = blocks.reduce((sum, b) => sum + b.length * lineHeight + 26, -26);
  let y = Math.max(top + size, top + (bottom - top - height) / 2 + size);
  blocks.forEach((lines, i) => {
    const appear = ease((at - 0.9 - (i * (scene.end - scene.start) * 0.55) / blocks.length) / 0.6);
    const x = start + side * 34 - side * 26 * (1 - appear);
    ctx.globalAlpha = appear;
    ctx.fillStyle = PEN;
    const bar = (lines.length * lineHeight - 12) * appear;
    ctx.fillRect(rtl ? start - 6 : start, y - size + 2, 6, bar);
    ctx.fillStyle = INK;
    lines.forEach((line) => { ctx.fillText(line, x, y); y += lineHeight; });
    ctx.globalAlpha = 1;
    y += 26;
  });

  ctx.font = '400 26px "IBM Plex Sans Arabic", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = SOFT;
  wrap(ctx, captionAt(scene, time), W - 220).slice(0, 2).forEach((line, i) => ctx.fillText(line, W / 2, 646 + i * 34));

  // The next scene wipes in from the reading side.
  const wipe = index ? 1 - ease(at / 0.55) : 0;
  if (wipe > 0) {
    ctx.fillStyle = PEN;
    const w = W * wipe;
    ctx.fillRect(rtl ? 0 : W - w, 0, w, H);
  }
}

function draw(ctx, video, time, images) {
  let index = video.scenes.findLastIndex((s) => time >= s.start);
  if (index < 0) index = 0;
  drawScene(ctx, video, index, time, images);
}

async function loadAssets(video, urls) {
  const images = new Map();
  const ids = new Set(video.scenes.map((s) => s.figure).filter(Boolean));
  const sample = 'أبجد abc';
  await Promise.all([
    document.fonts.load('700 46px Alexandria', sample),
    document.fonts.load('600 27px "IBM Plex Sans Arabic"', sample),
    document.fonts.load('400 26px "IBM Plex Sans Arabic"', sample),
    ...[...ids].map(async (id) => {
      const image = new Image();
      image.src = urls.figure(id);
      try {
        await image.decode();
        images.set(id, image);
      } catch { /* the scene is drawn without its picture */ }
    }),
  ]);
  return images;
}

// A clock with the same controls as an audio element, for videos without a voice.
function silentClock(duration) {
  let base = 0;
  let since = 0;
  const clock = {
    paused: true,
    get currentTime() { return Math.min(duration, clock.paused ? base : base + (performance.now() - since) / 1000); },
    set currentTime(v) { base = v; since = performance.now(); },
    async play() { since = performance.now(); clock.paused = false; },
    pause() { base = clock.currentTime; clock.paused = true; },
  };
  return clock;
}

const recordingType = () => ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm']
  .find((type) => window.MediaRecorder?.isTypeSupported(type));

// Plays the video once, unheard, into a file.
async function record(video, urls, images, onProgress, signal) {
  const type = recordingType();
  if (!type) throw new Error(t('noRecorder'));
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(FPS);
  let clock = silentClock(video.duration);
  let audioContext;
  if (video.audio) {
    clock = new Audio(urls.audio);
    audioContext = new AudioContext();
    const out = audioContext.createMediaStreamDestination();
    audioContext.createMediaElementSource(clock).connect(out);
    stream.addTrack(out.stream.getAudioTracks()[0]);
  }
  const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 5_000_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  try {
    draw(ctx, video, 0, images);
    recorder.start(1000);
    await clock.play();
    await new Promise((resolve, reject) => {
      const frame = () => {
        if (signal.aborted) return reject(new DOMException('', 'AbortError'));
        // Browsers stop drawing hidden pages, which would freeze the picture in the file.
        if (document.hidden) return reject(new Error(t('hiddenStop')));
        const time = clock.currentTime;
        draw(ctx, video, time, images);
        onProgress(time / video.duration);
        if (clock.ended || time >= video.duration - 0.03) return setTimeout(resolve, 250);
        requestAnimationFrame(frame);
      };
      frame();
    });
  } finally {
    clock.pause();
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    await audioContext?.close();
  }
  const [mime] = type.split(';');
  return { blob: new Blob(chunks, { type: mime }), ext: mime === 'video/mp4' ? 'mp4' : 'webm' };
}

export async function createPlayer(video, urls) {
  const images = await loadAssets(video, urls);
  const canvas = Object.assign(document.createElement('canvas'), { width: W, height: H, tabIndex: 0 });
  canvas.setAttribute('role', 'img');
  canvas.ariaLabel = video.title;
  const ctx = canvas.getContext('2d');
  const clock = video.audio ? new Audio(urls.audio) : silentClock(video.duration);
  const recording = new AbortController();
  let listener = () => {};
  let alive = true;

  const show = () => {
    // The first frame shows the opening scene fully drawn instead of an empty one.
    const time = clock.currentTime;
    draw(ctx, video, clock.paused && time === 0 ? Math.min(3, video.scenes[0].end * 0.6) : time, images);
    listener({ time, playing: !clock.paused });
  };
  const frame = () => {
    if (!alive) return;
    if (clock.currentTime >= video.duration - 0.03 && !clock.paused) {
      clock.pause();
      clock.currentTime = 0;
    }
    show();
    if (!clock.paused) requestAnimationFrame(frame);
  };
  show();

  return {
    canvas,
    onChange(fn) { listener = fn; show(); },
    async toggle() {
      if (clock.paused) await clock.play();
      else clock.pause();
      frame();
    },
    seek(time) { clock.currentTime = time; show(); },
    record: (onProgress) => { clock.pause(); show(); return record(video, urls, images, onProgress, recording.signal); },
    destroy() { alive = false; clock.pause(); recording.abort(); },
  };
}
