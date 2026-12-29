import { VERTEX, FRAGMENT } from './sky-shader.js';

// The living sky behind the page: a sun and clouds by day, the moon and stars by night, over
// mountains. The sun and moon travel as the page scrolls. Reading to the end brings the late
// afternoon light by day, and grows the moon from a crescent to full by night.

const root = document.documentElement;
const canvas = document.querySelector('#sky');
const top = document.querySelector('#sky-top');
const ctx = top.getContext('2d');
const still = matchMedia('(prefers-reduced-motion: reduce)');

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a, b, k) => a + (b - a) * k;
const smooth = (v) => { const x = clamp(v); return x * x * (3 - 2 * x); };

// Stars that join into things you learn with: points on a 100 by 100 grid, and their lines.
const FIGURES = [
  { name: 'book', x: 0.1, y: 0.4, points: [[50, 30], [28, 20], [4, 26], [4, 76], [28, 70], [50, 80], [72, 70], [96, 76], [96, 26], [72, 20]], lines: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0], [0, 5]] },
  { name: 'bulb', x: 0.86, y: 0.7, points: [[50, 4], [80, 18], [88, 46], [66, 70], [64, 88], [36, 88], [34, 70], [12, 46], [20, 18], [42, 50], [50, 40], [58, 50]], lines: [[0, 1, 2, 3, 4, 5, 6, 7, 8, 0], [6, 9, 10, 11, 3]] },
  { name: 'cap', x: 0.5, y: 0.14, points: [[50, 14], [98, 36], [50, 58], [2, 36], [24, 47], [24, 72], [50, 84], [76, 72], [76, 47], [90, 40], [90, 74]], lines: [[0, 1, 2, 3, 0], [4, 5, 6, 7, 8], [9, 10]] },
  { name: 'pencil', x: 0.93, y: 0.14, points: [[4, 96], [12, 70], [70, 12], [88, 30], [30, 88]], lines: [[0, 1, 2, 3, 4, 0], [1, 4]] },
];

/* Graphics card */

let gl = null;
let place = {};
function startGraphics() {
  gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
  if (!gl) return;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.error(`sky: ${gl.getShaderInfoLog(shader)}`);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl = null; return; }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const p = gl.getAttribLocation(program, 'p');
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
  place = Object.fromEntries(['size', 'ratio', 'time', 'night', 'scroll', 'read', 'radius', 'pointer', 'sun', 'moon']
    .map((name) => [name, gl.getUniformLocation(program, name)]));
}

/* Size and position */

let width = 0;
let height = 0;
let quality = 0.8; // drawn pixels for each page pixel; falls on slow graphics cards
let track = null; // where the sun and moon start and where scrolling takes them
let night = root.dataset.theme === 'dark' ? 1 : 0;
let scroll = scrollY;
let pointer = 0;
let pointerGoal = 0;

function measure() {
  width = innerWidth;
  height = innerHeight;
  const [w, h] = [Math.round(width * quality), Math.round(height * quality)];
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
  const sharp = Math.min(devicePixelRatio || 1, 2);
  Object.assign(top, { width: Math.round(width * sharp), height: Math.round(height * sharp) });
  ctx.setTransform(sharp, 0, 0, sharp, 0, 0);
  const main = document.querySelector('main').getBoundingClientRect();
  const side = document.querySelector('aside').getBoundingClientRect();
  const rtl = root.dir === 'rtl';
  const narrow = width <= 820;
  const corner = rtl ? 48 : width - 48;
  track = {
    narrow,
    radius: narrow ? 26 : 54,
    x0: narrow ? corner : (rtl ? main.left + 120 : main.right - 120),
    y0: narrow ? 150 : 165,
    x1: narrow ? corner : side.left + side.width / 2,
    y1: narrow ? 150 : height * 0.36,
    side: [side.left, side.right],
    sideEnd: side.bottom + scrollY - height * 0.3,
    open: !document.querySelector('#welcome').hidden, // the sky is open while no module is shown
  };
}

/* Drawn over the sky */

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
    const alpha = clear * night * (still.matches ? 0.5 : 0.75 * (1 - smooth((cycle - 0.75) / 0.2)));
    if (alpha < 0.01) return;
    const y = f.y * height - scroll * 0.09;
    const at = ([px, py]) => [x + (px / 100) * size, y + (py / 100) * size];
    ctx.strokeStyle = `rgba(176,196,255,${alpha * 0.45})`;
    ctx.lineWidth = 0.9;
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
    f.points.forEach((p, k) => {
      const [px, py] = at(p);
      const r = 5 + (k % 3) * 1.6 + Math.sin(time * 1.7 + k * 2) * 0.8;
      const star = ctx.createRadialGradient(px, py, 0, px, py, r);
      star.addColorStop(0, `rgba(255,255,255,${alpha})`);
      star.addColorStop(0.18, `rgba(226,235,255,${alpha * 0.85})`);
      star.addColorStop(1, 'rgba(160,185,255,0)');
      ctx.fillStyle = star;
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
    });
  });
}

function drawShootingStar(time) {
  const t = (time % 14) / 0.8;
  if (night < 0.5 || t > 1) return;
  const n = Math.floor(time / 14);
  const x = width * (0.2 + ((n * 0.37) % 0.6)) + t * 300;
  const y = height * (0.06 + ((n * 0.23) % 0.22)) + t * 120;
  const tail = ctx.createLinearGradient(x, y, x - 150, y - 60);
  tail.addColorStop(0, `rgba(255,255,255,${night * Math.sin(t * Math.PI)})`);
  tail.addColorStop(1, 'rgba(190,210,255,0)');
  ctx.strokeStyle = tail;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x - 150, y - 60);
  ctx.stroke();
}

// One paper plane gliding far away.
function drawPlane(time) {
  const day = 1 - night;
  if (day < 0.02) return;
  const span = width + 500;
  const course = ((time * 46) % span) - 200;
  const point = (d) => [d, height * 0.3 + Math.sin(d / 170) * 24 - d * 0.04 - scroll * 0.2];
  const [x, y] = point(course);
  const [bx, by] = point(course - 6);
  ctx.save();
  ctx.globalAlpha = day;
  ctx.translate(x, y);
  ctx.rotate(Math.atan2(y - by, x - bx) + Math.sin(time * 0.9) * 0.05);
  ctx.scale(1.05, 1.05 * (0.85 + Math.sin(time * 0.7) * 0.15));
  ctx.shadowColor = 'rgba(30,60,110,.25)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 5;
  for (const [from, to, ...shape] of [['#ffffff', '#dfe8f5', [26, 0], [-20, -15], [-10, -1]], ['#aebfd9', '#8fa4c6', [26, 0], [-10, -1], [-14, 9]], ['#eef3fb', '#c4d1e6', [26, 0], [-10, -1], [-20, 14]]]) {
    const paper = ctx.createLinearGradient(26, 0, -20, shape[1][1]);
    paper.addColorStop(0, from);
    paper.addColorStop(1, to);
    ctx.fillStyle = paper;
    ctx.beginPath();
    shape.forEach((q) => ctx.lineTo(...q));
    ctx.closePath();
    ctx.fill();
    ctx.shadowColor = 'transparent';
  }
  ctx.restore();
}

function draw(time) {
  const travel = smooth(scroll / 900);
  const x = mix(track.x0, track.x1, travel) + pointer * 8;
  const y = mix(track.y0, track.y1, travel) - Math.sin(travel * Math.PI) * 60;
  const read = clamp(scroll / Math.max(1, root.scrollHeight - innerHeight));
  if (gl) {
    // Changing the theme sets one behind the mountains and raises the other.
    const set = (name, ...v) => gl[`uniform${v.length}f`](place[name], ...v);
    gl.viewport(0, 0, canvas.width, canvas.height);
    set('size', width, height);
    set('ratio', canvas.width / width);
    set('time', time);
    set('night', night);
    set('scroll', scroll);
    set('read', read);
    set('radius', track.radius);
    set('pointer', pointer);
    set('sun', x, height - y - smooth(night) * height);
    set('moon', x, height - y - (1 - smooth(night)) * height);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  ctx.clearRect(0, 0, width, height);
  if (night > 0.01) {
    if (!track.narrow) drawFigures(time);
    drawShootingStar(time);
  }
  drawPlane(time);
}

/* Time */

let clock = 60; // stops with the motion, so resuming never jumps
let last = 0;
let frame = 0;
let slow = 0;
const paused = () => still.matches || root.dataset.sky === 'still';

function tick(now) {
  frame = 0;
  if (document.hidden) return;
  const passed = now - last;
  const goal = root.dataset.theme === 'dark' ? 1 : 0;
  const moving = Math.abs(scrollY - scroll) > 0.4 || Math.abs(goal - night) > 0.003;
  // About 30 frames a second is enough while nothing but the sky moves.
  if (!moving && passed < 30) { schedule(); return; }
  const step = Math.min(0.05, passed / 1000);
  last = now;
  if (paused()) {
    night = goal;
    scroll = scrollY;
    pointer = 0;
  } else {
    // Frames that keep coming late mean the card is slow: draw fewer pixels.
    slow = passed < 1000 && passed > 55 ? slow + 1 : Math.max(0, slow - 0.5);
    if (slow > 8 && quality > 0.4) { quality = Math.max(0.4, quality * 0.7); slow = 0; measure(); }
    clock += step;
    scroll += (scrollY - scroll) * (1 - Math.exp(-step * 7));
    night += (goal - night) * (1 - Math.exp(-step * 2.6));
    if (Math.abs(goal - night) < 0.003) night = goal;
    pointer += (pointerGoal - pointer) * (1 - Math.exp(-step * 3));
  }
  draw(clock);
  if (!paused()) schedule();
}
function schedule() {
  if (!frame) frame = requestAnimationFrame(tick);
}
function refresh() {
  measure();
  last = 0;
  schedule();
}

canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; canvas.hidden = true; });
canvas.addEventListener('webglcontextrestored', () => { startGraphics(); canvas.hidden = !gl; refresh(); });
addEventListener('scroll', schedule, { passive: true });
addEventListener('pointermove', (e) => { pointerGoal = e.clientX / innerWidth - 0.5; }, { passive: true });
document.addEventListener('visibilitychange', () => { last = performance.now(); schedule(); });
still.addEventListener('change', refresh);
new ResizeObserver(refresh).observe(root);
new MutationObserver(refresh).observe(root, { attributeFilter: ['data-theme', 'data-sky', 'dir'] });
startGraphics();
canvas.hidden = !gl; // the page then shows the plain sky of the style sheet
refresh();
