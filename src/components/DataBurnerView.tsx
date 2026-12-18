import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Flame, Play, Pause, Square, RotateCcw, ArrowLeft, ArrowDown, ArrowUp,
  ArrowUpDown, AlertTriangle, Trash2, Volume2, Vibrate, Wifi, Info,
} from 'lucide-react';
import {
  DataBurnerEngine, BurnMode, BurnSnapshot, BurnHistoryEntry,
  BURN_PRESETS_MB, BURN_HISTORY_KEY, MB,
  parseCustomTargetMB, formatBytes, formatDuration,
  sanitizeBurnHistory, addBurnHistory,
} from '../utils/dataBurner';

interface Props {
  onBack: () => void;
  isActive: boolean;
}

const MODES: { id: BurnMode; label: string; icon: React.ElementType; hint: string }[] = [
  { id: 'download', label: 'Download', icon: ArrowDown, hint: 'Download burn only' },
  { id: 'upload', label: 'Upload', icon: ArrowUp, hint: 'Upload burn only (counted when server confirms)' },
  { id: 'both', label: 'Both', icon: ArrowUpDown, hint: 'Download + upload together — burns fastest' },
];

function connectionHint(): string | null {
  const conn = (navigator as unknown as { connection?: Record<string, unknown> }).connection;
  if (!conn) return null;
  const parts: string[] = [];
  if (conn.saveData) parts.push('Data Saver is ON in this browser');
  if (typeof conn.type === 'string' && conn.type && conn.type !== 'unknown') {
    parts.push(conn.type === 'cellular' ? 'you appear to be on mobile data' : `connection type: ${conn.type}`);
  }
  if (typeof conn.effectiveType === 'string' && conn.effectiveType) {
    parts.push(`effective speed class ${conn.effectiveType}`);
  }
  return parts.length ? parts.join(' · ') : null;
}

export const DataBurnerView: React.FC<Props> = ({ onBack, isActive }) => {
  const [presetMB, setPresetMB] = useState<number | 'custom'>(1000);
  const [customMB, setCustomMB] = useState('5');
  const [mode, setMode] = useState<BurnMode>('download');
  const [connections, setConnections] = useState(4);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(false);
  const [vibrateOn, setVibrateOn] = useState(false);
  const [wakeNote, setWakeNote] = useState<string | null>(null);
  const [hiddenNote, setHiddenNote] = useState(false);
  const [history, setHistory] = useState<BurnHistoryEntry[]>(() => {
    try {
      const raw = localStorage.getItem(BURN_HISTORY_KEY);
      return raw ? sanitizeBurnHistory(JSON.parse(raw)) : [];
    } catch {
      return [];
    }
  });
  const [snap, setSnap] = useState<BurnSnapshot | null>(null);
  const [, setTick] = useState(0);

  const engineRef = useRef<DataBurnerEngine | null>(null);
  const recordedRef = useRef<string>('');
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const soundRef = useRef(soundOn);
  soundRef.current = soundOn;
  const vibrateRef = useRef(vibrateOn);
  vibrateRef.current = vibrateOn;

  const target = useMemo((): { bytes: number } | { error: string } => {
    if (presetMB === 'custom') return parseCustomTargetMB(customMB);
    return { bytes: presetMB * MB };
  }, [presetMB, customMB]);

  const status = snap?.status ?? 'idle';
  const busy = status === 'running' || status === 'paused';
  const connHint = useMemo(() => (isActive ? connectionHint() : null), [isActive, status]);

  const saveHistory = useCallback((entry: BurnHistoryEntry) => {
    setHistory((prev) => {
      const next = addBurnHistory(prev, entry);
      try { localStorage.setItem(BURN_HISTORY_KEY, JSON.stringify(next)); } catch { /* quota */ }
      return next;
    });
  }, []);

  const releaseWakeLock = useCallback(async () => {
    try { await wakeLockRef.current?.release(); } catch { /* already released */ }
    wakeLockRef.current = null;
  }, []);

  const acquireWakeLock = useCallback(async () => {
    const nav = navigator as unknown as {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void>; addEventListener?: (t: string, cb: () => void) => void }> };
    };
    if (!nav.wakeLock) {
      setWakeNote('Screen Wake Lock is not supported in this browser — keep the screen on while burning.');
      return;
    }
    try {
      const lock = await nav.wakeLock.request('screen');
      wakeLockRef.current = lock;
      lock.addEventListener?.('release', () => { wakeLockRef.current = null; });
      setWakeNote('Screen will stay awake while burning.');
    } catch {
      setWakeNote('Screen Wake Lock was denied — keep the screen on while burning.');
    }
  }, []);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const beep = useCallback(() => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = audioCtxRef.current ?? new Ctx();
      audioCtxRef.current = ctx;
      void ctx.resume().catch(() => undefined);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.5);

    } catch { /* audio unavailable */ }
  }, []);

  // Engine lifecycle: created once; stays mounted (hidden) across tab
  // switches so a running burn is never silently killed by navigation.
  useEffect(() => {
    const engine = new DataBurnerEngine({
      onUpdate: (next) => {
        setSnap(next);
        if (next.status === 'completed' || next.status === 'stopped' || next.status === 'error') {
          void releaseWakeLock();
          if (next.burnedBytes > 0 && recordedRef.current !== engine.sessionId + next.status) {
            recordedRef.current = engine.sessionId + next.status;
            saveHistory(engine.historyEntry(next.status));
          }
          if (next.status === 'completed') {
            if (soundRef.current) beep();
            if (vibrateRef.current && 'vibrate' in navigator) navigator.vibrate([120, 60, 120]);
          }
        }
      },
    });
    engineRef.current = engine;
    engine.configure({ targetBytes: 1000 * MB, mode: 'download', connections: 4 });
    setSnap(engine.getSnapshot());
    return () => {
      engine.stop();
      void releaseWakeLock();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reconfigure while idle so the ring/stats preview the chosen target.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || busy || 'error' in target) return;
    if (status === 'idle') {
      engine.configure({ targetBytes: target.bytes, mode, connections });
    }
  }, [target, mode, connections, busy, status]);

  // Tick for elapsed/ETA/speed decay while running.
  useEffect(() => {
    if (status !== 'running') return;
    const t = setInterval(() => {
      setTick((n) => n + 1);
      const engine = engineRef.current;
      if (engine) setSnap(engine.getSnapshot());
    }, 250);
    return () => clearInterval(t);
  }, [status]);

  // Background-tab honesty note + wake-lock re-acquire on return.
  useEffect(() => {
    const onVis = () => {
      if (document.hidden && engineRef.current?.getSnapshot().status === 'running') {
        setHiddenNote(true);
      } else if (!document.hidden) {
        if (engineRef.current?.getSnapshot().status === 'running' && !wakeLockRef.current) {
          void acquireWakeLock();
        }
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [acquireWakeLock]);

  // Escape closes the confirm modal.
  useEffect(() => {
    if (!confirmOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setConfirmOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [confirmOpen]);

  const startBurn = () => {
    const engine = engineRef.current;
    if (!engine || 'error' in target) return;
    setConfirmOpen(false);
    setHiddenNote(false);
    recordedRef.current = '';
    engine.configure({ targetBytes: target.bytes, mode, connections });
    engine.start();
    void acquireWakeLock();
  };

  const pauseBurn = () => {
    engineRef.current?.pause();
    void releaseWakeLock();
  };

  const resumeBurn = () => {
    setHiddenNote(false);
    engineRef.current?.resume();
    void acquireWakeLock();
  };

  const stopBurn = () => {
    engineRef.current?.stop();
    void releaseWakeLock();
  };

  const resetBurn = () => {
    recordedRef.current = '';
    engineRef.current?.reset();
    if (!('error' in target)) {
      engineRef.current?.configure({ targetBytes: target.bytes, mode, connections });
    }
  };

  const clearHistory = () => {
    setHistory([]);
    try { localStorage.removeItem(BURN_HISTORY_KEY); } catch { /* ignore */ }
  };

  const burned = snap?.burnedBytes ?? 0;
  const targetBytes = snap?.targetBytes ?? ('bytes' in target ? target.bytes : 0);
  const pct = targetBytes > 0 ? Math.min(100, (burned / targetBytes) * 100) : 0;
  const ringDeg = Math.min(360, pct * 3.6);
  const modeLabel = MODES.find((m) => m.id === mode)?.label ?? mode;

  const pill = (active: boolean) =>
    `flex-none shrink-0 whitespace-nowrap min-h-[40px] px-4 py-2 rounded-full text-xs font-semibold transition-all disabled:opacity-40 ${
      active ? 'text-white font-bold shadow-lg shadow-orange-500/40' : 'text-slate-300 hover:text-white bg-white/[0.05] border border-white/[0.1]'
    }`;
  const pillStyle = (active: boolean): React.CSSProperties | undefined =>
    active ? { background: 'linear-gradient(90deg,#f97316,#ec4899,#8b5cf6)' } : undefined;

  return (
    <div className="w-full max-w-5xl mx-auto px-4 flex flex-col gap-4">
      {/* Header — compact so Start stays above the fold */}
      <div className="flex items-start gap-3">
        <button
          onClick={onBack}
          aria-label="Back to speed test"
          className="flex-none shrink-0 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-white/[0.05] border border-white/[0.1] text-slate-300 hover:text-white"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="min-w-0">
          <div className="kicker text-[10px] font-bold" style={{ color: '#fdba74' }}>DATA BURNER</div>
          <h2 className="text-2xl sm:text-4xl font-black tracking-tight text-white leading-tight">
            Expiring data? <span style={{ background: 'linear-gradient(90deg,#fb923c,#f472b6,#a78bfa)', WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}>Burn it fast.</span>
          </h2>
          <p className="text-[11px] sm:text-xs text-slate-400 mt-0.5">
            Burns a set amount through Cloudflare&apos;s speed endpoint. Bytes are counted and discarded — nothing is downloaded or stored.
          </p>
        </div>
      </div>

      {/* Safety warning */}
      <div role="note" className="flex gap-2.5 p-3 rounded-2xl border border-orange-400/40 bg-orange-500/10 text-orange-100">
        <AlertTriangle className="w-5 h-5 flex-none shrink-0 text-orange-300 mt-0.5" aria-hidden="true" />
        <p className="text-xs leading-relaxed">
          <strong>Only use on free or expiring data.</strong> If your operator charges for data, burning will bill
          your account — that cost is yours. This runs on <em>your</em> network connection (mobile data or Wi-Fi,
          whichever is active). 1 MB here = 1,000,000 bytes.
          {connHint && <span className="block mt-1 text-orange-200">Detected: {connHint}.</span>}
        </p>
      </div>

      {/* Target */}
      <section aria-label="Target amount" className="glass-card p-3 sm:p-4">
        <div className="text-[11px] font-bold tracking-wider text-slate-400 mb-2">TARGET AMOUNT</div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Target presets">
          {BURN_PRESETS_MB.map((mb) => (
            <button
              key={mb}
              disabled={busy}
              aria-pressed={presetMB === mb}
              onClick={() => setPresetMB(mb)}
              className={pill(presetMB === mb)}
              style={pillStyle(presetMB === mb)}
            >
              {mb >= 1000 ? `${mb / 1000} GB` : `${mb} MB`}
            </button>
          ))}
          <button
            disabled={busy}
            aria-pressed={presetMB === 'custom'}
            onClick={() => setPresetMB('custom')}
            className={pill(presetMB === 'custom')}
            style={pillStyle(presetMB === 'custom')}
          >
            Custom…
          </button>
        </div>
        {presetMB === 'custom' && (
          <div className="mt-2 flex items-center gap-2 flex-wrap">
            <label htmlFor="burn-custom-mb" className="text-xs text-slate-300">Custom amount (MB)</label>
            <input
              id="burn-custom-mb"
              type="number"
              inputMode="decimal"
              min="0.1"
              max="50000"
              step="any"
              disabled={busy}
              value={customMB}
              onChange={(e) => setCustomMB(e.target.value)}
              className="w-32 min-h-[40px] px-3 rounded-xl bg-white/[0.05] border border-white/[0.14] text-white text-sm outline-none focus:border-orange-400"
            />
            <span className="text-[11px] text-slate-400">0.1 MB – 50,000 MB (50 GB) per burn</span>
          </div>
        )}
        {'error' in target && (
          <p role="alert" className="mt-2 text-xs text-rose-300">{target.error}</p>
        )}

        {/* Mode + connections */}
        <div className="grid sm:grid-cols-2 gap-3 mt-3">
          <div>
            <div className="text-[11px] font-bold tracking-wider text-slate-400 mb-2">MODE</div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Burn mode">
              {MODES.map((m) => {
                const Icon = m.icon;
                return (
                  <button
                    key={m.id}
                    disabled={busy}
                    aria-pressed={mode === m.id}
                    title={m.hint}
                    onClick={() => setMode(m.id)}
                    className={`${pill(mode === m.id)} flex items-center gap-1.5`}
                    style={pillStyle(mode === m.id)}
                  >
                    <Icon className="w-4 h-4" aria-hidden="true" /> {m.label}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-slate-400 mt-1">{MODES.find((m) => m.id === mode)?.hint}</p>
          </div>
          <div>
            <div className="text-[11px] font-bold tracking-wider text-slate-400 mb-2">PARALLEL CONNECTIONS</div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Parallel connections">
              {[1, 2, 4, 8].map((n) => (
                <button
                  key={n}
                  disabled={busy}
                  aria-pressed={connections === n}
                  onClick={() => setConnections(n)}
                  className={pill(connections === n)}
                  style={pillStyle(connections === n)}
                >
                  {n}×
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              {busy ? 'Stop the burn to change settings.' : mode === 'both' ? 'Split between download and upload streams.' : 'More streams usually burn faster.'}
            </p>
          </div>
        </div>

        {/* Primary actions — above the fold, also while running */}
        <div className="flex gap-2 mt-3 flex-wrap" aria-live="polite">
          {status !== 'running' && status !== 'paused' && (
            <button
              id="btn-burn-start"
              disabled={'error' in target}
              onClick={() => setConfirmOpen(true)}
              className="flex-1 min-w-[180px] min-h-[52px] px-6 rounded-full text-white font-black text-base flex items-center justify-center gap-2 shadow-xl shadow-orange-500/40 active:scale-95 transition-all disabled:opacity-40"
              style={{ background: 'linear-gradient(90deg,#f97316,#ec4899,#8b5cf6)' }}
            >
              <Flame className="w-5 h-5" aria-hidden="true" />
              {status === 'completed' || status === 'stopped' || status === 'error' ? 'Burn Again' : 'Start Burning'}
            </button>
          )}
          {status === 'running' && (
            <button
              id="btn-burn-pause"
              onClick={pauseBurn}
              className="flex-1 min-w-[140px] min-h-[52px] px-6 rounded-full bg-amber-500 hover:bg-amber-400 text-white font-black text-base flex items-center justify-center gap-2 active:scale-95 transition-all"
            >
              <Pause className="w-5 h-5" aria-hidden="true" /> Pause
            </button>
          )}
          {status === 'paused' && (
            <button
              id="btn-burn-resume"
              onClick={resumeBurn}
              className="flex-1 min-w-[140px] min-h-[52px] px-6 rounded-full text-white font-black text-base flex items-center justify-center gap-2 shadow-xl shadow-orange-500/40 active:scale-95 transition-all"
              style={{ background: 'linear-gradient(90deg,#f97316,#ec4899,#8b5cf6)' }}
            >
              <Play className="w-5 h-5" aria-hidden="true" /> Resume
            </button>
          )}
          {status === 'error' && burned > 0 && burned < targetBytes && (
            <button
              id="btn-burn-resume-error"
              onClick={resumeBurn}
              className="min-h-[52px] px-6 rounded-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-2 active:scale-95 transition-all"
            >
              <Play className="w-5 h-5" aria-hidden="true" /> Resume Burn
            </button>
          )}
          {busy && (
            <button
              id="btn-burn-stop"
              onClick={stopBurn}
              className="min-h-[52px] px-6 rounded-full bg-rose-500 hover:bg-rose-600 text-white font-bold flex items-center gap-2 active:scale-95 transition-all"
            >
              <Square className="w-4 h-4 fill-current" aria-hidden="true" /> Stop
            </button>
          )}
          {(status === 'completed' || status === 'stopped' || status === 'error') && (
            <button
              id="btn-burn-reset"
              onClick={resetBurn}
              className="min-h-[52px] px-5 rounded-full bg-white/[0.05] border border-white/[0.12] text-slate-200 font-semibold flex items-center gap-2 active:scale-95 transition-all"
            >
              <RotateCcw className="w-4 h-4" aria-hidden="true" /> Reset
            </button>
          )}
        </div>
        {status === 'running' && wakeNote && <p className="text-[11px] text-slate-400 mt-2">{wakeNote}</p>}
        {hiddenNote && status === 'running' && (
          <p className="text-[11px] text-amber-300 mt-1">
            Note: background tabs can be throttled by the browser, so burning may slow down while this tab is hidden.
          </p>
        )}
      </section>

      {/* Live progress */}
      <section aria-label="Burn progress" className="grid sm:grid-cols-[auto_1fr] gap-4 items-stretch">
        <div className="glass-card p-4 flex flex-col items-center justify-center">
          <div
            className="relative w-[168px] h-[168px] rounded-full flex items-center justify-center"
            style={{ background: `conic-gradient(#f97316 0deg, #ec4899 ${ringDeg * 0.6}deg, #8b5cf6 ${ringDeg}deg, rgba(255,255,255,.08) ${ringDeg}deg 360deg)` }}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
            aria-label="Burn progress"
          >
            <div className="w-[136px] h-[136px] rounded-full bg-[#0b1030] flex flex-col items-center justify-center text-center px-2">
              <div className="text-xl font-black text-white leading-tight">{formatBytes(burned)}</div>
              <div className="text-[11px] text-slate-400">of {formatBytes(targetBytes)} · {pct.toFixed(pct >= 99.95 ? 0 : 1)}%</div>
              <div className="text-[11px] font-bold mt-1 capitalize" style={{ color: status === 'completed' ? '#34d399' : status === 'error' ? '#fb7185' : '#fdba74' }}>
                {status === 'idle' ? 'Ready' : status}
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="glass-card p-3">
            <div className="text-[10px] font-bold tracking-wider text-slate-400">LIVE SPEED</div>
            <div className="text-2xl font-black text-white">{(snap?.speedMbps ?? 0).toFixed(1)} <span className="text-xs text-slate-400">Mbps</span></div>
            <div className="text-[11px] text-slate-400">avg {(snap?.averageMbps ?? 0).toFixed(1)} Mbps</div>
          </div>
          <div className="glass-card p-3">
            <div className="text-[10px] font-bold tracking-wider text-slate-400">TIME</div>
            <div className="text-2xl font-black text-white font-num">{formatDuration(snap?.elapsedMs ?? 0)}</div>
            <div className="text-[11px] text-slate-400">
              {snap?.etaMs != null ? `ETA ${formatDuration(snap.etaMs)} left` : status === 'running' ? 'ETA —' : 'elapsed'}
            </div>
          </div>
          <div className="glass-card p-3">
            <div className="text-[10px] font-bold tracking-wider text-slate-400 flex items-center gap-1"><ArrowDown className="w-3 h-3" /> DOWNLOADED</div>
            <div className="text-lg font-black text-white">{formatBytes(snap?.downloadBytes ?? 0)}</div>
            <div className="text-[11px] text-slate-400">counted &amp; discarded</div>
          </div>
          <div className="glass-card p-3">
            <div className="text-[10px] font-bold tracking-wider text-slate-400 flex items-center gap-1"><ArrowUp className="w-3 h-3" /> UPLOADED</div>
            <div className="text-lg font-black text-white">{formatBytes(snap?.uploadBytes ?? 0)}</div>
            <div className="text-[11px] text-slate-400">server-confirmed bytes only</div>
          </div>
        </div>
      </section>

      {status === 'error' && snap?.error && (
        <div role="alert" className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs leading-relaxed">
          {snap.error} Burned so far: <strong>{formatBytes(burned)}</strong> of {formatBytes(targetBytes)}.
        </div>
      )}
      {status === 'completed' && (
        <div role="status" className="p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-100 text-xs leading-relaxed">
          🔥 Done — burned <strong>{formatBytes(burned)}</strong> (target {formatBytes(targetBytes)}
          {burned > targetBytes ? `, +${formatBytes(burned - targetBytes)} in-flight overshoot` : ''}) in{' '}
          {formatDuration(snap?.elapsedMs ?? 0)} at avg {(snap?.averageMbps ?? 0).toFixed(1)} Mbps.
        </div>
      )}
      {status === 'stopped' && burned > 0 && (
        <div role="status" className="p-3 rounded-2xl bg-white/[0.04] border border-white/[0.12] text-slate-200 text-xs">
          Stopped at <strong>{formatBytes(burned)}</strong> of {formatBytes(targetBytes)}.
        </div>
      )}

      {/* Finish alerts */}
      <section aria-label="Finish alerts" className="glass-card p-3 sm:p-4 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-bold tracking-wider text-slate-400 mr-1">WHEN DONE</span>
        <button
          aria-pressed={soundOn}
          onClick={() => {
            setSoundOn((v) => !v);
            // Create/resume inside the tap so the finish beep is allowed.
            try {
              const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
              if (Ctx) {
                audioCtxRef.current = audioCtxRef.current ?? new Ctx();
                void audioCtxRef.current.resume().catch(() => undefined);
              }
            } catch { /* audio unavailable */ }
          }}
          className={pill(soundOn)}
          style={pillStyle(soundOn)}
        >
          <span className="flex items-center gap-1.5"><Volume2 className="w-4 h-4" /> Sound {soundOn ? 'on' : 'off'}</span>
        </button>
        <button
          aria-pressed={vibrateOn}
          disabled={!('vibrate' in navigator)}
          title={'vibrate' in navigator ? undefined : 'Vibration is not supported in this browser'}
          onClick={() => setVibrateOn((v) => !v)}
          className={pill(vibrateOn)}
          style={pillStyle(vibrateOn)}
        >
          <span className="flex items-center gap-1.5"><Vibrate className="w-4 h-4" /> Vibrate {vibrateOn ? 'on' : 'off'}</span>
        </button>
        <span className="text-[11px] text-slate-400">Both off by default.{!('vibrate' in navigator) ? ' Vibration is not supported in this browser.' : ''}</span>
      </section>

      {/* History */}
      <section aria-label="Burn history" className="glass-card p-3 sm:p-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-bold text-white">Burn history</h3>
          {history.length > 0 && (
            <button
              onClick={clearHistory}
              className="min-h-[40px] px-3 rounded-full text-xs font-semibold text-rose-300 bg-rose-500/10 border border-rose-500/25 flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear history
            </button>
          )}
        </div>
        {history.length === 0 ? (
          <p className="text-xs text-slate-400 mt-2">No burns yet. Completed, stopped and failed burns are saved on this device only.</p>
        ) : (
          <ul className="mt-2 divide-y divide-white/[0.06]">
            {history.map((h) => (
              <li key={h.id} className="py-2 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                <span className="font-bold text-white">{formatBytes(h.burnedBytes)}</span>
                <span className="text-slate-400">of {formatBytes(h.targetBytes)}</span>
                <span className="capitalize text-slate-300">{h.mode} · {h.connections}×</span>
                <span className={h.outcome === 'completed' ? 'text-emerald-300' : h.outcome === 'error' ? 'text-rose-300' : 'text-amber-300'}>
                  {h.outcome}
                </span>
                <span className="text-slate-400">{formatDuration(h.durationMs)} · avg {h.averageMbps.toFixed(1)} Mbps</span>
                <span className="text-slate-500 ml-auto">{new Date(h.timestamp).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* How it works */}
      <section aria-label="How it works" className="glass-card p-3 sm:p-4 text-xs leading-relaxed text-slate-300">
        <h3 className="text-sm font-bold text-white flex items-center gap-2"><Info className="w-4 h-4 text-orange-300" /> How it works &amp; limits</h3>
        <ul className="list-disc pl-5 mt-2 space-y-1.5">
          <li>Download mode streams test bytes from Cloudflare&apos;s public speed endpoint (<span className="font-mono">speed.cloudflare.com/__down</span>); each chunk is counted and immediately discarded. Upload mode posts test payloads to <span className="font-mono">/__up</span> and counts a chunk only after the server confirms it.</li>
          <li>Nothing is saved to your device except the burn history above (this browser only).</li>
          <li>The burner stops at your target using byte claims across streams, so overshoot is at most a chunk already in flight — the final burned amount shown is the actual counted total.</li>
          <li>Your operator may meter slightly differently: protocol overhead, retransmissions and rounding are outside what a browser can count, so the billed amount can differ a little from the counted payload.</li>
          <li><Wifi className="w-3.5 h-3.5 inline -mt-0.5" /> On Wi-Fi this burns Wi-Fi data, not mobile data. Turn Wi-Fi off if you want to burn a mobile pack — and double-check which SIM/data plan is active before a big burn.</li>
          <li>Background tabs may be throttled and burning can slow or pause; keep this tab visible for full speed.</li>
        </ul>
      </section>

      {/* Confirm modal */}
      {confirmOpen && 'bytes' in target && (
        <div
          className="fixed inset-0 z-[1100] flex items-center justify-center box-border p-3 sm:p-4 bg-black/70 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="burn-confirm-title"
          onClick={() => setConfirmOpen(false)}
        >
          <div
            className="flex w-full min-w-0 max-w-[min(26rem,calc(100vw-1.5rem))] max-h-[calc(100dvh-1.5rem)] flex-col overflow-hidden rounded-3xl border border-orange-400/40 bg-[#0d1230] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="min-h-0 overflow-y-auto p-5 pb-3">
            <h3 id="burn-confirm-title" className="text-lg font-black text-white flex items-center gap-2">
              <Flame className="w-5 h-5 text-orange-400" /> Burn {formatBytes(target.bytes)}?
            </h3>
            <ul className="text-sm text-slate-300 mt-3 space-y-1.5">
              <li>Target: <strong className="text-white">{formatBytes(target.bytes)}</strong> ({target.bytes.toLocaleString()} bytes)</li>
              <li>Mode: <strong className="text-white">{modeLabel}</strong> · {connections} parallel connection{connections > 1 ? 's' : ''}</li>
              <li>Network: <strong className="text-white">your current connection</strong>{connHint ? ` (${connHint})` : ''}</li>
            </ul>
            <p className="text-xs text-orange-200 bg-orange-500/10 border border-orange-400/30 rounded-xl p-2.5 mt-3 leading-relaxed">
              Only continue if this data is free or expiring. If your operator charges for data, you will be billed for roughly this amount.
            </p>
            </div>
            <div className="flex flex-none flex-wrap gap-2 border-t border-white/[0.08] p-4">
              <button
                id="btn-burn-confirm"
                onClick={startBurn}
                className="flex-1 min-w-[140px] min-h-[48px] rounded-full text-white font-black flex items-center justify-center gap-2 active:scale-95 transition-all"
                style={{ background: 'linear-gradient(90deg,#f97316,#ec4899,#8b5cf6)' }}
              >
                <Flame className="w-5 h-5" /> Yes, burn it
              </button>
              <button
                onClick={() => setConfirmOpen(false)}
                className="min-h-[48px] px-5 rounded-full bg-white/[0.05] border border-white/[0.14] text-slate-200 font-semibold active:scale-95 transition-all"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
