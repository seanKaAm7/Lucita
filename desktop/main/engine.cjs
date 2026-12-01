const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');

class Engine {
  constructor(program, args) {
    this.pending = new Map();
    this.child = spawn(program, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    const reader = createInterface({ input: this.child.stdout });
    reader.on('line', line => {
      let packet;
      try { packet = JSON.parse(line); } catch { this.stop(); return; }
      const handler = this.pending.get(packet?.id);
      if (!handler) return;
      if (packet.error) handler.reject(new Error(packet.error.code + ': ' + packet.error.message));
      else handler.resolve(packet.result);
    });
    const disconnected = () => {
      this.closed = true;
      for (const handler of this.pending.values()) handler.reject(new Error('ENGINE_OFFLINE: 엔진 연결이 끊겼습니다.'));
    };
    this.child.once('error', disconnected);
    this.child.once('exit', disconnected);
    this.child.stdin.on('error', disconnected);
    this.disconnect = disconnected;
  }
  request(method, params = {}, timeoutMs = 15000) {
    if (this.closed) return Promise.reject(new Error('ENGINE_OFFLINE'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const done = (fn, value) => {
        clearTimeout(timer);
        this.pending.delete(id);
        fn(value);
      };
      const timer = setTimeout(() => done(reject, new Error('ENGINE_TIMEOUT')), timeoutMs);
      this.pending.set(id, {resolve: value => done(resolve, value), reject: err => done(reject, err)});
      this.child.stdin.write(JSON.stringify({id, method, params}) + '\n', error => {
        if (error) done(reject, error);
      });
    });
  }
  stop() {
    this.disconnect();
    this.child.stdin.end();
    this.child.kill();
  }
}
module.exports = { Engine };
