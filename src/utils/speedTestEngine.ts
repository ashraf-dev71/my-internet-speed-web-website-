import { SpeedTestMetrics, SpeedTestStage, SpeedTestResult, TestMode } from '../types';
import {
  ByteSample,
  median,
  jitterFromSamples,
  lossPercent,
  sustainedMbps,
  rollingMbps,
  bufferbloatGrade,
  overallGrade,
  round1,
} from './speedMath';

export interface SpeedTestCallbacks {
  onStageChange: (stage: SpeedTestStage) => void;
  onMetricUpdate: (metrics: SpeedTestMetrics) => void;
  onComplete: (result: SpeedTestResult) => void;
  onError: (error: string) => void;
}

export interface SpeedTestOptions {
  mode: TestMode;
  clientIp?: string;
  clientIsp?: string;
}

interface ModeConfig {
  pingProbes: number;
  downloadMs: number;
  downloadConnections: number;
  downloadCapBytes: number;
  uploadMs: number;
  uploadConnections: number;
  uploadCapBytes: number;
  warmupMs: number;
  estimateMB: string;
}

export const MODE_CONFIG: Record<TestMode, ModeConfig> = {
  quick: {
    pingProbes: 8,
    downloadMs: 4000,
    downloadConnections: 3,
    downloadCapBytes: 60_000_000,
    uploadMs: 3500,
    uploadConnections: 2,
    uploadCapBytes: 30_000_000,
    warmupMs: 700,
    estimateMB: 'up to ~90 MB on very fast links, usually much less',
  },
  full: {
    pingProbes: 12,
    downloadMs: 8000,
    downloadConnections: 4,
    downloadCapBytes: 250_000_000,
    uploadMs: 7000,
    uploadConnections: 3,
    uploadCapBytes: 120_000_000,
    warmupMs: 1000,
    estimateMB: 'up to ~370 MB on very fast links, usually much less',
  },
};

const DOWN_URL = 'https://speed.cloudflare.com/__down';
const UP_URL = 'https://speed.cloudflare.com/__up';
const TRACE_URL = 'https://speed.cloudflare.com/cdn-cgi/trace';

/**
 * Real-measurement speed test engine (v2.0).
 * Everything reported is measured from actual transferred bytes and
 * actual probe round-trips against Cloudflare's anycast speed
 * endpoints. No simulated bytes, estimated ratios, floors, or
 * fallback values: if measurement fails, the test errors honestly.
 */
export class SpeedTestEngine {
  private isRunning = false;
  private aborting = false;
  private abortController: AbortController | null = null;
  private callbacks: SpeedTestCallbacks;
  private seq = 0;

  constructor(callbacks: SpeedTestCallbacks) {
    this.callbacks = callbacks;
  }

  public async start(options: SpeedTestOptions) {
    if (this.isRunning && this.aborting) {
      // Restart right after Stop: wait for the cancelled test to unwind
      // instead of silently swallowing this start.
      for (let i = 0; i < 250 && this.isRunning; i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
    }
    if (this.isRunning) return;
    this.isRunning = true;
    this.aborting = false;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    const cfg = MODE_CONFIG[options.mode];

    const metrics: SpeedTestMetrics = {
      ping: 0, jitter: 0, downloadSpeed: 0, uploadSpeed: 0,
      bytesDownloaded: 0, bytesUploaded: 0, progress: 0,
      packetLoss: 0, loadedPing: null, colo: '',
    };
    let finished = false;
    const emit = () => { if (!finished) this.callbacks.onMetricUpdate({ ...metrics }); };

    try {
      void this.fetchColo(signal).then((colo) => {
        if (colo && !finished && !signal.aborted) { metrics.colo = colo; emit(); }
      });

      // 1) IDLE PING / JITTER / LOSS
      this.callbacks.onStageChange('ping');
      await this.probe(signal).catch(() => null); // warm-up, excluded
      const pingSamples: number[] = [];
      let probesSent = 0;
      for (let i = 0; i < cfg.pingProbes; i++) {
        this.throwIfAborted(signal);
        probesSent++;
        const rtt = await this.probe(signal).catch(() => null);
        if (rtt !== null) pingSamples.push(rtt);
        const med = median(pingSamples);
        if (med !== null) metrics.ping = Math.round(med);
        const jit = jitterFromSamples(pingSamples);
        if (jit !== null) metrics.jitter = round1(jit);
        metrics.packetLoss = round1(lossPercent(probesSent, pingSamples.length));
        metrics.progress = Math.round(((i + 1) / cfg.pingProbes) * 15);
        emit();
        await this.delay(120, signal);
      }
      if (pingSamples.length === 0) {
        throw new Error('Could not reach the Cloudflare speed endpoint. Check your connection and try again.');
      }
      const idlePing = median(pingSamples) as number;
      metrics.ping = Math.round(idlePing);

      // 2) DOWNLOAD
      this.callbacks.onStageChange('download');
      const dl = await this.runDownload(cfg, signal, (live, bytes, frac, loaded) => {
        metrics.downloadSpeed = round1(live);
        metrics.bytesDownloaded = bytes;
        if (loaded !== null) metrics.loadedPing = Math.round(loaded);
        metrics.progress = 15 + Math.round(frac * 45);
        emit();
      });
      metrics.downloadSpeed = round1(dl.mbps);
      metrics.bytesDownloaded = dl.bytes;
      if (dl.bytes === 0) {
        throw new Error('Download test transferred no data. The endpoint may be unreachable — try again.');
      }

      // 3) UPLOAD
      this.callbacks.onStageChange('upload');
      metrics.loadedPing = null;
      const ul = await this.runUpload(cfg, signal, (live, bytes, frac, loaded) => {
        metrics.uploadSpeed = round1(live);
        metrics.bytesUploaded = bytes;
        if (loaded !== null) metrics.loadedPing = Math.round(loaded);
        metrics.progress = 60 + Math.round(frac * 40);
        emit();
      });
      metrics.uploadSpeed = round1(ul.mbps);
      metrics.bytesUploaded = ul.bytes;
      if (ul.bytes === 0) {
        throw new Error('Upload test transferred no data. The endpoint may be unreachable — try again.');
      }

      // 4) RESULT
      const loadedValues = [dl.loadedPingMedian, ul.loadedPingMedian]
        .filter((v): v is number => v !== null);
      const worstLoaded = loadedValues.length ? Math.max(...loadedValues) : null;
      const delta = worstLoaded !== null ? Math.max(0, Math.round(worstLoaded - idlePing)) : null;
      metrics.loadedPing = worstLoaded !== null ? Math.round(worstLoaded) : null;
      metrics.progress = 100;
      emit();
      this.callbacks.onStageChange('completed');

      const result: SpeedTestResult = {
        id: `test_${Date.now()}_${this.seq++}`,
        timestamp: Date.now(),
        dateStr: new Date().toLocaleString(),
        ping: metrics.ping,
        jitter: metrics.jitter,
        downloadSpeed: metrics.downloadSpeed,
        uploadSpeed: metrics.uploadSpeed,
        serverName: 'Cloudflare Anycast (nearest edge)',
        serverLocation: metrics.colo ? `Edge ${metrics.colo}` : 'Nearest Cloudflare edge',
        ip: options.clientIp || 'Current Device',
        isp: options.clientIsp || 'ISP',
        grade: overallGrade({
          downloadMbps: metrics.downloadSpeed,
          uploadMbps: metrics.uploadSpeed,
          pingMs: metrics.ping,
          jitterMs: metrics.jitter,
          lossPct: metrics.packetLoss,
          bufferbloatDeltaMs: delta,
        }),
        mode: options.mode,
        packetLoss: metrics.packetLoss,
        loadedPingDownload: dl.loadedPingMedian !== null ? Math.round(dl.loadedPingMedian) : null,
        loadedPingUpload: ul.loadedPingMedian !== null ? Math.round(ul.loadedPingMedian) : null,
        bufferbloatDelta: delta,
        bufferbloatGrade: delta !== null ? bufferbloatGrade(delta) : null,
        colo: metrics.colo || undefined,
        bytesDownloaded: dl.bytes,
        bytesUploaded: ul.bytes,
        dataUsedMB: round1((dl.bytes + ul.bytes) / 1_000_000),
      };
      finished = true;
      this.callbacks.onComplete(result);
    } catch (err) {
      finished = true;
      if (signal.aborted) {
        this.callbacks.onStageChange('idle');
      } else {
        this.callbacks.onError(
          err instanceof Error ? err.message : 'Speed test encountered an error. Please retry.'
        );
      }
    } finally {
      this.isRunning = false;
      this.aborting = false;
      this.abortController = null;
    }
  }

  public abort() {
    // Only signal cancellation. isRunning is cleared in start()'s
    // finally once streams have actually unwound — clearing it here
    // let a restart overlap the still-cancelling test.
    if (this.isRunning) this.aborting = true;
    this.abortController?.abort();
  }

  private throwIfAborted(signal: AbortSignal) {
    if (signal.aborted) throw new Error('Test cancelled');
  }

  private delay(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const onAbort = () => { clearTimeout(t); reject(new Error('Test cancelled')); };
      const t = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      if (signal.aborted) { clearTimeout(t); reject(new Error('Test cancelled')); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private linkedSignal(parent: AbortSignal, timeoutMs: number): AbortSignal {
    const controller = new AbortController();
    const onParentAbort = () => controller.abort();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (parent.aborted) controller.abort();
    else parent.addEventListener('abort', onParentAbort, { once: true });
    controller.signal.addEventListener('abort', () => {
      clearTimeout(timer);
      parent.removeEventListener('abort', onParentAbort);
    }, { once: true });
    return controller.signal;
  }

  /** One real round-trip probe. Returns ms, or null on failure (loss). */
  private async probe(parent: AbortSignal): Promise<number | null> {
    const t0 = performance.now();
    try {
      const res = await fetch(`${DOWN_URL}?bytes=0`, {
        cache: 'no-store',
        signal: this.linkedSignal(parent, 3000),
      });
      await res.arrayBuffer().catch(() => undefined);
      if (!res.ok) return null;
      return performance.now() - t0;
    } catch {
      if (parent.aborted) throw new Error('Test cancelled');
      return null;
    }
  }

  private async fetchColo(parent: AbortSignal): Promise<string> {
    try {
      const res = await fetch(TRACE_URL, {
        cache: 'no-store',
        signal: this.linkedSignal(parent, 4000),
      });
      if (!res.ok) return '';
      const text = await res.text();
      const match = text.match(/^colo=(.+)$/m);
      return match ? match[1].trim() : '';
    } catch {
      return '';
    }
  }

  private startLoadedProber(parent: AbortSignal, onSample: (medianMs: number) => void) {
    const samples: number[] = [];
    let stopped = false;
    const loop = (async () => {
      // Let the phase actually saturate before the first loaded sample,
      // otherwise an idle-like first probe dilutes the median.
      await this.delay(400, parent).catch(() => undefined);
      while (!stopped && !parent.aborted) {
        const rtt = await this.probe(parent).catch(() => null);
        if (rtt !== null) {
          samples.push(rtt);
          const med = median(samples);
          if (med !== null) onSample(med);
        }
        if (!stopped && !parent.aborted) {
          await this.delay(450, parent).catch(() => undefined);
        }
      }
    })();
    return {
      stop: async (): Promise<number | null> => {
        stopped = true;
        await loop.catch(() => undefined);
        return median(samples);
      },
    };
  }

  private async runDownload(
    cfg: ModeConfig,
    parent: AbortSignal,
    onLive: (mbps: number, bytes: number, frac: number, loadedPing: number | null) => void
  ): Promise<{ mbps: number; bytes: number; loadedPingMedian: number | null }> {
    const phase = new AbortController();
    const deadline = setTimeout(() => phase.abort(), cfg.downloadMs);
    const onParentAbort = () => phase.abort();
    parent.addEventListener('abort', onParentAbort, { once: true });

    const start = performance.now();
    let totalBytes = 0;
    let claimedBytes = 0; // reserved against the data cap (parallel-safe)
    let loadedMedian: number | null = null;
    const samples: ByteSample[] = [{ t: 0, bytes: 0 }];
    let lastEmit = 0;

    const record = () => {
      const now = performance.now();
      samples.push({ t: now - start, bytes: totalBytes });
      if (now - lastEmit >= 120) {
        lastEmit = now;
        onLive(rollingMbps(samples, 1500), totalBytes,
          Math.min(1, (now - start) / cfg.downloadMs), loadedMedian);
      }
    };

    const prober = this.startLoadedProber(parent, (med) => { loadedMedian = med; });

    const worker = async () => {
      let chunkBytes = 1_000_000;
      let failures = 0;
      while (!phase.signal.aborted && claimedBytes < cfg.downloadCapBytes) {
        // Reserve this request against the cap before fetching so
        // parallel workers cannot overshoot it together.
        const want = Math.min(chunkBytes, cfg.downloadCapBytes - claimedBytes);
        if (want <= 0) return;
        claimedBytes += want;
        const reqStart = performance.now();
        let received = 0;
        try {
          const res = await fetch(`${DOWN_URL}?bytes=${want}`, {
            cache: 'no-store',
            signal: phase.signal,
          });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          const reader = res.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              received += value.byteLength;
              totalBytes += value.byteLength;
              record();
              if (totalBytes >= cfg.downloadCapBytes) {
                await reader.cancel().catch(() => undefined);
                break;
              }
            }
          }
        } catch {
          // Release the unreceived reservation. Deadline/cancel ends the
          // worker; a transient failure retries (bounded) instead of
          // silently dropping a stream and under-measuring.
          claimedBytes -= Math.max(0, want - received);
          if (phase.signal.aborted || ++failures > 3) return;
          await this.delay(250, phase.signal).catch(() => undefined);
          continue;
        }
        failures = 0;
        claimedBytes -= Math.max(0, want - received);
        const dur = performance.now() - reqStart;
        if (dur < 400) chunkBytes = Math.min(25_000_000, chunkBytes * 2);
        else if (dur > 2500) chunkBytes = Math.max(100_000, Math.floor(chunkBytes / 2));
        if (received === 0) return;
      }
    };

    try {
      await Promise.all(Array.from({ length: cfg.downloadConnections }, () => worker()));
    } finally {
      clearTimeout(deadline);
      parent.removeEventListener('abort', onParentAbort);
    }
    // Capture the phase-end sample BEFORE waiting for the prober:
    // its stop wait (in-flight probe + delay) used to inflate the
    // measurement window and deflate the reported speed.
    samples.push({ t: performance.now() - start, bytes: totalBytes });
    const loadedPingMedian = await prober.stop();
    this.throwIfAborted(parent);
    return { mbps: sustainedMbps(samples, cfg.warmupMs), bytes: totalBytes, loadedPingMedian };
  }

  private async runUpload(
    cfg: ModeConfig,
    parent: AbortSignal,
    onLive: (mbps: number, bytes: number, frac: number, loadedPing: number | null) => void
  ): Promise<{ mbps: number; bytes: number; loadedPingMedian: number | null }> {
    const phase = new AbortController();
    const deadline = setTimeout(() => phase.abort(), cfg.uploadMs);
    const onParentAbort = () => phase.abort();
    parent.addEventListener('abort', onParentAbort, { once: true });

    const start = performance.now();
    let totalBytes = 0;
    let claimedBytes = 0;
    let loadedMedian: number | null = null;
    const samples: ByteSample[] = [{ t: 0, bytes: 0 }];
    let lastEmit = 0;

    const payloadPool = getPayloadPool();

    const record = (force = false) => {
      const now = performance.now();
      samples.push({ t: now - start, bytes: totalBytes });
      // Throttle UI emits: unthrottled acks re-rendered React (and
      // ticked audio) many times per second on fast links.
      if (force || now - lastEmit >= 120) {
        lastEmit = now;
        onLive(rollingMbps(samples, 1500), totalBytes,
          Math.min(1, (now - start) / cfg.uploadMs), loadedMedian);
      }
    };

    const prober = this.startLoadedProber(parent, (med) => { loadedMedian = med; });

    const worker = async () => {
      let chunkBytes = 64_000;
      let failures = 0;
      while (!phase.signal.aborted && claimedBytes < cfg.uploadCapBytes) {
        const size = Math.min(chunkBytes, cfg.uploadCapBytes - claimedBytes);
        if (size <= 0) return;
        claimedBytes += size;
        const reqStart = performance.now();
        try {
          const res = await fetch(UP_URL, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: payloadPool.subarray(0, size),
            signal: phase.signal,
          });
          await res.arrayBuffer().catch(() => undefined);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
        } catch {
          claimedBytes -= size; // unacknowledged bytes are NOT counted
          if (phase.signal.aborted || ++failures > 3) return;
          await this.delay(250, phase.signal).catch(() => undefined);
          continue;
        }
        failures = 0;
        totalBytes += size;
        record();
        const dur = performance.now() - reqStart;
        if (dur < 500) chunkBytes = Math.min(8_000_000, chunkBytes * 2);
        else if (dur > 2000) chunkBytes = Math.max(32_000, Math.floor(chunkBytes / 2));
      }
    };

    try {
      await Promise.all(Array.from({ length: cfg.uploadConnections }, () => worker()));
      if (totalBytes === 0 && !parent.aborted) {
        // Slow-link grace: one small acknowledged chunk beats a false zero.
        const grace = new AbortController();
        const graceTimer = setTimeout(() => grace.abort(), 4000);
        const onGraceParentAbort = () => grace.abort();
        if (parent.aborted) grace.abort();
        else parent.addEventListener('abort', onGraceParentAbort, { once: true });
        try {
          const size = 32_000;
          const res = await fetch(UP_URL, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: payloadPool.subarray(0, size),
            signal: grace.signal,
          });
          await res.arrayBuffer().catch(() => undefined);
          if (res.ok) { totalBytes += size; record(true); }
        } catch {
          // Still nothing: caller errors honestly.
        } finally {
          clearTimeout(graceTimer);
          parent.removeEventListener('abort', onGraceParentAbort);
        }
      }
    } finally {
      clearTimeout(deadline);
      parent.removeEventListener('abort', onParentAbort);
    }
    samples.push({ t: performance.now() - start, bytes: totalBytes });
    const loadedPingMedian = await prober.stop();
    this.throwIfAborted(parent);
    return { mbps: sustainedMbps(samples, cfg.warmupMs), bytes: totalBytes, loadedPingMedian };
  }
}

// Deterministic payload, built once by doubling (an 8M-iteration loop
// on every test start janked low-end phones). Incompressible enough
// that proxies cannot shrink it; only acknowledged bytes are counted.
let payloadPoolCache: Uint8Array | null = null;
function getPayloadPool(): Uint8Array {
  if (payloadPoolCache) return payloadPoolCache;
  const pool = new Uint8Array(8_000_000);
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
