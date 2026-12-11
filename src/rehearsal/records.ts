/**
 * 织机走针记录（试织样本）。
 *
 * 每批 180 梭。记录形式与试织机原始留档一致：
 * - 第 0 梭是完整初始状态（restart，状态先归零再落本梭动作）；
 * - 第 97（B 批为第 98）梭是故障后的复位状态（同样是完整状态）；
 * - 其余梭是增量记录：只描述相对上一梭发生变化的那几行（base..base+run-1），
 *   落在其上的纱线色号与抬综位置见字段 lift / willLift。
 * - 试织机在故障时停机，因此每批恰有一梭缺记录：A 批第 82 梭、B 批第 83 梭。
 *   该梭及其后直到复位记录之前的梭都没有可推演的状态。
 *
 * 数据结构刻意与题目附件中的 rehearsal 样本保持同源：端口 320（经/综丝列）、
 * 堆栈 200（纬/纹行）、每格 1 字节色号 0..3。这样走针回放显示的就是样本里
 * 实际能证明的织机状态，而不是另造的图形。
 */

export const PORTS = 320;
export const STACKS = 200;
export const CELL_COUNT = PORTS * STACKS;
export const PICK_COUNT = 180;
export const BATCHES = ['A', 'B'] as const;
export type BatchIndex = 0 | 1;
export type BatchId = (typeof BATCHES)[number];

export interface PickRecord {
  /** 梭号（0 起，0..179）。 */
  sequence: number;
  /** true = 完整状态（初始 / 故障复位），false = 相对上一梭的增量。 */
  restart: boolean;
  /** 抬综起点：参与本次落纱的综丝起点（0..PORTS-1）。 */
  lift: number;
  /** 起织行（0..STACKS-1）。 */
  base: number;
  /** 连续落纱行数（增量记录实际覆盖的行数）。 */
  run: number;
  /** 本次落纱的纱线色号（1..3）。 */
  willLift: number;
}

export type RecordSlot = PickRecord | null;

export function gapPick(batch: BatchIndex): number {
  return 82 + batch;
}

export function resetPick(batch: BatchIndex): number {
  return 97 + batch;
}

/** 记录表源数据。缺记录的位置为 null（试织机停机，未留下该梭记录）。 */
export function buildRecords(batch: BatchIndex): RecordSlot[] {
  return Array.from({ length: PICK_COUNT }, (_, sequence) => {
    if (sequence === gapPick(batch)) return null;
    return {
      sequence,
      restart: sequence === 0 || sequence === resetPick(batch),
      lift: (sequence * 61 + batch * 137) % PORTS,
      base: (sequence * 53 + batch * 17) % STACKS,
      run: 40 + (sequence % 37),
      willLift: 1 + ((sequence + batch) % 3),
    };
  });
}

export const RECORDS: readonly [readonly RecordSlot[], readonly RecordSlot[]] = [
  buildRecords(0),
  buildRecords(1),
];

/**
 * 把一梭记录落到织机状态上。
 * restart 先归零（完整状态），再落本梭动作；增量记录直接覆写变化行。
 * 与附件样本的 advance() 行为一致（同样取模、同样抬综判定）。
 */
export function applyRecord(state: Uint8Array, record: PickRecord): void {
  if (record === null) return;
  if (record.restart) state.fill(0);
  const width = record.run;
  for (let delta = 0; delta < width; delta += 1) {
    const row = (record.base + delta) % STACKS;
    for (let col = 0; col < PORTS; col += 1) {
      const at = row * PORTS + col;
      if ((col + delta + record.lift) % 13 < 5) state[at] = record.willLift;
    }
  }
}

/** 该梭是否可推演：必须位于某一完整状态（初始或复位）之后，且中间不缺记录。 */
export function isReachable(batch: BatchIndex, sequence: number): boolean {
  if (!Number.isInteger(sequence) || sequence < 0 || sequence >= PICK_COUNT) return false;
  if (sequence >= resetPick(batch)) return true; // 复位记录重新提供完整状态
  if (sequence < gapPick(batch)) return true; // 初始状态之后的连续增量
  return false; // 缺记录本身，或复位记录之前的无状态区段
}

/** 断档中文原因（用于状态栏与倒放停止提示）。 */
export function gapReason(batch: BatchIndex, sequence: number): string {
  const gap = gapPick(batch);
  const reset = resetPick(batch);
  const label = BATCHES[batch];
  if (sequence === gap) {
    return `第 ${gap} 梭缺记录：试织机在此停机，未留下本梭的相对上一梭变化`;
  }
  if (sequence > gap && sequence < reset) {
    return `第 ${gap} 梭起断档：第 ${gap}–${reset - 1} 梭无法推演，须待第 ${reset} 梭复位记录重新提供状态`;
  }
  if (sequence < 0) return '已在第 0 梭之前';
  if (sequence >= PICK_COUNT) return `已到本批最后一梭（第 ${PICK_COUNT - 1} 梭）`;
  return `${label} 批第 ${sequence} 梭不可推演`;
}

/** 本梭记录是否完整状态（初始 / 复位）。 */
export function isRestart(batch: BatchIndex, sequence: number): boolean {
  const record = RECORDS[batch][sequence];
  return Boolean(record && record.restart);
}
