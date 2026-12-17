// Data Burner tests. Run: node tests/dataBurner.test.mjs
import assert from 'node:assert';
import {
  DataBurnerEngine, parseCustomTargetMB, formatBytes, formatDuration,
  sanitizeBurnHistory, addBurnHistory, MB,
} from '../src/utils/dataBurner.ts';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log('ok -', name); };
const acheck = async (name, fn) => { await fn(); passed++; console.log('ok -', name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, label, timeout = 5000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeout) throw new Error(`timeout waiting: ${label}`);
    await sleep(10);
  }
}

// Mock Cloudflare endpoints. Download streams exactly `bytes=` in
// 32 KB chunks; upload acknowledges after a short delay. Both honour
// the abort signal like real fetch.
function mockFetch({ chunkDelay = 2, uploadDelay = 5, overshoot = 0, failDownloads = false } = {}) {
  const calls = { down: 0, up: 0, upBytes: 0 };
  const fetchFn = async (url, init = {}) => {
    const signal = init.signal;
    if (String(url).includes('__down')) {
      calls.down++;
      if (failDownloads) throw new Error('network down');
      const want = Number(new URL(url).searchParams.get('bytes')) + overshoot;
      let sent = 0;
      return {
        ok: true, status: 200,
        body: {
          getReader() {
            return {
              async read() {
                if (signal?.aborted) throw new Error('aborted');
                if (sent >= want) return { done: true, value: undefined };
                await sleep(chunkDelay);
                if (signal?.aborted) throw new Error('aborted');
                const n = Math.min(32768, want - sent);
                sent += n;
                return { done: false, value: new Uint8Array(n) };
              },
              async cancel() { sent = want; },
            };
          },
        },
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    calls.up++;
    const size = init.body?.length ?? 0;
    await sleep(uploadDelay);
    if (signal?.aborted) throw new Error('aborted');
    calls.upBytes += size;
    return { ok: true, status: 200, body: null, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  return { fetchFn, calls };
}

check('custom target parsing: valid, small, invalid, over cap', () => {
  assert.equal(parseCustomTargetMB('5').bytes, 5 * MB);
  assert.equal(parseCustomTargetMB('0.1').bytes, 100_000);
  assert.equal(parseCustomTargetMB('1,000').bytes, 1000 * MB);
  assert.ok(parseCustomTargetMB('').error);
  assert.ok(parseCustomTargetMB('abc').error);
  assert.ok(parseCustomTargetMB('-5').error);
  assert.ok(parseCustomTargetMB('0').error);
  assert.ok(parseCustomTargetMB('0.01').error);
  assert.ok(parseCustomTargetMB('50001').error);
  assert.equal(parseCustomTargetMB('50000').bytes, 50_000 * MB);
});

check('formatBytes decimal MB + formatDuration', () => {
  assert.equal(formatBytes(0), '0 MB');
  assert.equal(formatBytes(500), '500 B');
  assert.equal(formatBytes(1_500_000), '1.5 MB');
  assert.equal(formatBytes(1_000_000_000), '1 GB');
  assert.equal(formatBytes(10_000_000_000), '10 GB');
  assert.equal(formatDuration(0), '00:00');
  assert.equal(formatDuration(65_000), '01:05');
  assert.equal(formatDuration(3_661_000), '1:01:01');
  assert.equal(formatDuration(NaN), '00:00');
});

check('burn history sanitize: corrupt dropped, dedupe, cap', () => {
  const good = {
    id: 'a', timestamp: 1, targetBytes: 100, burnedBytes: 100,
    downloadBytes: 100, uploadBytes: 0, mode: 'download', connections: 4,
    durationMs: 1000, averageMbps: 0.8, outcome: 'completed',
  };
  const clean = sanitizeBurnHistory([null, 'junk', good, { ...good }, { ...good, id: 'b', mode: 'sideways' },
    { ...good, id: 'c', burnedBytes: NaN }, { ...good, id: 'd', outcome: 'stopped' }]);
  assert.deepEqual(clean.map((e) => e.id), ['a', 'd']);
  assert.deepEqual(sanitizeBurnHistory('nope'), []);
  assert.deepEqual(sanitizeBurnHistory(null), []);
  let list = [];
  for (let i = 0; i < 30; i++) list = addBurnHistory(list, { ...good, id: `e${i}` });
  assert.equal(list.length, 20);
  assert.equal(list[0].id, 'e29');
});

await acheck('download burn hits exact target with parallel streams', async () => {
  const { fetchFn } = mockFetch();
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 250_000, mode: 'download', connections: 2 });
  engine.start();
  await waitFor(() => engine.getSnapshot().status === 'completed', 'download complete');
  const snap = engine.getSnapshot();
  assert.equal(snap.burnedBytes, 250_000);
  assert.equal(snap.downloadBytes, 250_000);
  assert.equal(snap.uploadBytes, 0);
  assert.ok(snap.elapsedMs > 0);
  assert.ok(snap.averageMbps > 0);
});

await acheck('upload burn counts only acknowledged bytes, exact target', async () => {
  const { fetchFn, calls } = mockFetch();
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 200_000, mode: 'upload', connections: 2 });
  engine.start();
  await waitFor(() => engine.getSnapshot().status === 'completed', 'upload complete');
  const snap = engine.getSnapshot();
  assert.equal(snap.burnedBytes, 200_000);
  assert.equal(snap.uploadBytes, 200_000);
  assert.equal(calls.upBytes, 200_000); // counted == acknowledged, no invented bytes
});

await acheck('both mode burns down+up to shared target', async () => {
  const { fetchFn } = mockFetch();
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 300_000, mode: 'both', connections: 4 });
  engine.start();
  await waitFor(() => engine.getSnapshot().status === 'completed', 'both complete');
  const snap = engine.getSnapshot();
  assert.equal(snap.burnedBytes, 300_000);
  assert.ok(snap.downloadBytes > 0, 'some download');
  assert.ok(snap.uploadBytes > 0, 'some upload');
});

await acheck('pause holds total, resume continues to target', async () => {
  const { fetchFn } = mockFetch({ chunkDelay: 15 });
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 1_000_000, mode: 'download', connections: 1 });
  engine.start();
  await waitFor(() => engine.getSnapshot().burnedBytes >= 65_536, 'some burned');
  engine.pause();
  assert.equal(engine.getSnapshot().status, 'paused');
  const held = engine.getSnapshot().burnedBytes;
  await sleep(120);
  assert.equal(engine.getSnapshot().burnedBytes, held, 'no burning while paused');
  engine.resume();
  await waitFor(() => engine.getSnapshot().status === 'completed', 'resume complete');
  assert.equal(engine.getSnapshot().burnedBytes, 1_000_000);
});

await acheck('stop mid-burn keeps partial, restart burns fresh', async () => {
  const { fetchFn } = mockFetch({ chunkDelay: 15 });
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 1_000_000, mode: 'download', connections: 1 });
  engine.start();
  await waitFor(() => engine.getSnapshot().burnedBytes >= 65_536, 'some burned');
  engine.stop();
  const snap = engine.getSnapshot();
  assert.equal(snap.status, 'stopped');
  assert.ok(snap.burnedBytes > 0 && snap.burnedBytes < 1_000_000);
  const entry = engine.historyEntry('stopped');
  assert.equal(entry.outcome, 'stopped');
  assert.equal(entry.burnedBytes, snap.burnedBytes);
  engine.start(); // fresh
  await waitFor(() => engine.getSnapshot().status === 'completed', 'restart complete');
  assert.equal(engine.getSnapshot().burnedBytes, 1_000_000);
});

await acheck('offline error keeps partial state, resume after fix completes', async () => {
  let failing = true;
  const good = mockFetch();
  const fetchFn = async (...args) => {
    if (failing) throw new Error('offline');
    return good.fetchFn(...args);
  };
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 100_000, mode: 'download', connections: 1 });
  engine.start();
  await waitFor(() => engine.getSnapshot().status === 'error', 'error state');
  assert.equal(engine.getSnapshot().burnedBytes, 0);
  assert.ok(engine.getSnapshot().error.includes('kept'));
  failing = false;
  engine.resume();
  await waitFor(() => engine.getSnapshot().status === 'completed', 'resume after error');
  assert.equal(engine.getSnapshot().burnedBytes, 100_000);
});

await acheck('server overshoot is counted honestly, burn completes', async () => {
  const { fetchFn } = mockFetch({ overshoot: 50_000 });
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 100_000, mode: 'download', connections: 1 });
  engine.start();
  await waitFor(() => engine.getSnapshot().status === 'completed', 'overshoot complete');
  assert.ok(engine.getSnapshot().burnedBytes >= 100_000);
  assert.ok(engine.getSnapshot().progress >= 1);
});

await acheck('rapid start/pause/stop/start races stay consistent', async () => {
  const { fetchFn } = mockFetch({ chunkDelay: 10 });
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 500_000, mode: 'download', connections: 2 });
  engine.start();
  engine.start(); // double start ignored
  await sleep(40);
  engine.pause();
  engine.resume();
  engine.pause();
  engine.stop();
  assert.equal(engine.getSnapshot().status, 'stopped');
  engine.start();
  await waitFor(() => engine.getSnapshot().status === 'completed', 'race restart complete');
  assert.equal(engine.getSnapshot().burnedBytes, 500_000);
});

await acheck('configure during burn is ignored (settings locked)', async () => {
  const { fetchFn } = mockFetch({ chunkDelay: 15 });
  const engine = new DataBurnerEngine({ fetchFn });
  engine.configure({ targetBytes: 1_000_000, mode: 'download', connections: 1 });
  engine.start();
  engine.configure({ targetBytes: 5_000, mode: 'upload', connections: 8 });
  assert.equal(engine.getSnapshot().targetBytes, 1_000_000);
  assert.equal(engine.getSnapshot().mode, 'download');
  engine.stop();
});

console.log(`\nData Burner tests: ${passed} passed`);
