/**
 * 走针回放引擎的浏览器端用例（不依赖 DOM，可直接跑在页面或 Node 里）。
 *
 * 与验收脚本互为主备：验收脚本在真实限速/降速环境里驱动界面；
 * 这里在不依赖渲染的条件下逐条核对推演正确性与两项计数。
 *
 * 运行：在页面控制台执行 runReplayEngineTests()，或 `npm run test:engine`。
 */
import { ReplayEngine } from './engine';
import { RECORDS, applyRecord, gapPick, resetPick } from './records';

export interface EngineTestResult {
  name: string;
  pass: boolean;
  detail: string;
}

function reference(batch: 0 | 1, target: number): Uint8Array {
  const state = new Uint8Array(320 * 200);
  for (let i = 0; i <= target; i += 1) {
    const record = RECORDS[batch][i];
    if (record) applyRecord(state, record);
  }
  return state;
}

function same(a: Uint8Array | null, b: Uint8Array): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export function runReplayEngineTests(): EngineTestResult[] {
  const results: EngineTestResult[] = [];
  const add = (name: string, pass: boolean, detail = '') => results.push({ name, pass, detail });

  for (const batch of [0, 1] as const) {
    const label = batch === 0 ? 'A' : 'B';
    const engine = new ReplayEngine(batch);
    engine.reset();

    // 冷开直跳 137。
    let frame = engine.seek(137);
    add(`${label} 冷开直跳 137 状态正确`, frame.reachable && same(frame.state, reference(batch, 137)), `replayed=${frame.replayedRecords}`);
    add(`${label} 冷开直跳 137 额外保留完整状态 2 份`, frame.retainedStates === 2, `retained=${frame.retainedStates}`);

    // 逐梭来回 120–128 后再查 137。
    for (let s = 120; s <= 128; s += 1) engine.seek(s);
    for (let s = 127; s >= 120; s -= 1) engine.seek(s);
    for (let s = 121; s <= 128; s += 1) engine.seek(s);
    frame = engine.seek(137);
    add(`${label} 来回 120–128 后 137 状态正确`, frame.reachable && same(frame.state, reference(batch, 137)), `replayed=${frame.replayedRecords}`);
    add(`${label} 来回后 137 只小幅重演`, frame.replayedRecords > 0 && frame.replayedRecords <= 137, `replayed=${frame.replayedRecords}`);

    // 断档不可推演且不产出状态。
    let gapOk = true;
    for (let s = gapPick(batch); s < resetPick(batch); s += 1) {
      const f = engine.seek(s);
      if (f.reachable || f.state !== null || !f.reason) gapOk = false;
    }
    add(`${label} 断档区段全部不可推演并给出原因`, gapOk);

    // 复位状态正确，之后可继续。
    frame = engine.seek(resetPick(batch));
    add(`${label} 复位梭状态正确`, frame.reachable && same(frame.state, reference(batch, resetPick(batch))));
    frame = engine.seek(137);
    add(`${label} 复位后 137 状态正确`, frame.reachable && same(frame.state, reference(batch, 137)));

    // 顺序前进每梭只落 1 条。
    engine.seek(130);
    frame = engine.seek(131);
    add(`${label} 顺序前进只重演 1 条记录`, frame.replayedRecords === 1, `replayed=${frame.replayedRecords}`);
  }
  return results;
}

declare global {
  interface Window {
    runReplayEngineTests?: () => EngineTestResult[];
  }
}

if (typeof window !== 'undefined') {
  window.runReplayEngineTests = runReplayEngineTests;
}
