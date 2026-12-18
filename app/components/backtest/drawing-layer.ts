/**
 * Paints every drawing onto the chart's own canvas.
 *
 * This is a lightweight-charts *primitive* rather than a positioned <canvas> or
 * a stack of divs, and that choice is the whole reason panning stays smooth: the
 * library calls us inside the same frame it draws the candles, so a drawing can
 * never lag a pixel behind the bar it is anchored to.
 */

import type {
  IChartApi,
  ISeriesPrimitiveAxisView,
  ISeriesApi,
  ISeriesPrimitive,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  Logical,
  SeriesAttachedParameter,
  SeriesType,
  Time,
} from "lightweight-charts";
import type { CanvasRenderingTarget2D } from "fancy-canvas";

import type { Candle, Timeframe } from "@/lib/backtest/candles";
import { displayStamp } from "@/lib/backtest/display-time";
import {
  dashPattern,
  fibPrice,
  logicalToTime,
  positionStats,
  styleOf,
  timeToLogical,
  type Anchor,
  type Drawing,
  type FibLevel,
  type Screen,
} from "@/lib/backtest/drawings";
import { volumeProfile, type VolumeProfile } from "@/lib/backtest/volume-profile";

/** A volume profile placed on screen: its range box and the profile inside. */
export type ProfileFrame = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  profile: VolumeProfile | null;
};

/** Everything the layer needs to paint a frame. */
export type LayerState = {
  drawings: Drawing[];
  /** The shape being dragged out right now, painted but not yet committed. */
  draft: Drawing | null;
  selectedId: string | null;
  hoveredId: string | null;
  candles: Candle[];
  timeframe: Timeframe;
  /** Colour of the position progress arrow, straight from the chart theme. */
  arrowColor: string;
  /**
   * Where a handle is being dragged right now, in pixels.
   *
   * Drives the guide lines. While the overlay owns the pointer the chart's own
   * crosshair stops tracking, so without these a drag has no feedback at all
   * and there is no way to line a level up against the candles to the left —
   * which is what made the handles feel dead even though they were moving.
   */
  guide: Screen | null;
};

const HANDLE_RADIUS = 5;
const HANDLE_STROKE = "#2962ff";
const FONT_STACK = "Outfit, ui-sans-serif, system-ui, sans-serif";
const FONT = `12px ${FONT_STACK}`;

/** Shown in place of a label that has nothing in it yet. */
export const TEXT_PLACEHOLDER = "Add text";
const TEXT_PAD_X = 6;
const TEXT_PAD_Y = 4;
/** Line spacing as a multiple of the font size. */
const TEXT_LINE_RATIO = 1.35;
/** The grey a placeholder and its dashed box are drawn in. */
const TEXT_GHOST = "rgba(150, 156, 170, 0.9)";
/** The thin grey edges a volume profile's range is marked out with while placing. */
const PROFILE_EDGE = "rgba(150, 156, 170, 0.85)";

/** The CSS font string a label is set in. */
export function textFont(drawing: Drawing): string {
  const style = styleOf(drawing);
  return `${style.italic ? "italic " : ""}${style.bold ? "600 " : ""}${style.fontSize}px ${FONT_STACK}`;
}

/**
 * A canvas kept purely to measure text.
 *
 * Hit-testing has to know how wide a label is, and it runs nowhere near a
 * render target — measuring against a second context is the only way both
 * sides agree on the box, and disagreeing would mean grabbing at thin air.
 */
let measurer: CanvasRenderingContext2D | null = null;

function widestLine(lines: string[], font: string): number {
  if (measurer === null && typeof document !== "undefined") {
    measurer = document.createElement("canvas").getContext("2d");
  }
  if (!measurer) return Math.max(...lines.map((line) => line.length * 7));
  measurer.font = font;
  return Math.max(...lines.map((line) => measurer!.measureText(line).width));
}

/**
 * The box a text drawing occupies on screen, with `origin` its top-left corner.
 *
 * Shared by the renderer and the hit-test for the same reason `handlePoints`
 * is: two measurements of the same label would drift apart the first time
 * either was touched.
 */
export function textBox(
  drawing: Drawing,
  origin: Screen,
): { x: number; y: number; width: number; height: number; lines: string[]; lineHeight: number; font: string; empty: boolean } {
  const body = drawing.text ?? "";
  const empty = body.trim() === "";
  const lines = empty ? [TEXT_PLACEHOLDER] : body.split("\n");
  const font = textFont(drawing);
  const lineHeight = styleOf(drawing).fontSize * TEXT_LINE_RATIO;

  return {
    x: origin.x,
    y: origin.y,
    width: widestLine(lines, font) + TEXT_PAD_X * 2,
    height: lines.length * lineHeight + TEXT_PAD_Y * 2,
    lines,
    lineHeight,
    font,
    empty,
  };
}

export class DrawingLayer implements ISeriesPrimitive<Time> {
  private state: LayerState = {
    drawings: [],
    draft: null,
    selectedId: null,
    hoveredId: null,
    candles: [],
    timeframe: "4h",
    arrowColor: "rgba(120, 123, 134, 0.95)",
    guide: null,
  };

  private chart: IChartApi | null = null;
  private series: ISeriesApi<SeriesType, Time> | null = null;
  private requestUpdate: (() => void) | null = null;
  private readonly views: IPrimitivePaneView[] = [new DrawingPaneView(this)];
  private readonly priceBandViews: IPrimitivePaneView[] = [new PriceBandView(this)];
  private readonly timeBandViews: IPrimitivePaneView[] = [new TimeBandView(this)];
  /**
   * Last profile worked out per drawing, keyed on everything it depends on.
   * A repaint happens on every pointer move and replay tick; re-binning a few
   * hundred candles each time is cheap, but not free when there are several.
   */
  private readonly profiles = new Map<string, { key: string; profile: VolumeProfile | null }>();

  attached(param: SeriesAttachedParameter<Time, SeriesType>): void {
    this.chart = param.chart;
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /**
   * Entry, target and stop as labels on the price axis.
   *
   * This is what makes a position readable against the candles beside it: the
   * box says where the levels are relative to each other, the axis says what
   * they actually are. Only the position being worked on gets them, or three
   * chips per drawing would bury the scale.
   */
  /**
   * The position currently being worked on, if any.
   *
   * Everything the axes draw hangs off this: chips, range bands and edge
   * labels all belong to one selected trade and vanish with it.
   */
  activePosition(): Drawing | null {
    const { drawings, selectedId, hoveredId } = this.state;
    return (
      drawings.find(
        (d) =>
          (d.id === selectedId || d.id === hoveredId) &&
          (d.kind === "long-position" || d.kind === "short-position"),
      ) ?? null
    );
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const active = this.activePosition();
    const cursor = this.cursor();
    if ((!active && !cursor) || !this.series) {
      // Same array identity when there is nothing to show — the library caches
      // on reference and a fresh [] every frame would defeat that.
      return EMPTY_AXIS_VIEWS;
    }

    const views: ISeriesPrimitiveAxisView[] = [];
    if (active) {
      const style = styleOf(active);
      const [entry, target, stop] = active.points;
      views.push(
        new LevelAxisView(this, entry.price, style.line, "#ffffff"),
        new LevelAxisView(this, target.price, style.targetColor, "#ffffff"),
        new LevelAxisView(this, stop.price, style.stopColor, "#ffffff"),
      );
    }
    if (cursor) views.push(new LevelAxisView(this, cursor.price, CURSOR_CHIP, "#ffffff"));
    return views;
  }

  /**
   * The drawing whose time span the date strip should mark: a position or a
   * volume profile being worked on, or a profile still being dragged out.
   */
  activeRange(): { from: number; to: number } | null {
    const { draft } = this.state;
    if (draft?.kind === "volume-profile" && draft.points.length === 2) {
      return { from: draft.points[0].time, to: draft.points[1].time };
    }
    const position = this.activePosition();
    if (position) return { from: position.points[0].time, to: position.points[1].time };

    const { drawings, selectedId, hoveredId } = this.state;
    const profile = drawings.find(
      (d) => (d.id === selectedId || d.id === hoveredId) && d.kind === "volume-profile",
    );
    return profile ? { from: profile.points[0].time, to: profile.points[1].time } : null;
  }

  /**
   * Where the pointer is, in chart terms, while the overlay owns it.
   *
   * With a tool armed or a handle in hand the chart never sees the mouse, so
   * its own crosshair — and the day-and-time chip it puts on the date strip —
   * is gone exactly when placing something precisely needs it most. The layer
   * puts that chip back from the guide point.
   */
  cursor(): { time: number; price: number; x: number; y: number } | null {
    const guide = this.state.guide;
    const size = this.size();
    if (!guide || !size || !this.chart || !this.series) return null;
    // Over the axes themselves there is no time or price to report.
    if (guide.x < 0 || guide.x > size.width || guide.y < 0 || guide.y > size.height) return null;
    const logical = this.chart.timeScale().coordinateToLogical(guide.x);
    const price = this.series.coordinateToPrice(guide.y);
    if (logical === null || price === null) return null;
    return {
      time: logicalToTime(this.state.candles, logical as number, this.state.timeframe),
      price,
      x: guide.x,
      y: guide.y,
    };
  }

  /**
   * The two ends of the position, labelled on the date strip.
   *
   * TradingView puts the box's span on the time axis the same way it puts its
   * levels on the price axis — so you can read *when* the trade runs without
   * counting candles.
   */
  timeAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const range = this.activeRange();
    const cursor = this.cursor();
    if ((!range && !cursor) || !this.chart) return EMPTY_AXIS_VIEWS;

    const views: ISeriesPrimitiveAxisView[] = [];
    if (range) {
      const left = Math.min(range.from, range.to);
      const right = Math.max(range.from, range.to);
      // A position's chips keep their grey-then-blue; a profile's ends are
      // both blue, the way TradingView marks a fixed range.
      const profile = !this.activePosition();
      views.push(
        new EdgeAxisView(this, left, profile ? "#2962ff" : "#434651"),
        new EdgeAxisView(this, right, "#2962ff"),
      );
    }
    // Last, so it is painted over an edge chip it happens to cross.
    if (cursor) views.push(new EdgeAxisView(this, cursor.time, CURSOR_CHIP, cursor.x));
    return views;
  }

  /** Bands on the price axis covering the reward and the risk. */
  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.activePosition() ? this.priceBandViews : EMPTY_PANE_VIEWS;
  }

  /** A band on the date strip covering how long the trade runs. */
  timeAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.activeRange() ? this.timeBandViews : EMPTY_PANE_VIEWS;
  }

  /** Hand the layer a new frame's worth of state and ask for a repaint. */
  update(next: LayerState): void {
    this.state = next;
    this.requestUpdate?.();
  }

  getState(): LayerState {
    return this.state;
  }

  /**
   * Anchor to pixels, or null when either scale cannot place it.
   *
   * Exposed because hit-testing has to measure in exactly the same space the
   * renderer draws in — two implementations would drift apart the moment one of
   * them was tweaked.
   */
  toScreen(anchor: Anchor): Screen | null {
    if (!this.chart || !this.series) return null;

    const logical = timeToLogical(this.state.candles, anchor.time, this.state.timeframe);
    const y = this.series.priceToCoordinate(anchor.price);
    const x = this.logicalToX(logical);
    return x === null || y === null ? null : { x, y };
  }

  /**
   * A fractional logical index in pixels across the pane.
   *
   * `logicalToCoordinate` only answers correctly for whole bars — hand it 74958.01
   * and it returns 0 rather than a point a hundredth of a bar past 74958. Anchors
   * land on fractions all the time (anything between two bars, and anything inside
   * a weekend gap), so the whole part is converted and the remainder is walked out
   * by hand. Getting this wrong pinned a position's far edge to the left of the
   * chart no matter where it was drawn.
   */
  private logicalToX(logical: number): number | null {
    const scale = this.chart?.timeScale();
    if (!scale) return null;

    const whole = Math.floor(logical);
    const frac = logical - whole;

    const at = scale.logicalToCoordinate(whole as Logical);
    if (at === null) return null;
    if (frac <= 0) return at;

    const next = scale.logicalToCoordinate((whole + 1) as Logical);
    if (next !== null) return at + (next - at) * frac;

    // Off the end of the data: fall back to the nominal bar width.
    const spacing = this.chart?.options().timeScale.barSpacing ?? 6;
    return at + spacing * frac;
  }

  /** A price in pixels down the pane, for the axis chips. */
  priceToY(price: number): number | null {
    return this.series?.priceToCoordinate(price) ?? null;
  }

  /**
   * Where the trade actually got to.
   *
   * Walks the candles inside the box and stops at the first one that touches
   * either level, because that is where the trade would have been closed —
   * carrying the arrow on to the right-hand edge drew a path price never took.
   * When neither level is reached it ends on the last candle's close, still
   * running.
   */
  progress(drawing: Drawing): { x: number; y: number; price: number; closed: boolean } | null {
    const [entry, target, stop] = drawing.points;
    if (!entry || !target || !stop) return null;

    const from = Math.min(entry.time, target.time);
    const to = Math.max(entry.time, target.time);
    const candles = this.state.candles;
    const long = drawing.kind === "long-position";

    let last: { time: number; price: number } | null = null;
    let closed = false;

    for (const candle of candles) {
      if (candle.time < from) continue;
      if (candle.time > to) break;

      // A level counts as touched on the wick, not the close: that is the
      // moment the order would have filled.
      const hitTarget = long ? candle.high >= target.price : candle.low <= target.price;
      // A stop moved mid-trade only exists from the bar after the move; the
      // trade was demonstrably still open on every bar before it.
      const stopLive = drawing.stopMovedAt === undefined || candle.time > drawing.stopMovedAt;
      const hitStop =
        stopLive && (long ? candle.low <= stop.price : candle.high >= stop.price);

      if (hitTarget || hitStop) {
        // Both inside one candle is ambiguous from daily bars alone; the stop
        // is assumed first, which is the conservative reading of a backtest.
        last = { time: candle.time, price: hitStop ? stop.price : target.price };
        closed = true;
        break;
      }

      last = { time: candle.time, price: candle.close };
    }

    if (!last) return null;

    const x = this.timeToX(last.time);
    const y = this.priceToY(last.price);
    return x === null || y === null ? null : { x, y, price: last.price, closed };
  }

  /** A time in pixels across the pane, for the date-strip chips and band. */
  timeToX(time: number): number | null {
    return this.logicalToX(timeToLogical(this.state.candles, time, this.state.timeframe));
  }

  /**
   * The volume profile for a drawing's range, from the candles shown so far.
   *
   * Reads `state.candles`, which during replay stops at the replay bar — so a
   * profile never contains volume from bars that have not happened yet.
   */
  profileOf(drawing: Drawing): VolumeProfile | null {
    const [a, b] = drawing.points;
    if (!a || !b) return null;
    const style = styleOf(drawing);
    const candles = this.state.candles;
    const tail = candles[candles.length - 1];
    const key = [
      a.time,
      b.time,
      style.rows,
      style.valueArea,
      candles.length,
      candles[0]?.time,
      tail?.close,
      tail?.high,
      tail?.low,
      tail?.volume,
    ].join(":");

    const cached = this.profiles.get(drawing.id);
    if (cached?.key === key) return cached.profile;

    const profile = volumeProfile(candles, a.time, b.time, style.rows, style.valueArea);
    this.profiles.set(drawing.id, { key, profile });
    return profile;
  }

  /**
   * Where a volume profile sits on screen. Without candles in the range there
   * is nothing to measure a height from, so the anchors' own prices stand in —
   * the box stays visible and grabbable while it is dragged over a weekend.
   */
  profileFrame(drawing: Drawing): ProfileFrame | null {
    const [a, b] = drawing.points;
    if (!a || !b) return null;
    const xa = this.timeToX(a.time);
    const xb = this.timeToX(b.time);
    if (xa === null || xb === null) return null;

    const profile = this.profileOf(drawing);
    const top = this.priceToY(profile ? profile.top : Math.max(a.price, b.price));
    const bottom = this.priceToY(profile ? profile.bottom : Math.min(a.price, b.price));
    if (top === null || bottom === null) return null;

    return { left: Math.min(xa, xb), right: Math.max(xa, xb), top, bottom, profile };
  }

  /** Chart width and height in CSS pixels, used to extend rays and lines. */
  size(): { width: number; height: number } | null {
    if (!this.chart) return null;
    return {
      width: this.chart.timeScale().width(),
      height: this.chart.paneSize().height,
    };
  }
}

const EMPTY_AXIS_VIEWS: readonly ISeriesPrimitiveAxisView[] = [];
const EMPTY_PANE_VIEWS: readonly IPrimitivePaneView[] = [];

/** The crosshair's own chip colour, so the stand-in reads as the real thing. */
const CURSOR_CHIP = "#363a45";

/** Tint used for the axis range bands, matching the selection blue. */
const BAND = "rgba(41, 98, 255, 0.22)";

/** One time-axis chip, at an edge of the position. */
class EdgeAxisView implements ISeriesPrimitiveAxisView {
  constructor(
    private readonly layer: DrawingLayer,
    private readonly time: number,
    private readonly back: string,
    /** Pin the chip to this pixel instead of the time's — the cursor chip
     *  follows the pointer exactly, not the nearest bar. */
    private readonly x?: number,
  ) {}

  coordinate(): number {
    return this.x ?? this.layer.timeToX(this.time) ?? -100;
  }

  text(): string {
    // Through the same formatter the axis uses, or this chip would read UTC
    // while the date strip an inch below it read IST.
    return displayStamp(this.time);
  }

  textColor(): string {
    return "#ffffff";
  }

  backColor(): string {
    return this.back;
  }
}

/** Shades the reward and risk spans down the price axis. */
class PriceBandView implements IPrimitivePaneView {
  constructor(private readonly layer: DrawingLayer) {}

  renderer(): IPrimitivePaneRenderer | null {
    const active = this.layer.activePosition();
    if (!active) return null;

    const [entry, target, stop] = active.points;
    const ys = [entry, target, stop].map((p) => this.layer.priceToY(p.price));
    if (ys.some((y) => y === null)) return null;
    const [entryY, targetY, stopY] = ys as number[];

    return {
      draw: (renderTarget) => {
        renderTarget.useBitmapCoordinateSpace(
          ({ context: ctx, bitmapSize, horizontalPixelRatio, verticalPixelRatio }) => {
            ctx.save();
            ctx.scale(horizontalPixelRatio, verticalPixelRatio);
            ctx.fillStyle = BAND;
            const width = bitmapSize.width / horizontalPixelRatio;
            for (const [a, b] of [
              [entryY, targetY],
              [entryY, stopY],
            ]) {
              ctx.fillRect(0, Math.min(a, b), width, Math.abs(b - a));
            }
            ctx.restore();
          },
        );
      },
    };
  }
}

/** Shades how long the trade runs, along the date strip. */
class TimeBandView implements IPrimitivePaneView {
  constructor(private readonly layer: DrawingLayer) {}

  renderer(): IPrimitivePaneRenderer | null {
    const range = this.layer.activeRange();
    if (!range) return null;

    const a = this.layer.timeToX(range.from);
    const b = this.layer.timeToX(range.to);
    if (a === null || b === null) return null;

    return {
      draw: (renderTarget) => {
        renderTarget.useBitmapCoordinateSpace(
          ({ context: ctx, bitmapSize, horizontalPixelRatio, verticalPixelRatio }) => {
            ctx.save();
            ctx.scale(horizontalPixelRatio, verticalPixelRatio);
            ctx.fillStyle = BAND;
            ctx.fillRect(
              Math.min(a, b),
              0,
              Math.abs(b - a),
              bitmapSize.height / verticalPixelRatio,
            );
            ctx.restore();
          },
        );
      },
    };
  }
}

/** One price-axis chip, at a level a position cares about. */
class LevelAxisView implements ISeriesPrimitiveAxisView {
  constructor(
    private readonly layer: DrawingLayer,
    private readonly price: number,
    private readonly back: string,
    private readonly fore: string,
  ) {}

  coordinate(): number {
    return this.layer.priceToY(this.price) ?? -100;
  }

  text(): string {
    return this.price.toFixed(5);
  }

  textColor(): string {
    return this.fore;
  }

  backColor(): string {
    return this.back;
  }
}

/** One fib level placed on screen. */
export type FibLine = { level: FibLevel; price: number; y: number; color: string };

/**
 * Where a fib retracement's levels sit on screen, sorted top to bottom.
 *
 * Shared by the renderer and the hit-test, for the same reason as
 * `handlePoints`: the line you see and the line you can grab are one line.
 */
export function fibGeometry(
  drawing: Drawing,
  screen: Screen[],
  layer: DrawingLayer,
  width: number,
): { left: number; right: number; lines: FibLine[] } {
  const style = styleOf(drawing);
  const [a, b] = screen;
  const extendLeft = style.fibExtend === "left" || style.fibExtend === "both";
  const extendRight = style.fibExtend === "right" || style.fibExtend === "both";
  const left = extendLeft ? 0 : Math.min(a.x, b.x);
  const right = extendRight ? width : Math.max(a.x, b.x);

  const lines: FibLine[] = [];
  for (const level of style.fibLevels) {
    if (!level.enabled || !Number.isFinite(level.value)) continue;
    const price = fibPrice(drawing, level.value);
    const y = layer.priceToY(price);
    if (y === null) continue;
    lines.push({ level, price, y, color: style.oneColor ?? level.color });
  }
  lines.sort((p, q) => p.y - q.y);
  return { left, right, lines };
}

/**
 * Where a drawing's grab handles sit.
 *
 * Shared by the renderer and the hit-test on purpose: if the circle you can see
 * and the circle you can grab were computed separately, they would drift the
 * first time either was adjusted.
 */
export function handlePoints(drawing: Drawing, screen: Screen[], layer?: DrawingLayer): Screen[] {
  // The two ends of the range, pinned to the box's top and bottom corners the
  // way TradingView pins them: the anchors' prices mean nothing here, so a grip
  // floating wherever the click happened to land would only mislead.
  if (drawing.kind === "volume-profile") {
    const frame = layer?.profileFrame(drawing);
    if (!frame) return screen;
    return [
      { x: screen[0].x, y: frame.top },
      { x: screen[1].x, y: frame.bottom },
    ];
  }

  // A label has no grips. Its whole box is the grab target and the outline
  // already says so — a lone circle on one corner only invites a drag that
  // would resize nothing.
  if (drawing.kind === "text") return [];

  if (drawing.kind === "long-position" || drawing.kind === "short-position") {
    const [entry, target, stop] = screen;
    const left = Math.min(entry.x, target.x);
    const right = Math.max(entry.x, target.x);
    // Order matters — the drag code reads these positionally:
    // 0 entry price, 1 target price, 2 stop price, 3 right edge.
    //
    // There is deliberately no fifth handle for the left edge. One used to sit
    // at exactly the entry handle's pixel, so hit-testing always matched entry
    // first and the left edge could never be grabbed at all. Widening from the
    // left is done by dragging the box's vertical edge instead — see hit-test.
    return [
      { x: left, y: entry.y },
      { x: left, y: target.y },
      { x: left, y: stop.y },
      { x: right, y: entry.y },
    ];
  }

  return screen;
}

class DrawingPaneView implements IPrimitivePaneView {
  constructor(private readonly layer: DrawingLayer) {}

  renderer(): IPrimitivePaneRenderer | null {
    return new DrawingRenderer(this.layer);
  }
}

class DrawingRenderer implements IPrimitivePaneRenderer {
  constructor(private readonly layer: DrawingLayer) {}

  draw(target: CanvasRenderingTarget2D): void {
    const state = this.layer.getState();
    const size = this.layer.size();
    if (!size) return;

    target.useBitmapCoordinateSpace(({ context: ctx, horizontalPixelRatio, verticalPixelRatio }) => {
      ctx.save();
      // Draw in CSS pixels and let the transform handle the device ratio, so a
      // 1px line is a hairline on a retina display instead of a fuzzy 2px one.
      ctx.scale(horizontalPixelRatio, verticalPixelRatio);
      ctx.lineJoin = "round";
      ctx.font = FONT;
      ctx.textBaseline = "middle";

      if (state.guide) this.guides(ctx, state.guide, size);

      for (const drawing of state.drawings) {
        this.paint(ctx, drawing, size, drawing.id === state.selectedId, drawing.id === state.hoveredId);
      }
      if (state.draft) this.paint(ctx, state.draft, size, false, false, true);

      ctx.restore();
    });
  }

  private paint(
    ctx: CanvasRenderingContext2D,
    drawing: Drawing,
    size: { width: number; height: number },
    selected: boolean,
    hovered: boolean,
    draft = false,
  ): void {
    const resolved = drawing.points.map((anchor) => this.layer.toScreen(anchor));
    if (resolved.some((point) => point === null)) return;
    const screen = resolved as Screen[];
    const style = styleOf(drawing);

    ctx.strokeStyle = style.line;
    ctx.lineWidth = style.lineWidth + (hovered && !selected ? 0.5 : 0);
    ctx.setLineDash([]);

    switch (drawing.kind) {
      case "rectangle": {
        const [a, b] = screen;
        const right = style.extend ? size.width : Math.max(a.x, b.x);
        const x = style.extendLeft ? 0 : Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        const height = Math.abs(b.y - a.y);

        if (style.showFill) {
          ctx.fillStyle = withAlpha(style.fill, style.fillOpacity);
          ctx.fillRect(x, y, right - x, height);
        }
        // A borderless rectangle is a legitimate look — a zone marked by tint
        // alone — so the outline is skipped rather than drawn transparent.
        if (style.showBorder) ctx.strokeRect(x, y, right - x, height);
        break;
      }

      case "trendline":
        this.trendline(ctx, drawing, screen);
        break;

      case "horizontal-ray":
        // Always runs to the right edge; the anchor is only its start.
        this.line(ctx, screen[0], { x: size.width, y: screen[0].y });
        break;

      case "vertical-line":
        this.line(ctx, { x: screen[0].x, y: 0 }, { x: screen[0].x, y: size.height });
        break;

      case "long-position":
      case "short-position":
        // Labels only while the trade is being worked on. Left permanently on
        // they stack up over the candles and make the chart unreadable, which
        // is exactly why TradingView drops them the moment you click away.
        this.position(ctx, drawing, screen, selected || hovered);
        break;

      case "text":
        this.text(ctx, drawing, screen[0], selected || hovered);
        break;

      case "path":
        this.path(ctx, drawing, screen);
        break;

      case "fib-retracement":
        // Until the swing has some length there is nothing to measure levels
        // from — all of them would sit on one line under the cursor. Show the
        // start grip alone and let the levels open out as the drag does.
        if (draft && Math.hypot(screen[1].x - screen[0].x, screen[1].y - screen[0].y) < 4) {
          this.handles(ctx, [screen[0]]);
          return;
        }
        this.fib(ctx, drawing, screen, size);
        if (draft) {
          this.handles(ctx, screen);
          return;
        }
        break;

      case "volume-profile":
        if (draft) {
          // Still being placed: just the two ends, as full-height lines, and
          // the rubber band between the grips. The profile only appears once
          // the "to" end is let go — recomputing it on every pixel of the drag
          // would only flicker rows that are about to change again.
          this.profileDraft(ctx, screen, size);
          return;
        }
        this.volumeProfile(ctx, drawing, size, selected || hovered);
        break;
    }

    if (selected || hovered) this.handles(ctx, handlePoints(drawing, screen, this.layer));
  }

  /**
   * A free-standing label, anchored by its top-left corner.
   *
   * An empty one still draws: it shows the placeholder inside a dashed box, so
   * placing a label and then clicking away does not look like the click did
   * nothing at all — there is visibly something there to come back and fill in.
   */
  private text(
    ctx: CanvasRenderingContext2D,
    drawing: Drawing,
    origin: Screen,
    active: boolean,
  ): void {
    const box = textBox(drawing, origin);

    ctx.save();
    ctx.font = box.font;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = box.empty ? TEXT_GHOST : styleOf(drawing).line;

    box.lines.forEach((line, i) => {
      ctx.fillText(line, box.x + TEXT_PAD_X, box.y + TEXT_PAD_Y + box.lineHeight * (i + 0.5));
    });

    if (active || box.empty) {
      ctx.strokeStyle = active ? HANDLE_STROKE : TEXT_GHOST;
      ctx.lineWidth = 1;
      ctx.setLineDash(active ? [] : [3, 3]);
      // Half-pixel inset so a 1px outline lands on a pixel instead of across two.
      ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.width - 1, box.height - 1);
    }

    ctx.restore();
  }

  private profileDraft(
    ctx: CanvasRenderingContext2D,
    screen: Screen[],
    size: { width: number; height: number },
  ): void {
    const [a, b] = screen;
    ctx.save();
    ctx.strokeStyle = PROFILE_EDGE;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    this.line(ctx, { x: a.x, y: 0 }, { x: a.x, y: size.height });
    this.line(ctx, { x: b.x, y: 0 }, { x: b.x, y: size.height });
    this.line(ctx, a, b);
    ctx.restore();
    this.handles(ctx, [a, b]);
  }

  /**
   * A fixed range volume profile: rows growing rightwards from the range's
   * left edge, buying volume then selling volume end to end, the value area
   * drawn solid and the rest faint, and the POC across the whole range.
   */
  private volumeProfile(
    ctx: CanvasRenderingContext2D,
    drawing: Drawing,
    size: { width: number; height: number },
    active: boolean,
  ): void {
    const frame = this.layer.profileFrame(drawing);
    if (!frame) return;
    const style = styleOf(drawing);
    const { left, right, top, bottom, profile } = frame;
    const width = Math.max(right - left, 1);

    if (style.showFill) {
      ctx.fillStyle = withAlpha(style.fill, style.fillOpacity);
      ctx.fillRect(left, top, width, bottom - top);
    }

    if (active) {
      ctx.save();
      ctx.strokeStyle = withAlpha(HANDLE_STROKE, 0.6);
      ctx.lineWidth = 1;
      ctx.strokeRect(left + 0.5, top + 0.5, width - 1, bottom - top - 1);
      ctx.restore();
    }

    if (!profile) return;

    const longest = (width * style.profileWidth) / 100;
    for (let x = 0; x < profile.total.length; x++) {
      const y1 = this.layer.priceToY(profile.levels[x + 1]);
      const y2 = this.layer.priceToY(profile.levels[x]);
      if (y1 === null || y2 === null) continue;

      // A one-pixel gap between rows once they are tall enough to spare it,
      // which is what makes them read as rows rather than one solid shape.
      const gap = y2 - y1 > 3 ? 1 : 0;
      const rowTop = y1 + gap / 2;
      const rowHeight = Math.max(y2 - y1 - gap, 0.5);
      const inValue = x >= profile.vaLow && x <= profile.vaHigh;
      const upWidth = (profile.up[x] / profile.maxVolume) * longest;
      const downWidth = (profile.down[x] / profile.maxVolume) * longest;

      ctx.fillStyle = withAlpha(style.upColor, inValue ? 0.7 : 0.3);
      ctx.fillRect(left, rowTop, upWidth, rowHeight);
      ctx.fillStyle = withAlpha(style.downColor, inValue ? 0.7 : 0.3);
      ctx.fillRect(left + upWidth, rowTop, downWidth, rowHeight);
    }

    const pocY = this.layer.priceToY(profile.pocPrice);
    if (pocY === null) return;
    ctx.strokeStyle = style.line;
    ctx.lineWidth = style.lineWidth;
    this.line(ctx, { x: left, y: pocY }, { x: style.extend ? size.width : right, y: pocY });

    if (style.showPocLabel && active) {
      const label = `POC ${profile.pocPrice.toFixed(5)}`;
      ctx.font = FONT;
      pill(ctx, label, (style.extend ? Math.min(size.width - 110, right) : right) + 6, pocY, style.line, "#ffffff");
    }
  }

  /** A polyline through every point in order, with an arrowhead on either
   *  end when asked for. */
  private path(ctx: CanvasRenderingContext2D, drawing: Drawing, screen: Screen[]): void {
    if (screen.length < 2) return;
    const style = styleOf(drawing);

    ctx.save();
    ctx.setLineDash(dashPattern(style.lineStyle, style.lineWidth));
    ctx.beginPath();
    ctx.moveTo(screen[0].x, screen[0].y);
    for (let i = 1; i < screen.length; i++) ctx.lineTo(screen[i].x, screen[i].y);
    ctx.stroke();
    ctx.setLineDash([]);

    if (style.startArrow) arrowHead(ctx, screen[1], screen[0], style.lineWidth);
    if (style.endArrow) arrowHead(ctx, screen[screen.length - 2], screen[screen.length - 1], style.lineWidth);
    ctx.restore();
  }

  /**
   * A fib retracement: a level line per enabled ratio between the swing's two
   * ends, an optional tint between neighbouring levels, the dashed swing line
   * itself, and a label on each level.
   */
  private fib(
    ctx: CanvasRenderingContext2D,
    drawing: Drawing,
    screen: Screen[],
    size: { width: number; height: number },
  ): void {
    const style = styleOf(drawing);
    const { left, right, lines } = fibGeometry(drawing, screen, this.layer, size.width);
    const width = Math.max(right - left, 1);

    ctx.save();

    // Each band takes the colour of the level that closes it from below, which
    // is how TradingView tints them: walking down the swing, colour by colour.
    if (style.showFill) {
      for (let i = 0; i < lines.length - 1; i++) {
        const top = lines[i];
        const bottom = lines[i + 1];
        ctx.fillStyle = withAlpha(bottom.color, style.fillOpacity);
        ctx.fillRect(left, top.y, width, bottom.y - top.y);
      }
    }

    ctx.lineWidth = style.levelsWidth;
    ctx.setLineDash(dashPattern(style.levelsDash, style.levelsWidth));
    for (const line of lines) {
      ctx.strokeStyle = line.color;
      // Half-pixel snap so a 1px level is a crisp hairline, not a grey smear.
      const y = Math.round(line.y) + (style.levelsWidth % 2 ? 0.5 : 0);
      this.line(ctx, { x: left, y }, { x: right, y });
    }

    if (style.showTrendLine) {
      ctx.strokeStyle = style.line;
      ctx.lineWidth = style.lineWidth;
      ctx.setLineDash(dashPattern(style.trendDash, style.lineWidth));
      this.line(ctx, screen[0], screen[1]);
    }
    ctx.setLineDash([]);

    if (style.showLevelLabels || style.showPrices) {
      ctx.font = `${style.fontSize}px ${FONT_STACK}`;
      const gap = 6;
      for (const line of lines) {
        const parts: string[] = [];
        if (style.showLevelLabels) {
          parts.push(
            style.levelFormat === "percent"
              ? `${(line.level.value * 100).toFixed(2)}%`
              : String(line.level.value),
          );
        }
        if (style.showPrices) {
          const price = line.price.toFixed(5);
          parts.push(style.showLevelLabels ? `(${price})` : price);
        }
        const label = parts.join(" ");

        let x: number;
        if (style.labelX === "left") {
          // Outside the levels, unless they run off the edge of the pane.
          ctx.textAlign = left <= gap ? "left" : "right";
          x = left <= gap ? left + gap : left - gap;
        } else if (style.labelX === "center") {
          ctx.textAlign = "center";
          x = left + width / 2;
        } else {
          ctx.textAlign = right >= size.width - gap ? "right" : "left";
          x = right >= size.width - gap ? right - gap : right + gap;
        }

        const offset = style.fontSize * 0.5 + 3;
        const y =
          style.labelY === "top" ? line.y - offset : style.labelY === "bottom" ? line.y + offset : line.y;
        ctx.textBaseline = "middle";
        ctx.fillStyle = line.color;
        ctx.fillText(label, x, y);
      }
      ctx.textAlign = "left";
    }

    ctx.restore();
  }

  /**
   * A line, optionally broken around a label at its midpoint.
   *
   * The gap is cut rather than the text simply drawn on top, so the note stays
   * readable without a plate behind it hiding the candles.
   */
  private trendline(ctx: CanvasRenderingContext2D, drawing: Drawing, screen: Screen[]): void {
    const [a, b] = screen;
    const text = drawing.text?.trim();

    if (!text) {
      this.line(ctx, a, b);
      return;
    }

    const half = ctx.measureText(text).width / 2 + 8;
    const length = Math.hypot(b.x - a.x, b.y - a.y);

    if (length <= half * 2) {
      this.line(ctx, a, b);
    } else {
      const ux = (b.x - a.x) / length;
      const uy = (b.y - a.y) / length;
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      this.line(ctx, a, { x: mid.x - ux * half, y: mid.y - uy * half });
      this.line(ctx, { x: mid.x + ux * half, y: mid.y + uy * half }, b);
    }

    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    ctx.fillStyle = styleOf(drawing).line;
    ctx.textAlign = "center";
    ctx.fillText(text, mid.x, mid.y);
    ctx.textAlign = "left";
  }

  /**
   * The dashed cross that follows a handle being dragged.
   *
   * Full width on purpose: the point of it is to reach back over the candles on
   * the left so a level can be placed against them rather than by eye.
   */
  private guides(
    ctx: CanvasRenderingContext2D,
    at: Screen,
    size: { width: number; height: number },
  ): void {
    ctx.save();
    ctx.strokeStyle = "rgba(150, 156, 170, 0.9)";
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);

    ctx.beginPath();
    ctx.moveTo(0, at.y);
    ctx.lineTo(size.width, at.y);
    ctx.moveTo(at.x, 0);
    ctx.lineTo(at.x, size.height);
    ctx.stroke();

    ctx.restore();
  }

  private line(ctx: CanvasRenderingContext2D, a: Screen, b: Screen): void {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  /**
   * A target box and a stop box meeting at the entry line, labelled the way a
   * position is actually read: distance, percent, pips and money.
   *
   * The colours are the trade's, not the drawing's — green means profit here,
   * so they are configured separately from the line colour.
   */
  private position(
    ctx: CanvasRenderingContext2D,
    drawing: Drawing,
    screen: Screen[],
    showLabels: boolean,
  ): void {
    const [entry, target, stop] = screen;
    const style = styleOf(drawing);
    const left = Math.min(entry.x, target.x);
    const right = Math.max(entry.x, target.x);
    const width = Math.max(right - left, 1);

    const targetBox = { top: Math.min(entry.y, target.y), height: Math.abs(target.y - entry.y) };
    const stopBox = { top: Math.min(entry.y, stop.y), height: Math.abs(stop.y - entry.y) };

    ctx.fillStyle = withAlpha(style.targetColor, 0.22);
    ctx.fillRect(left, targetBox.top, width, targetBox.height);
    ctx.fillStyle = withAlpha(style.stopColor, 0.22);
    ctx.fillRect(left, stopBox.top, width, stopBox.height);

    // No outline on the boxes. The fill already states the extent, and a stroke
    // on top of it only competes with the candles inside.

    // How far the trade has actually got, and which way.
    const reached = this.layer.progress(drawing);
    if (reached) {
      const inProfit =
        drawing.kind === "long-position"
          ? reached.price >= entryAnchorPrice(drawing)
          : reached.price <= entryAnchorPrice(drawing);

      // A second wash over the ground already covered, from the entry out to
      // where price stands. It is what turns the box from a plan into a
      // running commentary — green while the trade is onside, red while it is not.
      ctx.fillStyle = withAlpha(inProfit ? style.targetColor : style.stopColor, 0.2);
      ctx.fillRect(
        left,
        Math.min(entry.y, reached.y),
        Math.min(reached.x, right) - left,
        Math.abs(reached.y - entry.y),
      );

      this.progressArrow(
        ctx,
        { x: left, y: entry.y },
        { x: Math.min(reached.x, right), y: reached.y },
        this.layer.getState().arrowColor,
      );
    }

    // The entry sits on the seam between the boxes and is what the other two
    // are measured from, so it gets its own line.
    ctx.strokeStyle = style.line;
    ctx.lineWidth = style.lineWidth;
    this.line(ctx, { x: left, y: entry.y }, { x: right, y: entry.y });

    if (!showLabels) return;

    const stats = positionStats(drawing);
    if (!stats) return;

    const money = (value: number) =>
      value >= 1000 ? Math.round(value).toLocaleString() : value.toFixed(0);

    const targetText = `Target: ${stats.targetOffset.toFixed(5)} (${stats.targetPercent.toFixed(3)}%) ${stats.targetPips.toFixed(1)}, Amount: ${money(stats.targetAmount)}`;
    // At break even the stop is the entry line, where the summary already sits,
    // so its label steps clear of it on the side away from the target.
    const atBreakEven = drawing.initialStop !== undefined && stats.stopOffset < 1e-9;
    const stopText = atBreakEven ? "Stop: Break even" : `Stop: ${stats.stopOffset.toFixed(5)} (${stats.stopPercent.toFixed(3)}%) ${stats.stopPips.toFixed(1)}, Amount: ${money(stats.stopAmount)}`;

    const targetY = target.y < entry.y ? targetBox.top - 14 : targetBox.top + targetBox.height + 14;
    const stopY = atBreakEven
      ? entry.y + (target.y < entry.y ? 32 : -32)
      : stop.y > entry.y
        ? stopBox.top + stopBox.height + 14
        : stopBox.top - 14;

    pill(ctx, targetText, left, targetY, style.targetColor, "#ffffff");
    pill(ctx, stopText, left, stopY, style.stopColor, "#ffffff");

    // Only once the box can hold it, so a position being dragged out does not
    // flash a label wider than itself — but low enough that a freshly placed
    // one shows its ratio straight away, which is the whole point of the 1:1.
    const ratio = stats.ratio === null ? "—" : stats.ratio.toFixed(2);
    const summary = [
      `Qty: ${Math.round(stats.quantity).toLocaleString()}`,
      `Risk/reward ratio: ${ratio}`,
    ];
    if (width > 96) {
      // Green on a long, red on a short — the summary states which way the
      // trade is facing. Following the entry line instead would leave it grey
      // and say nothing.
      const facing =
        drawing.kind === "long-position" ? style.targetColor : style.stopColor;
      pill(ctx, summary, left + width / 2, entry.y, withAlpha(facing, 0.92), "#ffffff", "center");
    }
  }

  /**
   * Plain rings, the way TradingView draws them.
   *
   * The entry used to carry a crosshair glyph to say "this one moves the
   * trade". It only read as a decoration that could not be grabbed, so it is
   * gone: every handle now looks identical because every handle behaves alike.
   */
  /**
   * A dashed arrow from the entry to wherever price has reached.
   *
   * Deliberately neutral grey and dashed: it is a reading of the candles, not
   * part of the plan the boxes describe, and colouring it would put a third
   * green/red signal into a small space.
   */
  private progressArrow(
    ctx: CanvasRenderingContext2D,
    from: Screen,
    to: Screen,
    colour: string,
  ): void {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    // A trade stopped out on its own first bar draws a short vertical arrow
    // rather than nothing — "it went straight against me" is worth seeing.
    if (length < 3) return;

    ctx.save();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();

    // The head is solid — a dashed arrowhead reads as a smudge at this size.
    ctx.setLineDash([]);
    const angle = Math.atan2(dy, dx);
    const head = 8;
    const spread = 0.42;
    ctx.beginPath();
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - head * Math.cos(angle - spread), to.y - head * Math.sin(angle - spread));
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - head * Math.cos(angle + spread), to.y - head * Math.sin(angle + spread));
    ctx.stroke();
    ctx.restore();
  }

  private handles(ctx: CanvasRenderingContext2D, points: Screen[]): void {
    ctx.strokeStyle = HANDLE_STROKE;
    ctx.lineWidth = 2;
    ctx.fillStyle = "#ffffff";

    for (const point of points) {
      ctx.beginPath();
      ctx.arc(point.x, point.y, HANDLE_RADIUS, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }
}

/** The entry price of a position, which is always its first anchor. */
function entryAnchorPrice(drawing: Drawing): number {
  return drawing.points[0].price;
}

/** A rounded chip behind label text, so it survives a busy candle field. */
/** An open arrowhead at `tip`, pointing away from `from`. */
function arrowHead(ctx: CanvasRenderingContext2D, from: Screen, tip: Screen, width: number): void {
  const length = Math.hypot(tip.x - from.x, tip.y - from.y);
  if (length < 1) return;
  const angle = Math.atan2(tip.y - from.y, tip.x - from.x);
  const size = 7 + width * 2;
  const spread = Math.PI / 7;
  ctx.beginPath();
  ctx.moveTo(tip.x - size * Math.cos(angle - spread), tip.y - size * Math.sin(angle - spread));
  ctx.lineTo(tip.x, tip.y);
  ctx.lineTo(tip.x - size * Math.cos(angle + spread), tip.y - size * Math.sin(angle + spread));
  ctx.stroke();
}

function pill(
  ctx: CanvasRenderingContext2D,
  text: string | string[],
  x: number,
  y: number,
  background: string,
  color: string,
  align: "left" | "center" = "left",
): void {
  const lines = Array.isArray(text) ? text : [text];
  const lineHeight = 15;
  const padX = 7;
  const padY = 4;

  const width = Math.max(...lines.map((line) => ctx.measureText(line).width)) + padX * 2;
  const height = lines.length * lineHeight + padY * 2 - 3;
  const boxX = align === "center" ? x - width / 2 : x;
  const boxY = y - height / 2;

  ctx.fillStyle = background;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, width, height, 4);
  ctx.fill();

  ctx.fillStyle = color;
  ctx.textAlign = align === "center" ? "center" : "left";
  lines.forEach((line, i) => {
    const lineY = boxY + padY + lineHeight / 2 - 1 + i * lineHeight;
    ctx.fillText(line, align === "center" ? x : boxX + padX, lineY);
  });
  ctx.textAlign = "left";
}

/** Hex to rgba, so one colour choice can serve both a stroke and its fill. */
function withAlpha(hex: string, alpha: number): string {
  if (hex.startsWith("rgba")) return hex;
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  const int = Number.parseInt(full, 16);
  if (Number.isNaN(int)) return hex;
  return `rgba(${(int >> 16) & 255}, ${(int >> 8) & 255}, ${int & 255}, ${alpha})`;
}
