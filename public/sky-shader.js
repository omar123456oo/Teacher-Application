// The sky, clouds, sun, moon and mountains, calculated for every pixel on the graphics card.
export const VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';

export const FRAGMENT = `
precision highp float;
uniform vec2 size;     // page pixels
uniform float ratio;   // drawn pixels for each page pixel
uniform float time, night, scroll, read, radius, pointer;
uniform vec2 sun, moon; // from the bottom left, in page pixels

float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 hash2(vec2 p) { return vec2(hash(p), hash(p + 71.7)); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6. - 15.) + 10.);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
const mat2 TURN = mat2(1.6, 1.2, -1.2, 1.6);
float fbm(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 6; i++) { v += a * noise(p); p = TURN * p + 11.3; a *= .5; } return v; }
float fbm3(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 3; i++) { v += a * noise(p); p = TURN * p + 11.3; a *= .5; } return v; }
float line(float x) { float i = floor(x), f = fract(x); return mix(hash(i), hash(i + 1.), f * f * (3. - 2. * f)); }

// Height of a mountain range at x: sharp ridges with smaller ones on them.
float ridge(float x, float seed) {
  float v = 0., a = .55;
  x += seed * 37.;
  for (int i = 0; i < 6; i++) { float n = 1. - abs(2. * line(x) - 1.); v += a * n * n; x = x * 2.07 + 3.1; a *= .46; }
  return v;
}

vec3 stars(vec2 p) {
  vec3 c = vec3(0.);
  for (int k = 0; k < 3; k++) {
    float cell = 26. + float(k) * 22.;
    vec2 q = p / cell + float(k) * 17.3, id = floor(q);
    vec2 at = hash2(id) * .7 + .15;
    float light = pow(hash(id + 5.5), 9. - float(k) * 1.5);
    float d = length(fract(q) - at) * cell;
    float blink = .75 + .25 * sin(time * (1. + 3. * hash(id + 2.)) + 40. * hash(id));
    vec3 tint = mix(vec3(1., .82, .66), vec3(.7, .82, 1.), hash(id + 9.));
    c += tint * light * blink * (exp(-d * d * 1.3) * 1.7 + exp(-d * 1.4) * .22);
  }
  return c;
}

// Depth of the craters around p, for the relief of the moon.
float craters(vec2 p) {
  float h = 0., scale = 2.6, a = 1.;
  for (int k = 0; k < 3; k++) {
    vec2 q = p * scale + float(k) * 9.1, id = floor(q);
    for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
      vec2 n = id + vec2(i, j);
      float r = .16 + .3 * hash(n + 3.);
      float d = length(q - n - hash2(n)) / r;
      if (hash(n + 8.) > .45) h += a * r * (smoothstep(1.35, 1., d) * smoothstep(.55, 1., d) * .55 - smoothstep(1., .25, d) * .5);
    }
    scale *= 2.1; a *= .5;
  }
  return h;
}

vec4 moonColor(vec2 p, float pixel) {
  float r2 = dot(p, p);
  if (r2 > 1.1) return vec4(0.);
  float z = sqrt(max(0., 1. - r2));
  vec2 face = p / (1. + z) * 2.;
  float e = .035, h = craters(face);
  vec3 normal = normalize(vec3(p, z) + vec3(h - craters(face + vec2(e, 0)), h - craters(face + vec2(0, e)), 0.) * 3.2 * z);
  // The light turns from the side to the front as the page is read.
  float turn = mix(2.25, .25, read);
  vec3 light = normalize(vec3(sin(turn) * .94, sin(turn) * .3, cos(turn)));
  float lit = smoothstep(-.04, .5, dot(normal, light)) * smoothstep(-.1, .12, dot(vec3(p, z), light));
  float seas = smoothstep(.34, .68, fbm(face * 1.25 + 4.2));
  float ground = mix(.94, .56, seas) * (.8 + .4 * fbm(face * 6.));
  vec3 color = vec3(1., .975, .92) * ground * (lit * 1.12) + vec3(.05, .07, .12);
  return vec4(color, smoothstep(1., 1. - pixel * 1.6, sqrt(r2)));
}

void main() {
  vec2 at = gl_FragCoord.xy / ratio;
  float up = at.y / size.y;
  float horizon = .16;
  float h = max(0., up - horizon) / (1. - horizon);
  float day = 1. - night;
  float gold = read * read * day; // late afternoon at the end of the page

  vec3 top = mix(vec3(.38, .61, .9), vec3(.42, .56, .8), gold);
  vec3 low = mix(vec3(.86, .93, .99), vec3(1., .83, .66), gold);
  vec3 daySky = mix(low, top, pow(h, .62));
  vec3 nightSky = mix(vec3(.1, .15, .3), vec3(.018, .032, .09), pow(h, .5));
  vec3 color = mix(daySky, nightSky, night);
  vec3 haze = mix(low, vec3(.1, .15, .29), night);

  if (night > .01) {
    vec2 far = at + vec2(pointer * 6., -scroll * .03);
    float across = dot(at / size.y - vec2(.75 * size.x / size.y, .6), normalize(vec2(.62, .78)));
    float band = exp(-across * across * 14.);
    float dust = fbm(far / 210.);
    vec3 milk = mix(vec3(.2, .25, .45), vec3(.42, .34, .42), dust) * band * smoothstep(.25, .8, dust) * .5;
    color += (milk + stars(far) * (1. + band)) * night * smoothstep(0., .25, h);
  }

  // Sun: a hot disc, its bloom, and light scattered in the air around it.
  float fromSun = length(at - sun) / radius;
  if (day > .01) {
    vec3 warm = mix(vec3(1., .93, .74), vec3(1., .72, .4), gold);
    color += warm * day * (exp(-fromSun * .42) * .42 + exp(-fromSun * fromSun * .32) * .55);
    color = mix(color, vec3(1., .985, .93), day * smoothstep(.86, .74, fromSun));
  }

  vec2 onMoon = (at - moon) / (radius * .92);
  if (night > .01) {
    float d = length(onMoon);
    color += vec3(.5, .6, .9) * night * (.1 + .32 * read) * exp(-max(0., d - .8) * .9);
    vec4 m = moonColor(onMoon, 1. / (radius * .92 * ratio));
    color = mix(color, m.rgb, m.a * night);
  }

  // Clouds on a flat layer high above, so they shrink towards the horizon.
  if (h > .0) {
    float depth = 1. / (h * 1.5 + .2);
    vec2 sky = vec2((at.x - size.x * .5) / size.y * depth + pointer * .03, depth * 1.25 + scroll / size.y * .12);
    sky = sky * 1.15 + vec2(time * .011, time * .002);
    vec2 bend = vec2(fbm3(sky * 1.6 + 3.), fbm3(sky * 1.6 + 8.));
    float body = fbm(sky * 1.35 + bend * .55 + time * .003);
    float cover = smoothstep(.5, .78, body);
    vec2 source = mix(moon, sun, step(.5, day));
    vec2 towards = normalize(source - at + .01);
    float shade = fbm3((sky + vec2(towards.x, -towards.y) * .13) * 1.35 + bend * .55);
    float thick = clamp((body - shade) * 2.6 + .62, 0., 1.);
    float glow = exp(-length(at - source) / radius * .28);
    vec3 white = mix(mix(vec3(.7, .77, .88), vec3(1.), thick), mix(vec3(.72, .6, .66), vec3(1., .86, .72), thick), gold) + glow * .22;
    vec3 dark = mix(vec3(.05, .075, .16), vec3(.17, .21, .36), thick) + vec3(.35, .4, .55) * glow * (.25 + .4 * read);
    color = mix(color, mix(white, dark, night), cover * smoothstep(0., .16, h) * mix(.93, .7, night));
  }

  // Four mountain ranges, clearer and darker as they come nearer, with mist in the valleys.
  for (int i = 0; i < 4; i++) {
    float n = float(i), near = n / 3.;
    float wide = mix(520., 300., near);
    float x = at.x / wide + pointer * .05 * (n + 1.) + scroll * .00006 * (n + 1.);
    float base = mix(.17, .0, near) - scroll / size.y * .006 * (n + 1.);
    float tall = mix(.17, .1, near);
    float peak = base + tall * ridge(x, n + 1.);
    // Trees on the nearest range.
    float crest = peak;
    if (i == 3) { float t = at.x / 9., k = floor(t); peak += (.012 + .02 * hash(k)) * (1. - abs(fract(t) - .5) * 1.7) ; }
    float inside = smoothstep(0., 1.3 / (size.y * ratio), peak - up);
    if (inside > 0.) {
      float slope = ridge(x + .012, n + 1.) - ridge(x - .012, n + 1.);
      float side = sun.x > at.x ? 1. : -1.;
      float rock = fbm3(vec2(at.x / 46. + (crest - up) * size.y / 60., at.y / 30.) + n * 5.);
      float light = clamp(.55 + slope * side * 1.6 + (rock - .45) * .9, 0., 1.);
      vec3 stone = mix(mix(vec3(.36, .45, .58), vec3(.12, .24, .2), near), mix(vec3(.62, .7, .8), vec3(.3, .44, .32), near), light);
      float snow = smoothstep(.1, .15, peak - base + (rock - .5) * .05) * smoothstep(.075, .02, peak - up) * (1. - near) * step(n, 1.5);
      stone = mix(stone, vec3(.95, .97, 1.) * (.72 + .3 * light), snow);
      stone = mix(stone, stone * vec3(1.18, .92, .74), gold);
      vec3 ink = mix(vec3(.075, .115, .23), vec3(.018, .034, .075), near) * (.75 + .6 * light * (.5 + read * .6)) + snow * vec3(.07, .085, .13);
      vec3 land = mix(stone, ink, night);
      float mist = mix(.62, .08, near) + .4 * smoothstep(.09, 0., up - base) * (1. - near);
      color = mix(color, mix(land, haze, clamp(mist, 0., .92)), inside);
    }
  }

  color += (hash(gl_FragCoord.xy + fract(time)) - .5) / 160.; // hides bands in the smooth parts
  gl_FragColor = vec4(color, 1.);
}`;
