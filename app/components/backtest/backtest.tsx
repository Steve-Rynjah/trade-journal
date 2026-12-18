"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { createTrade } from "@/app/actions";
import { saveSessionProgress, type SetsResult } from "@/app/backtest-actions";
import { EMPTY_FORM_STATE } from "@/lib/form-state";
import { MONTHS, formatAccountSize, versionLabel } from "@/lib/stats";
import { SESSIONS, SETUPS } from "@/lib/types";
import {
  canBreakEven,
  displayIsoDate,
  isPosition,
  levelsOf,
  newTicket,
  ratioFor,
  resultOf,
  scanForExit,
  stampMovedStop,
  type Ticket,
} from "@/lib/backtest/trade-ticket";
import { TradePanel, formatPnl, ticketPnl, type PanelActions } from "./trade-panel";
import {
  TIMEFRAMES,
  BASE_SECONDS,
  aggregate,
  decodeCandles,
  sliceAt,
  type Candle,
  type Series,
  type Timeframe,
} from "@/lib/backtest/candles";
import { newId, type Drawing, type ToolKind } from "@/lib/backtest/drawings";
import { useHistory } from "@/lib/backtest/history";
import { styleFrom, type DrawingSet, type StylePreset } from "@/lib/backtest/sets";
import type { BacktestSession } from "@/lib/backtest/sessions";
import { DARK_THEME, loadTheme, saveTheme, type ChartTheme } from "@/lib/backtest/chart-theme";
import { DEFAULT_CURSOR, loadCursor, saveCursor, type CursorKind } from "@/lib/backtest/cursors";
import {
  DEFAULT_SESSION_SETTINGS,
  SESSION_KEYS,
  SESSION_LABEL,
  computeSessions,
  loadSessionSettings,
  nextSessionIndex,
  sessionCloseBefore,
  SKIP_STOPS_AT_CLOSE_OF,
  saveSessionSettings,
  type SessionKey,
  type SessionSettings,
} from "@/lib/backtest/session-indicator";
import { displayClock, displayDate } from "@/lib/backtest/display-time";
import { ChartSettings } from "./chart-settings";
import { IntervalDialog } from "./interval-dialog";
import { SessionMenu } from "./session-menu";
import { SessionSettingsPanel } from "./session-settings";
import { StylePalette } from "./style-palette";
import { Chart } from "./chart";
import { ReplayBar, type Speed } from "./replay-bar";
import { DrawingToolbar } from "./drawing-toolbar";
import { StyleEditor } from "./style-editor";
import { ToolRail } from "./tool-rail";

/**
 * Folded series, remembered per base array.
 *
 * Folding ~600k one-minute candles is quick but not free, and the timeframe buttons would
 * pay for it on every click otherwise. A module-level WeakMap rather than a ref
 * because this is a pure function of the data, not part of any render: when the
 * candles are replaced the cache for the old array becomes collectable on its own.
 */
const folds = new WeakMap<Candle[], Map<Timeframe, Series>>();

function foldCached(base: Candle[], timeframe: Timeframe): Series {
  let perTimeframe = folds.get(base);
  if (!perTimeframe) {
    perTimeframe = new Map<Timeframe, Series>();
    folds.set(base, perTimeframe);
  }
  const hit = perTimeframe.get(timeframe);
  if (hit) return hit;

  const built = aggregate(base, timeframe);
  perTimeframe.set(timeframe, built);
  return built;
}

/** First index at or after `time`. */
function indexAtTime(base: Candle[], time: number): number {
  let low = 0;
  let high = base.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (base[mid].time < time) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * The candle files, finest first. The 1-minute file is what a 1m replay step
 * needs; the 5-minute one is the fallback while it has not been ingested yet,
 * so the chart still opens — a 1m step then moves one 5-minute bar.
 */
const DATA_FILES = [
  { url: "/data/eurusd_m1.bin", seconds: BASE_SECONDS },
  { url: "/data/eurusd_m5.bin", seconds: 300 },
] as const;

async function loadCandleFile(): Promise<{ buffer: ArrayBuffer; seconds: number }> {
  let last = "no candle file";
  for (const file of DATA_FILES) {
    const response = await fetch(file.url);
    if (response.ok) return { buffer: await response.arrayBuffer(), seconds: file.seconds };
    last = `${response.status} ${response.statusText}`;
  }
  throw new Error(last);
}
const SAVE_DEBOUNCE_MS = 900;

export function Backtest({ session, sets: initialSets }: { session: BacktestSession; sets: SetsResult }) {
  const router = useRouter();
  const [base, setBase] = useState<Candle[] | null>(null);
  /** Seconds per bar in whichever candle file loaded. */
  const [baseSeconds, setBaseSeconds] = useState<number>(BASE_SECONDS);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [timeframe, setTimeframe] = useState<Timeframe>(session.timeframe);

  /**
   * Markup, with an undo stack behind it.
   *
   * `setDrawings` is the history's commit, so every existing call site — the
   * chart's drags, the toolbar, the style editor, Clear All — becomes an
   * undoable step for free. The optional second argument groups a continuous
   * gesture into one step; see `useHistory`.
   */
  const {
    value: drawings,
    commit: setDrawings,
    undo,
    redo,
    canUndo,
    canRedo,
  } = useHistory<Drawing[]>(session.drawings);
  const [activeTool, setActiveTool] = useState<ToolKind | null>(null);
  /**
   * Pointer mode, remembered in the browser the way the theme is.
   *
   * Server-rendered as the default: it only ever reaches the chart through an
   * effect, so a different value on the client cannot mismatch the markup.
   */
  const [cursorKind, setCursorKind] = useState<CursorKind>(() =>
    typeof window === "undefined" ? DEFAULT_CURSOR : loadCursor(),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const [sets, setSets] = useState<DrawingSet[]>(initialSets.ok ? initialSets.sets : []);
  const [setsError, setSetsError] = useState<string | null>(
    initialSets.ok ? null : initialSets.error,
  );

  /**
   * Chart appearance, read from storage on the first client render.
   *
   * The server has no localStorage, so it falls back to the dark palette. That
   * cannot cause a hydration mismatch: the theme only ever reaches the chart
   * through `applyOptions` inside an effect, never into rendered markup.
   */
  const [theme, setTheme] = useState<ChartTheme>(() =>
    typeof window === "undefined"
      ? DARK_THEME
      : loadTheme(document.documentElement.classList.contains("dark")),
  );
  const [themeOpen, setThemeOpen] = useState(false);

  /** Session Indicator inputs, remembered in the browser next to the theme. */
  const [sessionSettings, setSessionSettings] = useState<SessionSettings>(() =>
    typeof window === "undefined" ? DEFAULT_SESSION_SETTINGS : loadSessionSettings(),
  );
  const [sessionsOpen, setSessionsOpen] = useState(false);

  /** Text in the type-an-interval box, or null when it is not open. */
  const [intervalText, setIntervalText] = useState<string | null>(null);

  /** Per-tool styling chosen from the rail, applied to the next shape drawn. */
  const [presets, setPresets] = useState<Partial<Record<ToolKind, StylePreset>>>({});

  /** Position in the 1-minute base array. Null until the candles are in. */
  const [cursor, setCursor] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [stepSeconds, setStepSeconds] = useState(session.stepSeconds);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "error">("idle");

  // ---- the trade panel ------------------------------------------------------
  /** What every trade in this session risks a share of. */
  const account = session.balance > 0 ? session.balance : 5_000;

  /**
   * New positions are drawn on the session's account, so the box's own Amount
   * labels and the trade panel agree on the money.
   */
  const toolPresets = useMemo(
    () => ({
      ...presets,
      "long-position": { ...presets["long-position"], accountSize: account },
      "short-position": { ...presets["short-position"], accountSize: account },
    }),
    [presets, account],
  );

  /** The right-hand trade panel, opened from the header or by placing a position. */
  const [panelOpen, setPanelOpen] = useState(false);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [ticketBusy, setTicketBusy] = useState(false);
  const [ticketNotice, setTicketNotice] = useState<string | null>(null);
  const [ticketError, setTicketError] = useState<string | null>(null);
  /**
   * Positions that already existed, so only a box placed *now* starts a ticket —
   * not every one loaded with the session, nor one brought back by undo.
   */
  const seenPositions = useRef<Set<string> | null>(null);
  if (seenPositions.current === null) {
    seenPositions.current = new Set(session.drawings.filter(isPosition).map((d) => d.id));
  }
  /** Latest ticket and cursor, for the replay timer and keys to read between renders. */
  const ticketRef = useRef<Ticket | null>(null);
  const cursorRef = useRef<number | null>(null);

  /**
   * Move the replay to `next`, watching the live trade on the way.
   *
   * Every way the cursor moves — play, the arrow keys, the step buttons, skip
   * to session — comes through here. A step can cross several one-minute bars,
   * so the whole stretch since the last check is scanned, and on a hit the
   * replay is put back on the bar that did it: the chart stops where the trade
   * ended, not a step past it.
   */
  const settle = useCallback(
    (next: number) => {
      const open = ticketRef.current;
      cursorRef.current = next;

      if (base && open && open.stage === "open" && next > open.checkedTo) {
        const { target, stop } = open.levels;
        const hit = scanForExit(base, open.checkedTo, next, open.direction, target, stop);
        const updated: Ticket = !hit
          ? { ...open, checkedTo: next }
          : hit.reason === "SL"
            ? {
                ...open,
                checkedTo: hit.index,
                stage: "closed",
                exit: { price: hit.price, time: base[hit.index].time, reason: "SL" },
              }
            : { ...open, checkedTo: hit.index, stage: "tp-hit" };
        ticketRef.current = updated;
        setTicket(updated);

        if (hit) {
          cursorRef.current = hit.index;
          setPlaying(false);
          setCursor(hit.index);
          return;
        }
      }
      setCursor(next);
    },
    [base],
  );

  useEffect(() => {
    let cancelled = false;

    loadCandleFile()
      .then(({ buffer, seconds }) => {
        if (cancelled) return;
        setBaseSeconds(seconds);
        const candles = decodeCandles(buffer);
        setBase(candles);
        // Open exactly where the session left off — that is the whole point of
        // saving the cursor.
        setCursor(indexAtTime(candles, session.cursorTime));
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setLoadError(
          cause instanceof Error
            ? `Could not load candles (${cause.message}). Run: node scripts/ingest-eurusd.mjs`
            : "Could not load candles.",
        );
      });

    return () => {
      cancelled = true;
    };
  }, [session.cursorTime]);

  const series = useMemo(() => (base ? foldCached(base, timeframe) : null), [base, timeframe]);

  /** 1-minute bars covered by one replay step. At least one, always. */
  const stride = Math.max(1, Math.round(stepSeconds / baseSeconds));

  const candles = useMemo(() => {
    if (!series || !base || cursor === null) return [];
    return sliceAt(series, base, cursor);
  }, [series, base, cursor]);

  /**
   * Session ranges for the whole series, not the replayed slice.
   *
   * Deliberately folded from `series.candles` rather than the sliced `candles`:
   * this walks every bar, and hanging it off the slice would redo that on every
   * replay tick. The chart layer trims the result to the cursor, so nothing
   * ahead of the replay is ever drawn.
   */
  const sessionData = useMemo(
    () =>
      series
        ? computeSessions(series.candles, sessionSettings, timeframe)
        : computeSessions([], sessionSettings, timeframe),
    [series, sessionSettings, timeframe],
  );

  const moveCursor = useCallback(
    (next: number) => {
      if (!base) return;
      const clamped = Math.max(0, Math.min(next, base.length - 1));
      settle(clamped);
      if (clamped >= base.length - 1) setPlaying(false);
    },
    [base, settle],
  );

  /**
   * Where each session next opens, and what to call it in the menu.
   *
   * Computed from the 1-minute base array rather than from `sessionData`,
   * deliberately: skipping has to work with the indicator switched off and on
   * the 4h timeframe, where the indicator draws nothing at all.
   */
  const skip = useMemo(() => {
    const targets = {} as Record<SessionKey, { index: number; label: string } | null>;
    for (const key of SESSION_KEYS) {
      const open =
        base && cursor !== null
          ? nextSessionIndex(base, cursor, sessionSettings.sessions[key])
          : null;
      if (open === null || !base || cursor === null) {
        targets[key] = null;
        continue;
      }

      // London and New York stop at the close of the session before them —
      // on its last candle — so the gap up to the open plays out bar by bar
      // rather than being jumped over. Already in that gap, the open it is.
      const previous = SKIP_STOPS_AT_CLOSE_OF[key];
      const close =
        previous === null
          ? null
          : sessionCloseBefore(base, open, cursor, sessionSettings.sessions[previous]);
      const at = close ?? open;
      // Labelled with the moment the session closed (the next bar's open),
      // which is the time a trader would call it — 02:00, not 01:55.
      const stamp = close !== null ? (base[close + 1]?.time ?? base[close].time) : base[open].time;
      targets[key] = {
        index: at,
        label: `${displayDate(stamp)} ${displayClock(stamp)}${
          close !== null && previous ? ` · ${SESSION_LABEL[previous]} close` : ""
        }`,
      };
    }
    return targets;
  }, [base, cursor, sessionSettings]);

  const skipTargets = useMemo(() => {
    const labels = {} as Record<SessionKey, string | null>;
    for (const key of SESSION_KEYS) labels[key] = skip[key]?.label ?? null;
    return labels;
  }, [skip]);

  const skipToSession = useCallback(
    (key: SessionKey) => {
      const target = skip[key];
      if (!target) return;
      // Pausing first, because landing on a session boundary and immediately
      // playing through it is the opposite of what "skip to" was asked for.
      setPlaying(false);
      moveCursor(target.index);
    },
    [skip, moveCursor],
  );

  useEffect(() => {
    if (!playing || !base) return;

    const id = window.setInterval(() => {
      const previous = cursorRef.current;
      if (previous === null) return;
      const next = previous + stride;
      if (next >= base.length - 1) {
        setPlaying(false);
        settle(base.length - 1);
      } else {
        settle(next);
      }
    }, 1000 / speed);

    return () => window.clearInterval(id);
  }, [playing, speed, stride, base, settle]);

  // ---- saving progress ----------------------------------------------------
  /**
   * The session is only worth having if it remembers where it got to, so the
   * cursor, timeframe, step and markup are written back shortly after they
   * settle. Debounced because playing moves the cursor many times a second.
   */
  const latestProgress = useRef({ cursor, timeframe, stepSeconds, drawings, base });
  useEffect(() => {
    latestProgress.current = { cursor, timeframe, stepSeconds, drawings, base };
  });

  const flush = useCallback(async () => {
    const { cursor: at, timeframe: tf, stepSeconds: step, drawings: marks, base: candles } =
      latestProgress.current;
    if (at === null || !candles) return;

    setSaveState("saving");
    const result = await saveSessionProgress(session.id, {
      cursorTime: candles[at].time,
      timeframe: tf,
      stepSeconds: step,
      drawings: marks,
    });
    setSaveState(result.ok ? "idle" : "error");
  }, [session.id]);

  useEffect(() => {
    if (cursor === null) return;
    const id = window.setTimeout(flush, SAVE_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [cursor, timeframe, stepSeconds, drawings, flush]);

  // A tab closed mid-replay should not lose the last few steps.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [flush]);

  // Space and the arrow keys are what a replay is actually driven with.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (cursor === null) return;

      if (event.code === "Space") {
        event.preventDefault();
        if (ticketRef.current?.stage === "tp-hit") return;
        setPlaying((value) => !value);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setPlaying(false);
        moveCursor(cursor + stride);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        setPlaying(false);
        moveCursor(cursor - stride);
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cursor, stride, moveCursor]);

  /**
   * Cmd+Z / Ctrl+Z walks the markup back, Cmd+Shift+Z (or Ctrl+Y) forward.
   *
   * A drawing deleted by mistake is the whole point of this: Delete is one
   * keystroke away from the arrow keys that drive the replay, and until now it
   * was final. Only the markup has a history — the replay cursor, the
   * timeframe and the theme are not edits, and rolling them back under the same
   * key would make Cmd+Z mean something different every time it was pressed.
   *
   * Fields keep their own native undo: while the caret is in a text box the
   * browser's stack is the one the user means, so the handler stands aside.
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey) return;

      const key = event.key.toLowerCase();
      const isUndo = key === "z" && !event.shiftKey;
      const isRedo = (key === "z" && event.shiftKey) || (key === "y" && !event.metaKey);
      if (!isUndo && !isRedo) return;

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      event.preventDefault();
      if (isUndo) undo();
      else redo();
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  /**
   * Option+F (Alt+F) arms the fib retracement, TradingView's shortcut.
   *
   * Matched on `code`, not `key`: on a Mac, Option turns F into "ƒ".
   */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.code !== "KeyF") return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      setActiveTool((current) => (current === "fib-retracement" ? null : "fib-retracement"));
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /**
   * A digit typed over the chart opens the interval box, seeded with it.
   *
   * Digits only, the way TradingView does it: a bare `H` is not the start of an
   * interval, and opening on any keystroke would fight every other shortcut on
   * the page. The panels are excluded because they own Escape while they are
   * up, and two things closing on one keypress is a coin toss.
   */
  useEffect(() => {
    if (intervalText !== null || themeOpen || sessionsOpen || editingId) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (!/^[0-9]$/.test(event.key)) return;
      event.preventDefault();
      setIntervalText(event.key);
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [intervalText, themeOpen, sessionsOpen, editingId]);

  // One table holds both; `kind` is what tells a saved look from a saved shape.
  const shapeSets = useMemo(() => sets.filter((set) => set.kind === null), [sets]);
  const styleSets = useMemo(() => sets.filter((set) => set.kind !== null), [sets]);

  // Derived, not reconciled: after an undo that removes a shape the id can
  // point at nothing, and both panels close on their own. Keeping the id is
  // what makes the matching redo bring the drawing back still selected.
  const editing = drawings.find((drawing) => drawing.id === editingId) ?? null;
  const selected = drawings.find((drawing) => drawing.id === selectedId) ?? null;
  const startIndex = base ? indexAtTime(base, session.startTime) : 0;

  /**
   * The ticket as it stands, with its levels read straight off the box.
   *
   * Derived rather than synced: dragging the stop on the chart *is* editing the
   * stop, so there is no second copy to fall out of step. A planned ticket
   * whose box has been deleted is simply gone; a live one keeps its last levels.
   */
  const ticketDrawing = ticket ? (drawings.find((d) => d.id === ticket.drawingId) ?? null) : null;
  const liveTicket: Ticket | null = !ticket
    ? null
    : ticketDrawing && isPosition(ticketDrawing)
      ? { ...ticket, levels: levelsOf(ticketDrawing) }
      : ticket.stage === "plan"
        ? null
        : ticket;
  const price = base && cursor !== null ? base[cursor].close : null;

  /**
   * Deleting a planned position's box closes the trade panel with it.
   *
   * However the box went — Delete, the toolbar, Clear All, an undo — the
   * ticket it fed is gone, and leaving the panel open on an empty "place a
   * position" prompt only made it something to close by hand. A trade already
   * taken keeps its panel: it is still running and still needs closing.
   */
  //
  // Settled during render rather than in an effect, React's pattern for state
  // that follows other state: the very next render already has it closed.
  if (ticket !== null && ticket.stage === "plan" && ticketDrawing === null) {
    setTicket(null);
    setPanelOpen(false);
  }

  /** Play is held while the "continue?" question is waiting for an answer. */
  const holdPlay = liveTicket?.stage === "tp-hit";
  useEffect(() => {
    ticketRef.current = liveTicket;
    cursorRef.current = cursor;
  });

  /** Starts a ticket for a freshly placed box, or swaps a still-planned one over. */
  const adopt = useCallback(
    (drawing: Drawing) => {
      setTicket((current) =>
        current && current.stage !== "plan"
          ? current
          : { ...newTicket(drawing, drawing.riskPercent ?? 1), version: session.version },
      );
      setTicketNotice(null);
      setTicketError(null);
      // A box drawn before the session had an account (or on another one)
      // would label different money from the panel; bring it onto this one.
      if (drawing.accountSize !== account) {
        setDrawings((current) =>
          current.map((d) => (d.id === drawing.id ? { ...d, accountSize: account } : d)),
        );
      }
    },
    [account, setDrawings, session.version],
  );

  const onChartDrawings = useCallback(
    (next: Drawing[], key?: string) => {
      // Dragging the stop of a live trade is the same act as typing it.
      const time = base && cursor !== null ? base[cursor].time : null;
      setDrawings(
        next.map((d) => {
          if (!ticket || time === null || d.id !== ticket.drawingId) return d;
          const before = drawings.find((p) => p.id === d.id);
          return before && before !== d ? stampMovedStop(d, before, ticket, time) : d;
        }),
        key,
      );
      const seen = seenPositions.current!;
      const fresh = next.find((d) => isPosition(d) && !seen.has(d.id));
      for (const d of next) if (isPosition(d)) seen.add(d.id);
      if (fresh) {
        adopt(fresh);
        setPanelOpen(true);
      }
    },
    [setDrawings, adopt, base, cursor, drawings, ticket],
  );

  const onChartSelect = useCallback(
    (id: string | null) => {
      setSelectedId(id);
      const picked = id ? drawings.find((d) => d.id === id) : null;
      if (isPosition(picked) && ticket?.drawingId !== picked.id) adopt(picked);
    },
    [drawings, ticket, adopt],
  );

  const updateTicketDrawing = useCallback(
    (change: (drawing: Drawing) => Drawing) => {
      if (!ticket) return;
      setDrawings((current) => current.map((d) => (d.id === ticket.drawingId ? change(d) : d)));
    },
    [ticket, setDrawings],
  );

  const setLevel: PanelActions["onLevel"] = (which, value) => {
    const slot = which === "entry" ? 0 : which === "target" ? 1 : 2;
    if (ticket && ticketDrawing) {
      updateTicketDrawing((d) => {
        const moved = {
          ...d,
          points: d.points.map((p, i) => (i === slot ? { ...p, price: value } : p)),
        };
        return base && cursor !== null ? stampMovedStop(moved, d, ticket, base[cursor].time) : moved;
      });
    } else {
      setTicket((t) => (t ? { ...t, levels: { ...t.levels, [which]: value } } : t));
    }
  };

  const panelActions: PanelActions = {
    onPatch: (patch) => setTicket((t) => (t ? { ...t, ...patch } : t)),
    onLevel: setLevel,
    onBreakEven: () => {
      if (!liveTicket?.fill || !canBreakEven(liveTicket, price)) return;
      setLevel("stop", liveTicket.fill.entry);
    },
    onRisk: (riskPercent) => {
      setTicket((t) => (t ? { ...t, riskPercent } : t));
      // The box's own labels size off the same risk, so they keep agreeing.
      updateTicketDrawing((d) => ({ ...d, riskPercent }));
    },
    onTake: () => {
      if (!liveTicket || !base || cursor === null) return;
      const { entry, stop } = liveTicket.levels;
      if (Math.abs(entry - stop) < 1e-9) {
        setTicketError("Move the stop off the entry first — there is no risk to size.");
        return;
      }
      setTicketError(null);
      const time = base[cursor].time;
      setTicket({
        ...liveTicket,
        stage: "open",
        fill: { entry, stop, time },
        checkedTo: cursor,
        tradeDate: displayIsoDate(time),
      });
    },
    onClose: () => {
      if (!liveTicket || !base || cursor === null) return;
      setPlaying(false);
      setTicket({
        ...liveTicket,
        stage: "closed",
        exit: { price: base[cursor].close, time: base[cursor].time, reason: "MANUAL" },
      });
    },
    onContinue: () => setTicket((t) => (t ? { ...t, stage: "open" } : t)),
    onCloseAtTarget: () => {
      if (!liveTicket || !base || cursor === null) return;
      setTicket({
        ...liveTicket,
        stage: "closed",
        exit: { price: liveTicket.levels.target, time: base[cursor].time, reason: "TP" },
      });
    },
    onDiscard: () => {
      setTicket(null);
      setTicketError(null);
    },
    onSubmit: () => {
      if (!liveTicket || liveTicket.stage !== "closed") return;
      const { pnl, r } = ticketPnl(liveTicket, account, price ?? 0);
      const money = Math.round(pnl * 100) / 100;
      // The PnL is the result: positive wins, negative loses.
      const result = resultOf(money);

      const data = new FormData();
      data.set("trade_date", liveTicket.tradeDate);
      data.set("version", String(liveTicket.version));
      data.set("bias", liveTicket.bias);
      data.set("direction", liveTicket.direction);
      data.set("ratio", ratioFor(liveTicket, r, result));
      data.set("result", result);
      data.set("remarks", liveTicket.remarks);
      data.set("risk_percent", String(liveTicket.riskPercent));
      data.set("pnl", String(money));
      data.set("account_size", String(account));
      // A ticket from before the lists changed may hold a stale value; only
      // send what the server still accepts.
      const tradeSession = SESSIONS.find((s) => s === liveTicket.session);
      if (tradeSession) data.set("session", tradeSession);
      const pickedSetup = SETUPS.find((s) => s === liveTicket.setup);
      if (pickedSetup) data.append("setups", pickedSetup);
      for (const file of liveTicket.screenshots) data.append("screenshot", file);

      setTicketBusy(true);
      setTicketError(null);
      void createTrade(EMPTY_FORM_STATE, data).then((response) => {
        setTicketBusy(false);
        if (response.status === "success") {
          const [year, month] = liveTicket.tradeDate.split("-").map(Number);
          setTicket(null);
          // The trade is filed — get the panel out of the chart's way. The
          // notice below is still there if the panel is reopened.
          setPanelOpen(false);
          // Pull the fresh journal into the shared layout data now, so Home
          // and Analytics already hold this trade when you switch to them.
          router.refresh();
          setTicketNotice(`Saved to Home — ${MONTHS[month - 1]} ${year} · v${liveTicket.version}.`);
        } else {
          const fields = Object.values(response.fieldErrors ?? {});
          setTicketError(fields.length > 0 ? fields.join(" ") : response.message);
        }
      });
    },
  };

  const headerPnl =
    liveTicket && (liveTicket.stage === "open" || liveTicket.stage === "tp-hit") && price !== null
      ? ticketPnl(liveTicket, account, price)
      : null;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white dark:bg-gray-dark">
      <header className="flex shrink-0 items-center gap-2 border-b border-gray-200 px-3 py-2 dark:border-gray-800">
        <Link
          href="/backtest"
          title="Back to sessions"
          aria-label="Back to sessions"
          onClick={(event) => {
            // The only way out now that the transport has no Exit, so it is also
            // the last chance to write the position the debounce has not yet saved.
            event.preventDefault();
            void flush().then(() => router.push("/backtest"));
          }}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-white"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </Link>

        <span className="text-theme-sm font-semibold text-gray-900 dark:text-white">
          {versionLabel(session.version)} · {session.symbol}
        </span>
        <span
          title="Account size — every trade in this session is sized off it"
          className="rounded-full bg-brand-50 px-2 py-0.5 text-theme-xs font-medium text-brand-600 dark:bg-brand-500/15 dark:text-brand-400"
        >
          {formatAccountSize(account)}
        </span>
        <div className="ml-2 flex items-center gap-0.5">
          {TIMEFRAMES.map((tf) => {
            const on = tf === timeframe;
            return (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                title={`Switch to ${tf}`}
                className={`rounded-md px-2 py-1 text-theme-xs font-medium transition-colors ${
                  on
                    ? "bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-400"
                    : "text-gray-500 hover:bg-gray-50 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/5 dark:hover:text-white"
                }`}
              >
                {tf}
              </button>
            );
          })}
        </div>

        {base && cursor !== null ? (
          <div className="ml-3 flex items-center gap-1 border-l border-gray-200 pl-3 dark:border-gray-800">
            <ReplayBar
              onSkipToSession={skipToSession}
              skipTargets={skipTargets}
              playing={playing}
              speed={speed}
              stepSeconds={stepSeconds}
              atStart={cursor <= startIndex}
              atEnd={cursor >= base.length - 1}
              onPlay={() => {
                // Answer "continue?" first — playing on would run straight
                // through a target the trade has already reached.
                if (holdPlay) return;
                setPlaying((value) => !value);
              }}
              onStep={(direction) => {
                setPlaying(false);
                moveCursor(cursor + direction * stride);
              }}
              onSpeed={setSpeed}
              onStepSeconds={setStepSeconds}
            />

            {/* The same hairline rule the transport uses between its own
                groups — the indicator belongs with "Skip to", not inside it. */}
            <span className="mx-1.5 h-6 w-px bg-gray-200 dark:bg-gray-800" aria-hidden="true" />

            <SessionMenu
              on={sessionSettings.enabled}
              onToggle={(enabled) => {
                const next = { ...sessionSettings, enabled };
                setSessionSettings(next);
                saveSessionSettings(next);
              }}
              onSettings={() => setSessionsOpen((open) => !open)}
            />
          </div>
        ) : null}

        {headerPnl ? (
          <span
            title="Unrealised PnL of the live trade"
            className={`ml-3 rounded-lg px-2.5 py-1 text-theme-sm font-semibold tabular-nums ${
              headerPnl.pnl > 0
                ? "bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-500"
                : headerPnl.pnl < 0
                  ? "bg-error-50 text-error-600 dark:bg-error-500/15 dark:text-error-400"
                  : "bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300"
            }`}
          >
            {liveTicket?.direction} {formatPnl(headerPnl.pnl)} · {headerPnl.r >= 0 ? "+" : "−"}
            {Math.abs(headerPnl.r).toFixed(2)}R
          </span>
        ) : null}

        <div className="ml-auto flex items-center gap-2">
          {/* Saving is silent. Only a failure is worth a word, because that is
              the only case where the session is not what the chart shows. */}
          {saveState === "error" ? (
            <span className="text-theme-xs text-error-500" title="Progress could not be saved">
              Not saved
            </span>
          ) : null}

          {/* Canvas and candle appearance. It sat at the foot of the tool rail,
              which is for the things you draw — how the surface underneath them
              looks is a property of the whole chart, so it belongs in the
              header's corner with the rest of the chart-level controls. */}
          <button
            type="button"
            title="Chart appearance"
            aria-label="Chart appearance"
            aria-expanded={themeOpen}
            onClick={() => setThemeOpen((open) => !open)}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
              themeOpen
                ? "bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-400"
                : "text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-white"
            }`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M8 4.5v15M16 4.5v15" />
              <rect x="5.5" y="8" width="5" height="8" rx="1" />
              <rect x="13.5" y="6.5" width="5" height="8" rx="1" />
            </svg>
          </button>

          {/* Slides the trade panel in from the right. */}
          <button
            type="button"
            title={panelOpen ? "Hide the trade panel" : "Show the trade panel"}
            aria-label="Trade panel"
            aria-expanded={panelOpen}
            onClick={() => setPanelOpen((open) => !open)}
            className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${
              panelOpen
                ? "bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-400"
                : "text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-white"
            }`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
              <path d="M14.5 4.5v15" />
              <path d={panelOpen ? "M8 10l2 2-2 2" : "M10 10l-2 2 2 2"} />
            </svg>
          </button>
        </div>
      </header>

      {setsError ? (
        <p className="shrink-0 border-b border-error-100 bg-error-50 px-3 py-1.5 text-theme-xs text-error-600 dark:border-error-500/20 dark:bg-error-500/10 dark:text-error-400">
          {setsError}
        </p>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <ToolRail
          cursorKind={cursorKind}
          onCursorChange={(kind) => {
            setCursorKind(kind);
            saveCursor(kind);
            // Choosing a pointer is a way out of a half-armed tool, so the
            // rail does not stay lit on a tool the next click will not use.
            setActiveTool(null);
          }}
          active={activeTool}
          onPick={setActiveTool}
          onClear={() => {
            setDrawings([]);
            setSelectedId(null);
            setEditingId(null);
          }}
          canClear={drawings.length > 0}
          onUndo={undo}
          onRedo={redo}
          canUndo={canUndo}
          canRedo={canRedo}
        />

        <div className="relative min-w-0 flex-1">
          {loadError ? (
            <Notice tone="error">{loadError}</Notice>
          ) : !base || cursor === null ? (
            <Notice tone="muted">Loading EURUSD candles…</Notice>
          ) : (
            <Chart
              candles={candles}
              timeframe={timeframe}
              activeTool={activeTool}
              onToolUsed={() => setActiveTool(null)}
              cursorKind={cursorKind}
              drawings={drawings}
              onDrawingsChange={onChartDrawings}
              selectedId={selectedId}
              onSelect={onChartSelect}
              presets={toolPresets}
              theme={theme}
              sessions={sessionSettings}
              sessionData={sessionData}
              onEdit={setEditingId}
            />
          )}

          {selected && !editing ? (
            <DrawingToolbar
              drawing={selected}
              sets={shapeSets}
              timeframe={timeframe}
              allDrawings={drawings}
              onChange={(next, key) =>
                setDrawings((current) => current.map((d) => (d.id === next.id ? next : d)), key)
              }
              onSettings={() => setEditingId(selected.id)}
              onDelete={() => {
                setDrawings((current) => current.filter((d) => d.id !== selected.id));
                setSelectedId(null);
              }}
              onSets={(result) => {
                if (result.ok) {
                  setSets(result.sets);
                  setSetsError(null);
                } else setSetsError(result.error);
              }}
              onApplySet={(set) =>
                setDrawings((current) => [
                  ...current,
                  ...set.drawings.map((d) => ({ ...d, id: newId(), setId: set.id })),
                ])
              }
            />
          ) : null}

          {/* Saved looks for whichever tool is armed — floating, so it can be
              moved off wherever the next mark is going. */}
          {activeTool && styleSets.some((set) => set.kind === activeTool) ? (
            <StylePalette
              key={activeTool}
              styles={styleSets.filter((set) => set.kind === activeTool)}
              onPick={(set) => {
                const style = set.drawings[0];
                if (style && set.kind) {
                  setPresets((current) => ({ ...current, [set.kind!]: styleFrom(style) }));
                }
              }}
              onStyles={(result) => {
                if (result.ok) {
                  setSets(result.sets);
                  setSetsError(null);
                } else setSetsError(result.error);
              }}
            />
          ) : null}

          {themeOpen ? (
            <ChartSettings
              theme={theme}
              onChange={(next) => {
                setTheme(next);
                saveTheme(next);
              }}
              onClose={() => setThemeOpen(false)}
            />
          ) : null}

          {intervalText !== null ? (
            <IntervalDialog
              text={intervalText}
              onText={setIntervalText}
              onApply={(next) => {
                setTimeframe(next);
                setIntervalText(null);
              }}
              onClose={() => setIntervalText(null)}
            />
          ) : null}

          {sessionsOpen ? (
            <SessionSettingsPanel
              settings={sessionSettings}
              onChange={(next) => {
                setSessionSettings(next);
                saveSessionSettings(next);
              }}
              onClose={() => setSessionsOpen(false)}
            />
          ) : null}

          {editing ? (
            <StyleEditor
              drawing={editing}
              onChange={(next, key) =>
                setDrawings((current) => current.map((d) => (d.id === next.id ? next : d)), key)
              }
              onDelete={() => {
                setDrawings((current) => current.filter((d) => d.id !== editing.id));
                setEditingId(null);
                setSelectedId(null);
              }}
              onClose={() => setEditingId(null)}
            />
          ) : null}

        </div>

        {panelOpen ? (
          <TradePanel
            ticket={liveTicket}
            account={account}
            price={price}
            submitting={ticketBusy}
            notice={ticketNotice}
            error={ticketError}
            actions={panelActions}
          />
        ) : null}
      </div>
    </div>
  );
}

function Notice({ tone, children }: { tone: "error" | "muted"; children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center px-6 text-center">
      <p
        className={`text-theme-sm ${
          tone === "error" ? "text-error-600 dark:text-error-400" : "text-gray-400"
        }`}
      >
        {children}
      </p>
    </div>
  );
}
