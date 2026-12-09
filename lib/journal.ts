/**
 * The Journal tab: trades actually taken on a live or funded account.
 *
 * Separate from the backtest `Trade` on purpose — no 25-row ceiling, and the
 * money is typed rather than estimated: the PnL decides win or loss.
 */
import { resultFromPnl, type Direction, type Screenshot, type TradeResult } from "./types";

/**
 * At most this many charts per entry — HTF context, entry, management, exit.
 * Six at the 5 MB cap is what the 32 MB Server Action body limit allows.
 */
export const MAX_JOURNAL_CHARTS = 6;
export const MAX_JOURNAL_LENGTH = 10000;

/** The prop-firm stage the account is in. Each phase keeps its own sheets. */
export const PHASES = ["PHASE_1", "PHASE_2", "LIVE"] as const;
export type Phase = (typeof PHASES)[number];
export const DEFAULT_PHASE: Phase = "PHASE_1";

const PHASE_LABELS: Record<Phase, string> = {
  PHASE_1: "Phase 1",
  PHASE_2: "Phase 2",
  LIVE: "Live",
};

export function phaseLabel(phase: Phase): string {
  return PHASE_LABELS[phase];
}

export const INSTRUMENTS = ["EURUSD", "XAUUSD"] as const;
export type Instrument = (typeof INSTRUMENTS)[number];

export function instrumentLabel(instrument: Instrument): string {
  return `${instrument.slice(0, 3)}/${instrument.slice(3)}`;
}

/** Risk per trade, as the select offers it. Strings so the cell select can hold them. */
export const JOURNAL_RISKS = ["0.5", "1", "1.5", "2"] as const;
export type JournalRisk = (typeof JOURNAL_RISKS)[number];

export function riskLabel(risk: JournalRisk): string {
  return `${risk}%`;
}

/** The PnL field as typed: an optional minus, digits, up to two decimals. */
export const PNL_PATTERN = /^-?\d{1,10}(\.\d{1,2})?$/;

/** Keeps a PnL field to what PNL_PATTERN can accept while it is being typed. */
export function sanitisePnl(value: string): string {
  const negative = value.trimStart().startsWith("-") || value.trimStart().startsWith("−");
  const body = value.replace(/[^\d.]/g, "");
  const [whole, ...rest] = body.split(".");
  const decimals = rest.length > 0 ? `.${rest.join("").slice(0, 2)}` : "";
  return `${negative ? "-" : ""}${whole.slice(0, 10)}${decimals}`;
}

/** `+$125.50`, `−$40`, `$0`. */
export function formatPnl(pnl: number): string {
  const amount = Math.abs(pnl).toLocaleString("en-US", {
    minimumFractionDigits: Number.isInteger(pnl) ? 0 : 2,
    maximumFractionDigits: 2,
  });
  if (pnl > 0) return `+$${amount}`;
  if (pnl < 0) return `−$${amount}`;
  return "$0";
}

export type JournalEntry = {
  id: string;
  /** ISO `YYYY-MM-DD`. Always a weekday. */
  tradeDate: string;
  /** Which version sheet of the month, 1–5. */
  version: number;
  phase: Phase;
  instrument: Instrument;
  direction: Direction;
  /** Was there high-impact news around the trade. */
  news: News;
  /** Percent of the account risked. Null on entries from before it was asked. */
  riskPercent: number | null;
  /** Money made or lost. Null on entries from before it was asked. */
  pnl: number | null;
  /** Read off the PnL when there is one; the stored result otherwise. */
  result: TradeResult;
  /** Legacy planned R:R; only old entries carry one, and only analytics read it. */
  ratio: string;
  journal: string | null;
  screenshotPaths: string[];
  createdAt: string;
};

export type JournalEntryWithCharts = JournalEntry & { screenshots: Screenshot[] };

export type JournalRow = {
  id: string;
  trade_date: string;
  version: number | null;
  phase: Phase | null;
  instrument: Instrument | null;
  direction: Direction;
  news: News | null;
  risk_percent: number | string | null;
  pnl: number | string | null;
  ratio: string | null;
  result: TradeResult;
  journal: string | null;
  screenshot_paths: string[] | null;
  created_at: string;
};

function numberOrNull(value: number | string | null): number | null {
  if (value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function rowToEntry(row: JournalRow): JournalEntry {
  const pnl = numberOrNull(row.pnl);
  return {
    id: row.id,
    tradeDate: row.trade_date,
    version: row.version ?? 1,
    phase: row.phase ?? DEFAULT_PHASE,
    instrument: row.instrument ?? "EURUSD",
    direction: row.direction,
    news: row.news ?? "NO",
    riskPercent: numberOrNull(row.risk_percent),
    pnl,
    result: pnl === null ? row.result : resultFromPnl(pnl),
    ratio: row.ratio ?? "1 : 2",
    journal: row.journal,
    screenshotPaths: row.screenshot_paths ?? [],
    createdAt: row.created_at,
  };
}

/** The News column: was there high-impact news around the trade. */
export const NEWS_OPTIONS = ["YES", "NO"] as const;
export type News = (typeof NEWS_OPTIONS)[number];
