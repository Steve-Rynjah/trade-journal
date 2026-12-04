/**
 * Fixed Range Volume Profile — the maths, ported from LonesomeTheBlue's
 * "Volume Profile / Fixed Range" Pine script (MPL-2.0).
 *
 * The range's high-to-low is cut into `rows` equal bands. Each candle's volume
 * is spread across the bands its body and wicks cross, in proportion to how
 * much of each part sits inside each band. Wicks count double against the body
 * when the volume is apportioned — a long wick is where price was rejected,
 * which is where the script says the trade happened — and wick volume is split
 * evenly between buyers and sellers, while body volume goes wholly to the side
 * the candle closed on.
 *
 * Volume here is tick volume (Dukascopy), the same thing TradingView shows for
 * forex as "Vol · Ticks", so a profile reads the same way theirs does.
 */

import type { Candle } from "./candles";

export type VolumeProfile = {
  /** Range extremes the rows are cut from. */
  top: number;
  bottom: number;
  /** `rows + 1` price boundaries, bottom to top. */
  levels: number[];
  /** Volume per row, bottom to top, split by which side it is credited to. */
  up: number[];
  down: number[];
  total: number[];
  /** Row with the most volume — the point of control. */
  poc: number;
  /** Middle of the POC row. */
  pocPrice: number;
  /** Inclusive row indices bounding the value area. */
  vaLow: number;
  vaHigh: number;
  /** Largest row total, which every bar width is scaled against. */
  maxVolume: number;
  /** How many candles fed the profile. */
  bars: number;
};

/** Volume of the slice of [y21, y22] that falls inside [y11, y12], by height. */
function overlap(y11: number, y12: number, y21: number, y22: number, height: number, volume: number): number {
  if (height <= 0) return 0;
  const shared =
    Math.min(Math.max(y11, y12), Math.max(y21, y22)) - Math.max(Math.min(y11, y12), Math.min(y21, y22));
  return shared > 0 ? (shared * volume) / height : 0;
}

/**
 * The profile for every candle whose open time falls in [from, to].
 *
 * Returns null when no candle does, or when the range has no height to cut.
 */
export function volumeProfile(
  candles: Candle[],
  from: number,
  to: number,
  rows: number,
  valueAreaPercent: number,
): VolumeProfile | null {
  const start = Math.min(from, to);
  const end = Math.max(from, to);

  // Candles are sorted, so binary-search the first one in range instead of
  // walking a hundred thousand bars on every repaint.
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time < start) lo = mid + 1;
    else hi = mid;
  }

  let first = lo;
  let last = lo;
  let top = -Infinity;
  let bottom = Infinity;
  while (last < candles.length && candles[last].time <= end) {
    top = Math.max(top, candles[last].high);
    bottom = Math.min(bottom, candles[last].low);
    last++;
  }
  if (last === first) return null;

  const count = Math.max(1, Math.round(rows));
  const step = (top - bottom) / count;
  if (!(step > 0)) return null;

  const levels = Array.from({ length: count + 1 }, (_, x) => bottom + step * x);
  const up = new Array<number>(count).fill(0);
  const down = new Array<number>(count).fill(0);

  for (; first < last; first++) {
    const { open, close, high, low, volume } = candles[first];
    if (!(volume > 0)) continue;

    const bodyTop = Math.max(open, close);
    const bodyBot = Math.min(open, close);
    const green = close >= open;

    const topWick = high - bodyTop;
    const bottomWick = bodyBot - low;
    const body = bodyTop - bodyBot;
    const weight = 2 * topWick + 2 * bottomWick + body;

    if (weight <= 0) {
      // A flat bar has no extent to spread over: it all lands on its price.
      const row = Math.min(count - 1, Math.max(0, Math.floor((close - bottom) / step)));
      if (green) up[row] += volume;
      else down[row] += volume;
      continue;
    }

    const bodyVol = (body * volume) / weight;
    const topWickVol = (2 * topWick * volume) / weight;
    const bottomWickVol = (2 * bottomWick * volume) / weight;

    // Only the rows the candle actually spans can receive anything.
    const firstRow = Math.max(0, Math.floor((low - bottom) / step));
    const lastRow = Math.min(count - 1, Math.floor((high - bottom) / step));

    for (let x = firstRow; x <= lastRow; x++) {
      const a = levels[x];
      const b = levels[x + 1];
      const bodyPart = overlap(a, b, bodyBot, bodyTop, body, bodyVol);
      const wickPart =
        overlap(a, b, bodyTop, high, topWick, topWickVol) / 2 +
        overlap(a, b, bodyBot, low, bottomWick, bottomWickVol) / 2;

      up[x] += (green ? bodyPart : 0) + wickPart;
      down[x] += (green ? 0 : bodyPart) + wickPart;
    }
  }

  const total = up.map((u, x) => u + down[x]);
  const maxVolume = Math.max(...total);
  if (!(maxVolume > 0)) return null;
  const poc = total.indexOf(maxVolume);

  // Value area: grow outwards from the POC, always taking the heavier
  // neighbour, until the requested share of all volume is inside.
  const target = (total.reduce((sum, v) => sum + v, 0) * valueAreaPercent) / 100;
  let inside = total[poc];
  let vaHigh = poc;
  let vaLow = poc;
  while (inside < target) {
    const above = vaHigh < count - 1 ? total[vaHigh + 1] : 0;
    const below = vaLow > 0 ? total[vaLow - 1] : 0;
    if (above === 0 && below === 0) break;
    if (above >= below) inside += total[++vaHigh];
    else inside += total[--vaLow];
  }

  return {
    top,
    bottom,
    levels,
    up,
    down,
    total,
    poc,
    pocPrice: (levels[poc] + levels[poc + 1]) / 2,
    vaLow,
    vaHigh,
    maxVolume,
    bars: last - lo,
  };
}
