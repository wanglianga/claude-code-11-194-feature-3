/**
 * 走针回放的运行指标（挂到 window.__REPLAY__，供验收脚本与页面面板读取）。
 *
 * 题目要求核对：
 * - 冷开直跳到第 137 梭：重新推演的记录条数、额外保留的完整织机状态数；
 * - 来回逐梭查看第 120–128 梭后再查第 137 梭：同样两项；
 * - 倒放时“连续有效画面”的间隔（第 95 百分位 ≤ 150ms）；
 * - 经过断档即停止并显示原因。
 *
 * 每次出画（包括断档遮断时的不可用帧）都记一条 FrameMetric，
 * 验收脚本可按 action / cold / sequence 切片统计。
 */
import type { BatchIndex } from './records';

export type FrameAction = 'init' | 'jump' | 'next' | 'prev' | 'reverse' | 'batch';

export interface FrameMetric {
  id: number;
  action: FrameAction;
  /** 是否为本页面首次用户操作之后的第一帧（冷开远跳据此识别）。 */
  cold: boolean;
  batch: BatchIndex;
  sequence: number;
  reachable: boolean;
  reason: string;
  replayedRecords: number;
  retainedStates: number;
  computeMs: number;
  /** 出画完成时刻（页面 performance.now）。 */
  at: number;
  /** 距上一帧出画的间隔（毫秒；首帧为 null）。 */
  intervalMs: number | null;
  /** 当前画面完整状态的 FNV-1a 哈希（不可推演时为 null）。 */
  stateHash: number | null;
  /** 从用户操作被触发到本帧出画的页面内耗时（毫秒；无触发记录时为 null）。 */
  actionLatencyMs: number | null;
}

export interface ReverseRun {
  from: number;
  to: number;
  frames: number;
  intervals: number[];
  stopped: boolean;
  stopReason: string;
  p95: number;
  at: number;
}

export interface BlockedMetric {
  at: number;
  sequence: number;
  reason: string;
  source: string;
}

export interface ReplayLive {
  batch: BatchIndex;
  sequence: number;
  reachable: boolean;
  reason: string;
  playing: boolean;
  memos: number;
  probeWarp: number;
  probeSlat: number;
  probeValue: number | null;
}

export interface ReplaySnapshot {
  app: 'weave-rehearsal';
  version: string;
  live: ReplayLive | null;
  frames: FrameMetric[];
  memos: number;
  reverseRuns: ReverseRun[];
  blocked: BlockedMetric[];
  /** 本页首个冷开用户操作的那一帧（通常就是冷开远跳）。 */
  coldJump: FrameMetric | null;
  /** 最近一次用户操作触发时刻（页面 performance.now；无在途操作时为 null）。 */
  lastActionAt: number | null;
}

interface InternalReplay {
  versionCounter: number;
  listeners: Set<() => void>;
  frameSeq: number;
  frames: FrameMetric[];
  reverseRuns: ReverseRun[];
  blocked: BlockedMetric[];
  live: ReplayLive | null;
  coldJump: FrameMetric | null;
  lastActionAt: number | null;
}

const internal: InternalReplay = {
  versionCounter: 0,
  listeners: new Set(),
  frameSeq: 0,
  frames: [],
  reverseRuns: [],
  blocked: [],
  live: null,
  coldJump: null,
  lastActionAt: null,
};

function emit(): void {
  internal.versionCounter += 1;
  internal.listeners.forEach((listener) => listener());
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank];
}

export const replayMetrics = {
  app: 'weave-rehearsal' as const,
  version: '1.0.0',

  subscribe(listener: () => void): () => void {
    internal.listeners.add(listener);
    return () => {
      internal.listeners.delete(listener);
    };
  },

  getVersion(): number {
    return internal.versionCounter;
  },

  /** 标记一次用户操作触发（进/退/跳/倒放/批次切换），用于页面内响应时延。 */
  markAction(): void {
    internal.lastActionAt = performance.now();
  },

  recordFrame(input: {
    action: FrameAction;
    cold: boolean;
    batch: BatchIndex;
    sequence: number;
    reachable: boolean;
    reason: string;
    replayedRecords: number;
    retainedStates: number;
    computeMs: number;
    stateHash: number | null;
  }): FrameMetric {
    const previous = internal.frames.at(-1) ?? null;
    const at = performance.now();
    const frame: FrameMetric = {
      ...input,
      id: (internal.frameSeq += 1),
      at,
      intervalMs: previous ? at - previous.at : null,
      actionLatencyMs: input.action === 'init' || internal.lastActionAt === null ? null : at - internal.lastActionAt,
    };
    internal.lastActionAt = null;
    internal.frames.push(frame);
    if (input.cold && internal.coldJump === null) internal.coldJump = frame;
    emit();
    return frame;
  },

  recordBlocked(sequence: number, reason: string, source: string): void {
    internal.blocked.push({ at: performance.now(), sequence, reason, source });
    emit();
  },

  recordReverseRun(run: ReverseRun): void {
    internal.reverseRuns.push(run);
    emit();
  },

  updateLive(patch: ReplayLive): void {
    internal.live = patch;
    emit();
  },

  reset(): void {
    internal.frameSeq = 0;
    internal.frames = [];
    internal.reverseRuns = [];
    internal.blocked = [];
    internal.coldJump = null;
    internal.lastActionAt = null;
    emit();
  },

  getSnapshot(): ReplaySnapshot {
    return {
      app: 'weave-rehearsal',
      version: '1.0.0',
      live: internal.live,
      frames: internal.frames,
      memos: internal.live?.memos ?? 0,
      reverseRuns: internal.reverseRuns,
      blocked: internal.blocked,
      coldJump: internal.coldJump,
      lastActionAt: internal.lastActionAt,
    };
  },
};

export type ReplayMetrics = typeof replayMetrics;

declare global {
  interface Window {
    __REPLAY__?: ReplayMetrics;
  }
}

if (typeof window !== 'undefined') {
  window.__REPLAY__ = replayMetrics;
}
