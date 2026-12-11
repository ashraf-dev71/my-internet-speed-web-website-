// Logic tests for the real-measurement math. Run: node tests/speedMath.test.mjs
import assert from 'node:assert';
import {
  median, jitterFromSamples, lossPercent, mbps,
  sustainedMbps, rollingMbps, bufferbloatGrade, overallGrade,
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

console.log(`\n${passed}/9 speedMath tests passed`);
