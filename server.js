'use strict';
require('dotenv').config({ quiet: true });
const path = require('node:path');
const { createApp } = require('./src/app');
const { createStore } = require('./src/store');
const { createGemini } = require('./src/gemini');
const { createCrawler } = require('./src/crawl');

async function main() {
  const dataDir = path.join(__dirname, 'data');
  const store = await createStore(process.env, dataDir);
  const ai = process.env.GEMINI_API_KEY ? createGemini(process.env) : null;
  const port = Number(process.env.PORT) || 3000;

  const crawl = createCrawler({ browserPath: process.env.BROWSER_PATH, maxPages: Number(process.env.CRAWL_PAGES) || 40 });

  createApp({ crawl, ai, store, dataDir, allowPrivateLinks: process.env.ALLOW_PRIVATE_LINKS === 'true' }).listen(port, '127.0.0.1', (err) => {
    if (err) throw err;
    console.log(`http://127.0.0.1:${port}  (ai: ${ai ? 'on' : 'off'}, storage: ${store.kind})`);
  });
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
