// Logic tests for the real-measurement math. Run: node tests/speedMath.test.mjs
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require_fs = () => createRequire(import.meta.url)('node:fs');
import {
  median, jitterFromSamples, lossPercent, mbps,
  sustainedMbps, rollingMbps, bufferbloatGrade, overallGrade, ringRatio,
} from '../src/utils/speedMath.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('ok -', name); };
const approx = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} !~= ${b}`);

check('median odd/even/empty', () => {
  assert.equal(median([30, 10, 20]), 20);
  assert.equal(median([10, 20, 30, 40]), 25);
  assert.equal(median([]), null);
});
check('jitter from successive diffs', () => {
  approx(jitterFromSamples([20, 24, 22, 30]), (4 + 2 + 8) / 3);
  assert.equal(jitterFromSamples([20]), null);
  assert.equal(jitterFromSamples([]), null);
});
check('packet loss percent', () => {
  approx(lossPercent(12, 12), 0);
  approx(lossPercent(12, 9), 25);
  approx(lossPercent(0, 0), 0);
});
check('mbps conversion', () => {
  approx(mbps(12_500_000, 1000), 100); // 12.5 MB in 1s = 100 Mbps
  approx(mbps(0, 1000), 0);
  approx(mbps(1000, 0), 0);
});
check('sustained trims warm-up ramp', () => {
  // Slow ramp first 1s (1 MB), then 12.5 MB/s steady for 4s.
  const samples = [
    { t: 0, bytes: 0 }, { t: 1000, bytes: 1_000_000 },
    { t: 3000, bytes: 26_000_000 }, { t: 5000, bytes: 51_000_000 },
  ];
  approx(sustainedMbps(samples, 1000), 100);
});
check('sustained short phase uses whole window', () => {
  approx(sustainedMbps([{ t: 0, bytes: 0 }, { t: 500, bytes: 3_125_000 }], 1000), 50);
  approx(sustainedMbps([], 1000), 0);
});
check('rolling window live speed', () => {
  const samples = [
    { t: 0, bytes: 0 }, { t: 1000, bytes: 1_000_000 },
    { t: 2000, bytes: 13_500_000 }, { t: 3000, bytes: 26_000_000 },
  ];
  // Last 1.5s window starts at t=1000 sample: 25 MB / 2s = 100 Mbps.
  approx(rollingMbps(samples, 1500), 100);
});
check('bufferbloat grade thresholds', () => {
  assert.equal(bufferbloatGrade(0), 'A');
  assert.equal(bufferbloatGrade(5), 'A');
  assert.equal(bufferbloatGrade(6), 'B');
  assert.equal(bufferbloatGrade(15), 'B');
  assert.equal(bufferbloatGrade(16), 'C');
  assert.equal(bufferbloatGrade(30), 'C');
  assert.equal(bufferbloatGrade(31), 'D');
  assert.equal(bufferbloatGrade(60), 'D');
  assert.equal(bufferbloatGrade(61), 'F');
});
check('overall grade tiers and caps', () => {
  assert.equal(overallGrade({ downloadMbps: 150, pingMs: 10, jitterMs: 2, lossPct: 0, bufferbloatDeltaMs: 3 }), 'A+');
  assert.equal(overallGrade({ downloadMbps: 60, pingMs: 20, jitterMs: 2, lossPct: 0, bufferbloatDeltaMs: 10 }), 'A');
  // Fast but laggy: ping cap pulls A+ down to C.
  assert.equal(overallGrade({ downloadMbps: 200, pingMs: 150, jitterMs: 2, lossPct: 0, bufferbloatDeltaMs: 3 }), 'C');
  // Bufferbloat + loss penalties.
  assert.equal(overallGrade({ downloadMbps: 60, pingMs: 20, jitterMs: 2, lossPct: 10, bufferbloatDeltaMs: 90 }), 'C');
  assert.equal(overallGrade({ downloadMbps: 2, pingMs: 80, jitterMs: 5, lossPct: 0, bufferbloatDeltaMs: null }), 'F');
  assert.equal(overallGrade({ downloadMbps: 30, pingMs: 40, jitterMs: 5, lossPct: 0, bufferbloatDeltaMs: null }), 'B');
});



// --- v2.0.1 bug-fix regressions ---
import { sanitizeHistory } from '../src/utils/history.ts';

check('math NaN/Infinity guards', () => {
  assert.equal(median([NaN, Infinity]), null);
  assert.equal(median([10, NaN, 20]), 15);
  assert.equal(jitterFromSamples([NaN, 10]), null);
  assert.equal(lossPercent(10, 0), 100);
  assert.equal(lossPercent(NaN, 5), 0);
  assert.equal(mbps(NaN, 1000), 0);
  assert.equal(mbps(1000, Infinity), 0);
  assert.equal(sustainedMbps([{ t: 0, bytes: 0 }, { t: NaN, bytes: 5 }], 1000), 0);
  assert.equal(rollingMbps([], 1500), 0);
  assert.equal(bufferbloatGrade(NaN), 'F');
  assert.equal(overallGrade({ downloadMbps: NaN, pingMs: NaN, jitterMs: NaN, lossPct: NaN, bufferbloatDeltaMs: NaN }), 'F');
});
check('sustained interpolates sparse upload acks at warm-up boundary', () => {
  // Ack at 0.1s (0.064 MB), next ack at 3.1s (3.064 MB): steady 1 MB/s
  // after warm-up. Snapping to the 3.1s sample used to report ~0.
  const samples = [
    { t: 0, bytes: 0 }, { t: 100, bytes: 64_000 },
    { t: 3100, bytes: 3_064_000 }, { t: 4100, bytes: 4_064_000 },
  ];
  approx(sustainedMbps(samples, 1000), 8, 0.5);
});
check('rolling interpolates window start', () => {
  const samples = [{ t: 0, bytes: 0 }, { t: 4000, bytes: 50_000_000 }];
  // Last 1.5s of a steady 12.5 MB/s stream = 100 Mbps.
  approx(rollingMbps(samples, 1500), 100);
});
check('grade boundaries', () => {
  assert.equal(overallGrade({ downloadMbps: 100, pingMs: 35, jitterMs: 0, lossPct: 0, bufferbloatDeltaMs: 0 }), 'A+');
  assert.equal(overallGrade({ downloadMbps: 100, pingMs: 36, jitterMs: 0, lossPct: 0, bufferbloatDeltaMs: 0 }), 'A');
  assert.equal(overallGrade({ downloadMbps: 4, pingMs: 10, jitterMs: 0, lossPct: 0, bufferbloatDeltaMs: null }), 'D');
  assert.equal(overallGrade({ downloadMbps: 3.9, pingMs: 10, jitterMs: 0, lossPct: 0, bufferbloatDeltaMs: null }), 'F');
});
check('sanitizeHistory drops corrupt entries, keeps old-format', () => {
  const clean = sanitizeHistory([
    null, 'junk', 42,
    { downloadSpeed: 'fast', uploadSpeed: 10, ping: 20 },
    { id: 'old1', timestamp: 1700000000000, dateStr: 'x', ping: 15, jitter: 2,
      downloadSpeed: 50, uploadSpeed: 20, serverName: 'S', isp: 'I', grade: 'A' },
    { id: 'old1', timestamp: 'bad', ping: 10, downloadSpeed: 5, uploadSpeed: 5, grade: 'Z' },
    { ping: -1, downloadSpeed: 5, uploadSpeed: 5 },
  ]);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].id, 'old1');
  assert.equal(clean[0].bufferbloatGrade, null);
  assert.notEqual(clean[1].id, 'old1'); // duplicate id made unique
  assert.equal(clean[1].grade, 'F');
  assert.deepEqual(sanitizeHistory('not-array'), []);
  assert.deepEqual(sanitizeHistory(null), []);
});
check('ringRatio from real speed only (idle/invalid = empty ring)', () => {
  assert.equal(ringRatio(0), 0);
  assert.equal(ringRatio(-5), 0);
  assert.equal(ringRatio(NaN), 0);
  approx(ringRatio(10), 0.2); approx(ringRatio(50), 0.45);
  approx(ringRatio(100), 0.67); approx(ringRatio(250), 0.87);
  approx(ringRatio(500), 1); assert.equal(ringRatio(5000), 1);
  assert.ok(ringRatio(30) > ringRatio(20));
});
check('v2.1 aurora redesign: tokens, controls, no fake values', () => {
  const fs = require_fs();
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const css = read('src/index.css'), app = read('src/App.tsx'),
        view = read('src/components/SpeedTestView.tsx'),
        meter = read('src/components/Speedometer.tsx'),
        pkg = JSON.parse(read('package.json'));
  for (const tok of ['#070b1a','#0b1030','#160b2e','rgba(6,182,212,.35)','rgba(236,72,153,.30)','.glass-card','.grad-btn','prefers-reduced-motion','pointer-events'])
    assert.ok(css.includes(tok) || app.includes(tok), `missing token ${tok}`);
  assert.ok(view.includes('How fast are') && view.includes('INTERNET SPEED'));
  assert.ok(meter.includes('ringRatio(safeSpeed') && meter.includes('auroraGrad'));
  for (const id of ['btn-speedtest-toggle','btn-mode-','btn-share-result','btn-download-card','btn-refresh-network'])
    assert.ok(view.includes(id), `control missing ${id}`);
  assert.equal(pkg.version, '2.3.1');
  assert.ok(app.includes('APP_VERSION_LABEL'));
  assert.ok(!/Math\.random/.test(css + app + view + meter));
  assert.ok(!view.includes('248') && !meter.includes('248')); // prototype sample not shipped
});
check('v2.1.1 layout: Start above stats, Finished label, tab retention, dark zoom', () => {
  const fs = require_fs();
  const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const view = read('src/components/SpeedTestView.tsx');
  const app = read('src/App.tsx');
  const meter = read('src/components/Speedometer.tsx');
  const css = read('src/index.css');
  const iGauge = view.indexOf('Speedometer Gauge');
  const iMode = view.indexOf('btn-mode-');
  const iStart = view.indexOf('btn-speedtest-toggle');
  const iStats = view.indexOf('Clean 4-Metric Grid');
  const iNetwork = view.indexOf('Network & Server Pill');
  assert.ok(iGauge > -1 && iGauge < iMode && iMode < iStart && iStart < iStats && iStats < iNetwork,
    'order must be gauge -> mode -> start -> stats -> network');
  assert.ok(meter.includes("label: 'Finished'") && !meter.includes('DOWNLOAD · Finished'));
  assert.ok(meter.includes('min(72vw,280px)') && meter.includes('sm:w-[320px]'));
  // Retention: view stays mounted hidden, no tab-keyed remount, Space guarded.
  assert.ok(app.includes("activeTab === 'speedtest' ? 'animate-fadeIn' : 'hidden'"));
  assert.ok(app.includes('isActive={activeTab ==='));
  assert.ok(!app.includes('key={activeTab}'));
  assert.ok(view.includes('if (!isActive) return'));
  // Full last result survives: bufferbloat/data fall back to latestResult.
  assert.ok(view.includes('!isTesting && latestResult?.bufferbloatGrade'));
  assert.ok(view.includes('latestResult?.dataUsedMB'));
  assert.ok(css.includes('.leaflet-bar a') && css.includes('rgba(10,15,38,.82)'));
});


// --- v2.2.0 bug-test + improvements regressions ---
import { verdictLine } from '../src/utils/speedMath.ts';
import { evaluateCapabilities } from '../src/utils/suggestions.ts';
import { shareText } from '../src/utils/shareResult.ts';
check('v2.2 upload-aware grade + honest verdict', () => {
  assert.equal(overallGrade({ downloadMbps: 150, uploadMbps: 0.1, pingMs: 10, jitterMs: 2, lossPct: 0, bufferbloatDeltaMs: 3 }), 'D');
  assert.equal(overallGrade({ downloadMbps: 150, uploadMbps: 50, pingMs: 10, jitterMs: 2, lossPct: 0, bufferbloatDeltaMs: 3 }), 'A+');
  assert.ok(verdictLine({ downloadMbps: 2, uploadMbps: 0.5, pingMs: 200 }).includes('lag'));
  assert.ok(!verdictLine({ downloadMbps: 2, uploadMbps: 0.5, pingMs: 200 }).includes('4K'));
  assert.ok(verdictLine({ downloadMbps: 200, uploadMbps: 50, pingMs: 10 }).includes('4K'));
  const slow = evaluateCapabilities(0.5, 200);
  assert.ok(slow.capabilities.every(c => c.status === 'insufficient' || c.id === 'competitive-gaming'));
  assert.ok(!JSON.stringify(slow).includes('Crystal clear') && !JSON.stringify(slow).includes('Zero jitter'));
});
check('v2.2 private IP detection', () => {
  const src = require_fs().readFileSync(new URL('../src/utils/networkUtils.ts', import.meta.url), 'utf8');
  const isPrivateIp = eval(src.match(/export const isPrivateIp = ([\s\S]*?\n};)/)[1].replace(/: string/g,'').replace(/: boolean/g,'').replace(/;$/,''));
  for (const ip of ['192.168.1.1','10.0.0.5','172.16.0.1','127.0.0.1','::1','fe80::1']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['8.8.8.8','1.1.1.1','2606:4700:4700::1111']) assert.ok(!isPrivateIp(ip), ip);
});
check('v2.2 sanitize extremes + share no fake zero', () => {
  const clean = sanitizeHistory([
    { id:'x_2', timestamp:1e20, ping:10, jitter:999999, downloadSpeed:5, uploadSpeed:5, packetLoss:9999, bufferbloatGrade:'A', bufferbloatDelta:null },
    { id:'x', timestamp:1700000000000, ping:10, downloadSpeed:5, uploadSpeed:5 },
    { id:'x', timestamp:1700000000000, ping:10, downloadSpeed:5, uploadSpeed:5 },
  ]);
  assert.equal(new Set(clean.map(c=>c.id)).size, 3);
  assert.equal(clean[0].timestamp, 0); assert.equal(clean[0].packetLoss, 100);
  assert.equal(clean[0].bufferbloatGrade, null);
  const txt = shareText({ ...clean[0], dateStr:'d', grade:'F', isp:'', bufferbloatGrade:'A', bufferbloatDelta:null });
  assert.ok(!txt.includes('+0 ms'));
});
check('v2.2 UI: phase steps below start, prev gating, stats, manifest', () => {
  const fs = require_fs(); const read=(f)=>fs.readFileSync(new URL(`../${f}`,import.meta.url),'utf8');
  const view=read('src/components/SpeedTestView.tsx'), hist=read('src/components/HistorySuggestionsView.tsx');
  assert.ok(view.indexOf('btn-speedtest-toggle') < view.indexOf('Phase steps'));
  assert.ok(view.includes('const prev = !isTesting ? latestResult : null'));
  assert.ok(view.includes("aria-current={state === 'active' ? 'step'") && view.includes('role="progressbar"'));
  assert.ok(view.includes("e.code === 'KeyR'") && view.includes('verdictLine('));
  assert.ok(hist.includes('Best download') && hist.includes('flex-wrap'));
  assert.ok(read('index.html').includes('manifest.webmanifest'));
  assert.ok(read('src/utils/networkUtils.ts').includes('NXDOMAIN'));
  assert.ok(!/Math\.random/.test(view+hist));
});
check('v2.2.1 host checker clears stale result on new lookup/error', () => {
  const fs = require_fs();
  const host = fs.readFileSync(new URL('../src/components/HostCheckerLeafletView.tsx', import.meta.url), 'utf8');
  const start = host.slice(host.indexOf('const handleSearch'), host.indexOf('const result = await lookupHost'));
  assert.ok(start.includes('setLookupResult(null)'), 'clears at lookup start');
  assert.ok(start.includes('hasSearchedRef.current = true'));
  const err = host.slice(host.indexOf('} catch'), host.indexOf('} finally'));
  assert.ok(err.includes('setLookupResult(null)') && err.includes('setError('), 'clears on error');
  assert.ok(host.includes('!hasSearchedRef.current'), 'default panel does not refill after search');
  assert.equal(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version, '2.3.1');
});

check('v2.3.0 data burner page wiring (route/nav/pills/confirm/english)', () => {
  const fs = require_fs(); const read=(f)=>fs.readFileSync(new URL(`../${f}`,import.meta.url),'utf8');
  const app=read('src/App.tsx'), burner=read('src/components/DataBurnerView.tsx');
  const nav=read('src/components/StickyBottomNav.tsx'), view=read('src/components/SpeedTestView.tsx');
  assert.ok(app.includes("'data-burner'") && app.includes('DataBurnerView') && app.includes('hashchange'));
  assert.ok(nav.includes("'data-burner'") && nav.includes('Burner'));
  assert.ok(view.includes('btn-open-data-burner'));
  // Start action before progress ring/history (above-fold order)
  assert.ok(burner.indexOf('btn-burn-start') < burner.indexOf('Burn progress'));
  assert.ok(burner.indexOf('btn-burn-start') < burner.indexOf('Burn history'));
  // Pill strips cannot overlap on phones
  assert.ok(burner.includes('flex-none shrink-0 whitespace-nowrap'));
  // v2.3.1: primary-choice strips wrap (all presets incl. Custom visible, no clipped scroll)
  assert.equal((burner.match(/flex flex-wrap gap-2/g)||[]).length, 3);
  assert.ok(!burner.includes('overflow-x-auto'), 'no clipped pill strips');
  // v2.3.1: confirm modal clamped to viewport, body scrolls, actions always visible
  assert.ok(burner.includes('max-h-[calc(100dvh-1.5rem)]') && burner.includes('flex-col overflow-hidden'));
  assert.ok(burner.includes('min-h-0 overflow-y-auto'));
  assert.ok(burner.includes('flex flex-none flex-wrap gap-2 border-t'));
  assert.ok(burner.indexOf('btn-burn-confirm') > burner.indexOf('flex flex-none flex-wrap gap-2 border-t'));
  // Confirm before burning + billing warning + wake lock + history key
  assert.ok(burner.includes('btn-burn-confirm') && burner.includes('Only use on free or expiring data'));
  assert.ok(burner.includes('wakeLock') && burner.includes('BURN_HISTORY_KEY'));
  // English only on the new page
  assert.ok(!/[\u0980-\u09FF]/.test(burner), 'no Bangla UI strings');
  // Existing history key untouched
  assert.ok(app.includes('speedtest_network_history_v1'));
});
console.log(`\n${passed} tests passed (incl. v2.3.1 regressions)`);
