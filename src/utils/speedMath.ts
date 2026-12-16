/**
 * Pure measurement math for NetPulse. No I/O, no randomness:
 * every value here is derived only from real measured samples.
 */

export interface ByteSample {
  /** Milliseconds since phase start. */
  t: number;
  /** Cumulative real bytes transferred at time t. */
  bytes: number;
}

export type BufferbloatGrade = 'A' | 'B' | 'C' | 'D' | 'F';
export type OverallGrade = 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';

const finite = (n: number) => (Number.isFinite(n) ? n : 0);

export function median(values: number[]): number | null {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length === 0) return null;
  const sorted = [...clean].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Mean absolute difference between successive ping samples (ms). */
export function jitterFromSamples(samples: number[]): number | null {
  const clean = samples.filter((v) => Number.isFinite(v));
  if (clean.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < clean.length; i++) {
    sum += Math.abs(clean[i] - clean[i - 1]);
  }
  return sum / (clean.length - 1);
}

/** Packet-loss percentage from probe outcomes. */
export function lossPercent(sent: number, received: number): number {
  if (!Number.isFinite(sent) || sent <= 0) return 0;
  const lost = Math.max(0, sent - finite(received));
  return (lost / sent) * 100;
}

export function mbps(bytes: number, durationMs: number): number {
  if (!Number.isFinite(bytes) || !Number.isFinite(durationMs) || bytes <= 0 || durationMs <= 0) return 0;
  return (bytes * 8) / (durationMs / 1000) / 1_000_000;
}

/**
 * Sustained throughput from cumulative byte samples, discarding the
 * warm-up window (TCP slow-start / connection ramp) so the result
 * reflects steady-state speed, not ramp-up.
 */
function cleanSamples(samples: ByteSample[]): ByteSample[] {
  return samples
    .filter((s) => Number.isFinite(s.t) && Number.isFinite(s.bytes))
    .sort((a, b) => a.t - b.t);
}

/** Cumulative bytes at time t, linearly interpolated between samples. */
function bytesAt(sorted: ByteSample[], t: number): number {
  if (sorted.length === 0) return 0;
  if (t <= sorted[0].t) return sorted[0].bytes;
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].t >= t) {
      const prev = sorted[i - 1];
      const span = sorted[i].t - prev.t;
      if (span <= 0) return sorted[i].bytes;
      return prev.bytes + ((sorted[i].bytes - prev.bytes) * (t - prev.t)) / span;
    }
  }
  return sorted[sorted.length - 1].bytes;
}

export function sustainedMbps(samples: ByteSample[], warmupMs: number): number {
  const sorted = cleanSamples(samples);
  if (sorted.length === 0) return 0;
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const warm = Number.isFinite(warmupMs) ? Math.max(0, warmupMs) : 0;
  // Too short to trim (or warm-up would leave <250 ms): whole window.
  if (last.t - warm < 250 || last.t - first.t < 250) {
    return mbps(last.bytes - first.bytes, last.t - first.t);
  }
  // Interpolate bytes exactly at the warm-up boundary instead of
  // snapping to the next sample (sparse upload acks skewed this).
  return mbps(last.bytes - bytesAt(sorted, warm), last.t - warm);
}

/** Rolling throughput over the most recent window, for the live gauge. */
export function rollingMbps(samples: ByteSample[], windowMs: number): number {
  const sorted = cleanSamples(samples);
  if (sorted.length === 0) return 0;
  const last = sorted[sorted.length - 1];
  const win = Number.isFinite(windowMs) && windowMs > 0 ? windowMs : 1500;
  const startT = Math.max(sorted[0].t, last.t - win);
  if (last.t - startT < 100) return mbps(last.bytes - sorted[0].bytes, last.t - sorted[0].t);
  return mbps(last.bytes - bytesAt(sorted, startT), last.t - startT);
}

/**
 * Bufferbloat grade from loaded-minus-idle latency increase (ms).
 * Thresholds follow the widely used Waveform bufferbloat scale.
 */
export function bufferbloatGrade(deltaMs: number): BufferbloatGrade {
  if (!Number.isFinite(deltaMs)) return 'F';
  if (deltaMs <= 5) return 'A';
  if (deltaMs <= 15) return 'B';
  if (deltaMs <= 30) return 'C';
  if (deltaMs <= 60) return 'D';
  return 'F';
}

export function bufferbloatVerdict(grade: BufferbloatGrade): string {
  switch (grade) {
    case 'A':
      return 'Excellent — latency barely moves under load. Gaming and calls stay smooth even while downloading.';
    case 'B':
      return 'Good — small latency rise under load. Gaming is fine for most people.';
    case 'C':
      return 'Noticeable — ping climbs under load, so games/calls may lag while someone downloads.';
    case 'D':
      return 'Poor — heavy latency under load (bufferbloat). Expect gaming lag and call stutter during downloads.';
    case 'F':
      return 'Severe bufferbloat — latency explodes under load. A router with SQM/QoS (e.g. fq_codel/CAKE) can fix this.';
  }
}

/**
 * Overall connection grade. Download speed sets the base tier;
 * high ping, jitter, packet loss, or bufferbloat can pull it down.
 */
export function overallGrade(input: {
  downloadMbps: number;
  uploadMbps?: number;
  pingMs: number;
  jitterMs: number;
  lossPct: number;
  bufferbloatDeltaMs: number | null;
}): OverallGrade {
  const tiers: OverallGrade[] = ['F', 'D', 'C', 'B', 'A', 'A+'];
  input = {
    downloadMbps: finite(input.downloadMbps),
    uploadMbps: input.uploadMbps === undefined ? undefined : finite(input.uploadMbps),
    pingMs: finite(input.pingMs),
    jitterMs: finite(input.jitterMs),
    lossPct: finite(input.lossPct),
    bufferbloatDeltaMs:
      input.bufferbloatDeltaMs !== null && Number.isFinite(input.bufferbloatDeltaMs)
        ? input.bufferbloatDeltaMs
        : null,
  };
  let idx: number;
  if (input.downloadMbps >= 100) idx = 5;
  else if (input.downloadMbps >= 50) idx = 4;
  else if (input.downloadMbps >= 25) idx = 3;
  else if (input.downloadMbps >= 10) idx = 2;
  else if (input.downloadMbps >= 4) idx = 1;
  else idx = 0;

  // Latency quality caps: a fast-but-laggy link is not an A.
  if (input.pingMs > 100) idx = Math.min(idx, 2);
  else if (input.pingMs > 60) idx = Math.min(idx, 3);
  else if (input.pingMs > 35) idx = Math.min(idx, 4);

  // Upload caps: 100 down / 0.1 up is not an A+ connection.
  if (input.uploadMbps !== undefined) {
    if (input.uploadMbps < 1) idx = Math.min(idx, 1);
    else if (input.uploadMbps < 3) idx = Math.min(idx, 2);
    else if (input.uploadMbps < 10) idx = Math.min(idx, 3);
    else if (input.uploadMbps < 20) idx = Math.min(idx, 4);
  }
  if (input.jitterMs > 30) idx -= 1;
  if (input.lossPct >= 5) idx -= 1;
  if (input.bufferbloatDeltaMs !== null && input.bufferbloatDeltaMs > 60) idx -= 1;

  idx = Math.max(0, Math.min(tiers.length - 1, idx));
  return tiers[idx];
}

export function round1(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

/**
 * Speedometer ring fill (0..1) from a REAL measured Mbps value.
 * Piecewise scale matching the dial markers (0/10/50/100/250/500+).
 * Idle/invalid speed is an honest empty ring, never an idle animation.
 */
export function ringRatio(speedMbps: number, maxScale = 500): number {
  if (!Number.isFinite(speedMbps) || speedMbps <= 0) return 0;
  if (speedMbps <= 10) return (speedMbps / 10) * 0.2;
  if (speedMbps <= 50) return 0.2 + ((speedMbps - 10) / 40) * 0.25;
  if (speedMbps <= 100) return 0.45 + ((speedMbps - 50) / 50) * 0.22;
  if (speedMbps <= 250) return 0.67 + ((speedMbps - 100) / 150) * 0.2;
  const scale = Number.isFinite(maxScale) && maxScale > 250 ? maxScale : 500;
  return Math.min(1, 0.87 + ((speedMbps - 250) / (scale - 250)) * 0.13);
}

/**
 * Plain-language verdict from REAL measured values only.
 * Honest thresholds; bad ping/loss/bufferbloat downgrade the claim.
 */
export function verdictLine(input: {
  downloadMbps: number; uploadMbps: number; pingMs: number;
  jitterMs?: number; lossPct?: number; bufferbloatGrade?: BufferbloatGrade | null;
}): string {
  const d = finite(input.downloadMbps), u = finite(input.uploadMbps), ping = finite(input.pingMs);
  const loss = finite(input.lossPct ?? 0);
  let base: string;
  if (d >= 100 && u >= 20) base = 'Excellent for 4K streaming, big downloads and video calls.';
  else if (d >= 50 && u >= 10) base = 'Great for 4K streaming on one screen and smooth video calls.';
  else if (d >= 25 && u >= 5) base = 'Good for 4K on one screen or HD on a few devices.';
  else if (d >= 10 && u >= 2) base = 'Fine for HD streaming, browsing and video calls.';
  else if (d >= 4) base = 'Basic connection — SD/HD video and browsing; uploads will feel slow.';
  else base = 'Slow connection — browsing and messaging; video may buffer.';
  const notes: string[] = [];
  if (ping > 100) notes.push(`ping is high (${Math.round(ping)} ms), so competitive gaming will lag`);
  else if (ping <= 35 && d >= 10) notes.push('ping is low enough for competitive gaming');
  if (loss >= 2) notes.push(`packet loss ${loss}% can cause stutter`);
  if (input.bufferbloatGrade === 'D' || input.bufferbloatGrade === 'F')
    notes.push('bufferbloat means lag spikes while others download');
  return notes.length ? `${base} Note: ${notes.join('; ')}.` : base;
}
