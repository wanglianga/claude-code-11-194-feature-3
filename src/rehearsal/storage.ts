/**
 * 走针回放的本地持久化：
 * - `weave-rehearsal`：故障标记（沿用附件 rehearsal 的键，兼容旧条目 {batch, sequence, dot}）；
 *   新条目不只存“当时能证明”的落纱值，还固定批次（0/1 与 A/B）和梭号，
 *   并保存探针物理位置（warp/slat）与抬综号，因此签过的记录永远指向同一批同一梭。
 * - `weave-replay:session:v1`：最近一次回放的批次 / 梭号 / 探针，重开页面可续看。
 *
 * 存储不可用（隐私模式等）时静默降级为内存态，回放照常工作。
 */
import { BATCHES, PICK_COUNT, PORTS, STACKS, type BatchIndex } from './records';

export const MEMO_KEY = 'weave-rehearsal';
export const SESSION_KEY = 'weave-replay:session:v1';

export interface FaultMemo {
  id: string;
  /** 批次索引 0=A、1=B（与附件样本一致）。 */
  batch: BatchIndex;
  batchId: 'A' | 'B';
  /** 标记时的梭号（0 起，签认后固定不再随游标变化）。 */
  sequence: number;
  /** 探针经纱列（综丝序号 0..319）。 */
  warp: number;
  /** 探针纬行（0..199）。 */
  slat: number;
  /** 探针处的织机状态值（0..3），用于复核“实际保存的故障点”。 */
  value: number;
  /** 与旧样本一致的探针值 state[2404]。 */
  dot: number;
  /** 该梭记录的抬综起点（不可推演时为 null）。 */
  lift: number | null;
  signedAt: number;
}

export interface ReplaySession {
  batch: BatchIndex;
  sequence: number;
  warp: number;
  slat: number;
  savedAt: number;
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isIndex(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < max;
}

function normalizeMemo(raw: unknown, index: number): FaultMemo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const item = raw as Record<string, unknown>;
  if (!isIndex(item.batch, 2)) return null;
  if (!isIndex(item.sequence, PICK_COUNT)) return null;
  const batch = item.batch as BatchIndex;
  // 旧条目只有 {batch,sequence,dot}；探针固定在校样样本的 state[2404] = warp 164 / slat 7。
  const warp = isIndex(item.warp, PORTS) ? item.warp : 164;
  const slat = isIndex(item.slat, STACKS) ? item.slat : 7;
  const value = isIndex(item.value, 4) ? item.value : isIndex(item.dot, 4) ? item.dot : 0;
  return {
    id:
      typeof item.id === 'string' && item.id
        ? item.id
        : `legacy-${index}-${batch}-${item.sequence}`,
    batch,
    batchId: BATCHES[batch],
    sequence: item.sequence,
    warp,
    slat,
    value,
    dot: isIndex(item.dot, 4) ? item.dot : value,
    lift: isIndex(item.lift, PORTS) ? item.lift : null,
    signedAt: typeof item.signedAt === 'number' ? item.signedAt : 0,
  };
}

export function loadMemos(): FaultMemo[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(MEMO_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const memos: FaultMemo[] = [];
    parsed.forEach((entry, index) => {
      const memo = normalizeMemo(entry, index);
      if (memo) memos.push(memo);
    });
    return memos;
  } catch {
    return [];
  }
}

export function persistMemos(memos: FaultMemo[]): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(MEMO_KEY, JSON.stringify(memos));
  } catch {
    // 配额 / 隐私模式：降级为内存态。
  }
}

export function loadReplaySession(): ReplaySession | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!isIndex(parsed.batch, 2)) return null;
    const sequence = isIndex(parsed.sequence, PICK_COUNT) ? parsed.sequence : 0;
    return {
      batch: parsed.batch as BatchIndex,
      sequence,
      warp: isIndex(parsed.warp, PORTS) ? parsed.warp : 164,
      slat: isIndex(parsed.slat, STACKS) ? parsed.slat : 7,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function persistReplaySession(session: ReplaySession): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // 同上。
  }
}

export function createMemoId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `memo-${Date.now()}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}
