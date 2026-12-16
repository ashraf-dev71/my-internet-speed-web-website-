import type { SpeedTestResult } from '../types';

export function shareText(r: SpeedTestResult): string {
  const lines = [
    `⚡ NetPulse speed test — ${r.dateStr}`,
    `⬇ Download: ${r.downloadSpeed.toFixed(1)} Mbps`,
    `⬆ Upload: ${r.uploadSpeed.toFixed(1)} Mbps`,
    `🏓 Ping: ${r.ping} ms (jitter ${r.jitter} ms${r.packetLoss !== undefined ? `, loss ${r.packetLoss}%` : ''})`,
  ];
  if (r.bufferbloatGrade) {
    lines.push(
      r.bufferbloatDelta !== null && r.bufferbloatDelta !== undefined ? `🎮 Bufferbloat: grade ${r.bufferbloatGrade} (+${r.bufferbloatDelta} ms under load)` : `🎮 Bufferbloat: grade ${r.bufferbloatGrade}`
    );
  }
  lines.push(`🏆 Overall grade: ${r.grade}`);
  if (r.isp) lines.push(`🌐 ${r.isp}`);
  lines.push('Measured with NetPulse: https://net-pulse.ashraf-dev71.tech');
  return lines.join('\n');
}

/** Canvas-generated PNG result card (no external libraries). */
export function downloadResultCard(r: SpeedTestResult): boolean {
  const W = 1200;
  const H = 630;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#070b1a');
  bg.addColorStop(0.55, '#0b1030');
  bg.addColorStop(1, '#160b2e');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const titleGrad = ctx.createLinearGradient(60, 0, 460, 0);
  titleGrad.addColorStop(0, '#22d3ee');
  titleGrad.addColorStop(0.55, '#a78bfa');
  titleGrad.addColorStop(1, '#f472b6');
  ctx.fillStyle = titleGrad;
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillText('⚡ NetPulse', 60, 90);
  const fit = (text: string, maxWidth: number): string => {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(`${t}…`).width > maxWidth) t = t.slice(0, -1);
    return `${t}…`;
  };
  ctx.fillStyle = '#94a3b8';
  ctx.font = '26px system-ui, sans-serif';
  ctx.fillText(fit(r.dateStr, W - 120), 60, 135);
  if (r.isp) ctx.fillText(fit(r.isp, W - 120), 60, 175);

  const stat = (x: number, label: string, value: string, color: string) => {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 24px system-ui, sans-serif';
    ctx.fillText(label, x, 290);
    ctx.fillStyle = color;
    ctx.font = 'bold 72px system-ui, sans-serif';
    ctx.fillText(value, x, 375);
  };
  stat(60, 'DOWNLOAD Mbps', r.downloadSpeed.toFixed(1), '#67e8f9');
  stat(450, 'UPLOAD Mbps', r.uploadSpeed.toFixed(1), '#f9a8d4');
  stat(840, 'PING ms', String(r.ping), '#fcd34d');

  ctx.fillStyle = '#cbd5e1';
  ctx.font = '28px system-ui, sans-serif';
  const extras: string[] = [`Jitter ${r.jitter} ms`];
  if (r.packetLoss !== undefined) extras.push(`Loss ${r.packetLoss}%`);
  if (r.bufferbloatGrade) {
    extras.push(r.bufferbloatDelta !== null && r.bufferbloatDelta !== undefined ? `Bufferbloat ${r.bufferbloatGrade} (+${r.bufferbloatDelta} ms)` : `Bufferbloat ${r.bufferbloatGrade}`);
  }
  extras.push(`Grade ${r.grade}`);
  ctx.fillText(fit(extras.join('   •   '), W - 120), 60, 480);

  ctx.fillStyle = '#64748b';
  ctx.font = '24px system-ui, sans-serif';
  ctx.fillText('net-pulse.ashraf-dev71.tech — real measured test, no estimates', 60, 560);

  let started = false;
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const when = Number.isFinite(r.timestamp) && r.timestamp > 0 && r.timestamp < 4102444800000
      ? new Date(r.timestamp).toISOString().split('T')[0]
      : 'result';
    a.download = `netpulse-result-${when}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoking immediately can cancel the download in some browsers.
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, 'image/png');
  started = true;
  return started;
}
