"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { saveSessionProgress, type SetsResult } from "@/app/backtest-actions";
import { formatAccountSize, versionLabel } from "@/lib/stats";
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

  /** What every position box in this session is sized off. */
  const account = session.balance > 0 ? session.balance : 5_000;

  /**
   * New positions are drawn on the session's account, so the box's own Amount
   * labels show the session's money.
   */
  const toolPresets = useMemo(
    () => ({
      ...presets,
      "long-position": { ...presets["long-position"], accountSize: account },
      "short-position": { ...presets["short-position"], accountSize: account },
    }),
    [presets, account],
  );

  /** Latest cursor, for the replay timer to read between renders. */
  const cursorRef = useRef<number | null>(null);

  const settle = useCallback((next: number) => {
    cursorRef.current = next;
    setCursor(next);
  }, []);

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

  useEffect(() => {
    cursorRef.current = cursor;
  });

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
              onPlay={() => setPlaying((value) => !value)}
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
              onDrawingsChange={setDrawings}
              selectedId={selectedId}
              onSelect={setSelectedId}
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
