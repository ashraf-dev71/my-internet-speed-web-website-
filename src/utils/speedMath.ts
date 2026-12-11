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

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Mean absolute difference between successive ping samples (ms). */
export function jitterFromSamples(samples: number[]): number | null {
  if (samples.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < samples.length; i++) {
    sum += Math.abs(samples[i] - samples[i - 1]);
  }
  return sum / (samples.length - 1);
}

/** Packet-loss percentage from probe outcomes. */
export function lossPercent(sent: number, received: number): number {
  if (sent <= 0) return 0;
  const lost = Math.max(0, sent - received);
  return (lost / sent) * 100;
}

export function mbps(bytes: number, durationMs: number): number {
  if (bytes <= 0 || durationMs <= 0) return 0;
  return (bytes * 8) / (durationMs / 1000) / 1_000_000;
}

/**
 * Sustained throughput from cumulative byte samples, discarding the
 * warm-up window (TCP slow-start / connection ramp) so the result
 * reflects steady-state speed, not ramp-up.
 */
export function sustainedMbps(samples: ByteSample[], warmupMs: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const last = sorted[sorted.length - 1];
  // First sample at/after the warm-up boundary.
  const start = sorted.find((s) => s.t >= warmupMs);
  if (!start || last.t - start.t < 250) {
    // Phase too short to trim: use the whole measured window.
    const first = sorted[0];
    return mbps(last.bytes - first.bytes, last.t - first.t);
  }
  return mbps(last.bytes - start.bytes, last.t - start.t);
}

/** Rolling throughput over the most recent window, for the live gauge. */
export function rollingMbps(samples: ByteSample[], windowMs: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const last = sorted[sorted.length - 1];
  const cutoff = last.t - windowMs;
  let start = sorted[0];
  for (const s of sorted) {
    if (s.t <= cutoff) start = s;
    else break;
  }
  if (last.t - start.t < 100) return mbps(last.bytes, last.t);
  return mbps(last.bytes - start.bytes, last.t - start.t);
}

/**
 * Bufferbloat grade from loaded-minus-idle latency increase (ms).
 * Thresholds follow the widely used Waveform bufferbloat scale.
 */
export function bufferbloatGrade(deltaMs: number): BufferbloatGrade {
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
  pingMs: number;
  jitterMs: number;
  lossPct: number;
  bufferbloatDeltaMs: number | null;
}): OverallGrade {
  const tiers: OverallGrade[] = ['F', 'D', 'C', 'B', 'A', 'A+'];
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

  if (input.jitterMs > 30) idx -= 1;
  if (input.lossPct >= 5) idx -= 1;
  if (input.bufferbloatDeltaMs !== null && input.bufferbloatDeltaMs > 60) idx -= 1;

  idx = Math.max(0, Math.min(tiers.length - 1, idx));
  return tiers[idx];
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}
