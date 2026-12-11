/**
 * 走针回放的绘制：把 320×200 的织机状态以 2×2 像素块铺到 640×400 画布。
 *
 * 与校样台一致的做法：4 色调色板预打包成 Uint32 查找表，整帧写入 ImageData
 * 后一次 putImageData；不做逐格 fillRect + fillStyle 切换。
 */
import { PORTS, STACKS, type PickRecord } from './records';

/** 与附件 rehearsal 样本相同的 4 个纱线色。 */
export const REPLAY_COLORS = ['#f0e0bd', '#82677d', '#578885', '#a76d42'] as const;

const RGB = REPLAY_COLORS.map((hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)));

const littleEndian = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

function pack(r: number, g: number, b: number): number {
  const value = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  return littleEndian ? value : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
}

/** 状态值 0..3 直接作为下标，越界回落为 0。 */
export const STATE_LUT = (() => {
  const lut = new Uint32Array(4);
  for (let value = 0; value < 4; value += 1) {
    lut[value] = pack(RGB[value][0], RGB[value][1], RGB[value][2]);
  }
  return lut;
})();

const SCALE = 2;
export const CANVAS_WIDTH = PORTS * SCALE;
export const CANVAS_HEIGHT = STACKS * SCALE;

export interface PaintResult {
  cells: number;
  pixels: number;
  paintMs: number;
}

/** 整帧绘制；返回实际写入的逻辑格数与像素数。 */
export function paintState(canvas: HTMLCanvasElement, state: Uint8Array): PaintResult {
  if (canvas.width !== CANVAS_WIDTH) canvas.width = CANVAS_WIDTH;
  if (canvas.height !== CANVAS_HEIGHT) canvas.height = CANVAS_HEIGHT;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Canvas 2D 上下文不可用');

  const startedAt = performance.now();
  const image = context.createImageData(CANVAS_WIDTH, CANVAS_HEIGHT);
  const pixels = new Uint32Array(image.data.buffer);
  for (let row = 0; row < STACKS; row += 1) {
    const top = row * 2 * CANVAS_WIDTH;
    const bottom = top + CANVAS_WIDTH;
    const source = row * PORTS;
    for (let col = 0; col < PORTS; col += 1) {
      const color = STATE_LUT[state[source + col] & 3];
      const x = col * 2;
      pixels[top + x] = color;
      pixels[top + x + 1] = color;
      pixels[bottom + x] = color;
      pixels[bottom + x + 1] = color;
    }
  }
  context.putImageData(image, 0, 0);
  return {
    cells: PORTS * STACKS,
    pixels: CANVAS_WIDTH * CANVAS_HEIGHT,
    paintMs: performance.now() - startedAt,
  };
}

/**
 * 把某梭的“抬综”画到窄条上：本次落纱涉及的综丝列按是否抬起来着色，
 * 维修师一眼能看到这一梭抬了哪些综丝。
 */
export function paintLiftStrip(canvas: HTMLCanvasElement, record: PickRecord | null): void {
  const height = 16;
  if (canvas.width !== PORTS) canvas.width = PORTS;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) return;
  const image = context.createImageData(PORTS, height);
  const pixels = new Uint32Array(image.data.buffer);
  const lifted = pack(47, 93, 80); // 抬综：深绿
  const idle = pack(220, 212, 200); // 未涉及：米灰
  const involved = pack(154, 138, 108); // 本梭落纱但不抬：浅褐
  for (let col = 0; col < PORTS; col += 1) {
    let color = idle;
    if (record) {
      const inLift = (col + record.lift) % 13 < 5;
      if (inLift) color = lifted;
      else color = involved;
    }
    for (let y = 0; y < height; y += 1) {
      pixels[y * PORTS + col] = color;
    }
  }
  context.putImageData(image, 0, 0);
}

/** 独立校验用的状态哈希（FNV-1a，32 位）。 */
export function hashState(state: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < state.length; i += 1) {
    hash ^= state[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}
