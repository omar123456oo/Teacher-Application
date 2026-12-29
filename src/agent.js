'use strict';

const MAX_STEPS = 6;

const idParam = {
  type: 'object',
  properties: { moduleId: { type: 'string' } },
  required: ['moduleId'],
};

// Every tool is read-only: the agent can never change module content.
function createTools({ listModules, getModule, store, moduleId }) {
  const tools = {
    list_modules: {
      description: 'List the ids and names of all approved modules.',
      run: () => listModules(),
    },
    get_module: {
      description: 'Read one approved module, to check how it relates to the current one.',
      parametersJsonSchema: idParam,
      run: (args) => getModule(String(args.moduleId)),
    },
    get_attempts: {
      description: 'Past practice attempts of the learner in the current module, newest first.',
      run: async () => (await store.listAttempts(moduleId)).slice(0, 20),
    },
    get_chat_history: {
      description: 'Past questions of the learner and your answers in the current module, newest first.',
      run: () => store.listChats(moduleId, 10),
    },
  };

  return {
    declarations: Object.entries(tools).map(([name, { description, parametersJsonSchema }]) =>
      ({ name, description, ...(parametersJsonSchema && { parametersJsonSchema }) })),
    // Errors go back to the model so it can recover, without internal details.
    async run(name, args) {
      if (!Object.hasOwn(tools, name)) return { error: 'unknown tool' };
      try {
        return { output: await tools[name].run(args || {}) };
      } catch (err) {
        console.error(`tool ${name}: ${err.message}`);
        return { error: 'tool failed' };
      }
    },
  };
}

// Calls the model until it answers without asking for a tool.
async function runAgent({ generate, parts, toolbox }) {
  const contents = [{ role: 'user', parts }];
  const steps = [];
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const response = await generate(contents, toolbox.declarations);
    const calls = response.functionCalls;
    if (!calls?.length) return { text: response.text, steps };

    contents.push(response.candidates[0].content); // keeps thought signatures
    const results = [];
    for (const call of calls) {
      steps.push(call.name);
      results.push({
        functionResponse: { id: call.id, name: call.name, response: await toolbox.run(call.name, call.args) },
      });
    }
    contents.push({ role: 'user', parts: results });
  }
  const err = new Error('لم يصل الـ agent إلى إجابة، أعد المحاولة / Agent did not finish, retry');
  err.status = 502;
  err.expose = true;
  throw err;
}

module.exports = { createTools, runAgent };
