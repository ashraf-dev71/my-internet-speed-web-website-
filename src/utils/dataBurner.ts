// Data Burner engine (v2.3.0).
//
// Burns a user-chosen amount of data against Cloudflare's public
// speed endpoints (the same __down/__up the speed test uses) so
// expiring mobile data can be used up intentionally. Every byte
// reported is a byte actually received (download, counted from the
// stream and discarded) or actually acknowledged by the server
// (upload, counted only after the POST completes — browsers expose
// no upload progress, so in-flight upload bytes are never invented).
// Nothing is stored: download chunks are counted and dropped.

export type BurnMode = 'download' | 'upload' | 'both';
export type BurnStatus = 'idle' | 'running' | 'paused' | 'completed' | 'stopped' | 'error';
export type BurnOutcome = 'completed' | 'stopped' | 'error';

export const MB = 1_000_000; // decimal MB everywhere in the burner, labelled in UI
export const BURN_PRESETS_MB = [100, 500, 1000, 5000, 10000];
export const BURN_MIN_MB = 0.1;
export const BURN_MAX_MB = 50_000; // 50 GB hard cap per burn
export const BURN_HISTORY_KEY = 'netpulse_burn_history_v1';
export const BURN_HISTORY_CAP = 20;

const DOWN_URL = 'https://speed.cloudflare.com/__down';
const UP_URL = 'https://speed.cloudflare.com/__up';

export interface BurnSnapshot {
  status: BurnStatus;
  targetBytes: number;
  burnedBytes: number;
  downloadBytes: number;
  uploadBytes: number;
  elapsedMs: number;
  /** Rolling real speed over the last ~2s of counted bytes. */
  speedMbps: number;
  averageMbps: number;
  etaMs: number | null;
  /** 0..1 (can exceed 1 only by an in-flight chunk; UI clamps display). */
  progress: number;
  error: string | null;
  mode: BurnMode;
  connections: number;
}

export interface BurnHistoryEntry {
  id: string;
  timestamp: number;
  targetBytes: number;
  burnedBytes: number;
  downloadBytes: number;
  uploadBytes: number;
  mode: BurnMode;
  connections: number;
  durationMs: number;
  averageMbps: number;
  outcome: BurnOutcome;
}

export function parseCustomTargetMB(input: string): { bytes: number } | { error: string } {
  const text = input.trim().replace(/,/g, '');
  if (!text) return { error: 'Enter a custom amount in MB.' };
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0) {
    return { error: 'Custom amount must be a positive number of MB.' };
  }
  if (value < BURN_MIN_MB) {
    return { error: `Minimum custom amount is ${BURN_MIN_MB} MB.` };
  }
  if (value > BURN_MAX_MB) {
    return { error: `Maximum per burn is ${BURN_MAX_MB.toLocaleString()} MB (50 GB). Run another burn after this one if you need more.` };
  }
  return { bytes: Math.round(value * MB) };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1000;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1000; i++) {
    value /= 1000;
    unit = units[i];
  }
  const text = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
  return `${text.replace(/\.0+$|(\.\d)0$/, '$1')} ${unit}`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const isMode = (v: unknown): v is BurnMode => v === 'download' || v === 'upload' || v === 'both';
const isOutcome = (v: unknown): v is BurnOutcome =>
  v === 'completed' || v === 'stopped' || v === 'error';
const nonNegFinite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Corrupt-safe burn history: junk entries dropped, list capped. */
export function sanitizeBurnHistory(raw: unknown): BurnHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: BurnHistoryEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    if (typeof e.id !== 'string' || !e.id || seen.has(e.id)) continue;
    if (!nonNegFinite(e.timestamp) || !nonNegFinite(e.targetBytes) || e.targetBytes <= 0) continue;
    if (!nonNegFinite(e.burnedBytes) || !nonNegFinite(e.downloadBytes) || !nonNegFinite(e.uploadBytes)) continue;
    if (!nonNegFinite(e.durationMs) || !nonNegFinite(e.averageMbps)) continue;
    if (!isMode(e.mode) || !isOutcome(e.outcome)) continue;
    const connections = nonNegFinite(e.connections) ? Math.min(8, Math.max(1, Math.round(e.connections))) : 1;
    seen.add(e.id);
    out.push({
      id: e.id,
      timestamp: e.timestamp,
      targetBytes: e.targetBytes,
      burnedBytes: e.burnedBytes,
      downloadBytes: e.downloadBytes,
      uploadBytes: e.uploadBytes,
      mode: e.mode,
      connections,
      durationMs: e.durationMs,
      averageMbps: e.averageMbps,
      outcome: e.outcome,
    });
    if (out.length >= BURN_HISTORY_CAP) break;
  }
  return out;
}

export function addBurnHistory(list: BurnHistoryEntry[], entry: BurnHistoryEntry): BurnHistoryEntry[] {
  return sanitizeBurnHistory([entry, ...list.filter((e) => e.id !== entry.id)]);
}

type FetchFn = typeof fetch;

export interface BurnerOptions {
  fetchFn?: FetchFn;
  now?: () => number;
  onUpdate?: (snap: BurnSnapshot) => void;
}

interface Sample { t: number; bytes: number }

export class DataBurnerEngine {
  private fetchFn: FetchFn;
  private now: () => number;
  private onUpdate?: (snap: BurnSnapshot) => void;

  private status: BurnStatus = 'idle';
  private targetBytes = 1000 * MB;
  private mode: BurnMode = 'download';
  private connections = 4;

  private downloadBytes = 0;
  private uploadBytes = 0;
  /** burned + in-flight reservations; claims keep parallel streams from overshooting the target together. */
  private claimedBytes = 0;
  private accumulatedMs = 0;
  private runStartedAt: number | null = null;
  private error: string | null = null;
  private samples: Sample[] = [];
  private lastEmit = 0;
  private sessionGen = 0;
  private controller: AbortController | null = null;
  private sessionPromise: Promise<void> | null = null;
  private seq = 0;
  /** Unique per fresh burn so history is recorded once per burn. */
  sessionId = '';

  constructor(opts: BurnerOptions = {}) {
    this.fetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init));
    this.now = opts.now ?? (() => performance.now());
    this.onUpdate = opts.onUpdate;
  }

  configure(cfg: { targetBytes: number; mode: BurnMode; connections: number }) {
    if (this.status === 'running' || this.status === 'paused') return;
    this.targetBytes = Math.max(1, Math.round(cfg.targetBytes));
    this.mode = cfg.mode;
    this.connections = Math.min(8, Math.max(1, Math.round(cfg.connections)));
    this.resetCounters();
    this.status = 'idle';
    this.emit(true);
  }

  /** Fresh burn from idle/completed/stopped/error. */
  start() {
    if (this.status === 'running') return;
    if (this.status === 'paused') { this.resume(); return; }
    this.resetCounters();
    this.sessionId = `burn_${Date.now()}_${this.seq++}`;
    this.beginSession();
  }

  pause() {
    if (this.status !== 'running') return;
    this.freezeElapsed();
    this.status = 'paused';
    this.sessionGen++;
    this.controller?.abort();
    this.controller = null;
    // In-flight reservations die with the aborted streams; only
    // counted bytes stay claimed so resume continues from the total.
    this.claimedBytes = this.burned;
    this.emit(true);
  }

  /** Continue a paused or errored burn from the counted total. */
  resume() {
    if (this.status !== 'paused' && this.status !== 'error') return;
    if (this.burned >= this.targetBytes) { this.complete(); return; }
    this.error = null;
    this.claimedBytes = this.burned;
    this.beginSession();
  }

  stop() {
    if (this.status !== 'running' && this.status !== 'paused' && this.status !== 'error') return;
    this.freezeElapsed();
    this.status = 'stopped';
    this.sessionGen++;
    this.controller?.abort();
    this.controller = null;
    this.claimedBytes = this.burned;
    this.emit(true);
  }

  reset() {
    this.sessionGen++;
    this.controller?.abort();
    this.controller = null;
    this.resetCounters();
    this.status = 'idle';
    this.emit(true);
  }

  get burned() { return this.downloadBytes + this.uploadBytes; }

  getSnapshot(): BurnSnapshot {
    const elapsedMs = this.elapsedMs();
    const burned = this.burned;
    const speedMbps = this.rollingMbps(elapsedMs);
    const remaining = Math.max(0, this.targetBytes - burned);
    return {
      status: this.status,
      targetBytes: this.targetBytes,
      burnedBytes: burned,
      downloadBytes: this.downloadBytes,
      uploadBytes: this.uploadBytes,
      elapsedMs,
      speedMbps,
      averageMbps: elapsedMs > 0 ? (burned * 8) / (elapsedMs / 1000) / 1_000_000 : 0,
      etaMs: this.status === 'running' && speedMbps > 0 && remaining > 0
        ? (remaining * 8) / (speedMbps * 1_000_000) * 1000
        : null,
      progress: this.targetBytes > 0 ? burned / this.targetBytes : 0,
      error: this.error,
      mode: this.mode,
      connections: this.connections,
    };
  }

  historyEntry(outcome: BurnOutcome): BurnHistoryEntry {
    const snap = this.getSnapshot();
    return {
      id: this.sessionId || `burn_${Date.now()}_${this.seq++}`,
      timestamp: Date.now(),
      targetBytes: snap.targetBytes,
      burnedBytes: snap.burnedBytes,
      downloadBytes: snap.downloadBytes,
      uploadBytes: snap.uploadBytes,
      mode: snap.mode,
      connections: snap.connections,
      durationMs: Math.round(snap.elapsedMs),
      averageMbps: Math.round(snap.averageMbps * 10) / 10,
      outcome,
    };
  }

  // ---- internals ----

  private resetCounters() {
    this.downloadBytes = 0;
    this.uploadBytes = 0;
    this.claimedBytes = 0;
    this.accumulatedMs = 0;
    this.runStartedAt = null;
    this.error = null;
    this.samples = [];
  }

  private elapsedMs(): number {
    return this.accumulatedMs + (this.runStartedAt !== null ? this.now() - this.runStartedAt : 0);
  }

  private freezeElapsed() {
    this.accumulatedMs = this.elapsedMs();
    this.runStartedAt = null;
  }

  private rollingMbps(elapsedMs: number): number {
    if (this.status !== 'running') return 0;
    const windowStart = elapsedMs - 2000;
    // Oldest sample inside (or just before) the window.
    let base: Sample = { t: Math.max(0, windowStart), bytes: 0 };
    for (const s of this.samples) {
      if (s.t <= windowStart) base = s;
      else break;
    }
    const dt = elapsedMs - base.t;
    if (dt < 100) return 0;
    return ((this.burned - base.bytes) * 8) / (dt / 1000) / 1_000_000;
  }

  private recordSample() {
    const t = this.elapsedMs();
    this.samples.push({ t, bytes: this.burned });
    while (this.samples.length > 2 && this.samples[1].t < t - 3000) this.samples.shift();
  }

  private emit(force = false) {
    const now = this.now();
    if (!force && now - this.lastEmit < 100) return;
    this.lastEmit = now;
    this.onUpdate?.(this.getSnapshot());
  }

  private beginSession() {
    const gen = ++this.sessionGen;
    this.status = 'running';
    this.runStartedAt = this.now();
    this.controller = new AbortController();
    this.recordSample();
    this.emit(true);
    this.sessionPromise = this.runWorkers(gen, this.controller.signal).catch(() => undefined);
    void this.sessionPromise;
  }

  private complete() {
    this.freezeElapsed();
    this.status = 'completed';
    this.sessionGen++;
    this.controller?.abort();
    this.controller = null;
    this.claimedBytes = this.burned;
    this.emit(true);
  }

  private fail(message: string) {
    this.freezeElapsed();
    this.status = 'error';
    this.error = message;
    this.sessionGen++;
    this.controller?.abort();
    this.controller = null;
    this.claimedBytes = this.burned;
    this.emit(true);
  }

  /** Reserve up to maxChunk bytes against the target. 0 = fully claimed. */
  private claim(maxChunk: number): number {
    const remaining = this.targetBytes - this.claimedBytes;
    if (remaining <= 0) return 0;
    const size = Math.min(maxChunk, remaining);
    this.claimedBytes += size;
    return size;
  }

  private release(gen: number, unreceived: number) {
    // A stale worker from a paused/stopped session must not release
    // claims belonging to a newer session (rapid restart overshoot).
    if (gen !== this.sessionGen) return;
    if (unreceived > 0) this.claimedBytes = Math.max(this.burned, this.claimedBytes - unreceived);
  }

  private countBytes(kind: 'download' | 'upload', bytes: number, gen: number) {
    if (gen !== this.sessionGen || bytes <= 0) return;
    if (kind === 'download') this.downloadBytes += bytes;
    else this.uploadBytes += bytes;
    this.recordSample();
    if (this.burned >= this.targetBytes) {
      // Target reached: stop everything. Final burned amount is the
      // actual counted total, which may exceed the target only by a
      // chunk that was already in flight — reported honestly.
      this.complete();
      return;
    }
    this.emit();
  }

  private async runWorkers(gen: number, signal: AbortSignal): Promise<void> {
    const downWorkers = this.mode === 'upload' ? 0
      : this.mode === 'download' ? this.connections
      : Math.ceil(this.connections / 2);
    const upWorkers = this.mode === 'download' ? 0
      : this.mode === 'upload' ? this.connections
      : Math.ceil(this.connections / 2);
    let failures = 0;
    const workers: Promise<void>[] = [];
    for (let i = 0; i < upWorkers; i++) {
      workers.push(this.uploadWorker(gen, signal).then((ok) => { if (!ok) failures++; }));
    }
    for (let i = 0; i < downWorkers; i++) {
      workers.push(this.downloadWorker(gen, signal).then((ok) => { if (!ok) failures++; }));
    }
    await Promise.all(workers);
    if (gen !== this.sessionGen || this.status !== 'running') return;
    if (this.burned >= this.targetBytes) { this.complete(); return; }
    // Every stream ended before the target: honest error, partial kept.
    this.fail(failures > 0
      ? 'Connection failed while burning. The amount counted so far is kept — check your connection and resume.'
      : 'Burn stopped before reaching the target. Resume to continue.');
  }

  private delay(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) { resolve(); return; }
      const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      const onAbort = () => { clearTimeout(t); resolve(); };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Wait until some target bytes are claimable or the session ends. */
  private async claimWait(maxChunk: number, gen: number, signal: AbortSignal): Promise<number> {
    for (;;) {
      if (gen !== this.sessionGen || signal.aborted || this.burned >= this.targetBytes) return 0;
      const size = this.claim(maxChunk);
      if (size > 0) return size;
      // Other streams hold the remaining claim; if one fails and
      // releases, this worker picks it up instead of the burn dying.
      await this.delay(60, signal);
    }
  }

  /** In both mode, cap each claim so fast download streams cannot
   *  reserve the whole target before upload streams count anything. */
  private claimCap(chunkBytes: number): number {
    if (this.mode !== 'both') return chunkBytes;
    return Math.min(chunkBytes, 1_000_000, Math.max(64_000, Math.floor(this.targetBytes / 20)));
  }

  private async downloadWorker(gen: number, signal: AbortSignal): Promise<boolean> {
    let chunkBytes = Math.min(1_000_000, this.targetBytes);
    let consecutiveFailures = 0;
    while (gen === this.sessionGen && !signal.aborted && this.burned < this.targetBytes) {
      const want = await this.claimWait(this.claimCap(chunkBytes), gen, signal);
      if (want <= 0 || gen !== this.sessionGen || signal.aborted) return true;
      const reqStart = this.now();
      let received = 0;
      // No-progress stall guard: abort a request that delivers
      // nothing for 20s so a dead stream cannot hang the burn.
      const req = new AbortController();
      const onAbort = () => req.abort();
      if (signal.aborted) req.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
      let stallTimer = setTimeout(() => req.abort(), 20_000);
      const bumpStall = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => req.abort(), 20_000);
      };
      try {
        const res = await this.fetchFn(
          `${DOWN_URL}?bytes=${want}&_=${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          { cache: 'no-store', signal: req.signal }
        );
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            received += value.byteLength;
            bumpStall();
            this.countBytes('download', value.byteLength, gen);
            if (gen !== this.sessionGen) {
              await reader.cancel().catch(() => undefined);
              break;
            }
          }
        }
      } catch {
        this.release(gen, Math.max(0, want - received));
        clearTimeout(stallTimer);
        signal.removeEventListener('abort', onAbort);
        if (gen !== this.sessionGen || signal.aborted) return true;
        if (++consecutiveFailures > 3) return false;
        await this.delay(300, signal);
        continue;
      }
      clearTimeout(stallTimer);
      signal.removeEventListener('abort', onAbort);
      this.release(gen, Math.max(0, want - received));
      if (received === 0) {
        if (++consecutiveFailures > 3) return false;
        await this.delay(300, signal);
        continue;
      }
      consecutiveFailures = 0;
      const dur = this.now() - reqStart;
      if (dur < 400) chunkBytes = Math.min(25_000_000, chunkBytes * 2);
      else if (dur > 2500) chunkBytes = Math.max(100_000, Math.floor(chunkBytes / 2));
    }
    return true;
  }

  private async uploadWorker(gen: number, signal: AbortSignal): Promise<boolean> {
    let chunkBytes = 64_000;
    let consecutiveFailures = 0;
    const pool = getPayloadPool();
    while (gen === this.sessionGen && !signal.aborted && this.burned < this.targetBytes) {
      const size = await this.claimWait(this.claimCap(Math.min(chunkBytes, pool.length)), gen, signal);
      if (size <= 0 || gen !== this.sessionGen || signal.aborted) return true;
      const reqStart = this.now();
      const req = new AbortController();
      const onAbort = () => req.abort();
      if (signal.aborted) req.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => req.abort(), 30_000);
      try {
        const res = await this.fetchFn(`${UP_URL}?_=${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: pool.subarray(0, size),
          signal: req.signal,
        });
        await res.arrayBuffer().catch(() => undefined);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch {
        // Unacknowledged upload bytes are NOT counted.
        this.release(gen, size);
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (gen !== this.sessionGen || signal.aborted) return true;
        if (++consecutiveFailures > 3) return false;
        await this.delay(300, signal);
        continue;
      }
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      consecutiveFailures = 0;
      // Count only now: the server acknowledged the whole chunk.
      this.countBytes('upload', size, gen);
      const dur = this.now() - reqStart;
      if (dur < 500) chunkBytes = Math.min(2_000_000, chunkBytes * 2);
      else if (dur > 2000) chunkBytes = Math.max(32_000, Math.floor(chunkBytes / 2));
    }
    return true;
  }
}

// Deterministic incompressible-enough payload, built once by doubling.
let payloadPoolCache: Uint8Array | null = null;
function getPayloadPool(): Uint8Array {
  if (payloadPoolCache) return payloadPoolCache;
  const pool = new Uint8Array(2_000_000);
  for (let i = 0; i < 256; i++) pool[i] = (i * 31 + 101) & 0xff;
  let filled = 256;
  while (filled < pool.length) {
    const n = Math.min(filled, pool.length - filled);
    pool.copyWithin(filled, 0, n);
    filled += n;
  }
  payloadPoolCache = pool;
  return pool;
}
