const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {EDITORIAL, MAX_THEMES, hasKeys, themeIssues} = require('../shared/appearance.mjs');

const VERSION = 1;
const MAX_FILE_BYTES = 128 * 1024;
const {O_NONBLOCK, O_NOFOLLOW, O_RDONLY} = fs.constants;

function defaultState(recovered) {
  return {version: VERSION, revision: 0, activeId: EDITORIAL.id, themes: [], recovered};
}

function storageError() {
  return new Error('APPEARANCE_STORAGE_ERROR: 테마 설정 파일을 읽거나 저장하지 못했습니다.');
}

function isRevision(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validThemes(activeId, themes) {
  if (typeof activeId !== 'string' || !Array.isArray(themes) || themes.length > MAX_THEMES) return false;
  const identifiers = new Set([EDITORIAL.id]);
  for (const theme of themes) {
    if (themeIssues(theme).length || identifiers.has(theme.id)) return false;
    identifiers.add(theme.id);
  }
  return identifiers.has(activeId);
}

function decodeState(bytes) {
  try {
    const data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    if (hasKeys(data, ['version', 'revision', 'activeId', 'themes']) &&
        data.version === VERSION && isRevision(data.revision) && validThemes(data.activeId, data.themes)) {
      return {...data, recovered: false};
    }
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
  }
  return defaultState(true);
}

function readState(filename) {
  let fd;
  try {
    fd = fs.openSync(filename, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ENOENT') return defaultState(false);
    if (error.code === 'ELOOP') return defaultState(true);
    throw storageError();
  }

  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return defaultState(true);

    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (offset > MAX_FILE_BYTES) return defaultState(true);
    return decodeState(buffer.subarray(0, offset));
  } catch {
    throw storageError();
  } finally {
    fs.closeSync(fd);
  }
}

function writeState(filename, data) {
  const temporary = filename + '.' + randomUUID() + '.tmp';
  let created = false;
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, JSON.stringify(data) + '\n', 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, filename);
    created = false;
  } catch {
    throw storageError();
  } finally {
    if (created) {
      try {
        fs.unlinkSync(temporary);
      } catch {
        // 저장 오류를 먼저 보고한다.
      }
    }
  }
}

function createAppearanceStore(profile) {
  const filename = path.join(profile, 'themes.json');
  return {
    get() {
      return readState(filename);
    },

    save(request) {
      if (!hasKeys(request, ['expectedRevision', 'activeId', 'themes']) ||
          !isRevision(request.expectedRevision) || !validThemes(request.activeId, request.themes)) {
        throw new Error('INVALID_PARAMS: 테마 값과 활성 테마를 확인해 주세요.');
      }

      // Electron main 한 프로세스에서 읽기부터 교체까지 동기적으로 실행한다.
      const current = readState(filename);
      if (current.revision !== request.expectedRevision || current.revision === Number.MAX_SAFE_INTEGER) {
        throw new Error('CONFLICT: 다른 곳에서 테마를 저장했습니다. 설정을 다시 열어 주세요.');
      }
      const data = {
        version: VERSION,
        revision: current.revision + 1,
        activeId: request.activeId,
        themes: request.themes.map((theme) => ({...theme, name: theme.name.trim()})),
      };
      writeState(filename, data);
      return {...data, recovered: false};
    },
  };
}

module.exports = {createAppearanceStore};
