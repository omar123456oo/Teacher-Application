'use strict';

// Tried in this order. Each one is a separate model, so one being busy does not stop the others.
const MODELS = [
  'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-3.7-flash', 'gemini-3.8-flash',
  'gemini-4-hydrogen', 'gemini-3.1-flash-lite',
];
const SPEECH_MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
// Answers questions well but misses most of a long document: goes last, and its work is marked.
const WEAK = new Set(['gemini-3.1-flash-lite']);

const SECOND = 1000;
const REST = { busy: 30 * SECOND, timeout: 120 * SECOND, quota: 600 * SECOND, missing: 24 * 3600 * SECOND, failed: 20 * SECOND };

const publicError = (status, message) => Object.assign(new Error(message), { status, expose: true });
const invalidReply = () =>
  Object.assign(publicError(502, 'رد غير صالح من Gemini، أعد المحاولة / Invalid model reply, retry'), { reason: 'reply' });

function reasonOf(err) {
  if (err.reason) return err.reason;
  if (err.expose) return 'reply'; // the model answered, but not in a usable way
  if (err.status === 503 || err.status === 500) return 'busy';
  if (err.status === 504 || err.name === 'AbortError' || /abort|timed? ?out/i.test(err.message)) return 'timeout';
  if (err.status === 429) return 'quota';
  if (err.status === 404) return 'missing';
  return 'failed';
}

function finalError(reasons, last) {
  if (reasons.has('busy') || reasons.has('timeout')) {
    return publicError(503, 'كل الـ agents مشغولون الآن، أعد المحاولة بعد دقيقة / All agents are busy, try again in a minute');
  }
  if (last.expose) return last;
  if (reasons.has('quota')) {
    return publicError(429, 'انتهى حد الاستخدام لكل الـ agents، انتظر ثم أعد المحاولة / Every agent reached its quota, wait and retry');
  }
  return publicError(502, 'تعذر الاتصال بـ Gemini، راجع سجل الخادم / Gemini request failed, see the server log');
}

function modelList(env) {
  const chosen = (env.GEMINI_MODELS || '').split(',').map((m) => m.trim()).filter(Boolean);
  return [...new Set(chosen.length ? chosen : [env.GEMINI_MODEL, ...MODELS].filter(Boolean))];
}

// Gives a task to the first agent, and to the next one when it fails, hangs or answers badly.
function createAgents(models, { waits = [4 * SECOND, 12 * SECOND] } = {}) {
  const agents = models.map((model, i) => ({ model, number: i + 1, weak: WEAK.has(model), restUntil: 0, reason: '' }));
  const working = new Map(); // job -> agent

  // Agents that failed recently wait their turn behind the others.
  const inOrder = () => {
    const now = Date.now();
    const ready = agents.filter((a) => a.restUntil <= now);
    return ready.length ? ready : agents.filter((a) => a.reason !== 'missing');
  };

  return {
    // `task` receives the model and the time it may take, and returns the finished result.
    async run(task, { timeout = 35 * SECOND, total = 110 * SECOND } = {}) {
      const job = Symbol('job');
      const reasons = new Set();
      const end = Date.now() + total;
      let last = publicError(503, 'لا يوجد agent متاح / No agent is available');
      let tried = 0;
      try {
        for (let round = 0; ; round += 1) {
          for (const agent of inOrder()) {
            const left = end - Date.now();
            if (left < Math.min(10 * SECOND, timeout / 2)) throw finalError(reasons, last);
            working.set(job, agent);
            tried += 1;
            try {
              const value = await task(agent.model, Math.min(timeout, left));
              agent.restUntil = 0;
              agent.reason = '';
              return { value, agent: { number: agent.number, model: agent.model, weak: agent.weak, tried } };
            } catch (err) {
              const reason = reasonOf(err);
              reasons.add(reason);
              last = err;
              if (REST[reason]) Object.assign(agent, { restUntil: Date.now() + REST[reason], reason });
              console.error(`agent ${agent.number} (${agent.model}) ${reason}: ${String(err.message).slice(0, 300)}`);
            }
          }
          const wait = waits[round];
          // Only waiting helps against busy agents; other failures would repeat.
          if (wait === undefined || !(reasons.has('busy') || reasons.has('timeout'))) throw finalError(reasons, last);
          working.delete(job);
          await new Promise((resolve) => { setTimeout(resolve, wait); });
        }
      } finally {
        working.delete(job);
      }
    },

    status() {
      const now = Date.now();
      const busy = new Set(working.values());
      return agents.map((a) => ({
        number: a.number,
        model: a.model,
        weak: a.weak,
        state: busy.has(a) ? 'working' : a.restUntil > now ? 'resting' : 'ready',
        reason: a.restUntil > now ? a.reason : '',
        seconds: Math.max(0, Math.ceil((a.restUntil - now) / SECOND)),
      }));
    },
  };
}

module.exports = { createAgents, modelList, SPEECH_MODELS, invalidReply };
