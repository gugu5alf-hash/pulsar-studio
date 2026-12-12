// Cliente del proceso pulsar-host (plugins VST3/AU). Lo usa electron/main.cjs; también sirve para pruebas con Node.
// Protocolo: ver native/pulsar-host/Source/Main.cpp.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

/** Busca el ejecutable: variable PULSAR_HOST, junto a la app empaquetada o en la carpeta de compilación. */
function findHostBinary(appDir) {
  const exe = process.platform === 'win32' ? 'pulsar-host.exe' : 'pulsar-host';
  const cands = [
    process.env.PULSAR_HOST,
    process.resourcesPath && path.join(process.resourcesPath, 'native', exe),
    process.resourcesPath && path.join(process.resourcesPath, 'native', 'pulsar-host.app', 'Contents', 'MacOS', 'pulsar-host'),
    path.join(appDir, 'native', 'bin', exe),
    path.join(appDir, 'native', 'bin', 'pulsar-host.app', 'Contents', 'MacOS', 'pulsar-host'),
    path.join(appDir, 'native', 'build', 'pulsar-host', 'PulsarHost_artefacts', 'Release', exe),
    path.join(appDir, 'native', 'build', 'pulsar-host', 'PulsarHost_artefacts', 'Release', 'pulsar-host.app', 'Contents', 'MacOS', 'pulsar-host'),
  ].filter(Boolean);
  return cands.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

class NativeHost extends EventEmitter {
  constructor(bin) {
    super();
    this.bin = bin;
    this.proc = null;
    this.seq = 0;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.ready = null;
  }

  start() {
    if (this.proc) return this.ready;
    this.proc = spawn(this.bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdout.on('data', (d) => this.onData(d));
    this.proc.stderr.on('data', (d) => this.emit('log', d.toString()));
    this.ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('pulsar-host no respondió')), 15000);
      this.once('ready', () => { clearTimeout(t); resolve(); });
      this.proc.once('exit', (code) => { clearTimeout(t); reject(new Error('pulsar-host terminó (' + code + ')')); });
    });
    this.proc.on('exit', (code, sig) => {
      for (const p of this.pending.values()) p.reject(new Error('pulsar-host terminó'));
      this.pending.clear();
      this.proc = null;
      this.emit('exit', { code, sig });
    });
    return this.ready;
  }

  /** Cierra el host: fin de stdin (sale solo); si no ha salido en `ms`, se mata. Resuelve cuando ha terminado. */
  stop(ms = 1500) {
    const p = this.proc;
    if (!p || p.exitCode !== null || p.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const t = setTimeout(() => { try { p.kill(); } catch { /* */ } setTimeout(resolve, 200); }, ms);
      p.once('exit', () => { clearTimeout(t); resolve(); });
      try { p.stdin.end(); } catch { /* */ }
    });
  }

  onData(d) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.buf.length >= 5) {
      const len = this.buf.readUInt32LE(0);
      if (this.buf.length < 4 + len) break;
      const type = this.buf[4];
      const payload = this.buf.subarray(5, 4 + len);
      this.buf = this.buf.subarray(4 + len);
      if (type === 1) {
        let msg; try { msg = JSON.parse(payload.toString('utf8')); } catch { continue; }
        if (msg.event) { if (msg.event === 'ready') this.emit('ready'); else this.emit('event', msg); continue; }
        const p = this.pending.get(msg.id);
        if (p) { this.pending.delete(msg.id); msg.ok ? p.resolve(msg.result) : p.reject(new Error(String(msg.error))); }
      } else if (type === 4 || type === 6) {
        // 4: muestra grabada por el motor; 6: bloque de un render offline
        const ab = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length);
        this.emit(type === 4 ? 'sample' : 'render', ab);
      } else if (type === 3) {
        // copia: el buffer de entrada se reutiliza
        const ab = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.length);
        this.emit('audio', ab);
      }
    }
  }

  writeFrame(type, data) {
    if (!this.proc) throw new Error('pulsar-host no está en marcha');
    const h = Buffer.alloc(5);
    h.writeUInt32LE(data.length + 1, 0); h[4] = type;
    this.proc.stdin.write(Buffer.concat([h, data]));
  }

  request(cmd, args = {}, timeoutMs = 20000) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const t = timeoutMs ? setTimeout(() => { this.pending.delete(id); reject(new Error(`tiempo agotado: ${cmd}`)); }, timeoutMs) : null;
      this.pending.set(id, { resolve: (v) => { if (t) clearTimeout(t); resolve(v); }, reject: (e) => { if (t) clearTimeout(t); reject(e); } });
      try { this.writeFrame(1, Buffer.from(JSON.stringify({ id, cmd, ...args }), 'utf8')); } catch (e) { this.pending.delete(id); if (t) clearTimeout(t); reject(e); }
    });
  }

  /** Mensaje sin respuesta (eventos del motor: no se espera contestación). */
  notify(cmd, args = {}) { this.writeFrame(1, Buffer.from(JSON.stringify({ cmd, ...args }), 'utf8')); }

  /** Muestra para el motor nativo (tipo 4, ya codificada). */
  sample(ab) { this.writeFrame(4, Buffer.from(ab)); }

  /** Envía un bloque de audio ya codificado (ArrayBuffer con la cabecera de tipo 2). */
  audio(ab) { this.writeFrame(2, Buffer.from(ab)); }
}

module.exports = { NativeHost, findHostBinary };
