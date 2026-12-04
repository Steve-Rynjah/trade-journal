"use client";

import {
  CandlestickSeries,
  createChart,
  CrosshairMode,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type Logical,
  type Time,
} from "lightweight-charts";
import { useCallback, useEffect, useRef } from "react";

import { TIMEFRAME_SECONDS, type Candle, type Timeframe } from "@/lib/backtest/candles";
import type { ChartTheme } from "@/lib/backtest/chart-theme";
import { cursorCss, edgesOnly, type CursorKind } from "@/lib/backtest/cursors";
import {
  logicalToTime,
  newId,
  seedAnchors,
  snapToQuarter,
  ANCHOR_COUNT,
  TOOL_DEFAULTS,
  type Anchor,
  type Drawing,
  type ToolKind,
} from "@/lib/backtest/drawings";
import type { Screen } from "@/lib/backtest/drawings";
import { displayStamp, displayTickMark } from "@/lib/backtest/display-time";
import type { SessionData, SessionSettings } from "@/lib/backtest/session-indicator";
import { DrawingLayer } from "./drawing-layer";
import { SessionLayer } from "./session-layer";
import { hitTest, type Hit } from "./hit-test";

type Props = {
  candles: Candle[];
  timeframe: Timeframe;
  /** The tool armed in the rail, or null when the cursor is just a cursor. */
  activeTool: ToolKind | null;
  onToolUsed: () => void;
  /**
   * The pointer mode in force while no tool is armed.
   *
   * "arrow" makes a whole shape grabbable. "cross" narrows that to its edges,
   * lines and handles: the crosshair then reads straight across the inside of
   * a zone, and a drag from in there pans the chart instead of moving it.
   */
  cursorKind: CursorKind;
  drawings: Drawing[];
  /**
   * `coalesceKey` groups a run of changes into one undo step. A drag reports a
   * new shape on every pointer move; passing the same key throughout means
   * Cmd+Z rewinds the whole gesture rather than one pixel of it.
   */
  onDrawingsChange: (next: Drawing[], coalesceKey?: string) => void;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Double-click opens the style editor for that drawing. */
  onEdit: (id: string) => void;
  /** Saved per-tool styling, applied to the next drawing of that kind. */
  presets: Partial<Record<ToolKind, Partial<Drawing>>>;
  theme: ChartTheme;
  /** The Session Indicator's inputs and styling. */
  sessions: SessionSettings;
  /**
   * Session ranges folded from the *whole* series, not the replayed slice.
   *
   * The layer trims them to the newest visible candle itself. Folding here on
   * every replay tick would re-walk a hundred thousand candles a second.
   */
  sessionData: SessionData;
};

/** What the pointer is currently in the middle of doing. */
type Gesture =
  | { mode: "idle" }
  | {
      mode: "creating";
      draft: Drawing;
      origin: Screen;
      /**
       * Set once the first click of a two-click placement has landed: the far
       * end now follows the pointer with no button held, and the next click
       * fixes it. Only the volume profile places this way — its range usually
       * spans whole sessions, which is a long way to hold a button down.
       */
      awaitingEnd?: boolean;
      /** The second click has landed; commit on its release, whatever its size. */
      final?: boolean;
    }
  | {
      mode: "moving";
      id: string;
      anchor: number | null;
      origin: Anchor[];
      from: Anchor;
      fromScreen: Screen;
      /** Unique to this drag, so the next one starts a fresh undo step. */
      key: string;
    };

export function Chart({
  candles,
  timeframe,
  activeTool,
  onToolUsed,
  cursorKind,
  drawings,
  onDrawingsChange,
  selectedId,
  onSelect,
  onEdit,
  presets,
  theme,
  sessions,
  sessionData,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick", Time> | null>(null);
  const layerRef = useRef<DrawingLayer | null>(null);
  const sessionRef = useRef<SessionLayer | null>(null);
  const gestureRef = useRef<Gesture>({ mode: "idle" });
  /** What the series currently holds, so a replay tick can update one bar. */
  const appliedRef = useRef<{ key: string; length: number } | null>(null);
  /** The first paint frames the data; later ones must not yank the view back. */
  const didFitRef = useRef(false);
  /** Pointer position while a handle is being dragged, for the guide lines. */
  const guideRef = useRef<Screen | null>(null);
  /**
   * Commits the path being placed, or drops it if it has under two points.
   * Set by the pointer effect; the keyboard effect calls it for Enter / Escape.
   */
  const finishPathRef = useRef<() => boolean>(() => false);
  /** When the last path was finished, so its closing double-click does not
   *  also open the settings of the path it just created. */
  const pathDoneAtRef = useRef(0);
  /** The drawing lit up under the cursor, so a mode switch knows to clear it. */
  const hoveredRef = useRef<string | null>(null);
  /** Live theme for the mount-time effect, which binds only once. */
  const themeRef = useRef(theme);
  /** The OHLC readout in the top-left corner, written straight to the DOM. */
  const legendRef = useRef<HTMLDivElement | null>(null);
  /** Index of the candle under the crosshair; null reads the latest one. */
  const legendIndexRef = useRef<number | null>(null);

  // Live values for the pointer handlers, which are bound once and would
  // otherwise capture whatever these were on the first render. Written in an
  // effect rather than during render: the handlers only ever read them in
  // response to input, which cannot happen before the commit that sets them.
  const latest = useRef({ candles, timeframe, activeTool, cursorKind, drawings, selectedId, presets, theme });
  const callbacks = useRef({ onDrawingsChange, onSelect, onToolUsed, onEdit });

  useEffect(() => {
    latest.current = { candles, timeframe, activeTool, cursorKind, drawings, selectedId, presets, theme };
    themeRef.current = theme;
    callbacks.current = { onDrawingsChange, onSelect, onToolUsed, onEdit };
  });

  /** Repaint the drawing layer from whatever the current props say. */
  const sync = useCallback((draft: Drawing | null, hoveredId: string | null = null) => {
    layerRef.current?.update({
      drawings: latest.current.drawings,
      draft,
      selectedId: latest.current.selectedId,
      hoveredId,
      candles: latest.current.candles,
      timeframe: latest.current.timeframe,
      arrowColor: latest.current.theme.positionArrow,
      // Read from the ref, never passed in: dragging a handle re-renders on
      // every move, and that render calls `sync` again — an argument would be
      // dropped on the way through and the guide would flicker out instantly.
      guide: guideRef.current,
    });
  }, []);

  /** Pointer event to an anchor in chart space. */
  const toAnchor = useCallback((event: PointerEvent): Anchor | null => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    const host = hostRef.current;
    if (!chart || !series || !host) return null;

    const rect = host.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    const logical = chart.timeScale().coordinateToLogical(x);
    const price = series.coordinateToPrice(y);
    if (logical === null || price === null) return null;

    return {
      time: logicalToTime(latest.current.candles, logical as number, latest.current.timeframe),
      price,
    };
  }, []);

  /**
   * A starting risk distance for a freshly placed position.
   *
   * Taken from what is actually on screen rather than a fixed pip count: the
   * same constant would be invisible zoomed out and fill the pane zoomed in.
   */
  const defaultRisk = useCallback((): number => {
    const chart = chartRef.current;
    if (!chart) return 0.001;
    const range = chart.priceScale("right").getVisibleRange();
    if (!range) return 0.001;
    // A tenth of the visible range each way, so a fresh 1:1 fills a fifth of
    // the pane — roughly what TradingView gives you, and big enough to grab.
    return Math.abs(range.to - range.from) * 0.1;
  }, []);

  const toScreen = useCallback((event: PointerEvent) => {
    const host = hostRef.current;
    if (!host) return null;
    const rect = host.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }, []);

  // The readout follows the crosshair at mouse-move rate, so it skips React
  // and writes the text itself. Like TradingView: off the bars, it shows the
  // latest candle; the change is measured from the previous candle's close.
  const paintLegend = useCallback(() => {
    const el = legendRef.current;
    if (!el) return;
    const { candles: bars, theme: colors } = latest.current;
    if (bars.length === 0) {
      el.replaceChildren();
      return;
    }
    const at = legendIndexRef.current;
    const index = at === null ? bars.length - 1 : Math.max(0, Math.min(bars.length - 1, at));
    const bar = bars[index];
    const base = index > 0 ? bars[index - 1].close : bar.open;
    const change = bar.close - base;
    const color = bar.close >= bar.open ? colors.upColor : colors.downColor;
    const sign = change > 0 ? "+" : change < 0 ? "\u2212" : "";
    const pct = base === 0 ? 0 : (Math.abs(change) / base) * 100;

    const parts: [string, string][] = [
      ["O", bar.open.toFixed(5)],
      ["H", bar.high.toFixed(5)],
      ["L", bar.low.toFixed(5)],
      ["C", bar.close.toFixed(5)],
      ["", `${sign}${Math.abs(change).toFixed(5)} (${sign}${pct.toFixed(2)}%)`],
    ];
    el.replaceChildren(
      ...parts.map(([label, value]) => {
        const item = document.createElement("span");
        if (label) {
          const tag = document.createElement("span");
          tag.textContent = label;
          tag.style.color = colors.scaleText;
          item.append(tag);
        }
        const num = document.createElement("span");
        num.textContent = value;
        num.style.color = color;
        item.append(num);
        return item;
      }),
    );
  }, []);

  // ---- chart lifecycle -----------------------------------------------------
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const chart = createChart(host, {
      layout: { attributionLogo: false, fontFamily: "Outfit, ui-sans-serif, system-ui, sans-serif" },
      crosshair: { mode: CrosshairMode.Normal },
      // Every timestamp stays real UTC; only what the axis *prints* is shifted
      // into the trading timezone. See lib/backtest/display-time.ts for why.
      localization: { timeFormatter: (time: Time) => displayStamp(time as number) },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: {
        borderVisible: false,
        rightOffset: 12,
        barSpacing: 8,
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (time: Time, tickMarkType: number) =>
          displayTickMark(time as number, tickMarkType),
      },
      // The bars must not slide under the cursor while a shape is being dragged
      // out, so the chart's own drag handling stays off until a gesture ends.
      handleScroll: true,
      handleScale: true,
    });

    const series = chart.addSeries(CandlestickSeries, {
      priceFormat: { type: "price", precision: 5, minMove: 0.00001 },
    });

    // Attached first so it paints first: the indicator is the backdrop the
    // drawings sit on, and a session box over a position box reads as a bug.
    const sessionLayer = new SessionLayer();
    series.attachPrimitive(sessionLayer);

    const layer = new DrawingLayer();
    series.attachPrimitive(layer);

    const onCrosshair = (param: { logical?: Logical; point?: unknown }) => {
      legendIndexRef.current =
        param.point && param.logical !== undefined ? Math.round(param.logical) : null;
      paintLegend();
    };
    chart.subscribeCrosshairMove(onCrosshair);

    chartRef.current = chart;
    seriesRef.current = series;
    layerRef.current = layer;
    sessionRef.current = sessionLayer;
    // This series is empty, so the next data effect must lay down the whole set.
    // Leaving stale bookkeeping here is what makes a remount — React StrictMode
    // performs one in development — feed a single bar into an empty chart.
    appliedRef.current = null;
    didFitRef.current = false;

    // Everything visual now comes from the theme object, so the settings panel
    // and the app's own light/dark switch drive the same code path.
    const applyTheme = () => {
      chart.applyOptions({
        layout: {
          background: { color: themeRef.current.background },
          textColor: themeRef.current.scaleText,
        },
        grid: {
          vertLines: { color: themeRef.current.grid, visible: themeRef.current.showGrid },
          horzLines: { color: themeRef.current.grid, visible: themeRef.current.showGrid },
        },
      });
    };
    applyTheme();
    const themeWatch = new MutationObserver(applyTheme);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    /**
     * Wheel over the price axis scales price, the way TradingView does.
     *
     * lightweight-charts only offers press-and-drag on the axis, which is why a
     * two-finger scroll appeared to do nothing while holding a click and moving
     * worked. Over the chart body the event is left alone so the built-in time
     * zoom still runs.
     */
    const priceScale = chart.priceScale("right");

    const onWheel = (event: WheelEvent) => {
      const rect = host.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;

      // Only over this chart's price axis. Bound on window rather than the
      // container, so the bounds have to be checked by hand.
      const overChart =
        x >= 0 && x <= rect.width && y >= 0 && y <= rect.height;
      if (!overChart || x < chart.timeScale().width()) return;

      // Capture phase and stopPropagation, not just preventDefault: the
      // library binds its own wheel handler to an inner canvas, so by the time
      // a bubbling listener runs it has *already* zoomed the time axis. That is
      // what made a scroll on the price scale zoom the whole chart instead of
      // stretching it vertically.
      event.preventDefault();
      event.stopPropagation();
      const range = priceScale.getVisibleRange();
      if (!range) return;

      // Proportional to how hard the wheel was turned, not a fixed step per
      // event. A trackpad fires a stream of small deltas, and a flat 10% each
      // time made the axis bolt away; this keeps a two-finger drag to roughly a
      // percent per event while a mouse notch still moves usefully far. The
      // clamp stops a flung gesture from jumping a whole screen.
      const intensity = Math.max(-0.12, Math.min(0.12, event.deltaY * 0.0015));
      const factor = Math.exp(intensity);
      const middle = (range.from + range.to) / 2;

      // Auto scale would immediately undo this, so the axis is pinned the
      // moment it is scaled by hand — double-click on the axis resets it.
      priceScale.setAutoScale(false);
      priceScale.setVisibleRange({
        from: middle - (middle - range.from) * factor,
        to: middle + (range.to - middle) * factor,
      });
    };

    // window, in the capture phase: the library binds its own wheel handler to
    // an element inside the container, and a capture listener on the container
    // still was not early enough to stop it — the time axis kept zooming along
    // with the price scale. From window nothing can run before this.
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });

    // ResizeObserver rather than a window listener: the sidebar collapsing
    // changes the chart's width without the window ever resizing.
    const resize = new ResizeObserver(() => {
      chart.applyOptions({ width: host.clientWidth, height: host.clientHeight });
    });
    resize.observe(host);

    return () => {
      chart.unsubscribeCrosshairMove(onCrosshair);
      resize.disconnect();
      themeWatch.disconnect();
      window.removeEventListener("wheel", onWheel, { capture: true });
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      layerRef.current = null;
      sessionRef.current = null;
      appliedRef.current = null;
    };
  }, [paintLegend]);

  // Appearance is applied in its own effect so changing a colour never rebuilds
  // the chart — and never resets the viewport the user has scrolled to.
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;

    chart.applyOptions({
      layout: { background: { color: theme.background }, textColor: theme.scaleText },
      grid: {
        vertLines: { color: theme.grid, visible: theme.showGrid },
        horzLines: { color: theme.grid, visible: theme.showGrid },
      },
      timeScale: {
        rightOffset: theme.rightOffset,
        borderVisible: theme.showScaleLines,
        borderColor: theme.scaleLine,
      },
      rightPriceScale: {
        scaleMargins: { top: theme.marginTop / 100, bottom: theme.marginBottom / 100 },
        borderVisible: theme.showScaleLines,
        borderColor: theme.scaleLine,
      },
    });

    series.applyOptions({
      upColor: theme.upColor,
      downColor: theme.downColor,
      borderVisible: theme.showBorders,
      borderUpColor: theme.upBorder,
      borderDownColor: theme.downBorder,
      wickVisible: theme.showWicks,
      wickUpColor: theme.upWick,
      wickDownColor: theme.downWick,
    });
    paintLegend();
  }, [theme, paintLegend]);

  // ---- data ---------------------------------------------------------------
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;

    const toBar = (c: Candle): CandlestickData<Time> => ({
      time: c.time as Time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
    });

    // Replay advances one candle at a time, and `setData` on every tick would
    // rebuild the whole series — tens of thousands of bars — sixty times a
    // second. When the only thing that moved is the bar still forming, hand the
    // chart that one bar instead; `setData` is kept for the changes that really
    // do replace the series.
    const previous = appliedRef.current;
    const key = `${timeframe}:${candles[0]?.time ?? 0}`;
    const grewByOneAtMost =
      previous !== null &&
      previous.key === key &&
      candles.length >= previous.length &&
      candles.length <= previous.length + 1;

    if (grewByOneAtMost && candles.length > 0) {
      series.update(toBar(candles[candles.length - 1]));
    } else {
      series.setData(candles.map(toBar));
    }

    appliedRef.current = { key, length: candles.length };

    // Frame the view once, when the candles first arrive.
    //
    // Via bar spacing rather than a logical range. `fitContent` would squeeze
    // every bar behind the cursor into the pane — tens of thousands at 5m — and
    // a logical range does not survive the ResizeObserver applying the real
    // width a moment later: the library keeps bar spacing across a resize and
    // recomputes the range, so the view silently widened back out. Bar spacing
    // is the thing it actually preserves, so that is what gets set.
    if (!didFitRef.current && candles.length > 0) {
      const scale = chartRef.current?.timeScale();
      const width = scale?.width() ?? 0;
      if (width > 0) {
        didFitRef.current = true;
        scale?.applyOptions({ barSpacing: Math.max(2, width / VISIBLE_BARS) });
        scale?.scrollToPosition(RIGHT_PADDING_BARS, false);
      }
    }

    sync(null);
    paintLegend();
  }, [candles, timeframe, sync, paintLegend]);

  useEffect(() => {
    sync(gestureRef.current.mode === "creating" ? gestureRef.current.draft : null);
  }, [drawings, selectedId, timeframe, sync]);

  // The indicator gets its own effect: it depends on the candles and the
  // settings, and nothing about it should rebuild the chart or the drawings.
  useEffect(() => {
    sessionRef.current?.update({
      data: sessionData,
      settings: sessions,
      candles,
      timeframe,
      cutoff: candles.length > 0 ? candles[candles.length - 1].time : 0,
    });
  }, [sessionData, sessions, candles, timeframe]);

  // ---- pointer interaction ------------------------------------------------
  useEffect(() => {
    const overlay = overlayRef.current;
    const host = hostRef.current;
    if (!overlay || !host) return;

    /**
     * The overlay only swallows events when it has a reason to.
     *
     * With it transparent to the pointer, the chart gets the drag and pans as
     * normal; the moment the cursor is over a drawing or a tool is armed, it
     * takes over so the chart cannot pan out from under the gesture.
     */
    const setCapturing = (capturing: boolean, cursor: string) => {
      overlay.style.pointerEvents = capturing ? "auto" : "none";
      overlay.style.cursor = cursor;
    };

    const hover = (event: PointerEvent) => {
      if (gestureRef.current.mode !== "idle") return;

      if (latest.current.activeTool) {
        setCapturing(true, "crosshair");
        // The overlay now owns the pointer, so the chart's crosshair — and its
        // day-and-time chip — has gone. The layer stands in for both.
        guideRef.current = toScreen(event);
        sync(null);
        return;
      }

      const layer = layerRef.current;
      const point = toScreen(event);
      if (!layer || !point) return;

      const edges = edgesOnly(latest.current.cursorKind);
      const hit = hitTest(layer, latest.current.drawings, point, edges);
      setCapturing(hit !== null, cursorFor(hit, edges));

      // Repainted on every move, not only when the hovered shape changes: the
      // layer is also redrawn by the replay tick, which paints no highlight,
      // and a memoised hover would leave the shape under the cursor dark until
      // the pointer left it and came back.
      hoveredRef.current = hit?.drawing.id ?? null;
      sync(null, hoveredRef.current);
    };

    const finishPath = (): boolean => {
      const gesture = gestureRef.current;
      if (gesture.mode !== "creating" || gesture.draft.kind !== "path") return false;

      // The last point is the leg still following the pointer, not a click.
      const points = gesture.draft.points.slice(0, -1);
      gestureRef.current = { mode: "idle" };
      guideRef.current = null;
      pathDoneAtRef.current = performance.now();

      if (points.length >= 2) {
        const committed = { ...gesture.draft, points };
        callbacks.current.onDrawingsChange([...latest.current.drawings, committed]);
        callbacks.current.onSelect(committed.id);
      }
      callbacks.current.onToolUsed();
      setCapturing(false, "default");
      sync(null);
      return true;
    };
    finishPathRef.current = finishPath;

    const down = (event: PointerEvent) => {
      const anchor = toAnchor(event);
      const layer = layerRef.current;
      const point = toScreen(event);
      if (!anchor || !layer || !point) return;

      const tool = latest.current.activeTool;
      const pending = gestureRef.current;

      // A path being placed: each click fixes a point and starts the next leg.
      // A double-click, or a click back on the last point, finishes it.
      if (pending.mode === "creating" && pending.awaitingEnd && pending.draft.kind === "path") {
        const fixed = pending.draft.points.slice(0, -1);
        const lastFixed = layer.toScreen(fixed[fixed.length - 1]);
        const onLast = lastFixed !== null && Math.hypot(point.x - lastFixed.x, point.y - lastFixed.y) < 5;
        if (event.detail >= 2 || onLast) {
          finishPath();
          return;
        }
        const draft = { ...pending.draft, points: [...fixed, anchor, anchor] };
        gestureRef.current = { ...pending, draft };
        guideRef.current = point;
        sync(draft);
        return;
      }

      // The second click of a two-click placement: fix the far end here and
      // commit when the button comes back up.
      if (pending.mode === "creating" && pending.awaitingEnd) {
        const draft = {
          ...pending.draft,
          points: seedAnchors(pending.draft.kind, pending.draft.points[0], anchor, defaultRisk()),
        };
        gestureRef.current = { mode: "creating", draft, origin: pending.origin, final: true };
        overlay.setPointerCapture(event.pointerId);
        guideRef.current = point;
        sync(draft);
        return;
      }

      if (tool) {
        const preset = TOOL_DEFAULTS[tool];
        const draft: Drawing = {
          id: newId(),
          kind: tool,
          points: seedAnchors(tool, anchor, anchor, defaultRisk()),
          color: preset.color,
          lineWidth: preset.lineWidth,
          ...(latest.current.presets[tool] ?? {}),
        };
        gestureRef.current = { mode: "creating", draft, origin: point };
        overlay.setPointerCapture(event.pointerId);
        guideRef.current = point;
        sync(draft);
        return;
      }

      const hit = hitTest(
        layer,
        latest.current.drawings,
        point,
        edgesOnly(latest.current.cursorKind),
      );
      if (!hit) {
        callbacks.current.onSelect(null);
        setCapturing(false, "default");
        return;
      }

      callbacks.current.onSelect(hit.drawing.id);
      gestureRef.current = {
        mode: "moving",
        id: hit.drawing.id,
        anchor: hit.anchor,
        origin: hit.drawing.points.map((p) => ({ ...p })),
        from: anchor,
        fromScreen: point,
        key: `move:${hit.drawing.id}:${event.timeStamp}`,
      };
      overlay.setPointerCapture(event.pointerId);
    };

    const move = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (gesture.mode === "idle") {
        hover(event);
        return;
      }

      const anchor = toAnchor(event);
      const point = toScreen(event);
      if (!anchor) return;

      if (gesture.mode === "creating" && gesture.draft.kind === "path") {
        const draft = {
          ...gesture.draft,
          points: [...gesture.draft.points.slice(0, -1), anchor],
        };
        gestureRef.current = { ...gesture, draft };
        guideRef.current = point;
        sync(draft);
        return;
      }

      if (gesture.mode === "creating") {
        const start = gesture.draft.points[0];
        // Shift pins a trend line to the nearest quarter turn — a level or a
        // divider, never "almost" one.
        const end =
          event.shiftKey && gesture.draft.kind === "trendline" && point
            ? snapToQuarter(start, anchor, {
                dx: point.x - gesture.origin.x,
                dy: point.y - gesture.origin.y,
              })
            : anchor;

        const draft = {
          ...gesture.draft,
          points: seedAnchors(gesture.draft.kind, start, end, defaultRisk()),
        };
        gestureRef.current = { ...gesture, draft };
        guideRef.current = point;
        sync(draft);
        return;
      }

      // Only for a handle drag. Moving the whole shape needs no guide — there
      // is no single level being placed.
      guideRef.current = gesture.anchor !== null ? point : null;

      const next = latest.current.drawings.map((drawing) => {
        if (drawing.id !== gesture.id) return drawing;

        if (gesture.anchor === null) {
          // Whole-shape drag: shift every anchor by the same delta so the shape
          // keeps its proportions instead of shearing.
          const dt = anchor.time - gesture.from.time;
          const dp = anchor.price - gesture.from.price;
          return {
            ...drawing,
            points: gesture.origin.map((p) => ({ time: p.time + dt, price: p.price + dp })),
          };
        }

        const points = gesture.origin.map((p) => ({ ...p }));

        if (drawing.kind === "long-position" || drawing.kind === "short-position") {
          // One candle of the current timeframe: the narrowest a box may get.
          const minSpan = TIMEFRAME_SECONDS[latest.current.timeframe];
          // The four handles are semantic, not positional: three of them move a
          // single price and the fourth only widens the box. Letting any of them
          // write a time as well is what would shear the shape apart.
          switch (gesture.anchor) {
            case 0:
              // Entry moves in both axes: dragging it sideways is how the box's
              // left edge is pulled back across the chart, which is the one
              // thing the three left-hand grips could not do.
              points[0] = {
                price: anchor.price,
                time: Math.min(anchor.time, points[1].time - minSpan),
              };
              break;
            case 1:
              points[1] = { ...points[1], price: anchor.price };
              break;
            case 2:
              points[2] = { ...points[2], price: anchor.price };
              break;
            case 3:
              // Clamped so the right edge cannot be dragged past the left one.
              // Letting them swap silently reverses which handle is which, and
              // the "right" grip then starts widening the box leftwards.
              points[1] = { ...points[1], time: Math.max(anchor.time, points[0].time + minSpan) };
              break;
            case 4:
              // The left edge carries entry and stop with it, so the box slides
              // open from that side instead of detaching from its own levels.
              points[0] = { ...points[0], time: Math.min(anchor.time, points[1].time - minSpan) };
              break;
          }
          // Entry and stop share the left edge by definition.
          points[2] = { ...points[2], time: points[0].time };
          return { ...drawing, points };
        }

        points[gesture.anchor] =
          event.shiftKey && drawing.kind === "trendline"
            ? snapToQuarter(points[gesture.anchor === 0 ? 1 : 0], anchor, {
                dx: point ? point.x - gesture.fromScreen.x : 0,
                dy: point ? point.y - gesture.fromScreen.y : 0,
              })
            : anchor;
        return { ...drawing, points };
      });

      callbacks.current.onDrawingsChange(next, gesture.key);
    };

    const up = (event: PointerEvent) => {
      const gesture = gestureRef.current;
      if (overlay.hasPointerCapture(event.pointerId)) overlay.releasePointerCapture(event.pointerId);

      // The pointerup that follows a pointercancel, or a stray release while
      // the far end is still being chosen, changes nothing.
      if (gesture.mode === "creating" && gesture.awaitingEnd) return;

      // A path never commits on a release: the first click (or drag) fixes
      // its opening leg, and it stays open for more points until finished.
      if (gesture.mode === "creating" && gesture.draft.kind === "path") {
        const released = toScreen(event);
        const dragged =
          released !== null &&
          Math.hypot(released.x - gesture.origin.x, released.y - gesture.origin.y) >= 4;
        const points = gesture.draft.points;
        const draft = dragged
          ? { ...gesture.draft, points: [...points, points[points.length - 1]] }
          : gesture.draft;
        gestureRef.current = { ...gesture, draft, awaitingEnd: true };
        guideRef.current = released;
        sync(draft);
        return;
      }

      if (gesture.mode === "creating") {
        const draft = gesture.draft;
        const [first] = draft.points;
        const last = draft.points[draft.points.length - 1];

        // A profile clicked rather than dragged waits for its "to" click, so
        // Asia open to New York open is two clicks — not a drag across half a
        // day, and not a default-width box that then has to be stretched.
        //
        // A fib works the same way: a bare press used to commit a default-size
        // swing that then had to be dragged again. Now a press-drag-release
        // places it in one motion, and a click waits for the second point.
        const released = toScreen(event);
        const fibClicked =
          draft.kind === "fib-retracement" &&
          (!released ||
            Math.hypot(released.x - gesture.origin.x, released.y - gesture.origin.y) < 4);
        if (
          !gesture.final &&
          ((draft.kind === "volume-profile" && first.time === last.time) || fibClicked)
        ) {
          gestureRef.current = { ...gesture, awaitingEnd: true };
          guideRef.current = toScreen(event);
          sync(draft);
          return;
        }
      }

      gestureRef.current = { mode: "idle" };
      guideRef.current = null;

      if (gesture.mode === "creating") {
        const draft = gesture.draft;
        const [first] = draft.points;
        const last = draft.points[draft.points.length - 1];

        // A click with no drag would commit a zero-size shape that is
        // impossible to grab again, so give it a default width. Positions count
        // as degenerate on width alone — their height is seeded, not dragged.
        const isPosition =
          draft.kind === "long-position" || draft.kind === "short-position";
        const degenerate = isPosition
          ? first.time === last.time
          : ANCHOR_COUNT[draft.kind] === 2 && first.time === last.time && first.price === last.price;
        const committed = degenerate
          ? withDefaultSpan(draft, latest.current, defaultRisk())
          : draft;

        callbacks.current.onDrawingsChange([...latest.current.drawings, committed]);
        callbacks.current.onSelect(committed.id);
        callbacks.current.onToolUsed();
        // A label placed and left blank says nothing, so placing one opens its
        // editor straight away with the caret already in the box — the click
        // and the typing are one motion.
        if (committed.kind === "text") callbacks.current.onEdit(committed.id);
      }

      setCapturing(false, "default");
      sync(null);
    };

    /**
     * A click on bare chart clears the selection.
     *
     * It has to live on the host, not the overlay: over empty chart the overlay
     * is transparent to the pointer so the chart can pan, which means a click
     * out there never reached the overlay's own handler and the selected
     * position kept its labels forever.
     */
    const clickAway = (event: MouseEvent) => {
      if (gestureRef.current.mode !== "idle") return;

      const layer = layerRef.current;
      const host_ = hostRef.current;
      if (!layer || !host_ || latest.current.activeTool) return;

      const chart = chartRef.current;
      if (!chart) return;

      const rect = host_.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      // A click on the price axis is a scale gesture, not a deselection.
      if (point.x > chart.timeScale().width()) return;

      // A click that lands inside a zone rather than on its edge counts as
      // empty chart in Cross mode, and clears the selection with it.
      const hit = hitTest(
        layer,
        latest.current.drawings,
        point,
        edgesOnly(latest.current.cursorKind),
      );
      if (!hit) callbacks.current.onSelect(null);
    };

    const doubleClick = (event: MouseEvent) => {
      // The double-click that finished a path is not a request to edit it.
      if (performance.now() - pathDoneAtRef.current < 500) return;
      const layer = layerRef.current;
      const host_ = hostRef.current;
      if (!layer || !host_) return;

      const rect = host_.getBoundingClientRect();
      const hit = hitTest(
        layer,
        latest.current.drawings,
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        edgesOnly(latest.current.cursorKind),
      );
      if (!hit) return;

      event.preventDefault();
      callbacks.current.onSelect(hit.drawing.id);
      callbacks.current.onEdit(hit.drawing.id);
    };

    /**
     * Hand the wheel back to the chart.
     *
     * While the cursor is over a drawing the overlay takes pointer events so
     * the shape can be grabbed — but that also swallowed the wheel, so the
     * chart froze whenever the mouse happened to be over a marked-up zone.
     * Re-dispatching onto a chart canvas puts the zoom back without giving up
     * the drag.
     */
    const forwardWheel = (event: WheelEvent) => {
      const canvas = host.querySelector("canvas");
      if (!canvas) return;

      event.preventDefault();
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          deltaMode: event.deltaMode,
          clientX: event.clientX,
          clientY: event.clientY,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    /** The stand-in crosshair goes when the pointer leaves, as the real one does. */
    const leave = () => {
      if (gestureRef.current.mode !== "idle" || guideRef.current === null) return;
      guideRef.current = null;
      sync(null, hoveredRef.current);
    };

    overlay.addEventListener("pointerleave", leave);
    overlay.addEventListener("wheel", forwardWheel, { passive: false });
    host.addEventListener("pointermove", hover);
    host.addEventListener("click", clickAway);
    host.addEventListener("dblclick", doubleClick);
    overlay.addEventListener("pointerdown", down);
    overlay.addEventListener("dblclick", doubleClick);
    overlay.addEventListener("pointermove", move);
    overlay.addEventListener("pointerup", up);
    overlay.addEventListener("pointercancel", up);

    return () => {
      overlay.removeEventListener("pointerleave", leave);
      overlay.removeEventListener("wheel", forwardWheel);
      host.removeEventListener("pointermove", hover);
      host.removeEventListener("click", clickAway);
      host.removeEventListener("dblclick", doubleClick);
      overlay.removeEventListener("pointerdown", down);
      overlay.removeEventListener("dblclick", doubleClick);
      overlay.removeEventListener("pointermove", move);
      overlay.removeEventListener("pointerup", up);
      overlay.removeEventListener("pointercancel", up);
    };
  }, [sync, toAnchor, toScreen, defaultRisk]);

  // Arming a tool — or switching pointer mode — should change the cursor
  // immediately, before any movement.
  useEffect(() => {
    const overlay = overlayRef.current;
    const host = hostRef.current;

    // Switching tools — or switching this one off — between the two clicks of
    // a profile abandons it, or it would commit on whatever is clicked next.
    const pending = gestureRef.current;
    if (pending.mode === "creating" && pending.awaitingEnd && activeTool !== pending.draft.kind) {
      gestureRef.current = { mode: "idle" };
      guideRef.current = null;
      sync(null);
    }

    // The pane's own cursor, which is what shows while the overlay is
    // transparent: that is every moment except a live gesture or a hover over
    // a grabbable shape.
    if (host) host.style.cursor = activeTool ? "crosshair" : cursorCss(cursorKind);

    if (!overlay) return;
    if (activeTool) {
      overlay.style.pointerEvents = "auto";
      overlay.style.cursor = "crosshair";
    } else if (gestureRef.current.mode === "idle") {
      overlay.style.pointerEvents = "none";
      overlay.style.cursor = "default";
      // The chart's own crosshair takes over again; the stand-in must go.
      if (guideRef.current !== null) {
        guideRef.current = null;
        sync(null, hoveredRef.current);
      }
      // Leaving arrow mode with a shape lit up would strand the highlight.
      if (hoveredRef.current !== null) {
        hoveredRef.current = null;
        sync(null, null);
      }
    }
  }, [activeTool, cursorKind, sync]);

  // ---- keyboard -----------------------------------------------------------
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

      // Enter — or Escape — finishes a path with the points placed so far.
      if ((event.key === "Enter" || event.key === "Escape") && finishPathRef.current()) {
        event.preventDefault();
        return;
      }

      if (event.key === "Escape") {
        // Escape abandons a half-placed shape as well as disarming the tool.
        if (gestureRef.current.mode === "creating") {
          gestureRef.current = { mode: "idle" };
          guideRef.current = null;
          sync(null);
        }
        callbacks.current.onToolUsed();
        callbacks.current.onSelect(null);
        return;
      }

      if ((event.key === "Delete" || event.key === "Backspace") && latest.current.selectedId) {
        event.preventDefault();
        callbacks.current.onDrawingsChange(
          latest.current.drawings.filter((d) => d.id !== latest.current.selectedId),
        );
        callbacks.current.onSelect(null);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  },[sync]);

  return (
    <div className="relative h-full w-full">
      <div ref={hostRef} className="h-full w-full" />
      {/* z-index is load-bearing, not decoration: lightweight-charts stacks its
          own canvases at z-index 1 and 2, and a positioned sibling left at
          `auto` paints *underneath* them however late it appears in the DOM.
          Without this the overlay never receives a pointer event and every
          drawing tool silently does nothing. */}
      <div
        ref={overlayRef}
        className="absolute inset-0 z-10"
        style={{ pointerEvents: "none" }}
      />
      <div
        ref={legendRef}
        className="pointer-events-none absolute left-3 top-2 z-20 flex flex-wrap gap-x-2.5 font-mono text-xs tabular-nums"
      />
    </div>
  );
}

/**
 * Gives a click-without-drag a shape you can actually see and grab.
 *
 * `risk` matters here as much as the width: without it a tapped position seeds
 * a zero-height box, and every label reads 0.00000 with an undefined ratio.
 */
function withDefaultSpan(
  draft: Drawing,
  ctx: { candles: Candle[]; timeframe: Timeframe },
  risk: number,
): Drawing {
  const start = draft.points[0];
  const span = ctx.candles.length > 1 ? ctx.candles[1].time - ctx.candles[0].time : 3600;
  const end: Anchor = { time: start.time + span * 34, price: start.price * 0.999 };
  return { ...draft, points: seedAnchors(draft.kind, start, end, risk) };
}

export type { Logical };

/** Roughly what TradingView opens on: enough bars to read, not a wall of them. */
/**
 * Bars framed on first paint.
 *
 * TradingView opens on roughly this many; fewer makes the candles fat and the
 * chart feel zoomed into nothing, more turns them back into a hairline smear.
 */
const VISIBLE_BARS = 240;
/** Breathing room to the right of the last bar, in bars. */
const RIGHT_PADDING_BARS = 12;

/**
 * What the pointer should look like over a given hit.
 *
 * `edges` is the Cross mode, where the arrow carries the whole signal: the
 * pointer is a crosshair everywhere else, so becoming an arrow is what says
 * this edge — unlike the fill two pixels away — will answer a click. Leaving
 * the crosshair up there would have said nothing at all.
 */
function cursorFor(hit: Hit | null, edges: boolean): string {
  if (!hit) return "default";

  const position = hit.drawing.kind === "long-position" || hit.drawing.kind === "short-position";

  // The directional grips survive both modes: which way a border is about to
  // slide is worth more than which mode you are in.
  if (position && (hit.anchor === 3 || hit.anchor === 4)) return "ew-resize";
  if (position && (hit.anchor === 1 || hit.anchor === 2)) return "ns-resize";
  // A profile's grips only move the range's ends in time.
  if (hit.drawing.kind === "volume-profile" && hit.anchor !== null) return "ew-resize";

  if (edges) return "default";
  if (hit.anchor === null) return "move";

  // Crosshair over a grab point, never the hand: the hand suggests "click to
  // follow", when what is about to happen is a precise drag.
  return "crosshair";
}
