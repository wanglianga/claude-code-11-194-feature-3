import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  BATCHES,
  PICK_COUNT,
  PORTS,
  RECORDS,
  STACKS,
  gapPick,
  gapReason,
  isRestart,
  resetPick,
  type BatchIndex,
} from '../rehearsal/records';
import { ReplayEngine, type ReplayFrame } from '../rehearsal/engine';
import { replayMetrics, type FrameAction } from '../rehearsal/metrics';
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  hashState,
  paintLiftStrip,
  paintState,
} from '../rehearsal/render';
import {
  createMemoId,
  loadMemos,
  loadReplaySession,
  persistMemos,
  persistReplaySession,
  type FaultMemo,
} from '../rehearsal/storage';

type BatchChoice = 'A' | 'B';

function choiceOf(batch: BatchIndex): BatchChoice {
  return BATCHES[batch];
}

/** 默认探针：附件样本旧标记记录的是 state[2404] = warp 164 / slat 7。 */
const DEFAULT_PROBE = { warp: 164, slat: 7 };
/** 倒放节奏：45ms/帧（与附件样本一致），远低于 150ms 的 p95 限值。 */
const REVERSE_INTERVAL_MS = 45;

interface FrameInfo {
  reachable: boolean;
  reason: string;
  replayedRecords: number;
  retainedStates: number;
  computeMs: number;
}

function clampSequence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(PICK_COUNT - 1, Math.floor(value)));
}

export function ReplayDesk() {
  const session = useRef(loadReplaySession()).current;
  const [batch, setBatch] = useState<BatchIndex>(() => (session ? session.batch : 0));
  const [sequence, setSequence] = useState(() => (session ? session.sequence : 0));
  const [probe, setProbe] = useState(() =>
    session ? { warp: session.warp, slat: session.slat } : DEFAULT_PROBE,
  );
  const [memos, setMemos] = useState<FaultMemo[]>(() => loadMemos());
  const [message, setMessage] = useState('');
  const [playing, setPlaying] = useState(false);
  const [frameInfo, setFrameInfo] = useState<FrameInfo>({
    reachable: true,
    reason: '',
    replayedRecords: 0,
    retainedStates: 0,
    computeMs: 0,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const liftRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<ReplayEngine | null>(null);
  const stateRef = useRef<Uint8Array | null>(null);
  const seqRef = useRef(sequence);
  const firstActionRef = useRef(true);
  const timerRef = useRef<number | null>(null);
  const runRef = useRef<{
    from: number;
    to: number;
    frames: number;
    intervals: number[];
    lastAt: number | null;
    stopReason: string;
  } | null>(null);
  const memosRef = useRef(memos);
  memosRef.current = memos;
  const probeRef = useRef(probe);
  probeRef.current = probe;

  if (!engineRef.current) {
    engineRef.current = new ReplayEngine(batch);
    engineRef.current.reset();
  }

  const syncLive = useCallback((live: {
    reachable: boolean;
    reason: string;
    playing: boolean;
  }) => {
    const state = stateRef.current;
    replayMetrics.updateLive({
      batch: engineRef.current?.batch ?? batch,
      sequence: seqRef.current,
      reachable: live.reachable,
      reason: live.reason,
      playing: live.playing,
      memos: memosRef.current.length,
      probeWarp: probeRef.current.warp,
      probeSlat: probeRef.current.slat,
      probeValue: state ? state[probeRef.current.slat * PORTS + probeRef.current.warp] : null,
    });
  }, [batch]);

  /** 把引擎帧同步画到画布，并记录验收指标。必须在事件处理内同步完成。 */
  const paintFrame = useCallback(
    (frame: ReplayFrame, action: FrameAction) => {
      const canvas = canvasRef.current;
      const state = frame.state;
      stateRef.current = state;
      const label = BATCHES[frame.batch];

      if (canvas) {
        if (state) {
          paintState(canvas, state);
          canvas.dataset.paint = `${label}:${frame.sequence}`;
          canvas.dataset.reachable = '1';
          canvas.dataset.state =
            frame.sequence === 0 || isRestart(frame.batch, frame.sequence) ? 'complete' : 'delta';
          canvas.dataset.stateHash = String(hashState(state));
        } else {
          const context = canvas.getContext('2d');
          if (context) {
            context.fillStyle = '#221f2b';
            context.fillRect(0, 0, canvas.width, canvas.height);
          }
          canvas.dataset.paint = `${label}:gap:${frame.sequence}`;
          canvas.dataset.reachable = '0';
          canvas.dataset.state = 'gap';
          delete canvas.dataset.stateHash;
        }
      }

      if (liftRef.current) {
        paintLiftStrip(liftRef.current, state ? RECORDS[frame.batch][frame.sequence] : null);
      }

      const cold = firstActionRef.current && action !== 'init';
      if (cold) firstActionRef.current = false;

      const metric = replayMetrics.recordFrame({
        action,
        cold,
        batch: frame.batch,
        sequence: frame.sequence,
        reachable: frame.reachable,
        reason: frame.reason,
        replayedRecords: frame.replayedRecords,
        retainedStates: frame.retainedStates,
        computeMs: frame.computeMs,
        stateHash: state ? hashState(state) : null,
      });
      if (cold && canvas) canvas.dataset.cold = String(metric.id);
      if (runRef.current && action === 'reverse' && frame.reachable) {
        const run = runRef.current;
        // 只统计倒放期间相邻两帧的间隔（首帧是操作延迟，不是连续画面间隔）。
        if (run.lastAt !== null) run.intervals.push(metric.at - run.lastAt);
        run.lastAt = metric.at;
        run.frames += 1;
        run.to = frame.sequence;
      }

      seqRef.current = frame.sequence;
      setFrameInfo({
        reachable: frame.reachable,
        reason: frame.reason,
        replayedRecords: frame.replayedRecords,
        retainedStates: frame.retainedStates,
        computeMs: frame.computeMs,
      });
      syncLive({ reachable: frame.reachable, reason: frame.reason, playing: timerRef.current !== null });
      return metric;
    },
    [syncLive],
  );

  const goto = useCallback(
    (target: number, action: FrameAction) => {
      const engine = engineRef.current!;
      replayMetrics.markAction();
      const frame = engine.seek(clampSequence(target));
      setSequence(frame.sequence);
      paintFrame(frame, action);
      if (!frame.reachable) {
        replayMetrics.recordBlocked(frame.sequence, frame.reason, action);
        setMessage(frame.reason);
      } else {
        setMessage('');
      }
      return frame;
    },
    [paintFrame],
  );

  const finalizeReverse = useCallback((reason: string) => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const run = runRef.current;
    if (run) {
      const intervals = run.intervals.filter((value) => value > 0);
      const sorted = [...intervals].sort((a, b) => a - b);
      const p95 = sorted.length
        ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1))]
        : 0;
      replayMetrics.recordReverseRun({
        from: run.from,
        to: run.to,
        frames: run.frames,
        intervals,
        stopped: true,
        stopReason: reason,
        p95,
        at: performance.now(),
      });
      runRef.current = null;
    }
    setPlaying(false);
    syncLive({ reachable: true, reason, playing: false });
  }, [syncLive]);

  const stopReverse = useCallback((reason: string) => {
    finalizeReverse(reason);
  }, [finalizeReverse]);

  const tickReverse = useCallback(() => {
    const run = runRef.current;
    if (!run) return;
    replayMetrics.markAction();
    const target = seqRef.current - 1;
    if (target < 0) {
      setMessage('已退到第 0 梭');
      finalizeReverse('已退到第 0 梭');
      return;
    }
    const engine = engineRef.current!;
    const frame = engine.seek(target);
    setSequence(frame.sequence);
    paintFrame(frame, 'reverse');
    if (!frame.reachable) {
      replayMetrics.recordBlocked(frame.sequence, frame.reason, 'reverse');
      // 不沿用断档前的图：画布已切成明确的断档提示，并停在断档处。
      setMessage(`倒放停止：${frame.reason}`);
      finalizeReverse(frame.reason);
      replayMetrics.updateLive({
        batch: frame.batch,
        sequence: frame.sequence,
        reachable: false,
        reason: frame.reason,
        playing: false,
        memos: memosRef.current.length,
        probeWarp: probeRef.current.warp,
        probeSlat: probeRef.current.slat,
        probeValue: null,
      });
    }
  }, [finalizeReverse, paintFrame]);

  const startReverse = useCallback(() => {
    if (timerRef.current !== null) return;
    if (seqRef.current <= 0) {
      setMessage('已在第 0 梭，无法倒放');
      return;
    }
    setMessage('');
    setPlaying(true);
    runRef.current = { from: seqRef.current, to: seqRef.current, frames: 0, intervals: [], lastAt: null, stopReason: '' };
    timerRef.current = window.setInterval(tickReverse, REVERSE_INTERVAL_MS);
    syncLive({ reachable: true, reason: '', playing: true });
  }, [syncLive, tickReverse]);

  // 首帧（init 不计入冷开远跳）。
  useEffect(() => {
    const engine = engineRef.current!;
    const frame = engine.seek(sequence);
    paintFrame(frame, 'init');
    persistReplaySession({
      batch,
      sequence: frame.sequence,
      warp: probe.warp,
      slat: probe.slat,
      savedAt: Date.now(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    persistReplaySession({ batch, sequence, warp: probe.warp, slat: probe.slat, savedAt: Date.now() });
  }, [batch, sequence, probe]);

  useEffect(() => {
    syncLive({ reachable: frameInfo.reachable, reason: frameInfo.reason, playing });
  }, [memos.length, probe, frameInfo.reachable, frameInfo.reason, playing, syncLive]);

  useEffect(() => {
    persistMemos(memos);
  }, [memos]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, []);

  const handleJumpValue = useCallback(
    (value: number) => {
      stopReverse('手动跳转');
      goto(value, 'jump');
    },
    [goto, stopReverse],
  );

  const jumpFromInput = useCallback(() => {
    const input = document.getElementById('jump-to') as HTMLInputElement | null;
    if (!input) return;
    const value = clampSequence(Number(input.value));
    input.value = String(value);
    handleJumpValue(value);
  }, [handleJumpValue]);

  const handleNext = useCallback(() => {
    stopReverse('手动');
    goto(seqRef.current + 1, 'next');
  }, [goto, stopReverse]);

  const handlePrev = useCallback(() => {
    stopReverse('手动');
    goto(seqRef.current - 1, 'prev');
  }, [goto, stopReverse]);

  const handleBatchChoice = useCallback(
    (choice: BatchChoice) => {
      const next: BatchIndex = choice === 'B' ? 1 : 0;
      // 同一行号在不同批意义独立：切换记录后必须从本批第 0 梭重新开始，
      // 绝不能把上一批的梭号/图沿用到本批。
      if (next === engineRef.current?.batch && seqRef.current === 0) return;
      stopReverse('切换试织记录');
      engineRef.current = new ReplayEngine(next);
      engineRef.current.reset();
      firstActionRef.current = true;
      setBatch(next);
      seqRef.current = 0;
      setSequence(0);
      setMessage(`已切换到 ${BATCHES[next]} 批走针记录；梭号与故障位置均以本批为准`);
      replayMetrics.markAction();
      const frame = engineRef.current.seek(0);
      paintFrame(frame, 'batch');
    },
    [paintFrame, stopReverse],
  );

  const handleCanvasClick = useCallback((event: React.MouseEvent<HTMLCanvasElement>) => {
    if (!stateRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const warp = Math.min(PORTS - 1, Math.max(0, Math.floor(((event.clientX - rect.left) * PORTS) / rect.width)));
    const slat = Math.min(STACKS - 1, Math.max(0, Math.floor(((event.clientY - rect.top) * STACKS) / rect.height)));
    setProbe({ warp, slat });
  }, []);

  const handleMemo = useCallback(() => {
    const state = stateRef.current;
    if (!state || !frameInfo.reachable) {
      setMessage('画面不可推演，不能标记故障');
      return;
    }
    const currentProbe = probeRef.current;
    const currentBatch = engineRef.current?.batch ?? batch;
    const currentSequence = seqRef.current;
    const memo: FaultMemo = {
      id: createMemoId(),
      batch: currentBatch,
      batchId: BATCHES[currentBatch],
      sequence: currentSequence,
      warp: currentProbe.warp,
      slat: currentProbe.slat,
      value: state[currentProbe.slat * PORTS + currentProbe.warp],
      dot: state[7 * PORTS + 164],
      lift: RECORDS[currentBatch][currentSequence]?.lift ?? null,
      signedAt: Date.now(),
    };
    setMemos((current) => [...current, memo]);
    setMessage(
      `故障位置已签认（${memo.batchId} 批 · 第 ${memo.sequence} 梭 · 经纱 ${memo.warp} · 纬纱 ${memo.slat} · 色号 ${memo.value}）`,
    );
  }, [batch, frameInfo.reachable]);

  const handleOpenMemo = useCallback(
    (memo: FaultMemo) => {
      stopReverse('打开故障记录');
      if (engineRef.current?.batch !== memo.batch) {
        engineRef.current = new ReplayEngine(memo.batch);
        engineRef.current.reset();
        firstActionRef.current = false;
        setBatch(memo.batch);
      }
      setProbe({ warp: memo.warp, slat: memo.slat });
      replayMetrics.markAction();
      const frame = engineRef.current!.seek(memo.sequence);
      seqRef.current = frame.sequence;
      setSequence(frame.sequence);
      paintFrame(frame, 'jump');
      setMessage(
        frame.reachable
          ? `已定位到 ${memo.batchId} 批 · 第 ${memo.sequence} 梭的故障位置（经纱 ${memo.warp} · 纬纱 ${memo.slat}）`
          : frame.reason,
      );
    },
    [paintFrame, stopReverse],
  );

  const jumpOptions = useMemo(() => Array.from({ length: PICK_COUNT }, (_, index) => index), []);
  const probeValue = stateRef.current ? stateRef.current[probe.slat * PORTS + probe.warp] : null;
  const batchLabel = BATCHES[batch];
  const gap = gapPick(batch);

  return (
    <main className="replay-desk">
      <header className="app-header">
        <h1>织机走针回放</h1>
        <p className="subtitle">
          每批 180 梭：第 0 梭为完整初始状态、复位梭为完整复位状态，其余梭只记相对上一梭的变化。
          逐梭回看哪根综丝被抬起、织纹在哪一梭换了方向；缺记录处停止推演，直到复位记录重新提供状态。
        </p>
      </header>

      <div className="toolbar" role="group" aria-label="走针回放操作">
        <label className="field" htmlFor="batch">
          <span className="field-label">试织记录</span>
          <select
            id="batch"
            value={choiceOf(batch)}
            onChange={(event) => handleBatchChoice(event.target.value === 'B' ? 'B' : 'A')}
            aria-label="切换试织记录批次（A 或 B）"
          >
            <option value="A">A 批</option>
            <option value="B">B 批</option>
          </select>
        </label>

        <button id="prev" type="button" className="btn btn-secondary" onClick={handlePrev} title="退一梭">
          退一梭
        </button>
        <button id="next" type="button" className="btn btn-secondary" onClick={handleNext} title="进一梭">
          进一梭
        </button>
        <button
          id="reverse"
          type="button"
          className="btn btn-secondary"
          onClick={startReverse}
          disabled={playing}
          title="连续倒放，直到第 0 梭或遇断档停止"
        >
          倒放
        </button>
        <button
          id="stop"
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            stopReverse('手动停止');
            setMessage('已停止倒放');
          }}
          disabled={!playing}
        >
          停止
        </button>

        <label className="field" htmlFor="jump">
          <span className="field-label">跳梭</span>
          <select
            id="jump"
            value={String(sequence)}
            onChange={(event) => handleJumpValue(Number(event.target.value))}
            aria-label="跳转到指定梭（0 起）"
          >
            {jumpOptions.map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>
        <label className="field" htmlFor="jump-to">
          <span className="field-label">梭号</span>
          <input
            id="jump-to"
            type="number"
            min={0}
            max={PICK_COUNT - 1}
            defaultValue={sequence}
            aria-label="输入梭号（0 起）后点直达"
          />
        </label>
        <button id="jump-btn" type="button" className="btn btn-secondary" onClick={jumpFromInput}>
          直达
        </button>

        <button
          id="memo"
          type="button"
          className="btn btn-primary"
          onClick={handleMemo}
          disabled={!frameInfo.reachable}
          title="记录当前能证明的故障位置（签认后固定批次与梭号）"
        >
          标记故障
        </button>
      </div>

      <div className="statusline replay-status">
        <p
          id="status"
          data-batch={batchLabel}
          data-sequence={sequence}
          data-reachable={frameInfo.reachable ? '1' : '0'}
          aria-live="polite"
        >
          {batchLabel} 批 · 第 <b>{sequence}</b> 梭
          {frameInfo.reachable
            ? isRestart(batch, sequence)
              ? ' · 完整状态'
              : ' · 增量记录'
            : ' · 记录断档'}
          {playing ? ' · 倒放中' : ''}
        </p>
        <p id="probe" data-warp={probe.warp} data-slat={probe.slat} data-value={probeValue ?? ''}>
          探针 经纱 {probe.warp} · 纬纱 {probe.slat} · 色号 {probeValue ?? '—'}
        </p>
        <output id="message" role="status" data-kind={message ? (frameInfo.reachable ? 'info' : 'error') : 'none'}>
          {message}
        </output>
      </div>

      <div className="stage-wrap replay-stage">
        <div className="stage">
          <canvas
            id="cloth"
            ref={canvasRef}
            width={CANVAS_WIDTH}
            height={CANVAS_HEIGHT}
            onClick={handleCanvasClick}
            role="img"
            aria-label="织机走针回放画面（320×200 织机状态放大 2 倍）"
          />
          {frameInfo.reachable && (
            <span
              className="marker marker-probe"
              data-marker="probe"
              data-warp={probe.warp}
              data-slat={probe.slat}
              style={{
                left: `${((probe.warp + 0.5) / PORTS) * 100}%`,
                top: `${((probe.slat + 0.5) / STACKS) * 100}%`,
              }}
              title={`探针 经纱 ${probe.warp} · 纬纱 ${probe.slat}`}
            />
          )}
          {!frameInfo.reachable && (
            <div className="stage-veil replay-gap" role="alert" data-testid="gap-veil">
              <strong>记录断档，停止推演</strong>
              <span>{frameInfo.reason}</span>
            </div>
          )}
        </div>
        <div className="lift-strip-wrap">
          <span className="lift-label">本梭抬综（{PORTS} 综丝）</span>
          <canvas id="lift" ref={liftRef} width={PORTS} height={16} aria-label="本梭抬综分布" />
        </div>
      </div>

      <dl className="perf-grid replay-meta">
        <div>
          <dt>本帧重新推演记录</dt>
          <dd data-replay="replayed">{frameInfo.replayedRecords} 条</dd>
        </div>
        <div>
          <dt>额外保留完整状态</dt>
          <dd data-replay="retained">{frameInfo.retainedStates} 份</dd>
        </div>
        <div>
          <dt>出画计算耗时</dt>
          <dd data-replay="compute-ms">{frameInfo.computeMs.toFixed(2)} ms</dd>
        </div>
        <div>
          <dt>断档位置（缺记录）</dt>
          <dd data-replay="gap">A 第 {gapPick(0)} 梭 · B 第 {gapPick(1)} 梭</dd>
        </div>
        <div>
          <dt>复位记录（完整状态）</dt>
          <dd data-replay="reset">A 第 {resetPick(0)} 梭 · B 第 {resetPick(1)} 梭</dd>
        </div>
        <div>
          <dt>探针色号（可证明的故障点）</dt>
          <dd data-replay="probe-value">{probeValue ?? '—'}</dd>
        </div>
      </dl>

      <section className="history replay-memos" aria-label="故障标记记录">
        <h2>
          故障标记
          <span className="history-count">{memos.length}</span>
        </h2>
        {memos.length === 0 ? (
          <p className="history-empty">
            尚无故障标记：走针回放 → 点选可疑格 → 标记故障（记录固定批次与梭号，可回查）。
          </p>
        ) : (
          <ol id="receipt">
            {memos.map((memo) => (
              <li key={memo.id}>
                <button
                  type="button"
                  data-memo-id={memo.id}
                  data-batch={memo.batchId}
                  data-sequence={memo.sequence}
                  onClick={() => handleOpenMemo(memo)}
                  title={`回到 ${memo.batchId} 批第 ${memo.sequence} 梭的故障位置`}
                >
                  {memo.batchId} 批 · 第 {memo.sequence} 梭 · 经纱 {memo.warp} · 纬纱 {memo.slat} · 色号 {memo.value}
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>

      <details className="perf-panel" id="replay-perf">
        <summary>走针回放记录（验收指标）</summary>
        <ReplayStatsPanel />
      </details>

      <footer className="app-footer">
        走针记录来自试织机（A、B 各 180 梭；A 第 {gapPick(0)} 梭、B 第 {gapPick(1)} 梭缺记录）。
        故障标记只保存在本机浏览器，签认后固定批次与梭号。{gapReason(batch, gap)}。
      </footer>
    </main>
  );
}

function ReplayStatsPanel() {
  useSyncExternalStore(replayMetrics.subscribe, replayMetrics.getVersion);
  const snapshot = replayMetrics.getSnapshot();
  const frames = snapshot.frames;
  const cold = snapshot.coldJump;
  const last = frames.at(-1);
  const replayedTotal = frames.reduce((sum, frame) => sum + frame.replayedRecords, 0);
  const lastRun = snapshot.reverseRuns.at(-1);
  return (
    <dl className="perf-grid">
      <div>
        <dt>冷开首帧（动作 / 梭号）</dt>
        <dd data-stats="cold">{cold ? `${cold.action} · ${cold.sequence}` : '—'}</dd>
      </div>
      <div>
        <dt>冷开帧重新推演记录</dt>
        <dd data-stats="cold-replayed">{cold ? cold.replayedRecords : '—'}</dd>
      </div>
      <div>
        <dt>冷开帧额外保留状态</dt>
        <dd data-stats="cold-retained">{cold ? cold.retainedStates : '—'}</dd>
      </div>
      <div>
        <dt>累计重新推演记录条数</dt>
        <dd data-stats="replayed-total">{replayedTotal}</dd>
      </div>
      <div>
        <dt>最近一帧</dt>
        <dd data-stats="last-frame">
          {last
            ? `${last.action} · ${last.sequence} · ${last.replayedRecords} 条 / ${
                last.intervalMs === null ? '—' : `${last.intervalMs.toFixed(0)} ms`
              }`
            : '—'}
        </dd>
      </div>
      <div>
        <dt>倒放连续有效画面 p95</dt>
        <dd data-stats="reverse-p95">
          {lastRun ? `${lastRun.p95.toFixed(0)} ms（${lastRun.frames} 帧）` : '—'}
        </dd>
      </div>
    </dl>
  );
}
