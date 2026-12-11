#!/usr/bin/env node
/**
 * 走针回放验收脚本（题目指定条件）：
 *   - 800×680 视口、空缓存（全新 BrowserContext + Network.clearBrowserCache）
 *   - CPU 4 倍降速（Emulation.setCPUThrottlingRate=4）
 *   - 下载 4 MiB/s、往返延迟 100 ms（Network.emulateNetworkConditions）
 *
 * 检查项（对照题目逐条）：
 *   1. 冷开直跳第 137 梭：健康梭在操作后 380ms 内正确出画；画面逐像素等于
 *      由记录独立复算的状态；梭号显示为 137；记录冷开帧重新推演的记录条数
 *      与额外保留的完整织机状态数。
 *   2. 逐梭来回查看第 120–128 梭（前进 + 后退 + 再前进）后再查第 137 梭：
 *      380ms 内正确出画，并记录该帧的重新推演记录条数与额外保留状态数。
 *   3. 倒放：连续有效画面间隔 p95 ≤150ms；倒放经过断档前一梭即停止，
 *      画布切到明确的断档提示并显示原因（不沿用断档前的图）。
 *   4. 断档区段（A 82–96 / B 83–97）不可推演且给出原因；复位梭（A 97/B 98）
 *      重新提供完整状态，之后可继续推演。
 *   5. 故障标记：签认后固定批次与梭号；移动游标后记录不变；重开页面后
 *      可回到同一批同一梭并核对探针处的实际色号。
 *
 * 产物：reports/replay-acceptance.json / reports/replay-acceptance.md 与截图。
 * 任一硬指标失败时进程以非零码退出。
 */
import { chromium } from 'playwright';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './serve-dist.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DIST_DIR = join(ROOT, 'dist');
const REPORT_DIR = join(ROOT, 'reports');
mkdirSync(REPORT_DIR, { recursive: true });

const PORTS = 320;
const STACKS = 200;
const PICKS = 180;
const VIEW_W = 800;
const VIEW_H = 680;
const CPU_RATE = 4;
const LATENCY_MS = 100;
const DOWNLOAD_BPS = 4 * 1024 * 1024;
const RENDER_BUDGET_MS = 380;
const REVERSE_P95_LIMIT_MS = 150;

const COLORS = ['#f0e0bd', '#82677d', '#578885', '#a76d42'];
const RGB = COLORS.map((hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)));

const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 独立复算：与实现同源的记录，但在 Node 中单独推演 ----------

function buildRecords(batch) {
  return Array.from({ length: PICKS }, (_, sequence) => {
    if (sequence === 82 + batch) return null; // 缺记录
    return {
      sequence,
      restart: sequence === 0 || sequence === 97 + batch,
      lift: (sequence * 61 + batch * 137) % PORTS,
      base: (sequence * 53 + batch * 17) % STACKS,
      run: 40 + (sequence % 37),
      willLift: 1 + ((sequence + batch) % 3),
    };
  });
}

const RECORDS = [buildRecords(0), buildRecords(1)];

function advance(state, record) {
  if (!record) return;
  if (record.restart) state.fill(0);
  for (let delta = 0; delta < record.run; delta += 1) {
    const row = (record.base + delta) % STACKS;
    for (let col = 0; col < PORTS; col += 1) {
      if ((col + delta + record.lift) % 13 < 5) state[row * PORTS + col] = record.willLift;
    }
  }
}

/** 参考状态：第 0 梭起按序落记录（缺记录跳过），复位记录会清零重来。 */
function referenceState(batch, target) {
  const state = new Uint8Array(PORTS * STACKS);
  for (let i = 0; i <= target; i += 1) advance(state, RECORDS[batch][i]);
  return state;
}

function fnv1a(bytes) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function expectedRgba(state) {
  const out = Buffer.alloc(PORTS * STACKS * 2 * 2 * 4);
  const W = PORTS * 2;
  for (let row = 0; row < STACKS; row += 1) {
    for (let col = 0; col < PORTS; col += 1) {
      const [r, g, b] = RGB[state[row * PORTS + col] & 3];
      for (let dy = 0; dy < 2; dy += 1) {
        for (let dx = 0; dx < 2; dx += 1) {
          const at = ((row * 2 + dy) * W + col * 2 + dx) * 4;
          out[at] = r;
          out[at + 1] = g;
          out[at + 2] = b;
          out[at + 3] = 255;
        }
      }
    }
  }
  return out;
}

function resolveBrowserExe() {
  const candidates = [
    process.env.WEAVE_CHROME_EXE,
    '/home/node/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
    '/home/node/.cache/ms-playwright/chromium_headless_shell-1148/chrome-headless-shell-linux/chrome-headless-shell',
    '/home/node/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p));
}

// ---------- 检查收集 ----------

const checks = [];
const pageErrors = [];

function check(name, pass, detail = '') {
  checks.push({ name, pass: Boolean(pass), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
  return Boolean(pass);
}

async function newThrottledPage(context) {
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console.error: ${msg.text()}`);
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.clearBrowserCache').catch(() => {});
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE });
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: LATENCY_MS,
    downloadThroughput: DOWNLOAD_BPS,
    uploadThroughput: 1024 * 1024,
  });
  return { page, cdp };
}

async function waitForPick(page, batchLabel, sequence, timeoutMs = 6000) {
  const started = now();
  const expected = `${batchLabel}:${sequence}`;
  let last = '';
  while (now() - started < timeoutMs) {
    last = await page.$eval('#cloth', (el) => el.dataset.paint || '').catch(() => '');
    if (last === expected) return { ok: true, elapsedMs: Math.round(now() - started), paint: last };
    await sleep(4);
  }
  return { ok: false, elapsedMs: Math.round(now() - started), paint: last };
}

async function canvasRgba(page) {
  const encoded = await page.evaluate(() => {
    const canvas = document.getElementById('cloth');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < data.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, data.subarray(i, Math.min(i + CHUNK, data.length)));
    }
    return btoa(binary);
  });
  return Buffer.from(encoded, 'base64');
}

async function compareCanvas(page, batch, sequence) {
  const actual = await canvasRgba(page);
  const expected = expectedRgba(referenceState(batch, sequence));
  let mismatches = 0;
  for (let i = 0; i < Math.min(actual.length, expected.length); i += 1) {
    if (actual[i] !== expected[i]) mismatches += 1;
  }
  return { mismatches, actualBytes: actual.length, expectedBytes: expected.length };
}

async function readStatus(page) {
  return page.evaluate(() => ({
    text: document.getElementById('status').textContent || '',
    batch: document.getElementById('status').dataset.batch,
    sequence: document.getElementById('status').dataset.sequence,
    reachable: document.getElementById('status').dataset.reachable,
    message: document.getElementById('message').textContent || '',
    probe: {
      warp: Number(document.getElementById('probe').dataset.warp),
      slat: Number(document.getElementById('probe').dataset.slat),
      value: document.getElementById('probe').dataset.value,
    },
    paint: document.getElementById('cloth').dataset.paint || '',
    state: document.getElementById('cloth').dataset.state || '',
    stateHash: document.getElementById('cloth').dataset.stateHash || '',
    memoDisabled: document.getElementById('memo').disabled,
    veil: Boolean(document.querySelector('[data-testid="gap-veil"]')),
  }));
}

/**
 * 在页面内同步触发“直达”：记录点击派发到出画完成的页面内耗时。
 * 走针回放的处理/绘制是同步的，因此 click() 返回时数据集已更新，
 * 这一耗时就是“操作后到正确出画”的页面时钟，不含 Playwright 协议开销。
 */
async function jumpTo(page, sequence) {
  const started = now();
  const inPage = await page.evaluate((value) => {
    const input = document.getElementById('jump-to');
    input.value = String(value);
    const t0 = performance.now();
    document.getElementById('jump-btn').click();
    const t1 = performance.now();
    const canvas = document.getElementById('cloth');
    return {
      ms: t1 - t0,
      paint: canvas.dataset.paint,
      reachable: canvas.dataset.reachable,
      frame: window.__REPLAY__.getSnapshot().frames.at(-1),
    };
  }, sequence);
  return { nodeStarted: started, inPage, nodeElapsed: Math.round(now() - started) };
}

/** 页面内点一次按钮（进/退/倒放/停止），返回页面时钟耗时与出画后的数据集。 */
async function pressInPage(page, id) {
  return page.evaluate((buttonId) => {
    const t0 = performance.now();
    document.getElementById(buttonId).click();
    const t1 = performance.now();
    const canvas = document.getElementById('cloth');
    return {
      ms: t1 - t0,
      paint: canvas.dataset.paint,
      reachable: canvas.dataset.reachable,
      frame: window.__REPLAY__.getSnapshot().frames.at(-1),
    };
  }, id);
}

async function clickCell(page, warp, slat) {
  const rect = await page.$eval('#cloth', (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  const x = rect.left + ((warp + 0.5) / PORTS) * rect.width;
  const y = rect.top + ((slat + 0.5) / STACKS) * rect.height;
  await page.mouse.click(x, y);
  return { x, y };
}

async function lastFrame(page) {
  return page.evaluate(() => window.__REPLAY__.getSnapshot().frames.at(-1));
}

// ---------- 主流程 ----------

async function main(serverUrl, exe) {
  const browser = await chromium.launch({
    executablePath: exe,
    headless: true,
    timeout: 30000,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: VIEW_W, height: VIEW_H }, deviceScaleFactor: 1 });
  const { page } = await newThrottledPage(context);

  const navStarted = now();
  await page.goto(`${serverUrl}rehearsal/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('#cloth', { timeout: 10000 });
  const initWait = await waitForPick(page, 'A', 0, 10000);
  check('R 走针回放页面可用（/rehearsal/ 打开并落到第 0 梭）', initWait.ok, { navMs: Math.round(now() - navStarted), initWait });

  const jumpCount = await page.$$eval('#jump option', (options) => options.length);
  check('R 跳梭下拉含 0..179 共 180 个梭号', jumpCount === 180, { jumpCount });

  const engineTests = await page.evaluate(() => window.runReplayEngineTests?.() ?? []);
  const engineFails = engineTests.filter((t) => !t.pass);
  check(
    'R 推演引擎内置用例全通过（A/B 断档、复位、顺序前进、来回重演）',
    engineTests.length >= 12 && engineFails.length === 0,
    { total: engineTests.length, fails: engineFails },
  );

  // ---- 1. 冷开直跳 137 ----
  const coldStart = await jumpTo(page, 137);
  const coldWait = await waitForPick(page, 'A', 137, 6000);
  const coldElapsed = coldStart.inPage.ms;
  const coldNodeElapsed = coldStart.nodeElapsed;
  const coldPixel = await compareCanvas(page, 0, 137);
  const coldStatus = await readStatus(page);
  const coldFrame = await lastFrame(page);
  const coldInline = await page.evaluate(() => {
    const canvas = document.getElementById('cloth');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let hash = 0x811c9dc5;
    for (let i = 0; i < data.length; i += 1) {
      hash ^= data[i];
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return { hash: hash >>> 0, sequence: document.getElementById('status').dataset.sequence };
  });
  const coldInlineExpected = fnv1a(expectedRgba(referenceState(0, 137)));
  await page.screenshot({ path: join(REPORT_DIR, 'replay-cold-137.png') });
  check(
    'R 冷开直跳第 137 梭在 380ms 内正确出画',
    coldWait.ok && coldStart.inPage.paint === 'A:137' && coldElapsed <= RENDER_BUDGET_MS && coldPixel.mismatches === 0,
    { pageActionMs: Number(coldElapsed.toFixed(1)), nodeWallMs: coldNodeElapsed, paint: coldWait.paint, mismatches: coldPixel.mismatches },
  );
  check('R 冷开第 137 梭梭号显示正确', coldStatus.sequence === '137' && coldStatus.text.includes('137'), { status: coldStatus.text, sequence: coldStatus.sequence });
  check(
    'R 冷开第 137 梭画面逐像素正确（独立复算）',
    coldPixel.mismatches === 0,
    { mismatches: coldPixel.mismatches, actualBytes: coldPixel.actualBytes, expectedBytes: coldPixel.expectedBytes },
  );
  check(
    'R 冷开 137 出画时画布内容即正确（页面内校验和）',
    coldInline.sequence === '137' && coldInline.hash === coldInlineExpected,
    { hash: coldInline.hash, expected: coldInlineExpected },
  );
  check(
    'R 冷开远跳记录重新推演条数与额外保留状态数',
    coldFrame && coldFrame.action === 'jump' && coldFrame.cold === true && coldFrame.replayedRecords > 0,
    { frame: coldFrame && { seq: coldFrame.sequence, replayedRecords: coldFrame.replayedRecords, retainedStates: coldFrame.retainedStates, computeMs: Number(coldFrame.computeMs.toFixed(2)) } },
  );

  // ---- 2. 逐梭来回 120–128，再查 137 ----
  let wanderOk = true;
  let wanderDetail = [];
  // 从 119 起逐梭前进到 128（先定位到 119，确保第一次“进一梭”落在 120）。
  await jumpTo(page, 119);
  await waitForPick(page, 'A', 119, 4000);
  for (let s = 120; s <= 128; s += 1) {
    const r = await pressInPage(page, 'next');
    const ok = r.paint === `A:${s}` && r.reachable === '1';
    wanderOk = wanderOk && ok;
    wanderDetail.push({ s, ms: Number(r.ms.toFixed(1)), ok });
  }
  for (let s = 127; s >= 120; s -= 1) {
    const r = await pressInPage(page, 'prev');
    const ok = r.paint === `A:${s}` && r.reachable === '1';
    wanderOk = wanderOk && ok;
    wanderDetail.push({ s, ms: Number(r.ms.toFixed(1)), ok });
  }
  for (let s = 121; s <= 128; s += 1) {
    const r = await pressInPage(page, 'next');
    const ok = r.paint === `A:${s}` && r.reachable === '1';
    wanderOk = wanderOk && ok;
    wanderDetail.push({ s, ms: Number(r.ms.toFixed(1)), ok });
  }
  check('R 逐梭来回第 120–128 梭均可出画', wanderOk, { steps: wanderDetail.length, last: wanderDetail.slice(-4) });

  const wanderStart = await jumpTo(page, 137);
  const wanderWait = await waitForPick(page, 'A', 137, 6000);
  const wanderElapsed = wanderStart.inPage.ms;
  const wanderNodeElapsed = wanderStart.nodeElapsed;
  const wanderPixel = await compareCanvas(page, 0, 137);
  const wanderFrame = await lastFrame(page);
  await page.screenshot({ path: join(REPORT_DIR, 'replay-wander-137.png') });
  check(
    'R 来回查看 120–128 后再查 137 在 380ms 内正确出画',
    wanderWait.ok && wanderStart.inPage.paint === 'A:137' && wanderElapsed <= RENDER_BUDGET_MS && wanderPixel.mismatches === 0,
    { pageActionMs: Number(wanderElapsed.toFixed(1)), nodeWallMs: wanderNodeElapsed, mismatches: wanderPixel.mismatches },
  );
  check(
    'R 沿梭来回后 137 的重新推演条数与额外保留状态数',
    wanderFrame && wanderFrame.sequence === 137 && wanderFrame.reachable === true,
    { frame: wanderFrame && { seq: wanderFrame.sequence, replayedRecords: wanderFrame.replayedRecords, retainedStates: wanderFrame.retainedStates, computeMs: Number(wanderFrame.computeMs.toFixed(2)) } },
  );

  // ---- 3. 倒放：p95 与跨断档停止 ----
  // 先从 137 倒放到 110：连续有效画面间隔应 ≤150ms（p95）。
  await jumpTo(page, 137);
  await waitForPick(page, 'A', 137, 4000);
  await page.click('#reverse');
  await sleep(1200);
  await page.click('#stop');
  const run1 = await page.evaluate(() => window.__REPLAY__.getSnapshot().reverseRuns.at(-1));
  check(
    'R 倒放连续有效画面间隔 p95 ≤150ms',
    run1 && run1.frames >= 10 && run1.p95 <= REVERSE_P95_LIMIT_MS,
    run1 && { frames: run1.frames, p95: Number(run1.p95.toFixed(1)), min: Math.min(...run1.intervals), max: Math.max(...run1.intervals) },
  );
  const reverseSeq1 = await page.$eval('#status', (el) => el.dataset.sequence);
  const reversePixel1 = await compareCanvas(page, 0, Number(reverseSeq1));
  check('R 倒放停止时画面与所示梭号一致', reversePixel1.mismatches === 0, { sequence: reverseSeq1, mismatches: reversePixel1.mismatches });

  // 再从复位梭 97 倒放，应在第 96 梭（断档前一梭）停止并显示原因。
  await jumpTo(page, 97);
  await waitForPick(page, 'A', 97, 4000);
  const resetPixel = await compareCanvas(page, 0, 97);
  check('R 复位梭 97 逐像素正确（复位记录重新提供状态）', resetPixel.mismatches === 0, resetPixel);
  await page.click('#reverse');
  await page.waitForFunction(() => document.getElementById('cloth').dataset.reachable === '0', null, { timeout: 5000 });
  const stopped = await readStatus(page);
  const run2 = await page.evaluate(() => window.__REPLAY__.getSnapshot().reverseRuns.at(-1));
  const blocked = await page.evaluate(() => window.__REPLAY__.getSnapshot().blocked.at(-1));
  await page.screenshot({ path: join(REPORT_DIR, 'replay-reverse-gap-stop.png') });
  check(
    'R 倒放经过断档前一梭即停止并显示原因',
    stopped.reachable === '0' && stopped.veil && stopped.message.includes('断档') && stopped.message.includes('82') && stopped.sequence === '96',
    { sequence: stopped.sequence, message: stopped.message, veil: stopped.veil, run: run2 && { from: run2.from, to: run2.to, frames: run2.frames } },
  );
  check(
    'R 断档停止后画布切为断档提示，不沿用断档前的图',
    stopped.paint === 'A:gap:96' && stopped.state === 'gap' && stopped.stateHash === '',
    { paint: stopped.paint, state: stopped.state, blocked },
  );

  // ---- 4. 断档区段不可推演 + 复位后继续 ----
  const gapChecks = [];
  for (const seq of [82, 83, 96]) {
    await jumpTo(page, seq);
    await page.waitForFunction(() => document.getElementById('cloth').dataset.reachable === '0', null, { timeout: 4000 });
    const st = await readStatus(page);
    gapChecks.push({ seq, reachable: st.reachable, message: st.message, veil: st.veil, memoDisabled: st.memoDisabled });
  }
  check(
    'R 断档区段 82–96 不可推演且给出原因',
    gapChecks.every((g) => g.reachable === '0' && g.veil && g.memoDisabled && g.message.length > 0),
    gapChecks,
  );
  const afterResetWait = (await jumpTo(page, 120)) && (await waitForPick(page, 'A', 120, 4000));
  const afterResetPixel = await compareCanvas(page, 0, 120);
  check('R 复位后第 120 梭可继续正确推演', afterResetWait.ok && afterResetPixel.mismatches === 0, { wait: afterResetWait, mismatch: afterResetPixel.mismatches });

  // ---- 5. 故障标记：固定批次与梭号，重开后核对 ----
  await jumpTo(page, 137);
  await waitForPick(page, 'A', 137, 4000);
  const probeWarp = 210;
  const probeSlat = 64;
  await clickCell(page, probeWarp, probeSlat);
  const probeRead = await readStatus(page);
  const ref137 = referenceState(0, 137);
  const expectedValue = ref137[probeSlat * PORTS + probeWarp];
  check(
    'R 点选探针映射到正确物理格与色号',
    probeRead.probe.warp === probeWarp && probeRead.probe.slat === probeSlat && Number(probeRead.probe.value) === expectedValue,
    { probe: probeRead.probe, expectedValue },
  );

  await page.click('#memo');
  await page.waitForFunction(() => (document.getElementById('message').textContent || '').includes('已签认'), null, { timeout: 3000 });
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('weave-rehearsal') || '[]'));
  const memo = stored.at(-1);
  check(
    'R 签认的故障标记固定批次与梭号并保存实际色号',
    memo && memo.batch === 0 && memo.batchId === 'A' && memo.sequence === 137 && memo.warp === probeWarp && memo.slat === probeSlat && memo.value === expectedValue,
    memo,
  );

  // 移动游标后记录仍固定 137。
  await jumpTo(page, 150);
  await waitForPick(page, 'A', 150, 4000);
  const receiptText = await page.$eval('#receipt li button', (el) => el.textContent || '');
  const storedAfterMove = await page.evaluate(() => JSON.parse(localStorage.getItem('weave-rehearsal') || '[]').at(-1));
  check(
    'R 移动游标后已签认记录仍固定第 137 梭',
    storedAfterMove.sequence === 137 && receiptText.includes('137'),
    { receiptText, sequence: storedAfterMove.sequence },
  );

  // 重开页面（同一上下文保留 localStorage），点记录回到同一批同一梭并核对画面。
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('#receipt li button', { timeout: 10000 });
  await page.click('#receipt li button');
  const reopenWait = await waitForPick(page, 'A', 137, 4000);
  const reopened = await readStatus(page);
  const reopenedPixel = await compareCanvas(page, 0, 137);
  await page.screenshot({ path: join(REPORT_DIR, 'replay-memo-reopen.png') });
  check(
    'R 重开后从记录回到同批同梭并核对画面与故障点',
    reopenWait.ok && reopened.batch === 'A' && reopened.sequence === '137' && reopened.probe.warp === probeWarp && reopened.probe.slat === probeSlat && reopenedPixel.mismatches === 0,
    { reopenWait, batch: reopened.batch, sequence: reopened.sequence, probe: reopened.probe, mismatches: reopenedPixel.mismatches },
  );

  // ---- 6. B 批：缺记录 83、复位 98、137 正确 ----
  await page.selectOption('#batch', 'B');
  const bInit = await waitForPick(page, 'B', 0, 5000);
  await jumpTo(page, 83);
  await page.waitForFunction(() => document.getElementById('cloth').dataset.reachable === '0', null, { timeout: 4000 });
  const bGap = await readStatus(page);
  await jumpTo(page, 98);
  const bResetWait = await waitForPick(page, 'B', 98, 4000);
  const bResetPixel = await compareCanvas(page, 1, 98);
  await jumpTo(page, 137);
  const b137Wait = await waitForPick(page, 'B', 137, 6000);
  const b137Pixel = await compareCanvas(page, 1, 137);
  check(
    'R B 批第 83 梭断档、第 98 梭复位、第 137 梭正确',
    bInit.ok && bGap.reachable === '0' && bGap.message.includes('83') && bResetWait.ok && bResetPixel.mismatches === 0 && b137Wait.ok && b137Pixel.mismatches === 0,
    { bGap: { seq: bGap.sequence, message: bGap.message }, bResetMismatch: bResetPixel.mismatches, b137Mismatch: b137Pixel.mismatches },
  );

  // ---- 汇总 ----
  const metrics = await page.evaluate(() => window.__REPLAY__.getSnapshot());
  await context.close();
  await browser.close();

  return {
    cold: { frame: coldFrame, nodeMs: coldElapsed, nodeWallMs: coldNodeElapsed, pixel: coldPixel },
    wander: { frame: wanderFrame, nodeMs: wanderElapsed, nodeWallMs: wanderNodeElapsed, pixel: wanderPixel },
    reverse: { run1, run2, stopped },
    memo,
    metrics,
  };
}

function writeReport(result, exe) {
  const allPass = checks.every((c) => c.pass);
  const report = {
    generatedAt: new Date().toISOString(),
    conditions: {
      viewport: { width: VIEW_W, height: VIEW_H },
      emptyCache: '全新 BrowserContext + Network.clearBrowserCache',
      cpuThrottlingRate: CPU_RATE,
      downloadThroughputBps: DOWNLOAD_BPS,
      latencyMs: LATENCY_MS,
      browserExecutable: exe ?? 'playwright-default',
    },
    pageErrors,
    recordedCounts: {
      coldJump: result.cold.frame && {
        sequence: result.cold.frame.sequence,
        replayedRecords: result.cold.frame.replayedRecords,
        retainedStates: result.cold.frame.retainedStates,
        computeMs: Number(result.cold.frame.computeMs.toFixed(2)),
      },
      wanderThenJump: result.wander.frame && {
        sequence: result.wander.frame.sequence,
        replayedRecords: result.wander.frame.replayedRecords,
        retainedStates: result.wander.frame.retainedStates,
        computeMs: Number(result.wander.frame.computeMs.toFixed(2)),
      },
      reverseRuns: result.metrics.reverseRuns,
    },
    timing: {
      coldJumpPageMs: Number(result.cold.nodeMs.toFixed(1)),
      coldJumpNodeWallMs: result.cold.nodeWallMs,
      wanderThenJumpPageMs: Number(result.wander.nodeMs.toFixed(1)),
      wanderThenJumpNodeWallMs: result.wander.nodeWallMs,
      reverseP95Ms: result.reverse.run1 ? Number(result.reverse.run1.p95.toFixed(2)) : null,
      reverseFrames: result.reverse.run1 ? result.reverse.run1.frames : 0,
    },
    memo: result.memo,
    checks,
    allPass,
  };
  writeFileSync(join(REPORT_DIR, 'replay-acceptance.json'), JSON.stringify(report, null, 2), 'utf8');

  const md = [];
  md.push('# 走针回放验收报告');
  md.push('');
  md.push(`生成时间：${report.generatedAt}`);
  md.push('');
  md.push('## 验收条件（与题目一致）');
  md.push('');
  md.push('| 项 | 值 |');
  md.push('| --- | --- |');
  md.push(`| 视口 | ${VIEW_W}×${VIEW_H}（deviceScaleFactor=1） |`);
  md.push('| 缓存 | 全新 BrowserContext + Network.clearBrowserCache |');
  md.push(`| CPU 降速 | ${CPU_RATE}× |`);
  md.push(`| 下载限速 | 4 MiB/s；往返延迟 ${LATENCY_MS} ms |`);
  md.push(`| 浏览器 | ${report.conditions.browserExecutable} |`);
  md.push('');
  md.push('## 题目要求记录的推演量');
  md.push('');
  md.push('| 场景 | 梭号 | 重新推演记录条数 | 额外保留完整状态数 | 出画计算 ms |');
  md.push('| --- | --- | --- | --- | --- |');
  const cold = report.recordedCounts.coldJump;
  const wander = report.recordedCounts.wanderThenJump;
  md.push(`| 冷开直跳 | ${cold ? cold.sequence : '—'} | **${cold ? cold.replayedRecords : '—'}** | **${cold ? cold.retainedStates : '—'}** | ${cold ? cold.computeMs : '—'} |`);
  md.push(`| 120–128 来回后再查 | ${wander ? wander.sequence : '—'} | **${wander ? wander.replayedRecords : '—'}** | **${wander ? wander.retainedStates : '—'}** | ${wander ? wander.computeMs : '—'} |`);
  md.push('');
  md.push(`- 冷开直跳到第 137 梭（页面内“操作→出画”，不含 Playwright 协议开销）：**${report.timing.coldJumpPageMs} ms**（限值 ${RENDER_BUDGET_MS} ms；含协议开销的 Node 墙钟 ${report.timing.coldJumpNodeWallMs} ms）。`);
  md.push(`- 来回逐梭 120–128 后再查 137（同一口径）：**${report.timing.wanderThenJumpPageMs} ms**（限值 ${RENDER_BUDGET_MS} ms；Node 墙钟 ${report.timing.wanderThenJumpNodeWallMs} ms）。`);
  md.push(`- 倒放连续有效画面 p95：**${report.timing.reverseP95Ms} ms**（${report.timing.reverseFrames} 帧，限值 ${REVERSE_P95_LIMIT_MS} ms）。`);
  md.push('');
  md.push('## 全部检查结果');
  md.push('');
  md.push('| 结果 | 检查 | 明细 |');
  md.push('| --- | --- | --- |');
  for (const c of checks) {
    md.push(`| ${c.pass ? '✅ PASS' : '❌ FAIL'} | ${c.name} | ${String(c.detail).replaceAll('|', '\\|')} |`);
  }
  md.push('');
  md.push(`**总体结论：${allPass ? 'ALL CHECKS PASSED' : 'HAS FAILURES'}**（${checks.filter((c) => c.pass).length}/${checks.length}）`);
  md.push('');
  writeFileSync(join(REPORT_DIR, 'replay-acceptance.md'), md.join('\n'), 'utf8');
  return report;
}

if (!existsSync(join(DIST_DIR, 'index.html'))) {
  console.error('未找到 dist/index.html，请先运行 npm run build。');
  process.exit(2);
}

const exe = resolveBrowserExe();
let server = null;
const baseEnv = (process.env.REPLAY_BASE_URL || '').trim();
let serverUrl = /^https?:\/\//i.test(baseEnv) ? baseEnv.replace(/\/?$/, '/') : '';
if (!serverUrl) {
  server = await startStaticServer({
    port: Number(process.env.REPLAY_PORT ?? 8766),
    host: '127.0.0.1',
    root: DIST_DIR,
    quiet: false,
  });
  serverUrl = server.url;
}
console.log(`走针回放地址：${serverUrl}（浏览器：${exe ?? 'Playwright 默认'}）`);

let exitCode = 0;
try {
  const result = await main(serverUrl, exe);
  check('全程无未捕获页面错误或 console.error', pageErrors.length === 0, pageErrors.slice(0, 10));
  const report = writeReport(result, exe);
  console.log(`\n报告：reports/replay-acceptance.json / reports/replay-acceptance.md`);
  console.log(`总体：${report.allPass ? 'ALL CHECKS PASSED' : 'HAS FAILURES'}（${report.checks.filter((c) => c.pass).length}/${report.checks.length}）`);
  if (!report.allPass) exitCode = 1;
} catch (error) {
  console.error('走针回放验收异常：', error);
  exitCode = 2;
} finally {
  if (server) await new Promise((r) => server.server.close(r));
}
process.exit(exitCode);
