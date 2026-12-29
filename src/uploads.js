'use strict';
const { createHash } = require('node:crypto');

const LIFETIME_MS = 47 * 60 * 60 * 1000; // Gemini deletes files after 48 hours
const POLL_MS = 1000;
const MAX_POLLS = 30;

const inline = (m) => ({ inlineData: { mimeType: m.mimeType, data: m.data.toString('base64') } });

// Uploads each image or PDF once and refers to it by URI, instead of resending its bytes.
function createUploads(client) {
  const cache = new Map(); // content hash -> { part: Promise, expires }

  async function upload(m) {
    // No displayName: the original file name is not needed there.
    let file = await client.files.upload({
      file: new Blob([m.data], { type: m.mimeType }), config: { mimeType: m.mimeType },
    });
    for (let i = 0; file.state === 'PROCESSING' && i < MAX_POLLS; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
      file = await client.files.get({ name: file.name });
    }
    if (file.state !== 'ACTIVE') throw new Error(`file state ${file.state}`);
    return { fileData: { fileUri: file.uri, mimeType: m.mimeType } };
  }

  return {
    async toPart(m) {
      const key = createHash('sha256').update(m.mimeType).update(m.data).digest('hex');
      let entry = cache.get(key);
      if (!entry || entry.expires <= Date.now()) {
        entry = { part: upload(m), expires: Date.now() + LIFETIME_MS };
        cache.set(key, entry);
      }
      try {
        return await entry.part;
      } catch (err) {
        // The question can still be answered by sending the bytes directly.
        console.error(`gemini upload: ${err.message}`);
        if (cache.get(key) === entry) cache.delete(key);
        return inline(m);
      }
    },
    // Forgets the URIs, so the next request uploads again.
    clear: () => cache.clear(),
  };
}

module.exports = { createUploads };
