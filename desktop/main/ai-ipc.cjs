// 허용된 메시지만 로컬 AI 프로세스에 보낸다. 입력 원문은 오류에 포함하지 않는다.
const isProvider = v => typeof v === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(v);
const isModel = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9.:/_-]{0,254}$/.test(v);
const isRevision = v => Number.isSafeInteger(v) && v >= 0;
const isVersion = v => isRevision(v) && v > 0;
const isId = v => typeof v === 'string' && v.length > 0 && v.length <= 64;
const isInstruction = v => typeof v === 'string' && v.length <= 16000 && v.trim().length > 0 && Array.from(v).length <= 8000;
const methods = {
  rewrite: {id:isId, blockId:isId, expectedRevision:isVersion, instruction:isInstruction, provider:isProvider, model:isModel},
  applyPreset: {id:isId, blockId:v => v === null || isId(v), expectedRevision:isVersion,
    presetId:isId, presetVersion:isVersion, requestRevision:isRevision, provider:isProvider, model:isModel},
  settings: {}, usage: {},
  saveKey: {provider:isProvider, key:v => typeof v === 'string' && /^[!-~]{1,4096}$/.test(v)},
  removeKey: {provider:isProvider}, test: {provider:isProvider},
  select: {provider:isProvider, model:isModel},
  generate: {provider:isProvider, model:isModel, noteId:isId,
    revision:isRevision, requestRevision:isRevision},
};

function registerAI(register, createEngine) {
  const workers = new Set();
  let generationPending = false;
  for (const [name, fields] of Object.entries(methods)) {
    const generatesText = ['generate', 'rewrite', 'applyPreset'].includes(name);
    register('ai.' + name, async params => {
      if (!params || typeof params !== 'object' || Array.isArray(params) ||
          Object.keys(params).length !== Object.keys(fields).length ||
          !Object.entries(fields).every(([k, check]) => Object.hasOwn(params, k) && check(params[k])))
        throw new Error('INVALID_PARAMS');
      if (workers.size >= 6 || (generatesText && generationPending)) throw new Error('AI_BUSY');
      const worker = createEngine();
      workers.add(worker);
      if (generatesText) generationPending = true;
      try {
        // 글 생성은 형식 오류에 한해 제공자 제한 시간(90초)을 한 번 더 사용한다.
        const timeout = name === 'generate' ? 200000 : 120000;
        return await worker.request('ai.' + name, params, timeout);
      } finally {
        if (generatesText) generationPending = false;
        workers.delete(worker);
        worker.stop();
      }
    });
  }
  return () => { for (const worker of workers) worker.stop(); };
}
module.exports = {registerAI};
