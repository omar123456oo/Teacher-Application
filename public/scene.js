// The living sky behind the page. By day: a sun, clouds and paper planes. By night: a moon,
// and stars that join into things you learn with. The sun and moon travel as the page scrolls,
// and the moon grows from a crescent to full as you read to the end.

const root = document.documentElement;
const canvas = document.querySelector('#sky');
const ctx = canvas.getContext('2d');
const still = matchMedia('(prefers-reduced-motion: reduce)');

const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, k) => a + (b - a) * k;
const smooth = (v) => { const x = clamp(v); return x * x * (3 - 2 * x); };
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
// A colour between its day and night versions.
const tone = (day, night, k, alpha = 1) => {
  const [a, b] = [hex(day), hex(night)];
  return `rgba(${a.map((v, i) => Math.round(mix(v, b[i], k))).join(',')},${alpha})`;
};
// The same "random" sky on every visit.
let seed = 7;
const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

const stars = Array.from({ length: 110 }, () => ({ x: random(), y: random(), r: mix(0.8, 2.1, random() ** 2), at: random() * TAU, speed: mix(0.5, 1.6, random()) }));
const clouds = Array.from({ length: 6 }, (_, i) => ({ x: i / 6 + random() * 0.1, y: mix(0.05, 0.6, random()), size: mix(0.6, 1.3, random()), speed: mix(4, 11, random()) }));
const planes = [{ y: 0.2, speed: 58, wait: 0, size: 1 }, { y: 0.46, speed: 42, wait: 0.55, size: 0.7 }];

// Points on a 100 by 100 grid, and the lines that join them.
const FIGURES = [
  { name: 'book', x: 0.1, y: 0.3, points: [[50, 30], [28, 20], [4, 26], [4, 76], [28, 70], [50, 80], [72, 70], [96, 76], [96, 26], [72, 20]], lines: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0], [0, 5]] },
  { name: 'bulb', x: 0.86, y: 0.76, points: [[50, 4], [80, 18], [88, 46], [66, 70], [64, 88], [36, 88], [34, 70], [12, 46], [20, 18], [42, 50], [50, 40], [58, 50]], lines: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 0], [6, 9, 10, 11, 3]] },
  { name: 'cap', x: 0.5, y: 0.12, points: [[50, 14], [98, 36], [50, 58], [2, 36], [24, 47], [24, 72], [50, 84], [76, 72], [76, 47], [90, 40], [90, 74]], lines: [[0, 1, 2, 3, 0], [4, 5, 6, 7, 8], [9, 10]] },
  { name: 'pencil', x: 0.93, y: 0.14, points: [[4, 96], [12, 70], [70, 12], [88, 30], [30, 88]], lines: [[0, 1, 2, 3, 4, 0], [1, 4]] },
];

let width = 0;
let height = 0;
let track = null; // where the sun and moon start and where scrolling takes them
let night = root.dataset.theme === 'dark' ? 1 : 0;
let scroll = scrollY;
let pointer = 0;
let pointerGoal = 0;

function measure() {
  const ratio = Math.min(devicePixelRatio || 1, 1.5);
  width = innerWidth;
  height = innerHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const main = document.querySelector('main').getBoundingClientRect();
  const side = document.querySelector('aside').getBoundingClientRect();
  const rtl = root.dir === 'rtl';
  const narrow = width <= 820;
  track = {
    narrow,
    radius: narrow ? 24 : 50,
    x0: narrow ? (rtl ? 52 : width - 52) : (rtl ? main.left + 120 : main.right - 120),
    y0: narrow ? 104 : 160,
    x1: narrow ? (rtl ? 52 : width - 52) : side.left + side.width / 2,
    y1: narrow ? 104 : height * 0.36,
    side: [side.left, side.right],
    sideEnd: side.bottom + scrollY - height * 0.3,
    open: !document.querySelector('#welcome').hidden, // the sky is open while no module is shown
  };
}

function drawStars(time) {
  for (const s of stars) {
    const y = ((s.y * height - scroll * 0.04) % height + height) % height;
    ctx.globalAlpha = night * (0.6 + 0.35 * Math.sin(time * s.speed + s.at));
    ctx.fillStyle = '#dfe7ff';
    ctx.beginPath();
    ctx.arc(s.x * width + pointer * s.r * 4, y, s.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// Each figure draws itself, stays, then fades, one after the other.
function drawFigures(time) {
  const size = clamp(width * 0.1, 70, 140);
  FIGURES.forEach((f, i) => {
    const cycle = ((time + i * 7) % 28) / 28;
    const drawn = still.matches ? 1 : smooth(cycle / 0.3);
    const x = f.x * width - size / 2 + pointer * 10;
    // Never behind text: the side panel until it scrolls away, and the module title.
    const overSide = x + size > track.side[0] && x < track.side[1];
    const clear = overSide ? smooth((scroll - track.sideEnd + 120) / 200) : Number(f.name !== 'cap' || track.open);
    const alpha = clear * night * (still.matches ? 0.5 : 0.65 * (1 - smooth((cycle - 0.75) / 0.2)));
    if (alpha < 0.01) return;
    const y = f.y * height - scroll * 0.09;
    const at = ([px, py]) => [x + (px / 100) * size, y + (py / 100) * size];
    ctx.strokeStyle = `rgba(157,178,255,${alpha * 0.7})`;
    ctx.lineWidth = 1.2;
    for (const line of f.lines) {
      const shown = drawn * (line.length - 1);
      ctx.beginPath();
      ctx.moveTo(...at(f.points[line[0]]));
      for (let k = 1; k <= Math.ceil(shown); k += 1) {
        const [a, b] = [at(f.points[line[k - 1]]), at(f.points[line[k]])];
        const part = clamp(shown - (k - 1));
        ctx.lineTo(mix(a[0], b[0], part), mix(a[1], b[1], part));
      }
      ctx.stroke();
    }
    ctx.fillStyle = `rgba(255,226,130,${alpha})`;
    for (const p of f.points) {
      const [px, py] = at(p);
      ctx.beginPath();
      ctx.arc(px, py, 2, 0, TAU);
      ctx.fill();
    }
  });
}

function drawSun(x, y, r, time, alpha) {
  ctx.globalAlpha = alpha;
  const glow = ctx.createRadialGradient(x, y, r * 0.6, x, y, r * 4);
  glow.addColorStop(0, 'rgba(255,214,92,.6)');
  glow.addColorStop(1, 'rgba(255,214,92,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(x - r * 4, y - r * 4, r * 8, r * 8);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(time * 0.08 + scroll * 0.0012);
  ctx.strokeStyle = '#ffc21a';
  ctx.lineWidth = r * 0.13;
  ctx.lineCap = 'round';
  for (let i = 0; i < 12; i += 1) {
    ctx.rotate(TAU / 12);
    const reach = r * (i % 2 ? 1.52 : 1.7) + Math.sin(time * 1.4 + i) * r * 0.05;
    ctx.beginPath();
    ctx.moveTo(r * 1.27, 0);
    ctx.lineTo(reach, 0);
    ctx.stroke();
  }
  ctx.restore();
  ctx.fillStyle = '#ffd23f';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,240,178,.75)';
  ctx.beginPath();
  ctx.arc(x - r * 0.18, y - r * 0.18, r * 0.66, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = 1;
}

// `phase` runs from 0.2, a crescent, to 1, a full moon.
function drawMoon(x, y, r, phase, alpha) {
  ctx.globalAlpha = alpha;
  const glow = ctx.createRadialGradient(x, y, r * 0.7, x, y, r * 4);
  glow.addColorStop(0, `rgba(190,206,255,${0.16 + phase * 0.26})`);
  glow.addColorStop(1, 'rgba(190,206,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(x - r * 4, y - r * 4, r * 8, r * 8);
  ctx.fillStyle = '#25336b';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.35);
  ctx.beginPath();
  ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
  const bulge = 2 * phase - 1;
  ctx.ellipse(0, 0, Math.abs(bulge) * r, r, 0, Math.PI / 2, -Math.PI / 2, bulge < 0);
  ctx.fillStyle = '#f1f4ff';
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = 'rgba(160,175,220,.45)';
  for (const [cx, cy, cr] of [[0.42, -0.3, 0.2], [0.55, 0.32, 0.14], [0.02, 0.38, 0.24], [-0.4, -0.22, 0.17], [0.1, -0.62, 0.1], [-0.5, 0.36, 0.11]]) {
    ctx.beginPath();
    ctx.arc(cx * r, cy * r, cr * r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}

function drawClouds(time) {
  for (const c of clouds) {
    const w = 170 * c.size;
    const span = width + w * 2;
    const x = ((c.x * span + time * c.speed + pointer * 14 * c.size) % span + span) % span - w;
    const y = c.y * height - scroll * 0.12 * c.size;
    ctx.fillStyle = tone('#ffffff', '#2a3a78', night, mix(0.75, 0.28, night));
    ctx.beginPath();
    for (const [px, py, pr] of [[0.2, 0.62, 0.17], [0.42, 0.45, 0.25], [0.66, 0.55, 0.2], [0.84, 0.66, 0.13]]) {
      ctx.moveTo(x + (px + pr) * w, y + py * w * 0.5);
      ctx.arc(x + px * w, y + py * w * 0.5, pr * w * 0.62, 0, TAU);
    }
    ctx.roundRect(x + w * 0.08, y + w * 0.3, w * 0.86, w * 0.13, w * 0.065);
    ctx.fill();
  }
}

function drawPlanes(time) {
  const day = 1 - night;
  if (day < 0.02) return;
  for (const p of planes) {
    const span = width + 700;
    const course = (time * p.speed + p.wait * span) % span - 200;
    const point = (d) => [d, p.y * height + Math.sin(d / 130) * 26 - d * 0.03 - scroll * 0.2];
    const [x, y] = point(course);
    const [bx, by] = point(course - 6);
    ctx.globalAlpha = day * 0.85;
    ctx.strokeStyle = '#7f97dd';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([3, 9]);
    ctx.beginPath();
    for (let d = 26; d < 230; d += 12) ctx.lineTo(...point(course - d));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(y - by, x - bx));
    ctx.scale(p.size, p.size);
    for (const [color, ...shape] of [['#ffffff', [24, 0], [-20, -15], [-10, -1]], ['#c9d6f8', [24, 0], [-10, -1], [-13, 11]], ['#8ea5e6', [24, 0], [-10, -1], [-20, 15], [-13, 3]]]) {
      ctx.fillStyle = color;
      ctx.beginPath();
      shape.forEach((q) => ctx.lineTo(...q));
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }
}

function drawShootingStar(time) {
  const t = (time % 11) / 0.9;
  if (night < 0.5 || t > 1) return;
  const n = Math.floor(time / 11);
  const x = width * (0.25 + ((n * 0.37) % 0.6)) + t * 260;
  const y = height * (0.08 + ((n * 0.23) % 0.25)) + t * 110;
  const tail = ctx.createLinearGradient(x, y, x - 110, y - 47);
  tail.addColorStop(0, `rgba(255,255,255,${night * Math.sin(t * Math.PI)})`);
  tail.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.strokeStyle = tail;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - 110, y - 47);
  ctx.stroke();
}

// Hills made of notebook pages, with pencils for trees.
function drawHills() {
  const layers = [
    { base: 0.86, wave: 26, length: 420, move: 0.05, day: '#d3dff8', dark: '#17224f', line: 0 },
    { base: 0.93, wave: 20, length: 300, move: 0.09, day: '#bfd0f4', dark: '#1d2b60', line: 1 },
  ];
  for (const l of layers) {
    const top = (x) => height * l.base + Math.sin((x + scroll * l.move * 3) / l.length * 2 + l.length) * l.wave
      + Math.sin(x / l.length * 5) * l.wave * 0.25 + 24 - Math.min(24, scroll * l.move);
    if (l.line) {
      for (const [px, tall, body] of [[0.06, 62, '#ffd23f'], [0.1, 44, '#5b7be8'], [0.47, 50, '#ffd23f'], [0.9, 48, '#5b7be8'], [0.945, 68, '#ffd23f']]) {
        drawPencil(px * width, top(px * width) + 8, tall, body);
      }
    }
    ctx.fillStyle = tone(l.day, l.dark, night);
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let x = 0; x <= width + 20; x += 20) ctx.lineTo(x, top(x));
    ctx.lineTo(width + 20, height);
    ctx.fill();
    if (!l.line) continue;
    ctx.strokeStyle = tone('#a4baec', '#2c3d7d', night, 0.7);
    ctx.lineWidth = 1;
    for (let k = 1; k < 5; k += 1) {
      ctx.beginPath();
      for (let x = 0; x <= width + 20; x += 20) ctx.lineTo(x, top(x) + k * 17);
      ctx.stroke();
    }
  }
}

function drawPencil(x, y, tall, body) {
  const w = tall * 0.2;
  ctx.fillStyle = tone(body, body === '#ffd23f' ? '#8a6c10' : '#33479a', night);
  ctx.fillRect(x - w / 2, y - tall * 0.74, w, tall * 0.74);
  ctx.fillStyle = tone('#f6dfbd', '#7a7390', night);
  ctx.beginPath();
  ctx.moveTo(x - w / 2, y - tall * 0.74);
  ctx.lineTo(x, y - tall);
  ctx.lineTo(x + w / 2, y - tall * 0.74);
  ctx.fill();
  ctx.fillStyle = tone('#14204a', '#0c1433', night);
  ctx.beginPath();
  ctx.moveTo(x - w * 0.17, y - tall * 0.91);
  ctx.lineTo(x, y - tall);
  ctx.lineTo(x + w * 0.17, y - tall * 0.91);
  ctx.fill();
}

function draw(time) {
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, tone('#c3d8ff', '#0b1233', night));
  sky.addColorStop(0.55, tone('#e4ecfb', '#121c42', night));
  sky.addColorStop(1, tone('#eef3fd', '#1a2757', night));
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);

  if (night > 0.01) {
    drawStars(time);
    if (!track.narrow) drawFigures(time);
    drawShootingStar(time);
  }

  const travel = smooth(scroll / 900);
  const x = mix(track.x0, track.x1, travel) + pointer * 8;
  const y = mix(track.y0, track.y1, travel) - Math.sin(travel * Math.PI) * 60 + Math.sin(time * 0.5) * 4;
  const length = Math.max(1, root.scrollHeight - innerHeight);
  const read = clamp(scroll / length);
  const seen = track.narrow ? 0.55 : 1;
  // Changing the theme sets one and raises the other.
  if (night < 0.99) drawSun(x, y + smooth(night) * height * 0.7, track.radius, time, seen * (1 - smooth(night * 1.4)));
  if (night > 0.01) drawMoon(x, y + (1 - smooth(night)) * height * 0.7, track.radius, mix(0.2, 1, read), seen * smooth(night * 1.4));

  drawClouds(time);
  drawPlanes(time);
  drawHills();
}

let clock = 0; // stops with the motion, so resuming never jumps
let last = 0;
let frame = 0;
const paused = () => still.matches || root.dataset.sky === 'still';

function tick(now) {
  frame = 0;
  if (document.hidden) return;
  const step = Math.min(0.05, (now - last) / 1000);
  const goal = root.dataset.theme === 'dark' ? 1 : 0;
  const moving = Math.abs(scrollY - scroll) > 0.4 || Math.abs(goal - night) > 0.003;
  // About 30 frames a second is enough while nothing but the sky moves.
  if (!moving && now - last < 30) { schedule(); return; }
  last = now;
  if (paused()) {
    night = goal;
    scroll = scrollY;
    pointer = 0;
  } else {
    clock += step;
    scroll += (scrollY - scroll) * (1 - Math.exp(-step * 7));
    night += (goal - night) * (1 - Math.exp(-step * 3.2));
    if (Math.abs(goal - night) < 0.003) night = goal;
    pointer += (pointerGoal - pointer) * (1 - Math.exp(-step * 3));
  }
  draw(clock);
  if (!paused()) schedule();
}
function schedule() {
  if (!frame) frame = requestAnimationFrame(tick);
}

export function refreshSky() {
  measure();
  last = 0;
  schedule();
}

addEventListener('scroll', schedule, { passive: true });
addEventListener('pointermove', (e) => { pointerGoal = e.clientX / innerWidth - 0.5; }, { passive: true });
document.addEventListener('visibilitychange', () => { last = performance.now(); schedule(); });
still.addEventListener('change', refreshSky);
new ResizeObserver(refreshSky).observe(root);
new MutationObserver(refreshSky).observe(root, { attributeFilter: ['data-theme', 'data-sky', 'dir'] });
refreshSky();
