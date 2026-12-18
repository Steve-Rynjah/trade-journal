/**
 * A replayed trade, from the moment a Long/Short box is placed to the moment it
 * is journalled.
 *
 * The position drawing is the plan: its entry, target and stop are read live,
 * so dragging a level on the chart is how a level is changed. Pressing BUY/SELL
 * freezes what the money is measured against — the fill price and the stop it
 * was sized off — so trailing the stop later moves the exit, not the risk.
 */

import type { Candle } from "./candles";
import type { Drawing } from "./drawings";
import { DISPLAY_OFFSET_MINUTES } from "./display-time";
import type { Bias, Direction, TradeResult } from "../types";

export type TicketStage =
  /** Placed, not yet taken. Levels and risk are still being decided. */
  | "plan"
  /** BUY/SELL pressed: PnL runs with the replay and SL/TP are watched. */
  | "open"
  /** Price reached the target; waiting on "Do you want to continue?". */
  | "tp-hit"
  /** Out of the trade, filling in the journal entry. */
  | "closed";

export type ExitReason = "TP" | "SL" | "MANUAL";

export type Ticket = {
  drawingId: string;
  stage: TicketStage;
  direction: Direction;
  riskPercent: number;
  bias: Bias | "";
  /** London Open or New York Open, `""` until picked. */
  session: string;
  setup: string;
  /** Frozen on BUY/SELL. */
  fill: { entry: number; stop: number; time: number } | null;
  /** Last 1-minute bar already checked against SL/TP. */
  checkedTo: number;
  /** Levels as last seen on the drawing, in case it is deleted mid-trade. */
  levels: { entry: number; target: number; stop: number };
  exit: { price: number; time: number; reason: ExitReason } | null;
  // The journal entry, editable once the trade is closed.
  tradeDate: string;
  remarks: string;
  screenshots: File[];
  version: number;
  /** A typed-over PnL, or null to use the computed one. */
  pnlOverride: string | null;
  result: TradeResult | null;
};

export function isPosition(drawing: Drawing | undefined | null): drawing is Drawing {
  return drawing?.kind === "long-position" || drawing?.kind === "short-position";
}

export function levelsOf(drawing: Drawing): Ticket["levels"] {
  const [entry, target, stop] = drawing.points;
  return { entry: entry.price, target: target.price, stop: stop.price };
}

/** `YYYY-MM-DD` of a moment as the chart's clock reads it (IST). */
export function displayIsoDate(timeSeconds: number): string {
  return new Date((timeSeconds + DISPLAY_OFFSET_MINUTES * 60) * 1000).toISOString().slice(0, 10);
}

export function newTicket(drawing: Drawing, riskPercent: number): Ticket {
  const long = drawing.kind === "long-position";
  return {
    drawingId: drawing.id,
    stage: "plan",
    direction: long ? "LONG" : "SHORT",
    riskPercent,
    bias: long ? "BULLISH" : "BEARISH",
    session: "",
    setup: "",
    fill: null,
    checkedTo: -1,
    levels: levelsOf(drawing),
    exit: null,
    tradeDate: displayIsoDate(drawing.points[0].time),
    remarks: "",
    screenshots: [],
    version: 1,
    pnlOverride: null,
    result: null,
  };
}

/** Money at risk: the session's account size times the risk %. */
export function riskAmount(account: number, riskPercent: number): number {
  return (account * riskPercent) / 100;
}

/** Profit in R at `price`: +1 is one risk made, −1 one risk lost. */
export function rMultiple(ticket: Ticket, price: number): number {
  if (!ticket.fill) return 0;
  const distance = Math.abs(ticket.fill.entry - ticket.fill.stop);
  if (distance < 1e-9) return 0;
  const sign = ticket.direction === "LONG" ? 1 : -1;
  return (sign * (price - ticket.fill.entry)) / distance;
}

/** The stop sits exactly on the fill: the trade can no longer lose. */
export function isBreakEven(ticket: Ticket): boolean {
  return ticket.fill !== null && Math.abs(ticket.levels.stop - ticket.fill.entry) < 1e-9;
}

/**
 * Whether the stop can go to the entry at `price`. Only while the trade is
 * onside — with price at or through the entry, that stop would already be hit.
 */
export function canBreakEven(ticket: Ticket, price: number | null): boolean {
  if (!ticket.fill || ticket.stage === "closed" || price === null || isBreakEven(ticket)) return false;
  const { entry } = ticket.fill;
  return ticket.direction === "LONG" ? price > entry : price < entry;
}

/**
 * Marks a taken trade's box when its stop has moved off the one it was sized
 * with, so the box keeps its size and does not read the new stop backwards.
 */
export function stampMovedStop(next: Drawing, previous: Drawing, ticket: Ticket, time: number): Drawing {
  if (!ticket.fill || (ticket.stage !== "open" && ticket.stage !== "tp-hit")) return next;
  if (next.points[2].price === previous.points[2].price) return next;
  return { ...next, initialStop: next.initialStop ?? ticket.fill.stop, stopMovedAt: time };
}

export type Hit = { index: number; reason: "TP" | "SL"; price: number };

/**
 * The first bar in (from, to] whose wick touches the stop or the target.
 *
 * A bar touching both is read as the stop — one-minute bars cannot say which
 * came first, and assuming the loss is the honest side of a backtest. The same
 * rule the position box's progress arrow uses.
 */
export function scanForExit(
  bars: Candle[],
  from: number,
  to: number,
  direction: Direction,
  target: number,
  stop: number,
): Hit | null {
  const long = direction === "LONG";
  for (let i = Math.max(0, from + 1); i <= to && i < bars.length; i++) {
    const bar = bars[i];
    const hitStop = long ? bar.low <= stop : bar.high >= stop;
    const hitTarget = long ? bar.high >= target : bar.low <= target;
    if (hitStop) return { index: i, reason: "SL", price: stop };
    if (hitTarget) return { index: i, reason: "TP", price: target };
  }
  return null;
}

export function resultOf(pnl: number): TradeResult {
  if (pnl > 0) return "WIN";
  if (pnl < 0) return "LOSE";
  return "BE";
}

/**
 * The `1 : x` the Home sheet stores.
 *
 * Analytics pays a WIN its reward leg in R, so a win carries the R it actually
 * made; anything else carries the planned target, which is what it was aiming at.
 */
export function ratioFor(ticket: Ticket, realisedR: number, result: TradeResult): string {
  const round = (value: number) => Math.max(0.01, Math.round(value * 100) / 100);
  if (result === "WIN" && realisedR > 0) return `1 : ${round(realisedR)}`;
  // Measured from the fill: a stop since moved to break even has no distance.
  const { target } = ticket.levels;
  const { entry, stop } = ticket.fill ?? ticket.levels;
  const risk = Math.abs(entry - stop);
  return `1 : ${risk < 1e-9 ? 2 : round(Math.abs(target - entry) / risk)}`;
}
