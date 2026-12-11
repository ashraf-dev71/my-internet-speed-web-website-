import type { SpeedTestResult } from '../types';

const GRADES = ['A+', 'A', 'B', 'C', 'D', 'F'];
const BLOAT = ['A', 'B', 'C', 'D', 'F'];

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}
function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

/**
 * Validate history loaded from localStorage. Corrupt, partial, or
 * hand-edited entries used to crash the app (e.g. downloadSpeed as a
 * string -> .toFixed is not a function, white screen on every load).
 * Keep only entries with real numeric core fields; coerce the rest.
 */
export function sanitizeHistory(raw: unknown): SpeedTestResult[] {
  if (!Array.isArray(raw)) return [];
  const out: SpeedTestResult[] = [];
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const downloadSpeed = num(r.downloadSpeed);
    const uploadSpeed = num(r.uploadSpeed);
    const ping = num(r.ping);
    if (downloadSpeed === null || uploadSpeed === null || ping === null) continue;
    const timestamp = num(r.timestamp) ?? 0;
    let id = str(r.id) || `restored_${timestamp}_${out.length}`;
    if (seenIds.has(id)) id = `${id}_${out.length}`;
    seenIds.add(id);
    const grade = GRADES.includes(r.grade as string)
      ? (r.grade as SpeedTestResult['grade'])
      : 'F';
    out.push({
      id,
      timestamp,
      dateStr: str(r.dateStr) || (timestamp ? new Date(timestamp).toLocaleString() : 'Unknown date'),
      ping: Math.round(ping),
      jitter: num(r.jitter) ?? 0,
      downloadSpeed,
      uploadSpeed,
      serverName: str(r.serverName, 'Unknown server'),
      serverLocation: str(r.serverLocation),
      ip: str(r.ip),
      isp: str(r.isp),
      grade,
      mode: r.mode === 'quick' || r.mode === 'full' ? r.mode : undefined,
      packetLoss: num(r.packetLoss) ?? undefined,
      loadedPingDownload: num(r.loadedPingDownload),
      loadedPingUpload: num(r.loadedPingUpload),
      bufferbloatDelta: num(r.bufferbloatDelta),
      bufferbloatGrade: BLOAT.includes(r.bufferbloatGrade as string)
        ? (r.bufferbloatGrade as SpeedTestResult['bufferbloatGrade'])
        : null,
      colo: str(r.colo) || undefined,
      bytesDownloaded: num(r.bytesDownloaded) ?? undefined,
      bytesUploaded: num(r.bytesUploaded) ?? undefined,
      dataUsedMB: num(r.dataUsedMB) ?? undefined,
    });
    if (out.length >= 50) break;
  }
  return out;
}
