// 허용된 메시지만 로컬 AI 프로세스에 보낸다. 입력 원문은 오류에 포함하지 않는다.
const isProvider = v => typeof v === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(v);
const isModel = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9.:/_-]{0,254}$/.test(v);
const isRevision = v => Number.isSafeInteger(v) && v >= 0;
const methods = {
  settings: {}, usage: {},
  saveKey: {provider:isProvider, key:v => typeof v === 'string' && /^[!-~]{1,4096}$/.test(v)},
  removeKey: {provider:isProvider}, test: {provider:isProvider},
  select: {provider:isProvider, model:isModel},
  generate: {provider:isProvider, model:isModel, noteId:v => typeof v === 'string' && v.length > 0 && v.length <= 64,
    revision:isRevision, requestRevision:isRevision},
};

function registerAI(register, createEngine) {
  const workers = new Set();
  let generationPending = false;
  for (const [name, fields] of Object.entries(methods)) {
    register('ai.' + name, async params => {
      if (!params || typeof params !== 'object' || Array.isArray(params) ||
          Object.keys(params).length !== Object.keys(fields).length ||
          !Object.entries(fields).every(([k, check]) => Object.hasOwn(params, k) && check(params[k])))
        throw new Error('INVALID_PARAMS');
      if (workers.size >= 6 || (name === 'generate' && generationPending)) throw new Error('AI_BUSY');
      const worker = createEngine();
      workers.add(worker);
      if (name === 'generate') generationPending = true;
      try {
        return await worker.request('ai.' + name, params, 120000);
      } finally {
        if (name === 'generate') generationPending = false;
        workers.delete(worker);
        worker.stop();
      }
    });
  }
  return () => { for (const worker of workers) worker.stop(); };
}
module.exports = {registerAI};
