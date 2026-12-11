// Puente de audio entre Web Audio y pulsar-host (plugins nativos).
//
// Un AudioWorklet junta bloques de B muestras, los manda al host (con los eventos MIDI y los cambios de
// parámetros de ese bloque) y reproduce la respuesta D bloques más tarde: latencia fija = D·B muestras.
//  · Instrumentos: los eventos se adelantan esa latencia, así que las notas programadas suenan en su sitio.
//  · Efectos: la salida llega D·B muestras tarde; el mixer compensa el resto de pistas (PDC).
//
// Dos modos:
//  · Directo (en vivo, escritorio): el worklet tiene su propio MessagePort con el proceso principal de
//    Electron, que lo conecta con el host. El audio no pasa por el hilo de la interfaz, así que un repintado
//    lento de React no provoca cortes y se puede usar un D pequeño. Si aun así falta algún bloque, el puente
//    sube D un bloque (y el mixer recalcula la compensación).
//  · Por el hilo principal (exportación offline): el render se pausa cada S muestras hasta tener todas las
//    respuestas pendientes, así que el resultado es exacto y repetible.

const WORKLET = `
class PulsarNativeBridge extends AudioWorkletProcessor {
  constructor(o) {
    super();
    const op = o.processorOptions;
    this.B = op.B; this.D = op.D; this.maxD = op.maxD || op.D; this.effect = op.effect; this.direct = op.direct;
    this.shift = op.effect ? 0 : op.B * op.D; // antelación de los eventos (instrumentos)
    this.inst = -1;
    this.inL = new Float32Array(this.B); this.inR = new Float32Array(this.B);
    this.fill = 0; this.seq = 0; this.outSeq = -this.D; this.cur = null; this.pos = this.B; this.ready = new Map();
    this.under = 0; this.alive = true; this.hp = null; this.events = []; this.params = []; this.started = false;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'block') this.ready.set(m.seq, m.data);
      else if (m.type === 'port') { this.hp = m.port; this.inst = m.inst; this.hp.onmessage = (r) => this.onResponse(r.data); }
      else if (m.type === 'ev') { let i = this.events.length; while (i > 0 && this.events[i - 1].frame > m.frame) i--; this.events.splice(i, 0, m); }
      else if (m.type === 'pr') this.params.push(m);
      else if (m.type === 'stats') this.port.postMessage({ type: 'stats', under: this.under, seq: this.seq, D: this.D });
      else if (m.type === 'stop') { this.alive = false; if (this.hp) { try { this.hp.close(); } catch (e) {} } }
    };
  }
  onResponse(ab) {
    if (!(ab instanceof ArrayBuffer)) return;
    const dv = new DataView(ab);
    const seq = dv.getUint32(4, true), frames = dv.getUint32(8, true), outCh = dv.getUint32(12, true);
    const B = this.B, block = new Float32Array(2 * B);
    if (frames === B) {
      const src = new Float32Array(ab, 16, frames * outCh);
      block.set(src.subarray(0, B), 0); block.set(src.subarray(outCh > 1 ? B : 0, (outCh > 1 ? B : 0) + B), B);
    }
    this.ready.set(seq, block);
  }
  sendDirect(seq, frame, data) {
    const B = this.B;
    const w0 = frame + this.shift, w1 = w0 + B;
    const evs = [];
    while (this.events.length && this.events[0].frame < w1) { const e = this.events.shift(); evs.push(e); }
    let prs = [];
    if (this.params.length) { const keep = []; for (const p of this.params) (p.frame < w1 ? prs : keep).push(p); this.params = keep; }
    const inCh = this.effect ? 2 : 0;
    const ab = new ArrayBuffer(24 + evs.length * 8 + prs.length * 8 + inCh * B * 4);
    const dv = new DataView(ab);
    dv.setUint32(0, this.inst, true); dv.setUint32(4, seq, true); dv.setUint32(8, B, true); dv.setUint32(12, inCh, true); dv.setUint32(16, evs.length, true);
    let o = 20;
    for (const e of evs) { dv.setUint32(o, Math.min(B - 1, Math.max(0, e.frame - w0)), true); dv.setUint8(o + 4, e.st); dv.setUint8(o + 5, e.d1); dv.setUint8(o + 6, e.d2); o += 8; }
    dv.setUint32(o, prs.length, true); o += 4;
    for (const p of prs) { dv.setUint32(o, p.index, true); dv.setFloat32(o + 4, p.value, true); o += 8; }
    if (inCh) new Float32Array(ab, o, 2 * B).set(data);
    this.hp.postMessage(ab); // sin transferir: MessagePortMain de Electron no acepta ArrayBuffers transferidos
  }
  process(inputs, outputs) {
    const out = outputs[0]; const n = out[0].length; const B = this.B;
    const inp = inputs[0];
    if (this.direct && !this.hp) { for (let c = 0; c < out.length; c++) out[c].fill(0); return this.alive; }
    if (this.fill === 0) this.blockFrame = currentFrame; // instante real (en muestras del contexto) del bloque
    if (this.effect && inp && inp.length) {
      const l = inp[0], r = inp[1] || inp[0];
      this.inL.set(l, this.fill); this.inR.set(r, this.fill);
    } else { this.inL.fill(0, this.fill, this.fill + n); this.inR.fill(0, this.fill, this.fill + n); }
    this.fill += n;
    if (this.pos >= B) {
      const s = this.outSeq++;
      this.cur = null;
      if (s >= 0) {
        this.cur = this.ready.get(s) || null; this.ready.delete(s);
        if (!this.cur) {
          this.under++;
          // modo directo: un bloque no llegó a tiempo -> se amplía el margen un bloque (una sola vez por hueco)
          if (this.direct && this.D < this.maxD) { this.D++; this.outSeq--; this.shift = this.effect ? 0 : B * this.D; this.port.postMessage({ type: 'latency', D: this.D }); }
        }
      }
      this.pos = 0;
    }
    for (let c = 0; c < out.length; c++) {
      if (this.cur) out[c].set(this.cur.subarray(Math.min(c, 1) * B + this.pos, Math.min(c, 1) * B + this.pos + n));
      else out[c].fill(0);
    }
    this.pos += n;
    if (this.fill >= B) {
      const data = new Float32Array(2 * B);
      if (this.effect) { data.set(this.inL, 0); data.set(this.inR, B); }
      if (this.direct) this.sendDirect(this.seq, this.blockFrame, data);
      else this.port.postMessage({ type: 'req', seq: this.seq, frame: this.blockFrame, data }, [data.buffer]);
      this.seq++; this.fill = 0;
    }
    return this.alive;
  }
}
registerProcessor('pulsar-native-bridge', PulsarNativeBridge);
`;

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();
export function loadBridgeWorklet(ctx: BaseAudioContext): Promise<void> {
  let p = loaded.get(ctx);
  if (!p) { p = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))); loaded.set(ctx, p); }
  return p;
}

export interface BridgeTransport {
  send(ab: ArrayBuffer): void;
  register(inst: number, b: Bridge): void;
  unregister(inst: number, b: Bridge): void;
  /** Canal directo worklet <-> host para una instancia (sólo en vivo, escritorio). */
  openDirect?(inst: number): Promise<MessagePort | null>;
}

interface TimedEvent { frame: number; st: number; d1: number; d2: number }
interface TimedParam { frame: number; index: number; value: number }

export interface BridgeOptions { direct?: boolean; maxD?: number }

export class Bridge {
  node: AudioWorkletNode | null = null;
  input!: GainNode;
  output!: GainNode;
  readonly ready: Promise<void>;
  /** Latencia total que introduce este puente en su salida (muestras): la del puente + la del plugin. */
  latency = 0;
  pluginLatency = 0;
  /** Se llama cuando cambia la latencia (el puente directo amplía su margen tras un corte). */
  onLatency: (() => void) | null = null;
  private events: TimedEvent[] = [];
  private params: TimedParam[] = [];
  private inst = -1;
  private transport: BridgeTransport | null = null;
  direct = false;
  outstanding = 0;
  received = 0;
  private waiters: (() => void)[] = [];
  disposed = false;

  constructor(public ctx: BaseAudioContext, public kind: 'instrument' | 'effect', public B: number, public D: number, inst: Promise<{ inst: number; latency: number; transport: BridgeTransport } | null>, opts: BridgeOptions = {}) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.latency = kind === 'effect' ? B * D : 0;
    this.ready = (async () => {
      await loadBridgeWorklet(ctx);
      const r = await inst;
      if (!r || this.disposed) return;
      this.inst = r.inst; this.transport = r.transport;
      this.pluginLatency = r.latency || 0;
      let hp: MessagePort | null = null;
      if (opts.direct && r.transport.openDirect) hp = await r.transport.openDirect(r.inst);
      if (this.disposed) { hp?.close(); return; }
      this.direct = !!hp;
      this.updateLatency();
      const node = new AudioWorkletNode(ctx, 'pulsar-native-bridge', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit',
        processorOptions: { B, D: this.D, maxD: this.direct ? Math.max(this.D, opts.maxD ?? 16) : this.D, effect: kind === 'effect', direct: this.direct },
      });
      node.port.onmessage = (e) => this.onWorklet(e.data);
      if (hp) {
        node.port.postMessage({ type: 'port', port: hp, inst: r.inst }, [hp]);
        // lo que se programó antes de tener el worklet
        for (const e of this.events) node.port.postMessage({ type: 'ev', ...e });
        for (const p of this.params) node.port.postMessage({ type: 'pr', ...p });
        this.events = []; this.params = [];
      }
      this.input.connect(node).connect(this.output);
      this.node = node;
      r.transport.register(r.inst, this);
    })();
  }

  private updateLatency() {
    const l = this.kind === 'effect' ? this.B * this.D + this.pluginLatency : 0;
    if (l !== this.latency) { this.latency = l; this.onLatency?.(); }
  }

  /** Evento MIDI en el instante `time` (segundos del contexto). */
  midi(time: number, st: number, d1: number, d2: number) {
    const frame = Math.round(time * this.ctx.sampleRate);
    const ev = { frame, st, d1: d1 & 127, d2: d2 & 127 };
    if (this.direct && this.node) { this.node.port.postMessage({ type: 'ev', ...ev }); return; }
    // inserción ordenada (normalmente al final)
    let i = this.events.length;
    while (i > 0 && this.events[i - 1].frame > frame) i--;
    this.events.splice(i, 0, ev);
  }
  param(time: number, index: number, value: number) {
    const p = { frame: Math.round(time * this.ctx.sampleRate), index, value };
    if (this.direct && this.node) { this.node.port.postMessage({ type: 'pr', ...p }); return; }
    this.params.push(p);
  }
  allNotesOff(time: number) { for (let c = 0; c < 16; c++) this.midi(time, 0xb0 | c, 123, 0); }

  private onWorklet(m: { type: string; seq: number; frame: number; data: Float32Array; under?: number; D?: number }) {
    if (m.type === 'stats') { this.statsResolve?.(m.under ?? 0); return; }
    if (m.type === 'latency') { this.D = m.D!; this.updateLatency(); return; }
    if (m.type !== 'req' || !this.transport) return;
    const B = this.B;
    const blockFrame = m.frame;
    // los instrumentos reciben los eventos con antelación (la latencia del puente se compensa)
    const shift = this.kind === 'instrument' ? B * this.D : 0;
    const w0 = blockFrame + shift, w1 = w0 + B;
    const evs: TimedEvent[] = [];
    while (this.events.length && this.events[0].frame < w1) {
      const e = this.events.shift()!;
      evs.push({ ...e, frame: Math.max(0, e.frame - w0) }); // los que llegan tarde van al inicio del bloque
    }
    const prs: TimedParam[] = [];
    if (this.params.length) {
      const keep: TimedParam[] = [];
      for (const p of this.params) (p.frame < w1 ? prs : keep).push(p);
      this.params = keep;
    }
    const inCh = this.kind === 'effect' ? 2 : 0;
    const ab = new ArrayBuffer(24 + evs.length * 8 + prs.length * 8 + inCh * B * 4);
    const dv = new DataView(ab);
    dv.setUint32(0, this.inst, true); dv.setUint32(4, m.seq, true); dv.setUint32(8, B, true); dv.setUint32(12, inCh, true); dv.setUint32(16, evs.length, true);
    let o = 20;
    for (const e of evs) { dv.setUint32(o, Math.min(B - 1, e.frame), true); dv.setUint8(o + 4, e.st); dv.setUint8(o + 5, e.d1); dv.setUint8(o + 6, e.d2); o += 8; }
    dv.setUint32(o, prs.length, true); o += 4;
    for (const p of prs) { dv.setUint32(o, p.index, true); dv.setFloat32(o + 4, p.value, true); o += 8; }
    if (inCh) new Float32Array(ab, o, 2 * B).set(m.data);
    this.outstanding++;
    this.transport.send(ab);
  }

  /** Respuesta del host (tipo 3) para este puente (modo por hilo principal). */
  onResponse(seq: number, frames: number, outCh: number, data: Float32Array) {
    if (this.direct) return;
    const B = this.B;
    const block = new Float32Array(2 * B);
    if (frames === B) { block.set(data.subarray(0, B), 0); block.set(data.subarray(outCh > 1 ? B : 0, (outCh > 1 ? B : 0) + B), B); }
    this.node?.port.postMessage({ type: 'block', seq, data: block }, [block.buffer]);
    this.outstanding = Math.max(0, this.outstanding - 1);
    this.received++;
    if (this.outstanding === 0) { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); }
  }

  /** Espera a tener respuesta de todos los bloques hasta `blocks` (render offline). */
  async waitFor(blocks: number) {
    const t0 = performance.now();
    while (this.received < blocks) {
      if (performance.now() - t0 > 10000) throw new Error('el host de plugins no responde');
      await new Promise<void>((r) => { this.waiters.push(r); setTimeout(r, 20); });
    }
  }

  private statsResolve: ((u: number) => void) | null = null;
  /** Bloques que faltaron a tiempo (huecos de silencio). */
  stats(): Promise<number> {
    if (!this.node) return Promise.resolve(0);
    return new Promise((r) => { this.statsResolve = r; this.node!.port.postMessage({ type: 'stats' }); setTimeout(() => r(-1), 1000); });
  }

  dispose() {
    this.disposed = true;
    try { this.node?.port.postMessage({ type: 'stop' }); this.input.disconnect(); this.node?.disconnect(); this.output.disconnect(); } catch { /* */ }
    if (this.transport && this.inst >= 0) {
      this.transport.unregister(this.inst, this); // el canal directo se cierra con el worklet ('stop')
    }
  }
}
