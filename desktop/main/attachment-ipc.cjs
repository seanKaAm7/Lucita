const { constants, promises: fs } = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 4 * 1024 * 1024;

function checkNoteId(noteId) {
  if (typeof noteId !== 'string' || !noteId.length || [...noteId].length > 64) throw new Error('INVALID_PARAMS');
}

function registerAttachments(register, engine, chooseFile) {
  function add(params) {
    if (!params || Object.keys(params).length !== 3) throw new Error('INVALID_PARAMS');
    const { noteId, originalName, bytes } = params;
    checkNoteId(noteId);
    if (typeof originalName !== 'string' || !originalName.trim() || [...originalName].length > 255 ||
        /[/\\\x00-\x1f\x7f]/.test(originalName) || !(bytes instanceof Uint8Array)) throw new Error('INVALID_PARAMS');
    if (bytes.byteLength > MAX_BYTES) throw new Error('ATTACHMENT_TOO_LARGE');
    return engine.request('attachments.import', {noteId, originalName, dataBase64:Buffer.from(bytes).toString('base64')});
  }
  register('attachments.add', add);
  register('attachments.pick', async params => {
    if (!params || Object.keys(params).length !== 1) throw new Error('INVALID_PARAMS');
    checkNoteId(params.noteId);
    const { canceled, filePaths } = await chooseFile();
    if (canceled || !filePaths.length) return null;
    let file;
    let bytes;
    try {
      file = await fs.open(filePaths[0], constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = await file.stat();
      if (!stat.isFile()) throw new Error('INVALID_FILE');
      if (stat.size > MAX_BYTES) throw new Error('ATTACHMENT_TOO_LARGE');
      const chunks = [];
      let size = 0;
      for await (const chunk of file.createReadStream({autoClose:false})) {
        size += chunk.length;
        if (size > MAX_BYTES) throw new Error('ATTACHMENT_TOO_LARGE');
        chunks.push(chunk);
      }
      bytes = Buffer.concat(chunks, size);
    } catch (error) {
      throw new Error(error.message === 'ATTACHMENT_TOO_LARGE' ? error.message : 'ATTACHMENT_READ_FAILED');
    } finally {
      await file?.close();
    }
    return add({noteId:params.noteId, originalName:path.basename(filePaths[0]), bytes});
  });
}
module.exports = {registerAttachments};
