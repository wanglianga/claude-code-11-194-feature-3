/**
 * 走针回放引擎（回放核心）。
 *
 * 数据形态决定了两类梭：
 * - 完整状态梭：第 0 梭的初始状态、复位梭的复位状态（可整体获得织机状态）；
 * - 增量梭：只记录相对上一梭的变化，必须把上一梭的状态按序落上才能得到本梭状态。
 *
 * 需求与实现约束：
 * 1. 每批 180 梭；缺记录处（A 第 82 梭 / B 第 83 梭）及其后到复位前不可推演。
 *    遇到断档必须停在缺失处，直到复位记录重新提供状态；绝不沿用断档前的图。
 * 2. 冷开直跳、沿梭来回、倒放都要快：顺序前进只落 1 条记录；
 *    后退/跳转从最近的完整状态锚点（初始 / 复位）正向重演，绝不反推。
 * 3. 如实统计每次操作“重新推演的记录条数”和“额外保留的完整织机状态数”。
 *
 * 快照策略（可解释、可度量）：
 * - 只保留两类完整状态锚点：初始梭（第 0 梭）与复位梭（A 第 97 / B 第 98 梭）。
 *   这两个状态是数据本身提供的完整状态，不是沿用断档前的图。
 * - 顺序前进时沿当前基点增量推演：每梭只落 1 条记录。
 * - 后退或跨段跳转时，从目标所在段的锚点正向重演。
 * - “额外保留的完整状态数” = 已保留、且不是当前送显梭的锚点数量（至多 2）。
 */
import {
  BATCHES,
  CELL_COUNT,
  PICK_COUNT,
  RECORDS,
  applyRecord,
  gapPick,
  gapReason,
  isReachable,
  resetPick,
  type BatchIndex,
} from './records';

export interface ReplayFrame {
  batch: BatchIndex;
  /** 目标梭号（0 起）。 */
  sequence: number;
  /** 本帧是否可推演（健康梭）。 */
  reachable: boolean;
  /** 不可用时的原因（断档 / 越界）。 */
  reason: string;
  /** 本次定位实际应用的记录条数（含必要时重建的完整状态记录）。 */
  replayedRecords: number;
  /** 额外保留的完整织机状态数（不含当前送显梭）。 */
  retainedStates: number;
  /** 完整织机状态；不可推演时为 null。 */
  state: Uint8Array | null;
  /** 定位/推演耗时（毫秒，performance.now 时钟）。 */
  computeMs: number;
  /** 成功出画序号（不可推演帧不递增）。 */
  frameId: number;
}

export interface ReplayStats {
  batch: BatchIndex;
  sequence: number;
  reachable: boolean;
  replayedRecords: number;
  retainedStates: number;
  computeMs: number;
  frameId: number;
  snapshotPicks: number[];
}

function buildCompleteState(batch: BatchIndex, pick: number): Uint8Array {
  const state = new Uint8Array(CELL_COUNT);
  const record = RECORDS[batch][pick];
  if (record) applyRecord(state, record);
  return state;
}

export class ReplayEngine {
  readonly batch: BatchIndex;
  /** 完整状态锚点：初始梭与复位梭。 */
  private anchors = new Map<number, Uint8Array>();
  /** 最近一次沿记录推演到的梭及其状态（顺序前进的基点）。 */
  private livePick: number | null = null;
  private live: Uint8Array | null = null;
  private frameSeq = 0;
  /** 本次定位是否实际重演了增量记录（供指标区分“直接采用完整状态”）。 */
  private lastReplayWasReplay = false;

  constructor(batch: BatchIndex) {
    this.batch = batch;
  }

  get gapPick(): number {
    return gapPick(this.batch);
  }

  get resetPick(): number {
    return resetPick(this.batch);
  }

  get anchorPicks(): number[] {
    return [...this.anchors.keys()].sort((a, b) => a - b);
  }

  /** 冷开：只加载第 0 梭的完整初始状态。 */
  reset(): void {
    this.anchors.clear();
    this.anchors.set(0, buildCompleteState(this.batch, 0));
    this.livePick = 0;
    this.live = this.anchors.get(0)!;
    this.frameSeq = 0;
  }

  /** 定位到指定梭并返回可渲染帧。所有不可推演情况都明确返回原因。 */
  seek(sequence: number): ReplayFrame {
    const startedAt = performance.now();
    const target = Math.max(0, Math.min(PICK_COUNT - 1, Math.floor(sequence)));

    if (!isReachable(this.batch, target)) {
      return {
        batch: this.batch,
        sequence: target,
        reachable: false,
        reason: gapReason(this.batch, target),
        replayedRecords: 0,
        retainedStates: this.extraRetainedCount(target),
        state: null,
        computeMs: performance.now() - startedAt,
        frameId: this.frameSeq,
      };
    }

    if (this.anchors.size === 0) this.reset();

    const segmentStart = target < this.gapPick ? 0 : this.resetPick;
    let replayed = 0;

    // 段锚点必须存在。完整状态记录是数据直接提供的状态，不计入“重新推演”：
    // 重新推演只统计为恢复增量而实际落上去的记录条数。
    if (!this.anchors.has(segmentStart)) {
      this.anchors.set(segmentStart, buildCompleteState(this.batch, segmentStart));
    }
    const anchor = this.anchors.get(segmentStart)!;

    let working: Uint8Array;
    let from: number;
    if (
      this.live &&
      this.livePick !== null &&
      this.livePick >= segmentStart &&
      this.livePick <= target
    ) {
      // 顺序前进：从当前基点继续，只落目标之后的记录。
      working = this.live.slice();
      from = this.livePick;
    } else if (target === segmentStart) {
      working = anchor.slice();
      from = segmentStart;
    } else {
      // 后退 / 跨段：从段锚点正向重演（绝不反推）。
      working = anchor.slice();
      from = segmentStart;
    }

    for (let index = from + 1; index <= target; index += 1) {
      const record = RECORDS[this.batch][index];
      if (!record) break; // 断档：停止推演，不越过缺失记录
      applyRecord(working, record);
      replayed += 1;
    }

    this.frameSeq += 1;
    this.livePick = target;
    this.live = working;
    this.lastReplayWasReplay = replayed > 0;

    return {
      batch: this.batch,
      sequence: target,
      reachable: true,
      reason: '',
      replayedRecords: replayed,
      retainedStates: this.extraRetainedCount(target),
      state: working,
      computeMs: performance.now() - startedAt,
      frameId: this.frameSeq,
    };
  }

  /** 额外保留的完整状态数：不是当前送显梭的锚点数（至多 2）。 */
  private extraRetainedCount(current: number): number {
    let count = 0;
    for (const pick of this.anchors.keys()) {
      if (pick !== current) count += 1;
    }
    return count;
  }

  /** 上一帧是否真的重演了记录（false = 直接落在完整状态锚点）。 */
  get replayWasNeeded(): boolean {
    return this.lastReplayWasReplay;
  }

  stats(): ReplayStats {
    return {
      batch: this.batch,
      sequence: this.livePick ?? 0,
      reachable: this.live !== null,
      replayedRecords: 0,
      retainedStates: this.extraRetainedCount(this.livePick ?? 0),
      computeMs: 0,
      frameId: this.frameSeq,
      snapshotPicks: this.anchorPicks,
    };
  }
}

export const BATCH_LABELS = BATCHES;
export type { BatchIndex };
