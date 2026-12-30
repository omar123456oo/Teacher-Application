'use strict';
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');
const { parse } = require('node-html-parser');
const { loadImage } = require('@napi-rs/canvas');

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;
const MAX_PICTURES = 12;
const MIN_TEXT = 200;
const TYPES = {
  'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp',
  'text/plain': '.txt', 'text/markdown': '.md', 'application/json': '.json',
};

function linkError(message, status = 422) {
  return Object.assign(new Error(message), { status, expose: true });
}

// Addresses that belong to this computer, the local network or a cloud host's own services.
const PRIVATE = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) {
  PRIVATE.addSubnet(address, bits, 'ipv4');
}
for (const [address, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) {
  PRIVATE.addSubnet(address, bits, 'ipv6');
}
function isPrivate(address) {
  if (net.isIPv4(address)) return PRIVATE.check(address, 'ipv4');
  // An IPv4 address can be written inside an IPv6 one.
  if (PRIVATE.check(address, 'ipv6')) return true;
  const mapped = new URL(`http://[${address}]`).hostname.match(/^\[::ffff:([0-9a-f]+):([0-9a-f]+)\]$/);
  if (!mapped) return false;
  const [high, low] = [parseInt(mapped[1], 16), parseInt(mapped[2], 16)];
  return PRIVATE.check([high >> 8, high & 255, low >> 8, low & 255].join('.'), 'ipv4');
}
const privateError = () => linkError(
  'هذا الرابط داخل شبكتك المحلية. للسماح به اضبط ALLOW_PRIVATE_LINKS=true في .env / This link is inside your local network. To allow it, set ALLOW_PRIVATE_LINKS=true in .env');

function parseLink(text) {
  let url;
  try { url = new URL(text); } catch { throw linkError(`رابط غير صحيح: ${text} / Not a valid link: ${text}`, 400); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw linkError(`استخدم رابطًا يبدأ بـ https:// أو http:// / Use a link that starts with https:// or http://`, 400);
  }
  return url;
}

// Where to connect for a host name. The address is checked when connecting, so a name cannot point elsewhere after the check.
function guard(hostname, allowPrivate) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && net.isIP(host) && isPrivate(host)) throw privateError();
  const lookup = (name, options, done) => dns.lookup(name, { ...options, all: true }, (err, found) => {
    if (err) return done(err);
    if (!allowPrivate && found.some((a) => isPrivate(a.address))) return done(privateError());
    return options.all ? done(null, found) : done(null, found[0].address, found[0].family);
  });
  return { host, lookup };
}

async function request(url, { allowPrivate, accept }) {
  const { lookup } = guard(url.hostname, allowPrivate);
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).get(url, {
      lookup,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: accept, 'Accept-Encoding': 'gzip, br', 'Accept-Language': 'ar,en;q=0.8' },
    }, resolve);
    req.on('error', reject);
  });
}

async function readBody(res) {
  const unzip = { gzip: zlib.createGunzip, br: zlib.createBrotliDecompress, deflate: zlib.createInflate }[res.headers['content-encoding']];
  const stream = unzip ? res.pipe(unzip()) : res;
  if (unzip) res.on('error', (err) => stream.destroy(err));
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BYTES) {
      res.destroy();
      throw linkError('الصفحة أكبر من 10MB / The page is larger than 10MB', 413);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function download(link, options) {
  let url = parseLink(link);
  for (let n = 0; n <= MAX_REDIRECTS; n += 1) {
    const res = await request(url, options);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.destroy();
      url = parseLink(new URL(res.headers.location, url).href);
      continue;
    }
    if (res.statusCode === 401 || res.statusCode === 403) {
      res.destroy();
      throw linkError('الصفحة تحتاج تسجيل دخول أو تمنع القراءة الآلية. احفظها PDF وارفعها / The page needs a login or blocks automatic reading. Save it as PDF and upload it');
    }
    if (res.statusCode !== 200) {
      res.destroy();
      throw linkError(`الصفحة ردت بالخطأ ${res.statusCode} / The page answered with error ${res.statusCode}`);
    }
    const [type, ...params] = (res.headers['content-type'] || '').toLowerCase().split(';').map((s) => s.trim());
    const charset = params.find((p) => p.startsWith('charset='))?.slice(8).replace(/["']/g, '');
    return { url, type, charset, data: await readBody(res) };
  }
  throw linkError('الرابط يحوّل أكثر من اللازم / The link redirects too many times');
}

function decode(data, charset) {
  const declared = charset || data.toString('latin1', 0, 2048).match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] || 'utf-8';
  try { return new TextDecoder(declared).decode(data); } catch { return new TextDecoder().decode(data); }
}

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'NAV', 'FOOTER', 'IFRAME', 'BUTTON']);
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD', 'BR', 'FORM', 'LABEL']);

// Turns a page into plain text that keeps headings, lists, tables and the place of each picture.
function pageText(html, base) {
  const page = parse(html);
  const title = (page.querySelector('title')?.text || page.querySelector('h1')?.text || base.hostname).replace(/\s+/g, ' ').trim();
  const pictures = [];
  const walk = (node) => {
    if (node.nodeType === 3) return node.text.replace(/\s+/g, ' ');
    const tag = node.tagName;
    if (SKIP.has(tag)) return '';
    if (tag === 'IMG') {
      const source = node.getAttribute('data-src') || node.getAttribute('src') || '';
      const alt = (node.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
      let url;
      try { url = new URL(source, base); } catch { return ''; }
      if (!['http:', 'https:'].includes(url.protocol)) return '';
      if (!pictures.some((p) => p.url === url.href)) pictures.push({ url: url.href, alt });
      return alt ? ` [${alt}] ` : '';
    }
    const inside = node.childNodes.map(walk).join('');
    if (/^H[1-6]$/.test(tag || '')) return `\n\n${'#'.repeat(Number(tag[1]))} ${inside.trim()}\n`;
    if (tag === 'LI') return `\n- ${inside.trim()}`;
    if (tag === 'TR') return `\n${node.childNodes.filter((c) => ['TD', 'TH'].includes(c.tagName)).map((c) => walk(c).replace(/\s+/g, ' ').trim()).join(' | ')}`;
    return BLOCK.has(tag) ? `\n${inside}\n` : inside;
  };
  const read = (node) => { pictures.length = 0; return walk(node).replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); };
  let text = '';
  for (const node of [page.querySelector('main'), page.querySelector('article'), page.querySelector('body'), page]) {
    if (node) text = read(node);
    if (text.length >= MIN_TEXT) break;
  }
  return { title, text, pictures };
}

async function readPictures(pictures, options, budget) {
  const found = await Promise.all(pictures.slice(0, MAX_PICTURES * 2).map(async ({ url, alt }) => {
    try {
      const { type, data } = await download(url, { ...options, accept: 'image/png,image/jpeg,image/webp' });
      if (!type.startsWith('image/') || !TYPES[type]) return null;
      const { width, height } = await loadImage(data);
      if (width < 200 || height < 100) return null; // icons and logos
      return { title: alt || decodeURIComponent(new URL(url).pathname.split('/').pop()).replace(/\.\w+$/, ''), ext: TYPES[type], data };
    } catch {
      return null; // the page is still useful without this picture
    }
  }));
  let left = budget;
  return found.filter((p) => p && (left -= p.data.length) >= 0).slice(0, MAX_PICTURES);
}

// Reads one link into sources: { title, ext, data }. A page gives its text, then its pictures.
async function readLink(link, { allowPrivate = false } = {}) {
  let got;
  try {
    got = await download(link, { allowPrivate, accept: 'text/html,application/pdf,image/*,text/plain;q=0.8,*/*;q=0.5' });
  } catch (err) {
    if (err.expose) throw err;
    console.error(`link: ${err.message}`);
    throw linkError(err.name === 'AbortError' || err.name === 'TimeoutError'
      ? 'الصفحة لم ترد خلال 20 ثانية / The page did not answer in 20 seconds'
      : 'تعذر فتح الرابط. تأكد من العنوان / The link could not be opened. Check the address');
  }
  const { url, type, charset, data } = got;
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    const { title, text, pictures } = pageText(decode(data, charset), url);
    if (text.length < MIN_TEXT) {
      throw Object.assign(linkError('لا يوجد نص كافٍ في الصفحة. قد تحتاج تسجيل دخول أو تعمل بـ JavaScript. احفظها PDF وارفعها / The page has too little text. It may need a login or JavaScript. Save it as PDF and upload it'), { code: 'NEEDS_BROWSER' });
    }
    const body = Buffer.from(`Page: ${title}\nLink: ${url.href}\n\n${text}`);
    return [{ title, ext: '.txt', data: body }, ...await readPictures(pictures, { allowPrivate }, MAX_BYTES / 2)];
  }
  if (!TYPES[type]) throw linkError(`نوع الرابط غير مدعوم: ${type || '?'} / Unsupported link type: ${type || '?'}`, 415);
  const name = decodeURIComponent(url.pathname.split('/').pop() || url.hostname).replace(/\.\w+$/, '');
  return [{ title: name, ext: TYPES[type], data: TYPES[type] === '.txt' ? Buffer.from(decode(data, charset)) : data }];
}

module.exports = { readLink, isPrivate, pageText, parseLink, linkError, guard };
