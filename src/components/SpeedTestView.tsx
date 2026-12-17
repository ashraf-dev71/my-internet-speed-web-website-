import React, { useState, useEffect, useRef } from 'react';
import { UserNetworkInfo, SpeedTestMetrics, SpeedTestResult, SpeedTestStage, ActiveTab, TestMode } from '../types';
import { SpeedTestEngine, MODE_CONFIG } from '../utils/speedTestEngine';
import { bufferbloatVerdict, verdictLine } from '../utils/speedMath';
import { shareText, downloadResultCard } from '../utils/shareResult';
import { soundFX } from '../utils/audioEffects';
import { TEST_SERVER } from '../utils/networkUtils';
import { Speedometer } from './Speedometer';
import { LiveTelemetryStream } from './LiveTelemetryStream';
import {
  Wifi,
  Server,
  RefreshCw,
  Play,
  Square,
  Activity,
  ArrowDown,
  ArrowUp,
  Sparkles,
  CheckCircle2,
  ChevronRight,
  Share2,
  ImageDown,
  Gauge,
  Database,
  Gamepad2
} from 'lucide-react';

interface SpeedTestViewProps {
  userNetwork: UserNetworkInfo | null;
  onRefreshNetwork: () => void;
  onTestComplete: (result: SpeedTestResult) => void;
  latestResult: SpeedTestResult | null;
  previousResult?: SpeedTestResult | null;
  onNavigateToTab: (tab: ActiveTab) => void;
  isActive?: boolean;
}

export const SpeedTestView: React.FC<SpeedTestViewProps> = ({
  userNetwork,
  onRefreshNetwork,
  onTestComplete,
  latestResult,
  previousResult,
  onNavigateToTab,
  isActive = true,
}) => {
  const [mode, setMode] = useState<TestMode>('full');
  const [copied, setCopied] = useState(false);
  const [stage, setStage] = useState<SpeedTestStage>('idle');
  const [metrics, setMetrics] = useState<SpeedTestMetrics>({
    ping: 0,
    jitter: 0,
    downloadSpeed: 0,
    uploadSpeed: 0,
    progress: 0,
    bytesDownloaded: 0,
    bytesUploaded: 0,
    packetLoss: 0,
    loadedPing: null,
    colo: '',
  });

  const [peakSpeed, setPeakSpeed] = useState<number>(0);
  const [streamHistory, setStreamHistory] = useState<{ time: number; speed: number; stage: SpeedTestStage }[]>([]);
  const [isSoundEnabled, setIsSoundEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('netpulse_sound');
      return saved !== null ? JSON.parse(saved) : true;
    } catch {
      return true;
    }
  });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);

  const engineRef = useRef<SpeedTestEngine | null>(null);
  const prevStageRef = useRef<SpeedTestStage>('idle');
  const stageRef = useRef<SpeedTestStage>('idle');
  const lastTickRef = useRef(0);
  const onTestCompleteRef = useRef(onTestComplete);
  onTestCompleteRef.current = onTestComplete;
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // The view stays mounted across tab switches (App hides it), so the
  // engine, stage, metrics and mode survive; this cleanup only runs on
  // real unmount.
  useEffect(() => () => {
    engineRef.current?.abort();
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
  }, []);

  // Keep soundFX enabled state synced
  useEffect(() => {
    soundFX.enabled = isSoundEnabled;
  }, [isSoundEnabled]);

  const toggleSound = () => {
    setIsSoundEnabled((prev) => {
      const next = !prev;
      soundFX.enabled = next;
      try {
        localStorage.setItem('netpulse_sound', JSON.stringify(next));
      } catch {
        // Ignore
      }
      return next;
    });
  };

  // Keyboard shortcut: Spacebar toggles start/abort test
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isActive) return; // view stays mounted across tabs; Space must not start a hidden test
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      // Buttons activate on Space keyup: handling it here too toggled twice.
      const editable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t?.isContentEditable;
      if (e.code === 'Space' && !e.repeat && !editable && tag !== 'BUTTON' && tag !== 'A') {
        e.preventDefault();
        toggleTest();
      } else if (e.code === 'KeyR' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && !editable
        && (stage === 'idle' || stage === 'completed')) {
        toggleTest(); // R = run / re-run (never hijacks Ctrl+R reload)
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // mode/userNetwork included: with only [stage], Space after changing
    // Quick/Full started the test in the stale mode.
  }, [stage, mode, userNetwork, isActive]);

  // Audio trigger on stage transitions
  useEffect(() => {
    if (stage !== prevStageRef.current) {
      if (stage === 'ping') {
        soundFX.playStart();
      } else if (stage === 'completed') {
        soundFX.playComplete();
      }
      prevStageRef.current = stage;
    }
  }, [stage]);

  // Start or Stop the Speed Test
  const toggleTest = () => {
    if (stage === 'idle' || stage === 'completed') {
      setErrorMessage(null);
      setPeakSpeed(0);
      setStreamHistory([]);
      // Reset live metrics: previous results used to show through the
      // ping/download stages of the next test as if they were live.
      setMetrics({
        ping: 0, jitter: 0, downloadSpeed: 0, uploadSpeed: 0, progress: 0,
        bytesDownloaded: 0, bytesUploaded: 0, packetLoss: 0,
        loadedPing: null, colo: '',
      });

      // One engine instance for the view's lifetime: creating a new one
      // per test let a cancelled test's callbacks fight the next test.
      if (!engineRef.current) {
        engineRef.current = new SpeedTestEngine({
          onStageChange: (newStage) => {
            stageRef.current = newStage;
            setStage(newStage);
          },
          onMetricUpdate: (m) => {
            setMetrics({ ...m });
            // Stage-aware: downloadSpeed stays set during upload, so
            // `download || upload` graphed the wrong speed all upload.
            const currentSpeed = stageRef.current === 'upload'
              ? m.uploadSpeed
              : stageRef.current === 'download' ? m.downloadSpeed : 0;
            if (currentSpeed > 0) {
              setPeakSpeed((prev) => Math.max(prev, currentSpeed));
              const now = Date.now();
              if (now - lastTickRef.current >= 300) {
                lastTickRef.current = now;
                soundFX.playTick();
              }
              setStreamHistory((prev) => {
                const next = [...prev, { time: now, speed: currentSpeed, stage: stageRef.current }];
                return next.slice(-40);
              });
            }
          },
          onComplete: (result) => {
            stageRef.current = 'completed';
            setStage('completed');
            onTestCompleteRef.current(result);
          },
          onError: (err) => {
            stageRef.current = 'idle';
            setStage('idle');
            setErrorMessage(err);
          },
        });
      }
      engineRef.current.start({
        mode,
        clientIp: userNetwork?.ip || '',
        clientIsp: userNetwork?.isp || '',
      });
    } else {
      engineRef.current?.abort();
      stageRef.current = 'idle';
      setStage('idle');
    }
  };

  const currentGaugeSpeed =
    stage === 'download'
      ? metrics.downloadSpeed
      : stage === 'upload'
        ? metrics.uploadSpeed
        : stage === 'completed' && latestResult
          ? latestResult.downloadSpeed
          : 0;

  const isTesting = stage !== 'idle' && stage !== 'completed';
  // During a test, cards show ONLY live values — previous result used to
  // show through as if live. After finish/idle it is the retained result.
  const prev = !isTesting ? latestResult : null;

  return (
    <div className="w-full max-w-5xl mx-auto flex flex-col items-center gap-4 px-4">

      {/* Aurora hero (approved prototype) */}
      <div className="text-center">
        <div className="kicker text-[11px] font-bold">INTERNET SPEED</div>
        <h2 className="text-2xl sm:text-4xl font-black tracking-tight text-white mt-1">
          How fast are <span className="grad-text">you?</span>
        </h2>
        <p className="text-[11px] sm:text-xs text-slate-400 mt-1">Real measured test — no estimates, no fake numbers.</p>
      </div>

      {/* Speedometer Gauge Component */}
      <div className="relative w-full flex justify-center ">
        <Speedometer
          speed={currentGaugeSpeed}
          stage={stage}
          peakSpeed={peakSpeed}
          isSoundEnabled={isSoundEnabled}
          onToggleSound={toggleSound}
        />
      </div>

      {/* Quick / Full mode + data-usage estimate */}
      <div className="w-full flex flex-col items-center gap-2">
        <div className="glass-card flex items-center gap-1 p-1 !rounded-full">
          {(['quick', 'full'] as TestMode[]).map((m) => (
            <button
              key={m}
              id={`btn-mode-${m}`}
              disabled={isTesting}
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={`px-5 py-2.5 min-h-[40px] rounded-full text-xs font-semibold capitalize transition-all disabled:opacity-50 ${
                mode === m ? 'grad-btn font-bold' : 'text-slate-300 hover:text-white'
              }`}
            >
              {m} test
            </button>
          ))}
        </div>
        <button
          id="btn-speedtest-toggle"
          onClick={toggleTest}
          className={`px-12 py-4 min-h-[52px] rounded-full font-semibold text-base tracking-wide transition-all duration-300 flex items-center gap-2.5 shadow-xl active:scale-95 cursor-pointer select-none ${
            isTesting
              ? 'bg-rose-500 hover:bg-rose-600 text-white shadow-rose-500/40'
              : 'grad-btn font-black'
          }`}
        >
          {isTesting ? (
            <>
              <Square className="w-4 h-4 fill-current" />
              <span>Stop Test</span>
            </>
          ) : (
            <>
              <Play className="w-4 h-4 fill-current" />
              <span>{stage === 'completed' ? 'Test Again' : 'Start Test'}</span>
            </>
          )}
        </button>

        <p className="text-[11px] text-slate-500 text-center max-w-md leading-snug">
          {mode === 'quick'
            ? 'Quick: ~10 seconds, 3 download + 2 upload streams.'
            : 'Full: ~18 seconds, 4 download + 3 upload streams, most accurate.'}{' '}
          Data used: {MODE_CONFIG[mode].estimateMB} (counted payload; actual wire data can be slightly higher).
          {(() => {
            const conn = (navigator as any).connection;
            if (conn?.saveData) return ' ⚠️ Data Saver is on — this test will use mobile data.';
            if (conn?.type === 'cellular') return ' ⚠️ You appear to be on mobile data.';
            return '';
          })()}
        </p>
        <button
          id="btn-open-data-burner"
          onClick={() => onNavigateToTab('data-burner')}
          className="min-h-[40px] px-4 py-2 rounded-full text-xs font-bold text-orange-100 border border-orange-400/40 bg-orange-500/10 hover:bg-orange-500/20 active:scale-95 transition-all flex items-center gap-1.5"
        >
          🔥 Data Burner — burn expiring data
        </button>
        <span className="text-xs text-slate-500 flex items-center gap-1.5">
          Press <kbd className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] text-[10px] text-slate-300 font-mono">Space</kbd> to {isTesting ? 'stop' : 'start'} · <kbd className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-white/[0.08] text-[10px] text-slate-300 font-mono">R</kbd> to re-run
        </span>
      </div>

      {/* Phase steps + progress (below Start: above-fold order preserved) */}
      {(isTesting || stage === 'completed') && (
        <div className="w-full max-w-md flex flex-col items-center gap-2" aria-live="polite">
          <ol className="flex items-center gap-1.5 text-[11px] font-semibold">
            {(['ping', 'download', 'upload'] as const).map((ph, i) => {
              const order = ['ping', 'download', 'upload'];
              const cur = stage === 'completed' ? 3 : order.indexOf(stage);
              const state = i < cur ? 'done' : i === cur ? 'active' : 'todo';
              return (
                <li key={ph} className="flex items-center gap-1.5">
                  {i > 0 && <span className="w-5 h-px bg-white/20" aria-hidden="true" />}
                  <span aria-current={state === 'active' ? 'step' : undefined}
                    className={`px-2.5 py-1 rounded-full capitalize ${state === 'active' ? 'grad-btn' : state === 'done' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/[0.06] text-slate-400'}`}>
                    {state === 'done' ? '✓ ' : ''}{ph}
                  </span>
                </li>
              );
            })}
          </ol>
          {isTesting && (
            <div className="w-full bg-white/[0.05] rounded-full h-1.5 overflow-hidden" role="progressbar"
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(metrics.progress)} aria-label="Test progress">
              <div className="h-full bg-gradient-to-r from-cyan-400 via-violet-500 to-pink-500 rounded-full transition-all duration-200"
                style={{ width: `${metrics.progress}%` }} />
            </div>
          )}
        </div>
      )}

      {/* Error Message */}
      {errorMessage && (
        <div role="alert" className="w-full p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs text-center flex flex-col items-center gap-2">
          <span>{errorMessage}</span>
          <button
            id="btn-retry-test"
            onClick={toggleTest}
            className="px-5 py-2.5 min-h-[40px] rounded-full bg-rose-500 hover:bg-rose-400 text-white font-semibold active:scale-95 transition-all"
          >
            Retry test
          </button>
        </div>
      )}

      {/* Clean 4-Metric Grid */}
      <div className="w-full grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">

        {/* Latency / Ping */}
        <div className={`p-4 rounded-2xl flex flex-col items-center justify-center text-center transition-all duration-300 ${
          stage === 'ping'
            ? 'bg-amber-500/10 border border-amber-500/40 shadow-lg shadow-amber-500/10'
            : 'glass-card'
        }`}>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1 font-medium">
            <Activity className={`w-3.5 h-3.5 ${stage === 'ping' ? 'text-amber-400 animate-pulse' : 'text-slate-400'}`} />
            <span>Ping</span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-slate-100 font-num">
            {metrics.ping > 0 ? metrics.ping : prev ? prev.ping : '--'}
            <span className="text-xs font-normal text-slate-400 ml-1">ms</span>
          </div>
          <span className="text-[11px] text-slate-500 mt-0.5 font-num">
            jitter {metrics.jitter > 0 ? metrics.jitter : prev ? prev.jitter : '--'} ms
          </span>
        </div>

        {/* Download Speed */}
        <div className={`p-4 rounded-2xl flex flex-col items-center justify-center text-center transition-all duration-300 ${
          stage === 'download'
            ? 'bg-cyan-500/10 border border-cyan-500/40 shadow-lg shadow-cyan-500/10'
            : 'glass-card'
        }`}>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1 font-medium">
            <ArrowDown className={`w-3.5 h-3.5 ${stage === 'download' ? 'text-cyan-400 animate-bounce' : 'text-cyan-400'}`} />
            <span>Download</span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-cyan-300 font-num">
            {metrics.downloadSpeed > 0 ? metrics.downloadSpeed.toFixed(1) : prev ? prev.downloadSpeed.toFixed(1) : '--'}
            <span className="text-xs font-normal text-slate-400 ml-1">Mbps</span>
          </div>
          <span className="text-[11px] text-slate-500 mt-0.5 font-num">
            {metrics.bytesDownloaded > 0 ? `${(metrics.bytesDownloaded / (1024 * 1024)).toFixed(1)} MB` : prev?.bytesDownloaded ? `${(prev.bytesDownloaded / (1024 * 1024)).toFixed(1)} MB` : '0 MB'}
          </span>
        </div>

        {/* Upload Speed */}
        <div className={`p-4 rounded-2xl flex flex-col items-center justify-center text-center transition-all duration-300 ${
          stage === 'upload'
            ? 'bg-emerald-500/10 border border-emerald-500/40 shadow-lg shadow-emerald-500/10'
            : 'glass-card'
        }`}>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1 font-medium">
            <ArrowUp className={`w-3.5 h-3.5 ${stage === 'upload' ? 'text-emerald-400 animate-bounce' : 'text-emerald-400'}`} />
            <span>Upload</span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-emerald-300 font-num">
            {metrics.uploadSpeed > 0 ? metrics.uploadSpeed.toFixed(1) : prev ? prev.uploadSpeed.toFixed(1) : '--'}
            <span className="text-xs font-normal text-slate-400 ml-1">Mbps</span>
          </div>
          <span className="text-[11px] text-slate-500 mt-0.5 font-num">
            {metrics.bytesUploaded > 0 ? `${(metrics.bytesUploaded / (1024 * 1024)).toFixed(1)} MB` : prev?.bytesUploaded ? `${(prev.bytesUploaded / (1024 * 1024)).toFixed(1)} MB` : '0 MB'}
          </span>
        </div>

        {/* Quality Rating */}
        <div className={`p-4 rounded-2xl flex flex-col items-center justify-center text-center transition-all duration-300 ${
          stage === 'completed'
            ? 'bg-purple-500/10 border border-purple-500/40 shadow-lg shadow-purple-500/10'
            : 'glass-card'
        }`}>
          <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1 font-medium">
            <Sparkles className="w-3.5 h-3.5 text-purple-400" />
            <span>Rating</span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-purple-300">
            {prev ? prev.grade : '--'}
          </div>
          <span className="text-[11px] text-slate-500 mt-0.5">
            {prev ? verdictLine({ downloadMbps: prev.downloadSpeed, uploadMbps: prev.uploadSpeed, pingMs: prev.ping }).split('.')[0] : isTesting ? 'Measuring…' : 'Pending'}
          </span>
        </div>

      </div>

      {/* Bufferbloat + loaded latency + data used */}
      <div className="w-full grid grid-cols-3 gap-3 sm:gap-4">
        <div className="glass-card p-3 sm:p-4 text-center">
          <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400 mb-1 font-medium">
            <Gamepad2 className="w-3.5 h-3.5 text-indigo-400" /><span>Bufferbloat</span>
          </div>
          <div className="text-xl sm:text-2xl font-bold text-indigo-300">
            {!isTesting && latestResult?.bufferbloatGrade
              ? latestResult.bufferbloatGrade
              : metrics.loadedPing !== null && metrics.ping > 0
                ? `+${Math.max(0, metrics.loadedPing - metrics.ping)} ms`
                : '--'}
          </div>
          <span className="text-[11px] text-slate-500">
            {!isTesting && latestResult?.bufferbloatDelta !== null && latestResult?.bufferbloatDelta !== undefined
              ? `+${latestResult.bufferbloatDelta} ms under load`
              : 'ping rise under load'}
          </span>
        </div>
        <div className="glass-card p-3 sm:p-4 text-center">
          <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400 mb-1 font-medium">
            <Gauge className="w-3.5 h-3.5 text-amber-400" /><span>Loaded ping</span>
          </div>
          <div className="text-xl sm:text-2xl font-bold text-amber-300 font-num">
            {metrics.loadedPing !== null ? metrics.loadedPing : prev?.loadedPingDownload ?? prev?.loadedPingUpload ?? '--'}
            <span className="text-xs font-normal text-slate-400 ml-1">ms</span>
          </div>
          <span className="text-[11px] text-slate-500">
            loss {isTesting ? metrics.packetLoss : prev?.packetLoss ?? metrics.packetLoss}%
          </span>
        </div>
        <div className="glass-card p-3 sm:p-4 text-center">
          <div className="flex items-center justify-center gap-1.5 text-xs text-slate-400 mb-1 font-medium">
            <Database className="w-3.5 h-3.5 text-slate-400" /><span>Data used</span>
          </div>
          <div className="text-xl sm:text-2xl font-bold text-slate-200 font-num">
            {(metrics.bytesDownloaded + metrics.bytesUploaded > 0
              ? (metrics.bytesDownloaded + metrics.bytesUploaded) / 1_000_000
              : !isTesting ? (latestResult?.dataUsedMB ?? ((latestResult?.bytesDownloaded ?? 0) + (latestResult?.bytesUploaded ?? 0)) / 1_000_000) : 0).toFixed(1)}
            <span className="text-xs font-normal text-slate-400 ml-1">MB</span>
          </div>
          <span className="text-[11px] text-slate-500">measured bytes</span>
        </div>
      </div>

      {/* Live Minimal Waveform Stream */}
      {(isTesting || streamHistory.length > 0) && (
        <LiveTelemetryStream
          stage={stage}
          downloadSpeed={metrics.downloadSpeed}
          uploadSpeed={metrics.uploadSpeed}
          historyPoints={streamHistory}
          peakSpeed={peakSpeed}
        />
      )}

      {/* Network & Server Pill */}
      <div className="glass-card w-full p-3 sm:p-4 flex flex-col sm:flex-row items-center justify-between gap-3">

        {/* User ISP info */}
        <div className="flex items-center gap-3 w-full sm:w-auto">
          <div className="grad-tile w-10 h-10 rounded-[11px] text-white flex items-center justify-center shrink-0">
            <Wifi className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-slate-400 flex items-center gap-1.5 font-mono">
              <span>{userNetwork?.flag || '🌐'}</span>
              <span>{userNetwork?.ip || 'Detecting network...'}</span>
            </div>
            <div className="text-sm font-semibold text-slate-200 truncate">
              {userNetwork?.isp || 'Broadband Network'}
            </div>
          </div>
          <button
            id="btn-refresh-network"
            onClick={onRefreshNetwork}
            title="Refresh network information"
            aria-label="Refresh network information"
            className="ml-auto sm:ml-2 p-2.5 min-h-[40px] min-w-[40px] rounded-lg text-slate-400 hover:text-cyan-400 hover:bg-white/5 transition-all"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        {/* Subtle separator on mobile */}
        <div className="w-full h-px bg-white/[0.06] sm:hidden" />

        {/* Honest server display: anycast nearest edge, colo when known */}
        <div className="flex items-center gap-2.5 w-full sm:w-auto">
          <Server className="w-4 h-4 text-slate-400 shrink-0" />
          <div className="text-xs sm:text-sm font-medium text-slate-200">
            {TEST_SERVER.flag} {TEST_SERVER.name}
            {(metrics.colo || latestResult?.colo) && (
              <span className="text-slate-400 font-mono text-xs"> · edge {metrics.colo || latestResult?.colo}</span>
            )}
          </div>
        </div>
      </div>

      {/* Completion Clean Card */}
      {stage === 'completed' && latestResult && (
        <div className="glass-card w-full !border-violet-400/40 p-4 sm:p-5 flex flex-col sm:flex-row items-center justify-between gap-4 animate-fadeIn">
          <div className="flex items-center gap-3.5 text-left">
            <div className="grad-tile w-10 h-10 rounded-[11px] text-white flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <span>Speed Test Complete</span>
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-cyan-500/20 text-cyan-300">
                  Grade {latestResult.grade}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-0.5">
                {verdictLine({ downloadMbps: latestResult.downloadSpeed, uploadMbps: latestResult.uploadSpeed, pingMs: latestResult.ping, jitterMs: latestResult.jitter, lossPct: latestResult.packetLoss ?? 0, bufferbloatGrade: latestResult.bufferbloatGrade })}
              </p>
              {latestResult.bufferbloatGrade && (
                <p className="text-[11px] text-slate-400 mt-1">{bufferbloatVerdict(latestResult.bufferbloatGrade)}</p>
              )}
              {previousResult && (
                <p className="text-[11px] text-slate-500 mt-1 font-mono">
                  vs previous: download {(latestResult.downloadSpeed - previousResult.downloadSpeed) >= 0 ? '+' : ''}
                  {(latestResult.downloadSpeed - previousResult.downloadSpeed).toFixed(1)} Mbps · upload{' '}
                  {(latestResult.uploadSpeed - previousResult.uploadSpeed) >= 0 ? '+' : ''}
                  {(latestResult.uploadSpeed - previousResult.uploadSpeed).toFixed(1)} Mbps · ping{' '}
                  {(latestResult.ping - previousResult.ping) >= 0 ? '+' : ''}
                  {latestResult.ping - previousResult.ping} ms
                </p>
              )}
              <div className="flex flex-wrap gap-2 mt-2.5">
                <button
                  id="btn-share-result"
                  onClick={async () => {
                    const text = shareText(latestResult);
                    const copy = async () => {
                      await navigator.clipboard.writeText(text);
                      setCopied(true);
                      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
                      copiedTimerRef.current = setTimeout(() => setCopied(false), 2000);
                    };
                    try {
                      if (navigator.share) await navigator.share({ title: 'NetPulse result', text });
                      else await copy();
                    } catch (e: any) {
                      // Share sheet failing (not user-cancel) falls back to copy.
                      if (e?.name !== 'AbortError') {
                        try { await copy(); } catch { setShareError('Could not share or copy the result.'); }
                      }
                    }
                  }}
                  className="grad-btn px-4 py-2.5 min-h-[40px] rounded-full text-xs font-bold flex items-center gap-1.5 active:scale-95 transition-all"
                >
                  <Share2 className="w-3.5 h-3.5" /> {copied ? 'Copied!' : 'Share result'}
                </button>
                <button
                  id="btn-download-card"
                  onClick={() => { if (!downloadResultCard(latestResult)) setShareError('Could not create the PNG card in this browser.'); else setShareError(null); }}
                  className="px-4 py-2.5 min-h-[40px] rounded-full bg-white/[0.07] hover:bg-white/[0.1] text-slate-200 text-xs font-semibold flex items-center gap-1.5 border border-white/10 active:scale-95 transition-all"
                >
                  <ImageDown className="w-3.5 h-3.5" /> Result card PNG
                </button>
              </div>
              {shareError && <p role="alert" className="text-[11px] text-rose-300 mt-2">{shareError}</p>}
            </div>
          </div>

          <button
            id="btn-view-suggestions-from-home"
            onClick={() => onNavigateToTab('history')}
            className="shrink-0 px-4 py-2.5 min-h-[40px] rounded-full bg-white/[0.07] hover:bg-white/[0.12] text-cyan-200 text-xs font-semibold flex items-center gap-1.5 border border-cyan-500/20 transition-all active:scale-95"
          >
            <span>View Insights</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}

    </div>
  );
};
