/**
 * The drawing model, and the geometry the chart needs to paint and hit-test it.
 *
 * Every anchor is stored as `{ time, price }`, never as pixels. That is what
 * lets a support line drawn on the 1h chart sit at the same level on the 5m
 * chart, survive a zoom, and mean the same thing tomorrow. Pixels are derived
 * at paint time and thrown away.
 */

import type { Candle, Timeframe } from "./candles";
import { TIMEFRAME_SECONDS } from "./candles";

export type ToolKind =
  | "rectangle"
  | "trendline"
  | "horizontal-ray"
  | "vertical-line"
  | "long-position"
  | "short-position"
  | "text"
  | "volume-profile"
  | "fib-retracement"
  | "path";

export type Anchor = { time: number; price: number };

export type Drawing = {
  id: string;
  kind: ToolKind;
  /**
   * Meaning depends on `kind`:
   * - rectangle / trendline: two opposite corners, or the two ends
   * - horizontal-ray: one origin; the ray runs right forever
   * - vertical-line: one origin; only `time` is read
   * - long/short-position: [entry, target, stop] — `time` of [0] and [1] give
   *   the box's left and right edges, [2] contributes only its price
   * - text: one origin, which is the label box's top-left corner
   * - volume-profile: the two ends of the range; only `time` is read — the
   *   box's height comes from the candles inside it
   * - fib-retracement: [start, end] — start is the 100% level, end is 0%,
   *   the way TradingView reads a swing dragged from where it began
   * - path: two or more points, joined in order
   */
  points: Anchor[];
  /** Line / border colour. */
  color: string;
  lineWidth: number;

  // Every field below is optional so a set saved by an earlier build still
  // loads: the renderer falls back to the defaults rather than drawing nothing.

  /** Rectangle background. */
  fill?: string;
  showFill?: boolean;
  /** How solid the background sits over the candles. */
  fillOpacity?: number;
  /** The outline. Turning it off leaves a bare tinted block. */
  showBorder?: boolean;
  /** Rectangle and ray: carry on to the right edge of the chart. Volume
   *  profile: carry the POC line on past the range. */
  extend?: boolean;
  /** Rectangle: carry on to the left edge of the chart. */
  extendLeft?: boolean;
  /** Position boxes. */
  stopColor?: string;
  targetColor?: string;
  /** Position sizing, which is what turns a box into money on the labels. */
  accountSize?: number;
  riskPercent?: number;
  /**
   * Set once the stop of a *taken* trade is moved (to break even, or trailed):
   * the stop the trade was sized off, and the bar the move was made on. Size
   * comes from the first; candles up to the second were traded under the old
   * stop, so the new one is never tested against them.
   */
  initialStop?: number;
  stopMovedAt?: number;
  /**
   * The words themselves: a label's whole content, or the note a trend line
   * carries in a gap at its midpoint. Newlines are kept and drawn as lines.
   */
  text?: string;
  /** How that text is set. Only the text tool exposes these. */
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;

  /** Volume profile. `color` / `lineWidth` style its POC line and `fill`
   *  / `showFill` its range background. */
  rows?: number;
  valueArea?: number;
  upColor?: string;
  downColor?: string;
  /** Widest row as a percentage of the range's width. */
  profileWidth?: number;
  showPocLabel?: boolean;

  /** Fib retracement. `color` / `lineWidth` style the dashed trend line,
   *  `fill` is unused — the background takes each band's level colour. */
  fibLevels?: FibLevel[];
  showTrendLine?: boolean;
  trendDash?: LineDash;
  levelsDash?: LineDash;
  levelsWidth?: number;
  fibExtend?: FibExtend;
  /** One colour for every level, overriding their own; null when off. */
  oneColor?: string | null;
  reverse?: boolean;
  showPrices?: boolean;
  showLevelLabels?: boolean;
  levelFormat?: "percent" | "value";
  labelX?: "left" | "center" | "right";
  labelY?: "top" | "middle" | "bottom";

  /** Path. `color` / `lineWidth` style the line itself. */
  lineStyle?: LineDash;
  startArrow?: boolean;
  endArrow?: boolean;

  /** Set when the drawing came from a saved set, so the UI can group them. */
  setId?: string;
  locked?: boolean;
};

export type LineDash = "solid" | "dashed" | "dotted";
export type FibExtend = "none" | "left" | "right" | "both";
export type FibLevel = { value: number; color: string; enabled: boolean };

/**
 * TradingView's twenty-four slots, row by row as its two-column grid shows them,
 * with the set switched on that this journal actually trades: 0.382, 0.5,
 * 0.62, 0.66 and the 1.618 extension. 0.62 and 0.66 — the golden zone — are
 * amber so the entry band reads apart from the 0.382 green.
 */
export const FIB_LEVELS: FibLevel[] = [
  { value: 0, color: "#787b86", enabled: true },
  { value: 0.62, color: "#2962ff", enabled: false },
  { value: 0.382, color: "#4aa58f", enabled: true },
  { value: 0.5, color: "#e5474f", enabled: true },
  { value: 0.62, color: "#ffb74d", enabled: true },
  { value: 0.786, color: "#22b5bf", enabled: false },
  { value: 0.66, color: "#ffb74d", enabled: true },
  { value: 1.618, color: "#e5474f", enabled: true },
  { value: 2.618, color: "#f23645", enabled: false },
  { value: 3.618, color: "#9c27b0", enabled: false },
  { value: 4.236, color: "#e91e63", enabled: false },
  { value: 1.272, color: "#ff9800", enabled: false },
  { value: 1, color: "#787b86", enabled: true },
  { value: 2.272, color: "#ff9800", enabled: false },
  { value: 2.414, color: "#4caf50", enabled: false },
  { value: 2, color: "#089981", enabled: false },
  { value: 3, color: "#22b5bf", enabled: false },
  { value: 3.272, color: "#787b86", enabled: false },
  { value: 3.414, color: "#2962ff", enabled: false },
  { value: 4, color: "#f23645", enabled: false },
  { value: 4.272, color: "#9c27b0", enabled: false },
  { value: 4.414, color: "#e91e63", enabled: false },
  { value: 4.618, color: "#ff9800", enabled: false },
  { value: 4.764, color: "#089981", enabled: false },
];

/** The canvas dash pattern for a line style, scaled to its width. */
export function dashPattern(dash: LineDash, width: number): number[] {
  if (dash === "dashed") return [5 * width, 4 * width];
  if (dash === "dotted") return [width, 2.5 * width];
  return [];
}

/** The price a fib level sits at: `start` is 100%, `end` is 0% — or the
 *  other way round when the drawing is reversed. */
export function fibPrice(drawing: Drawing, value: number): number {
  const [start, end] = drawing.points;
  const reverse = drawing.reverse ?? false;
  const zero = reverse ? start.price : end.price;
  const one = reverse ? end.price : start.price;
  return zero + (one - zero) * value;
}

export const DEFAULT_FILL_ALPHA = 0.15;
export const STOP_COLOR = "#f23645";
export const TARGET_COLOR = "#089981";
export const DEFAULT_ACCOUNT = 5_000;
/** Matches the 12px the chart's own labels are drawn at, so a note sits with them. */
export const DEFAULT_FONT_SIZE = 12;
/** What the size dropdown offers — TradingView's ladder, minus the extremes. */
export const FONT_SIZES = [10, 12, 14, 16, 20, 24, 28, 32, 40];
export const DEFAULT_RISK_PERCENT = 1;
/** Volume profile defaults: the Pine script's row count and value area, and
 *  TradingView's teal / pink for buying and selling. */
export const VP_ROWS = 24;
export const VP_VALUE_AREA = 70;
export const VP_UP_COLOR = "#26a69a";
export const VP_DOWN_COLOR = "#ef5350";
export const VP_WIDTH = 30;
export const VP_FILL = "#2962ff";
export const VP_FILL_ALPHA = 0.08;

/** Reads a style field, falling back to what the tool looks like by default. */
export function styleOf(drawing: Drawing) {
  // A profile's line colour is its POC, which is no colour for the range tint
  // behind the rows — and the tint has to stay faint enough to read them over.
  const profile = drawing.kind === "volume-profile";
  return {
    line: drawing.color,
    lineWidth: drawing.lineWidth,
    fill: drawing.fill ?? (profile ? VP_FILL : drawing.color),
    // A fib's background starts off: the reference look is bare levels.
    showFill: drawing.showFill ?? drawing.kind !== "fib-retracement",
    fillOpacity: drawing.fillOpacity ?? (profile ? VP_FILL_ALPHA : DEFAULT_FILL_ALPHA),
    showBorder: drawing.showBorder ?? true,
    extend: drawing.extend ?? false,
    extendLeft: drawing.extendLeft ?? false,
    stopColor: drawing.stopColor ?? STOP_COLOR,
    targetColor: drawing.targetColor ?? TARGET_COLOR,
    accountSize: drawing.accountSize ?? DEFAULT_ACCOUNT,
    riskPercent: drawing.riskPercent ?? DEFAULT_RISK_PERCENT,
    fontSize: drawing.fontSize ?? DEFAULT_FONT_SIZE,
    bold: drawing.bold ?? false,
    italic: drawing.italic ?? false,
    rows: drawing.rows ?? VP_ROWS,
    valueArea: drawing.valueArea ?? VP_VALUE_AREA,
    upColor: drawing.upColor ?? VP_UP_COLOR,
    downColor: drawing.downColor ?? VP_DOWN_COLOR,
    profileWidth: drawing.profileWidth ?? VP_WIDTH,
    showPocLabel: drawing.showPocLabel ?? true,
    fibLevels: drawing.fibLevels ?? FIB_LEVELS,
    showTrendLine: drawing.showTrendLine ?? true,
    trendDash: drawing.trendDash ?? ("dashed" as LineDash),
    levelsDash: drawing.levelsDash ?? ("solid" as LineDash),
    levelsWidth: drawing.levelsWidth ?? 1,
    fibExtend: drawing.fibExtend ?? ("none" as FibExtend),
    oneColor: drawing.oneColor ?? null,
    reverse: drawing.reverse ?? false,
    showPrices: drawing.showPrices ?? false,
    showLevelLabels: drawing.showLevelLabels ?? true,
    levelFormat: drawing.levelFormat ?? "percent",
    labelX: drawing.labelX ?? "right",
    labelY: drawing.labelY ?? "top",
    lineStyle: drawing.lineStyle ?? ("solid" as LineDash),
    startArrow: drawing.startArrow ?? false,
    endArrow: drawing.endArrow ?? true,
  };
}

/** How many anchors a tool needs before it becomes a finished drawing. */
export const ANCHOR_COUNT: Record<ToolKind, number> = {
  rectangle: 2,
  trendline: 2,
  "horizontal-ray": 1,
  "vertical-line": 1,
  "long-position": 2,
  "short-position": 2,
  text: 1,
  "volume-profile": 2,
  "fib-retracement": 2,
  // The fewest a path can be committed with; it takes as many as are clicked.
  path: 2,
};

export const TOOL_LABEL: Record<ToolKind, string> = {
  rectangle: "Rectangle",
  trendline: "Trend Line",
  "horizontal-ray": "Horizontal Ray",
  "vertical-line": "Vertical Line",
  "long-position": "Long Position",
  "short-position": "Short Position",
  text: "Text",
  "volume-profile": "Fixed Range Volume Profile",
  "fib-retracement": "Fib Retracement",
  path: "Path",
};

export const DEFAULT_COLOR = "#2962ff";

/** Neutral grey for a position's entry line — the mid tone of the picker's greys. */
export const ENTRY_LINE = "#787b86";

/**
 * How each tool looks before anyone touches it.
 *
 * A position's entry line is deliberately neutral grey: the green and red
 * belong to the target and the stop, and colouring the entry as well left three
 * competing signals across one small box. The width is a hairline for the same
 * reason — the fills carry the meaning, the line only marks where they meet.
 */
export const TOOL_DEFAULTS: Record<ToolKind, { color: string; lineWidth: number }> = {
  rectangle: { color: DEFAULT_COLOR, lineWidth: 2 },
  trendline: { color: DEFAULT_COLOR, lineWidth: 2 },
  // A quiet light-grey hairline: a level to read against, not a shape that
  // competes with the candles crossing it.
  "horizontal-ray": { color: "#b2b5be", lineWidth: 1 },
  "vertical-line": { color: DEFAULT_COLOR, lineWidth: 2 },
  "long-position": { color: ENTRY_LINE, lineWidth: 1 },
  "short-position": { color: ENTRY_LINE, lineWidth: 1 },
  // Blue rather than the reference's white: this chart has a light theme too,
  // and white text on it is a note you cannot read.
  text: { color: DEFAULT_COLOR, lineWidth: 1 },
  // The Pine script's red POC: it has to stand clear of both the teal and the
  // pink rows it crosses, and of the blue range tint behind them.
  "volume-profile": { color: "#ff0000", lineWidth: 2 },
  // The grey dashed swing line from the reference; the levels carry the colour.
  "fib-retracement": { color: "#787b86", lineWidth: 1 },
  // The yellow hairline from the reference, arrowed at the end it was going.
  path: { color: "#ffeb3b", lineWidth: 1 },
};

/**
 * Where a time sits on the chart's logical (index) axis, as a fraction.
 *
 * The chart can only turn a *candle's* time into an x coordinate, but drawings
 * live at arbitrary times — between two candles, or out past the last one. So
 * anchors are converted to a fractional index instead, which the time scale
 * will happily place anywhere, including beyond the data.
 */
export function timeToLogical(candles: Candle[], time: number, timeframe: Timeframe): number {
  if (candles.length === 0) return 0;

  const span = TIMEFRAME_SECONDS[timeframe];
  const first = candles[0].time;
  const last = candles[candles.length - 1].time;

  // Outside the data there are no candles to interpolate between, so step in
  // whole timeframe periods. Weekends make this approximate to the right of the
  // series, which is fine: nothing is anchored to a bar that does not exist.
  if (time <= first) return (time - first) / span;
  if (time >= last) return candles.length - 1 + (time - last) / span;

  let low = 0;
  let high = candles.length - 1;
  while (low < high - 1) {
    const mid = (low + high) >> 1;
    if (candles[mid].time <= time) low = mid;
    else high = mid;
  }

  const gap = candles[high].time - candles[low].time;
  return gap === 0 ? low : low + (time - candles[low].time) / gap;
}

/** The inverse of {@link timeToLogical}, for turning a click back into a time. */
export function logicalToTime(candles: Candle[], logical: number, timeframe: Timeframe): number {
  if (candles.length === 0) return 0;

  const span = TIMEFRAME_SECONDS[timeframe];
  if (logical <= 0) return candles[0].time + Math.round(logical * span);
  if (logical >= candles.length - 1) {
    return candles[candles.length - 1].time + Math.round((logical - (candles.length - 1)) * span);
  }

  const low = Math.floor(logical);
  const frac = logical - low;
  const a = candles[low].time;
  const b = candles[low + 1].time;
  return Math.round(a + (b - a) * frac);
}

/** Pixel positions an anchor resolves to, or null when it is off the scale. */
export type Screen = { x: number; y: number };

/** Distance from a point to the segment ab — the core of line hit-testing. */
export function distanceToSegment(p: Screen, a: Screen, b: Screen): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;

  if (lengthSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);

  // Project p onto ab, clamped to the segment rather than the infinite line.
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));

  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** True when the cursor is within `slop` pixels of the rectangle's outline. */
export function nearRectEdge(p: Screen, a: Screen, b: Screen, slop: number): boolean {
  const left = Math.min(a.x, b.x);
  const right = Math.max(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);

  const insideX = p.x >= left - slop && p.x <= right + slop;
  const insideY = p.y >= top - slop && p.y <= bottom + slop;
  if (!insideX || !insideY) return false;

  const nearVertical = Math.abs(p.x - left) <= slop || Math.abs(p.x - right) <= slop;
  const nearHorizontal = Math.abs(p.y - top) <= slop || Math.abs(p.y - bottom) <= slop;
  return nearVertical || nearHorizontal;
}

/** True when the cursor is inside the rectangle, edges included. */
export function insideRect(p: Screen, a: Screen, b: Screen, slop = 0): boolean {
  return (
    p.x >= Math.min(a.x, b.x) - slop &&
    p.x <= Math.max(a.x, b.x) + slop &&
    p.y >= Math.min(a.y, b.y) - slop &&
    p.y <= Math.max(a.y, b.y) + slop
  );
}

/**
 * Everything the two position labels show.
 *
 * Quantity is derived the way a trader actually sizes: risk a fixed percentage
 * of the account across the distance to the stop. That makes the target amount
 * a real number rather than decoration, and it is why moving the stop changes
 * both labels at once.
 */
export type PositionStats = {
  /** Absolute price distance, e.g. 0.00070. */
  targetOffset: number;
  stopOffset: number;
  /** That distance as a percentage of the entry. */
  targetPercent: number;
  stopPercent: number;
  /** Pips — EURUSD moves in 0.0001. */
  targetPips: number;
  stopPips: number;
  targetAmount: number;
  stopAmount: number;
  quantity: number;
  ratio: number | null;
};

export function positionStats(drawing: Drawing): PositionStats | null {
  const [entry, target, stop] = drawing.points;
  if (!entry || !target || !stop) return null;

  const style = styleOf(drawing);
  const targetOffset = Math.abs(target.price - entry.price);
  const stopOffset = Math.abs(entry.price - stop.price);

  const riskAmount = (style.accountSize * style.riskPercent) / 100;
  // A moved stop changes where the trade ends, not how big it is: the size and
  // the ratio stay measured against the stop it was taken with.
  const riskOffset = Math.abs(entry.price - (drawing.initialStop ?? stop.price));
  // A stop on the entry has no distance to divide by; the position is not yet
  // a position, so the money columns stay at zero instead of becoming Infinity.
  const quantity = riskOffset < 1e-9 ? 0 : riskAmount / riskOffset;

  return {
    targetOffset,
    stopOffset,
    targetPercent: entry.price === 0 ? 0 : (targetOffset / entry.price) * 100,
    stopPercent: entry.price === 0 ? 0 : (stopOffset / entry.price) * 100,
    targetPips: targetOffset * 10_000,
    stopPips: stopOffset * 10_000,
    targetAmount: quantity * targetOffset,
    stopAmount: quantity * stopOffset,
    quantity,
    ratio: riskOffset < 1e-9 ? null : targetOffset / riskOffset,
  };
}

/** A fresh id that does not need a crypto polyfill on older Safari. */
export function newId(): string {
  return `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * The anchors a freshly-placed tool should get from a single click-drag.
 *
 * Positions are the odd one out. Dragging one out from a single point spends
 * the whole gesture at zero height, so every label reads 0.00000 and the ratio
 * is undefined — which is exactly what it used to do. Instead a position is
 * *placed*: the click fixes the entry and it arrives as a real 1:1 sized off
 * `risk`, ready to be adjusted by its handles.
 */
export function seedAnchors(kind: ToolKind, from: Anchor, to: Anchor, risk = 0): Anchor[] {
  if (kind === "horizontal-ray" || kind === "vertical-line" || kind === "text") return [from];
  if (
    kind === "rectangle" ||
    kind === "trendline" ||
    kind === "volume-profile" ||
    kind === "fib-retracement" ||
    kind === "path"
  ) {
    return [from, to];
  }

  const long = kind === "long-position";
  const reward = risk;
  const width = Math.max(to.time - from.time, 0);

  return [
    from,
    { time: from.time + width, price: from.price + (long ? reward : -reward) },
    { time: from.time, price: from.price - (long ? risk : -risk) },
  ];
}

/**
 * Snaps a segment to the nearest quarter turn while shift is held.
 *
 * Twelve, three, six and nine o'clock only: a trend line drawn by eye is never
 * quite level, and "nearly horizontal" is a different claim from "horizontal".
 */
export function snapToQuarter(origin: Anchor, target: Anchor, pixels: { dx: number; dy: number }): Anchor {
  return Math.abs(pixels.dx) >= Math.abs(pixels.dy)
    ? { time: target.time, price: origin.price }
    : { time: origin.time, price: target.price };
}
