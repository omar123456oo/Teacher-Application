'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeJson } = require('./files');

const MAX_SOURCE = 500; // chats.source in sql/schema.sql

function fileStore(dataDir) {
  const file = path.join(dataDir, 'progress.json');
  let queue = Promise.resolve(); // serialises writes so none is lost

  const read = async () => {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return { attempts: [], chats: [] };
      throw err;
    }
  };
  const add = (key, row) => {
    const run = queue.then(async () => {
      const db = await read();
      db[key].push({ ...row, createdAt: new Date().toISOString() });
      await writeJson(file, db);
    });
    queue = run.catch(() => {});
    return run;
  };

  return {
    kind: 'json',
    addAttempt: (row) => add('attempts', row),
    addChat: (row) => add('chats', row),
    listAttempts: async (moduleId) =>
      (await read()).attempts.filter((a) => a.moduleId === moduleId).reverse(),
    listChats: async (moduleId, limit) =>
      (await read()).chats.filter((c) => c.moduleId === moduleId).reverse().slice(0, limit),
  };
}

async function sqlStore(env, sql = require('mssql')) {
  const pool = new sql.ConnectionPool({
    server: env.SQL_SERVER,
    port: Number(env.SQL_PORT) || 1433,
    database: env.SQL_DATABASE,
    user: env.SQL_USER,
    password: env.SQL_PASSWORD,
    options: {
      encrypt: true,
      trustServerCertificate: env.SQL_TRUST_CERT === 'true',
    },
  });
  // Without a listener, a dropped connection would crash the process.
  pool.on('error', (err) => console.error(`sql: ${err.message}`));
  await pool.connect();
  await pool.request().batch(
    await fs.readFile(path.join(__dirname, '..', 'sql', 'schema.sql'), 'utf8'));

  const insert = async (query, params) => {
    const request = pool.request();
    for (const [name, value] of Object.entries(params)) request.input(name, value);
    await request.query(query);
  };

  return {
    kind: 'sqlserver',
    addAttempt: (row) => insert(
      `INSERT INTO attempts (module_id, target, description, score, correct, missing, better_ar, better_en)
       VALUES (@moduleId, @target, @description, @score, @correct, @missing, @betterAr, @betterEn)`,
      {
        moduleId: row.moduleId, target: row.target, description: row.description,
        score: row.score, correct: row.correct, missing: row.missing,
        betterAr: row.better.ar, betterEn: row.better.en,
      }),
    addChat: (row) => insert(
      'INSERT INTO chats (module_id, question, answer, source) VALUES (@moduleId, @question, @answer, @source)',
      { ...row, source: row.source.slice(0, MAX_SOURCE) }),
    listChats: async (moduleId, limit) => {
      const { recordset } = await pool.request().input('moduleId', moduleId).input('limit', limit).query(
        `SELECT TOP (@limit) question, answer, created_at AS createdAt
         FROM chats WHERE module_id = @moduleId ORDER BY id DESC`);
      return recordset;
    },
    listAttempts: async (moduleId) => {
      const { recordset } = await pool.request().input('moduleId', moduleId).query(
        `SELECT target, description, score, created_at AS createdAt
         FROM attempts WHERE module_id = @moduleId ORDER BY id DESC`);
      return recordset;
    },
  };
}

// SQL Server when configured, otherwise a local JSON file.
const createStore = async (env, dataDir) => (env.SQL_SERVER ? sqlStore(env) : fileStore(dataDir));

module.exports = { createStore, fileStore, sqlStore };
