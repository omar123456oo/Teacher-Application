'use strict';
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const { createHash } = require('node:crypto');
const { chromium } = require('playwright-core');
const { pageText, parseLink, linkError, guard } = require('./links');

const TABS = 3; // pages read at the same time
const BUDGET_MS = 6 * 60_000;
const GOTO_MS = 25_000;
const MAX_MENU = 40;
const MAX_OPENERS = 6;
const MAX_TEXT = 20_000; // characters kept from one page

const hash = (text) => createHash('sha256').update(text).digest('hex');
const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();

/* What the reader must not touch */

// Links and menu items that end the session or change data.
const RISKY = /(?<![a-z])(?:log|sign)[-_ ]?(?:out|off)(?![a-z])|(?<![a-z])(?:delete|remove|destroy|approve|reject|cancel|disable|deactivate)(?![a-z])|خروج|حذف/i;
const FILE = /\.(?:pdf|zip|rar|7z|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|svg|webp|mp[34]|exe|apk|ics|xml|json)$/i;
// Some systems read their data with POST. Only addresses that say so are let through.
const READS = /(?:^|\/)(?:get|search|query|filter|find|fetch)(?![a-z])[^/]*$|(?:^|\/)(?:[Gg]et|[Ss]earch|[Qq]uery|[Ff]ind|[Ff]etch)(?:[A-Z][^/]*)?$|refresh[-_]?token|token\/refresh|auth\/refresh/;

function isReading(request) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return true;
  if (request.method() !== 'POST') return false;
  const { pathname } = new URL(request.url());
  if (/graphql/i.test(pathname)) {
    const body = request.postData() || '';
    return /"query"\s*:/.test(body) && !/mutation/i.test(body);
  }
  return READS.test(pathname);
}

/* Addresses */

// The address to open, without the part that only scrolls.
function pageUrl(href, origin) {
  let url;
  try { url = new URL(href); } catch { return null; }
  if (url.origin !== origin || FILE.test(url.pathname)) return null;
  if (!/^#!?\//.test(url.hash)) url.hash = '';
  return url.href;
}
// Pages of different records are the same screen: /orders/1 and /orders/2.
const screenOf = (href) => {
  const url = new URL(href);
  let address = url.pathname + url.search + url.hash;
  try { address = decodeURIComponent(address); } catch { /* keep it encoded */ }
  return address
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{24,}|\d+/gi, ':id').replace(/\/+(?=$|[?#])/, '');
};

// All traffic of the browser goes through here, so no page or redirect can reach the local network.
async function startProxy(allowPrivate) {
  const target = (host) => guard(host, allowPrivate);
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    const fail = () => { if (!res.headersSent) res.writeHead(502); res.end(); };
    try {
      const url = new URL(req.url);
      const { host, lookup } = target(url.hostname);
      const out = http.request({ host, lookup, port: url.port || 80, path: url.pathname + url.search, method: req.method, headers: req.headers }, (got) => {
        res.writeHead(got.statusCode, got.headers);
        got.on('error', fail).pipe(res);
      });
      out.on('error', fail);
      req.pipe(out);
    } catch { fail(); }
  });
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  const tunnel = (req, socket, head) => {
    socket.on('error', () => {});
    try {
      const url = new URL(`http://${req.url}`);
      const { host, lookup } = target(url.hostname);
      const out = net.connect({ host, lookup, port: Number(url.port) || 80 }, () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        out.write(head);
        out.pipe(socket).pipe(out);
      });
      out.on('error', () => socket.destroy());
      socket.on('close', () => out.destroy());
    } catch { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); }
  };
  server.on('connect', tunnel);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    address: `http://127.0.0.1:${server.address().port}`,
    close: () => { server.close(); for (const s of sockets) s.destroy(); },
  };
}

function findBrowser(chosen) {
  return [chosen, chromium.executablePath(), '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
    .find((p) => p && fs.existsSync(p));
}

async function launch(executablePath, proxy) {
  const options = {
    executablePath,
    proxy: { server: proxy, bypass: '<-loopback>' },
    args: ['--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-dev-shm-usage'],
  };
  try {
    return await chromium.launch({ ...options, chromiumSandbox: true });
  } catch (err) {
    // The sandbox does not work for root or on some servers.
    console.error(`browser sandbox is off: ${err.message.split('\n')[0]}`);
    return chromium.launch({ ...options, chromiumSandbox: false });
  }
}

/* These functions run inside the page */

function describeInPage() {
  const tidy = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const shown = (e) => e.getClientRects().length > 0;
  const fields = [...document.querySelectorAll('input, select, textarea, [role="combobox"]')]
    .filter((e) => shown(e) && !['hidden', 'submit', 'button', 'image', 'reset'].includes(e.type)).slice(0, 80)
    .map((e) => {
      const by = document.getElementById(e.getAttribute('aria-labelledby') || '');
      const near = e.closest('.form-group, .field, .form-item, .form-control, td, li')?.querySelector('label, .label, legend');
      const label = tidy(e.labels?.[0]?.innerText || e.ariaLabel || by?.innerText || near?.innerText || e.placeholder || e.name).slice(0, 100);
      return {
        label,
        name: e.name || e.id || '',
        type: e.tagName === 'SELECT' ? 'list' : e.tagName === 'TEXTAREA' ? 'long text' : e.getAttribute('type') || 'text',
        required: Boolean(e.required || e.ariaRequired === 'true' || /\*\s*$/.test(label)),
        readOnly: Boolean(e.readOnly || e.disabled),
        limits: ['min', 'max', 'maxLength', 'pattern'].filter((k) => e.getAttribute(k)).map((k) => `${k} ${e.getAttribute(k)}`).join(', '),
        options: e.tagName === 'SELECT' ? [...e.options].slice(0, 30).map((o) => tidy(o.text)).filter(Boolean) : [],
      };
    });
  const buttons = [...new Set([...document.querySelectorAll('button, [role="button"], input[type="submit"]')]
    .filter(shown).map((e) => tidy(e.innerText || e.value || e.ariaLabel || e.title).slice(0, 60)).filter(Boolean))].slice(0, 60);
  const menu = [...new Set([...document.querySelectorAll('nav a, nav button, aside a, [role="menuitem"], [role="tab"]')]
    .filter(shown).map((e) => tidy(e.innerText).slice(0, 60)).filter(Boolean))].slice(0, 80);
  // A few rows show what a table holds; the rest is only more data.
  const copy = document.body.cloneNode(true);
  copy.querySelectorAll('table').forEach((table) => { [...table.rows].slice(5).forEach((row) => row.remove()); });
  const heading = [...document.querySelectorAll('main h1, h1, main h2, [role="heading"]')].find(shown);
  return {
    title: tidy(heading?.innerText).slice(0, 100) || tidy(document.title),
    html: `<title>${''}</title><body>${copy.innerHTML}</body>`,
    fields, buttons, menu,
    links: [...document.querySelectorAll('a[href]')].map((a) => ({ href: a.href, text: tidy(a.innerText || a.ariaLabel || a.title).slice(0, 80) })),
  };
}

// Marks things worth a click and returns their labels: menu items without an address, or tabs and "new" buttons.
function markInPage(kind) {
  const tidy = (s) => (s || '').replace(/\s+/g, ' ').trim();
  document.querySelectorAll('[data-reader]').forEach((e) => e.removeAttribute('data-reader'));
  const real = (e) => { const a = e.closest('a[href]'); return a && !/^(#|javascript:)?$/i.test(a.getAttribute('href')) ; };
  let found;
  if (kind === 'menu') {
    const areas = 'nav, aside, [role="navigation"], [role="menu"], [role="menubar"], [role="tree"], [class*="sidebar" i], [class*="menu" i]';
    found = [...document.querySelectorAll(areas)].flatMap((area) => [...area.querySelectorAll('*')])
      .filter((e) => getComputedStyle(e).cursor === 'pointer' && !real(e) && ![...e.children].some((c) => tidy(c.innerText)));
  } else {
    const opens = /^(?:\+|new\b|add\b|create\b|إضافة|أضف|اضافة|جديد|إنشاء|انشاء)/i;
    found = [...document.querySelectorAll('[role="tab"], button, [role="button"]')]
      .filter((e) => !real(e) && !e.disabled && !(e.type === 'submit' && e.form) && e.ariaSelected !== 'true'
        && (e.getAttribute('role') === 'tab' || opens.test(tidy(e.innerText || e.ariaLabel))));
  }
  const labels = [];
  for (const e of found) {
    const label = tidy(e.innerText || e.ariaLabel).slice(0, 60);
    if (!label || labels.includes(label) || !e.getClientRects().length) continue;
    e.setAttribute('data-reader', labels.length);
    labels.push(label);
  }
  return labels;
}

/* Reading */

async function settle(page) {
  await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(250);
}
const passwordBox = (page) => page.locator('input[type="password"]:visible').first();
const asksLogin = async (page) => await passwordBox(page).count() > 0;

const needsLogin = () => linkError('هذا السيستم يحتاج تسجيل دخول. اكتب اسم المستخدم وكلمة المرور تحت الرابط / This system needs a login. Enter the user name and password under the link', 422);

async function signIn(page, { username, password }) {
  const names = 'input:visible:is([type="text"], [type="email"], [type="tel"], [type="number"], :not([type]))';
  if (!await asksLogin(page)) {
    // Some systems ask for the name first and the password on the next step.
    const name = page.locator(names).first();
    if (!await name.count()) return;
    await name.fill(username);
    await name.press('Enter');
    await passwordBox(page).waitFor({ timeout: 8000 }).catch(() => {});
    if (!await asksLogin(page)) return;
  } else {
    const form = page.locator('form', { has: page.locator('input[type="password"]') }).first();
    const name = (await form.count() ? form : page).locator(names).first();
    if (await name.count()) await name.fill(username);
  }
  await passwordBox(page).fill(password);
  await passwordBox(page).press('Enter');
  await passwordBox(page).waitFor({ state: 'hidden', timeout: 12_000 }).catch(() => {});
  await settle(page);
  if (await asksLogin(page)) {
    throw linkError('لم ينجح تسجيل الدخول. راجع اسم المستخدم وكلمة المرور. الدخول برمز تحقق أو CAPTCHA غير مدعوم / The login did not work. Check the user name and password. Codes and CAPTCHA are not supported', 422);
  }
}

const fieldLine = (f) => `- ${[f.label || f.name, f.name && f.name !== f.label ? `(${f.name})` : '', `| ${f.type}`,
  f.required ? '| required' : '', f.readOnly ? '| read-only' : '', f.limits ? `| ${f.limits}` : '',
  f.options.length ? `| options: ${f.options.join(', ')}` : ''].filter(Boolean).join(' ')}`;

function screenText(seen, url) {
  const { text } = pageText(seen.html, new URL(url));
  return [
    text.slice(0, MAX_TEXT),
    seen.fields.length ? `Input fields:\n${seen.fields.map(fieldLine).join('\n')}` : '',
    seen.buttons.length ? `Buttons: ${seen.buttons.join(' | ')}` : '',
  ].filter(Boolean).join('\n\n');
}

// Opens a system in a real browser and reads its screens. After the login, requests that could change something there are blocked.
function createCrawler({ browserPath, maxPages = 40 } = {}) {
  let busy = false;

  async function read(link, { allowPrivate, login, limit }) {
    const start = parseLink(link);
    const executable = findBrowser(browserPath);
    if (!executable) {
      throw linkError('لا يوجد متصفح على الخادم. نفّذ: npx playwright-core install --with-deps chromium / The server has no browser. Run: npx playwright-core install --with-deps chromium', 503);
    }
    const { host, lookup } = guard(start.hostname, allowPrivate);
    if (!net.isIP(host)) {
      await new Promise((resolve, reject) => { lookup(host, {}, (err) => (err ? reject(err) : resolve())); }).catch((err) => {
        throw err.expose ? err : linkError('تعذر فتح الرابط. تأكد من العنوان / The link could not be opened. Check the address');
      });
    }

    const proxy = await startProxy(allowPrivate);
    let browser;
    try {
      browser = await launch(executable, proxy.address);
      const context = await browser.newContext({
        viewport: { width: 1366, height: 900 }, locale: 'ar', acceptDownloads: false, serviceWorkers: 'block',
        ...(login ? { httpCredentials: { ...login, origin: start.origin } } : {}),
      });
      return await readScreens(context, start, { login, limit });
    } finally {
      await browser?.close().catch(() => {});
      proxy.close();
    }
  }

  async function readScreens(context, start, { login, limit }) {
    const end = Date.now() + BUDGET_MS;
    const screens = [];
    const queue = [];
    const known = new Set(); // screens found
    const contents = new Set(); // the same content under two addresses is read once
    let signingIn = false;
    let blocked = 0;
    let unread = 0; // opened when there was no more room
    let origin = start.origin;
    let menu = [];

    await context.route('**/*', (route) => {
      // The login itself is sent with POST, as is what the first page sends by itself right after it.
      if (isReading(route.request()) || (signingIn && route.request().method() === 'POST')) return route.continue().catch(() => {});
      blocked += 1;
      return route.abort().catch(() => {});
    });
    const open = async () => {
      const page = await context.newPage();
      page.on('popup', (p) => p.close().catch(() => {}));
      return page;
    };
    const full = () => screens.length >= limit || Date.now() > end;
    const discover = (links) => {
      for (const { href, text } of links) {
        const url = pageUrl(href, origin);
        if (!url || RISKY.test(text) || RISKY.test(screenOf(url))) continue;
        const screen = screenOf(url);
        if (known.has(screen)) continue;
        known.add(screen);
        queue.push(url);
      }
    };

    // Keeps what is on the page now. Returns false when it was already kept.
    async function keep(page, name = '') {
      const seen = await page.evaluate(describeInPage);
      discover(seen.links);
      const text = screenText(seen, page.url());
      const id = hash(text.replace(/\d+/g, ''));
      if (text.length < 20 || contents.has(id)) return false;
      if (screens.length >= limit) { unread += 1; return false; }
      contents.add(id);
      if (seen.menu.length > menu.length) menu = seen.menu;
      const screen = { title: clean([seen.title, name && name !== seen.title ? name : ''].filter(Boolean).join(' - ')) || page.url(), url: page.url(), text, picture: null };
      screens.push(screen);
      screen.picture = await page.screenshot({ type: 'jpeg', quality: 72, timeout: 10_000 }).catch(() => null);
      return true;
    }

    // Opens the tabs and the "new" forms of a page. Saving them is blocked.
    async function openParts(page) {
      const home = page.url();
      const labels = (await page.evaluate(markInPage, 'parts')).filter((l) => !RISKY.test(l)).slice(0, MAX_OPENERS);
      for (const label of labels) {
        if (full()) return;
        const at = (await page.evaluate(markInPage, 'parts')).indexOf(label);
        if (at < 0) continue;
        try {
          await page.click(`[data-reader="${at}"]`, { timeout: 2000 });
          await settle(page);
          if (page.url() !== home) discover([{ href: page.url(), text: label }]);
          else await keep(page, label);
          if (page.url() !== home) await page.goto(home, { waitUntil: 'domcontentloaded', timeout: GOTO_MS });
          else await page.keyboard.press('Escape');
          await settle(page);
        } catch { /* it moved or is covered: the page itself was read */ }
      }
    }

    // Menus made without links are found by clicking each item.
    async function walkMenu(page) {
      const home = page.url();
      const tried = new Set();
      while (tried.size < MAX_MENU && !full()) {
        const labels = await page.evaluate(markInPage, 'menu');
        const at = labels.findIndex((l) => !tried.has(l) && !RISKY.test(l));
        if (at < 0) return;
        const label = labels[at];
        tried.add(label);
        try {
          await page.click(`[data-reader="${at}"]`, { timeout: 2000 });
          await settle(page);
          if (new URL(page.url()).origin !== origin) throw new Error('left the system');
          known.add(screenOf(page.url()));
          if (await keep(page, label)) await openParts(page);
        } catch {
          await page.goto(home, { waitUntil: 'domcontentloaded', timeout: GOTO_MS }).catch(() => {});
          await settle(page);
        }
      }
    }

    const first = await open();
    signingIn = Boolean(login);
    let answer;
    try {
      answer = await first.goto(start.href, { waitUntil: 'domcontentloaded', timeout: GOTO_MS });
    } catch (err) {
      if (/Download is starting/i.test(err.message)) throw Object.assign(new Error('not a page'), { code: 'NOT_A_PAGE' });
      console.error(`system: ${err.message.split('\n')[0]}`);
      throw linkError('تعذر فتح السيستم. تأكد من الرابط وأنه يفتح من خارج شبكتك / The system could not be opened. Check the link, and that it opens from outside your network');
    }
    await settle(first);
    if (login) await signIn(first, login);
    else if (await asksLogin(first) || answer?.status() === 401) throw needsLogin();
    signingIn = false;
    if (answer?.status() >= 400 && !login) throw linkError(`الصفحة ردت بالخطأ ${answer.status()} / The page answered with error ${answer.status()}`);

    // A system may move to another address after the login.
    origin = new URL(first.url()).origin;
    known.add(screenOf(first.url()));
    await keep(first);
    if (limit > 1) {
      await openParts(first);
      await walkMenu(first);
    }
    await first.close();

    let working = 0;
    const worker = async () => {
      const page = await open();
      while (!full()) {
        const url = queue.shift();
        if (!url) {
          if (!working) break;
          await new Promise((resolve) => { setTimeout(resolve, 100); });
          continue;
        }
        working += 1;
        try {
          const got = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: GOTO_MS });
          await settle(page);
          const here = new URL(page.url());
          if (!(got?.status() >= 400) && here.origin === origin && !await asksLogin(page)) {
            if (full()) unread += 1;
            else if (await keep(page)) await openParts(page);
          }
        } catch (err) {
          console.error(`screen skipped: ${err.message.split('\n')[0]}`);
        } finally {
          working -= 1;
        }
      }
      await page.close().catch(() => {});
    };
    if (limit > 1) await Promise.all(Array.from({ length: TABS }, worker));

    if (!screens.length) throw linkError('فُتح الرابط لكن لا يوجد محتوى يُقرأ / The link opened but there is nothing to read');
    return { screens, menu, blocked, left: queue.length + unread };
  }

  // Returns sources like readLink, and a summary of what was read.
  return async function crawl(link, { allowPrivate = false, login = null, whole = true } = {}) {
    if (busy) throw linkError('يُقرأ سيستم آخر الآن. انتظر حتى ينتهي / Another system is being read. Wait until it is done', 429);
    busy = true;
    try {
      const { screens, menu, blocked, left } = await read(link, { allowPrivate, login, limit: whole ? maxPages : 1 });
      const name = new URL(link).hostname;
      const body = [`System: ${name}`, `Screens read: ${screens.length}`, menu.length ? `Menu: ${menu.join(' | ')}` : '',
        ...screens.map((s, i) => `=== Screen ${i + 1}: ${s.title} ===\nLink: ${s.url}\n\n${s.text}`)].filter(Boolean).join('\n\n');
      return {
        sources: [{ title: name, ext: '.txt', data: Buffer.from(body) },
          ...screens.flatMap((s, i) => (s.picture ? [{ title: `Screen ${i + 1} ${s.title}`, ext: '.jpg', data: s.picture }] : []))],
        summary: { screens: screens.length, left, blocked },
      };
    } finally {
      busy = false;
    }
  };
}

module.exports = { createCrawler, isReading, screenOf, findBrowser };
