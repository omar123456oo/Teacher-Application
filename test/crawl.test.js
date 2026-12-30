'use strict';
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createCrawler, findBrowser, isReading, screenOf } = require('../src/crawl');

const skip = findBrowser() ? false : 'no browser on this computer';
const words = (s) => `${s} `.repeat(12);
let site;
let at;
let writes;
let visits;

// A small system: a login, normal links, a menu made with JavaScript, a form, and things that must not happen.
before(async () => {
  writes = [];
  visits = [];
  site = http.createServer((req, res) => {
    visits.push(req.url);
    const page = (body) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(`<title>Shop</title><nav>
      <a href="/orders">Orders</a> <a href="/logout">Exit</a> <a href="/orders/delete/5">x</a>
      <span style="cursor:pointer" onclick="document.querySelector('main').innerHTML='<h1>Reports</h1>${words('Monthly report')}'">Reports</span></nav><main>${body}</main>`); };
    if (req.url === '/spa') { res.setHeader('content-type', 'text/html'); res.end(`<div id=a></div><script>a.innerHTML='<h1>Late</h1>${words('drawn by script')}'</script>`); return; }
    if (req.method === 'POST' && req.url === '/login') {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        const ok = body.includes('user=sara') && body.includes('pass=secret-9');
        res.writeHead(302, ok ? { location: '/', 'set-cookie': 'in=1' } : { location: '/' });
        res.end();
      });
      return;
    }
    if (req.method !== 'GET') { writes.push(`${req.method} ${req.url}`); res.end(); return; }
    if (!/in=1/.test(req.headers.cookie || '')) { page('<form method=post action=/login><input name=user><input name=pass type=password><button>Go</button></form>'); return; }
    if (req.url === '/') { page(`<h1>Home</h1>${words('Welcome')}<script>fetch('/save',{method:'DELETE'}).catch(()=>{})</script>`); return; }
    if (req.url === '/orders') {
      page(`<h1>Orders</h1>${words('Order list')}<a href="/orders/1">one</a><a href="/orders/2">two</a>
        <table>${'<tr><td>row</td></tr>'.repeat(50)}</table>
        <button onclick="d.innerHTML='<label>Quantity * <input name=qty type=number min=1></label><select name=kind><option>Cash<option>Credit</select><button onclick=fetch(\\'/orders\\',{method:\\'POST\\'})>Save</button>'">New order</button><div id=d></div><script>fetch('/save',{method:'POST'}).catch(()=>{})</script>`);
      return;
    }
    if (req.url.startsWith('/orders/')) { page(`<h1>Order details</h1>${words('Details')}`); return; }
    res.statusCode = 404; res.end();
  });
  await new Promise((resolve) => { site.listen(0, '127.0.0.1', resolve); });
  at = `http://127.0.0.1:${site.address().port}`;
});
after(() => { site.closeAllConnections(); site.close(); });

describe('reading in a browser', { concurrency: true, skip }, () => {
  test('a missing or wrong login is explained', async () => {
    const crawl = createCrawler();
    await assert.rejects(crawl(at, { allowPrivate: true }), { status: 422, message: /needs a login/ });
    await assert.rejects(crawl(at, { allowPrivate: true, login: { username: 'sara', password: 'wrong' } }), /login did not work/);
  });

  test('a whole system is read behind its login, without changing it', async () => {
    const crawl = createCrawler({ maxPages: 15 });
    const { sources, summary } = await crawl(at, { allowPrivate: true, login: { username: 'sara', password: 'secret-9' } });
    const text = sources[0].data.toString();
    for (const part of ['Home', 'Orders', 'Order details', 'Monthly report', 'Quantity', '(qty)', 'number | required', 'min 1', 'options: Cash, Credit']) assert.ok(text.includes(part), part);
    assert.ok(!text.includes('secret-9'));
    // Tables are cut to a few rows.
    assert.strictEqual(Math.max(...text.split('=== Screen').map((part) => part.match(/^row$/gm)?.length || 0)), 5);
    assert.strictEqual(visits.filter((u) => /^\/orders\/\d/.test(u)).length, 1); // one record stands for all
    assert.deepStrictEqual(writes, []);
    assert.ok(!visits.some((u) => /logout|delete/.test(u)));
    assert.ok(summary.blocked >= 1);
    assert.strictEqual(sources.length, summary.screens + 1);
    assert.deepStrictEqual([...sources[1].data.subarray(0, 2)], [0xff, 0xd8]); // a JPEG picture
  });

  test('one page drawn by JavaScript is read, and local addresses stay closed', async () => {
    const crawl = createCrawler();
    const { sources } = await crawl(`${at}/spa`, { allowPrivate: true, whole: false });
    assert.ok(sources[0].data.toString().includes('drawn by script'));
    assert.strictEqual(sources.length, 2);
    await assert.rejects(crawl(at), /local network/);
    await assert.rejects(crawl('http://localhost:1/'), /local network/);
  });
});

test('only requests that read are let through', () => {
  const ask = (method, path, body) => isReading({ method: () => method, url: () => `https://x.y${path}`, postData: () => body });
  for (const [m, p, b] of [['GET', '/a'], ['POST', '/api/orders/search'], ['POST', '/api/GetOrders'], ['POST', '/graphql', '{"query":"{ a }"}']]) assert.ok(ask(m, p, b), p);
  for (const [m, p, b] of [['POST', '/orders'], ['PUT', '/orders/search'], ['DELETE', '/a'], ['POST', '/budget'], ['POST', '/graphql', '{"query":"mutation { a }"}']]) assert.ok(!ask(m, p, b), p);
  assert.strictEqual(screenOf('https://x.y/orders/12?tab=3'), screenOf('https://x.y/orders/7/?tab=1'.replace('/?', '?')));
});
