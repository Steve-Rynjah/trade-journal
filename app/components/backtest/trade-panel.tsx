"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { displayStamp } from "@/lib/backtest/display-time";
import {
  canBreakEven,
  isBreakEven,
  rMultiple,
  riskAmount,
  type Ticket,
} from "@/lib/backtest/trade-ticket";
import { RISK_PERCENTS } from "@/lib/stats";
import {
  BIASES,
  DIRECTIONS,
  MAX_SCREENSHOTS_PER_TRADE,
  SESSIONS,
  SETUPS,
  type Bias,
  type Direction,
} from "@/lib/types";

const ALLOWED_TYPES = ["image/png", "image/jpeg", "image/webp", "image/avif"];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

export type PanelActions = {
  onPatch: (patch: Partial<Ticket>) => void;
  /** Entry, target or stop typed into the panel — written back onto the box. */
  onLevel: (which: "entry" | "target" | "stop", price: number) => void;
  /** Moves the live trade's stop to its fill price. */
  onBreakEven: () => void;
  onRisk: (riskPercent: number) => void;
  onTake: () => void;
  onClose: () => void;
  onContinue: () => void;
  onCloseAtTarget: () => void;
  onSubmit: () => void;
  onDiscard: () => void;
};

/** The money and R a ticket stands at, at `price` (or its exit, once out). */
export function ticketPnl(ticket: Ticket, account: number, price: number) {
  // Once the target has been touched the trade is filled *at the target* — the
  // wick reached it, so the bar's close (often short of it) is not what was
  // made. Reading the close showed 1.93R on a 2R box.
  const at = ticket.exit
    ? ticket.exit.price
    : ticket.stage === "tp-hit"
      ? ticket.levels.target
      : price;
  const r = rMultiple(ticket, at);
  const computed = r * riskAmount(account, ticket.riskPercent);
  const typed = ticket.pnlOverride === null ? NaN : Number(ticket.pnlOverride);
  return { r, pnl: Number.isFinite(typed) ? typed : computed };
}

export function TradePanel({
  ticket,
  account,
  price,
  submitting,
  notice,
  error,
  actions,
}: {
  ticket: Ticket | null;
  /** The session's account size, which every risk and PnL figure is sized off. */
  account: number;
  /** Close of the bar the replay is on. */
  price: number | null;
  submitting: boolean;
  /** A one-line confirmation, e.g. after a submit. */
  notice: string | null;
  error: string | null;
  actions: PanelActions;
}) {
  return (
    <aside className="flex w-[19rem] shrink-0 flex-col overflow-y-auto border-l border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-dark">
      <div className="flex items-center justify-between border-b border-gray-200 px-4 py-2.5 dark:border-gray-800">
        <h2 className="text-theme-sm font-semibold text-gray-900 dark:text-white">Trade</h2>
        {ticket ? <StageBadge stage={ticket.stage} /> : null}
      </div>

      {notice ? (
        <p className="mx-4 mt-3 rounded-lg bg-success-50 px-3 py-2 text-theme-xs text-success-700 dark:bg-success-500/12 dark:text-success-500">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mx-4 mt-3 rounded-lg bg-error-50 px-3 py-2 text-theme-xs text-error-600 dark:bg-error-500/12 dark:text-error-400">
          {error}
        </p>
      ) : null}

      {!ticket ? (
        <p className="px-4 py-6 text-theme-sm text-gray-500 dark:text-gray-400">
          Place a <span className="font-medium text-success-600 dark:text-success-500">Long</span> or{" "}
          <span className="font-medium text-error-600 dark:text-error-400">Short</span> position on
          the chart. Its entry, stop and target land here.
        </p>
      ) : ticket.stage === "closed" ? (
        <ClosedForm ticket={ticket} account={account} submitting={submitting} actions={actions} />
      ) : (
        <LiveTicket ticket={ticket} account={account} price={price} actions={actions} />
      )}
    </aside>
  );
}

function StageBadge({ stage }: { stage: Ticket["stage"] }) {
  const map = {
    plan: ["Planned", "bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300"],
    open: ["Live", "bg-brand-50 text-brand-600 dark:bg-brand-500/15 dark:text-brand-400"],
    "tp-hit": ["Target hit", "bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-500"],
    closed: ["Closed", "bg-gray-100 text-gray-600 dark:bg-white/10 dark:text-gray-300"],
  } as const;
  const [label, tone] = map[stage];
  return <span className={`rounded-full px-2 py-0.5 text-theme-xs font-medium ${tone}`}>{label}</span>;
}

function LiveTicket({
  ticket,
  account,
  price,
  actions,
}: {
  ticket: Ticket;
  account: number;
  price: number | null;
  actions: PanelActions;
}) {
  const long = ticket.direction === "LONG";
  const planning = ticket.stage === "plan";
  const atBreakEven = isBreakEven(ticket);
  const { entry, target, stop } = ticket.levels;
  const live = ticket.stage !== "plan" && price !== null ? ticketPnl(ticket, account, price) : null;

  return (
    <div className="space-y-3 px-4 py-4">
      {ticket.stage === "tp-hit" ? (
        <div className="rounded-xl border border-success-200 bg-success-50 p-3 dark:border-success-500/30 dark:bg-success-500/10">
          <p className="text-theme-sm font-semibold text-gray-900 dark:text-white">Target reached</p>
          <p className="mt-1 text-theme-xs text-gray-600 dark:text-gray-300">
            Do you want to continue? Yes lets you move the target, then press play.
          </p>
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={actions.onContinue} className="flex-1 rounded-lg bg-brand-500 py-2 text-theme-xs font-semibold text-white hover:bg-brand-600">
              YES
            </button>
            <button type="button" onClick={actions.onCloseAtTarget} className="flex-1 rounded-lg border border-gray-300 py-2 text-theme-xs font-semibold text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-white/5">
              CLOSE
            </button>
          </div>
        </div>
      ) : null}

      {live ? <PnlCard pnl={live.pnl} r={live.r} /> : null}

      <Field label="Direction">
        <span className={`text-theme-sm font-semibold ${long ? "text-success-600 dark:text-success-500" : "text-error-600 dark:text-error-400"}`}>
          {ticket.direction}
        </span>
        <span className="ml-auto text-theme-xs text-gray-400">{ticket.tradeDate}</span>
      </Field>

      <Field label="Risk">
        <Select
          value={String(ticket.riskPercent)}
          options={RISK_PERCENTS.map(String)}
          format={(v) => `${v}%`}
          disabled={!planning}
          onChange={(v) => actions.onRisk(Number(v))}
        />
        {/* What the risk % means in money — the figure that actually matters
            when choosing it, so it is the one that stands out. */}
        <span className="shrink-0 rounded-md bg-yellow-100 px-2 py-1 text-theme-xs font-semibold tabular-nums text-yellow-800 dark:bg-yellow-300/15 dark:text-yellow-200">
          ${riskAmount(account, ticket.riskPercent).toFixed(0)}
        </span>
      </Field>

      <Field label="Entry">
        <Price value={ticket.fill?.entry ?? entry} disabled={!planning} onChange={(p) => actions.onLevel("entry", p)} />
      </Field>
      <Field label="SL">
        <Price value={stop} onChange={(p) => actions.onLevel("stop", p)} tone="text-error-600 dark:text-error-400" />
        {planning ? null : (
          <button
            type="button"
            onClick={actions.onBreakEven}
            disabled={!canBreakEven(ticket, price)}
            aria-pressed={atBreakEven}
            title={
              atBreakEven
                ? "The stop is at break even"
                : canBreakEven(ticket, price)
                  ? "Move the stop to the entry price"
                  : "Available once price is in profit"
            }
            className={`shrink-0 rounded-md border px-2.5 py-1.5 text-theme-xs font-semibold ${
              atBreakEven
                ? "border-brand-500 bg-brand-500 text-white"
                : "border-brand-300 text-brand-600 hover:bg-brand-50 disabled:border-gray-200 disabled:text-gray-400 disabled:hover:bg-transparent dark:border-brand-500/50 dark:text-brand-400 dark:hover:bg-brand-500/15 dark:disabled:border-gray-700 dark:disabled:text-gray-500"
            }`}
          >
            BE
          </button>
        )}
      </Field>
      <Field label="TP">
        <Price value={target} onChange={(p) => actions.onLevel("target", p)} tone="text-success-600 dark:text-success-500" />
      </Field>

      <Field label="Bias">
        <Select
          value={ticket.bias}
          options={BIASES}
          onChange={(bias) => actions.onPatch({ bias: bias as Bias })}
        />
      </Field>
      <Field label="Session">
        <Select
          value={ticket.session}
          options={SESSIONS}
          placeholder="Select"
          onChange={(session) => actions.onPatch({ session })}
        />
      </Field>
      <Field label="Setup">
        <Select
          value={ticket.setup}
          options={SETUPS}
          placeholder="Select"
          onChange={(setup) => actions.onPatch({ setup })}
        />
      </Field>

      <div className="flex gap-2 pt-1">
        {planning ? (
          <button
            type="button"
            onClick={actions.onTake}
            className={`flex-1 rounded-lg py-2.5 text-theme-sm font-semibold text-white ${long ? "bg-success-600 hover:bg-success-700" : "bg-error-600 hover:bg-error-700"}`}
          >
            {long ? "BUY" : "SELL"}
          </button>
        ) : null}
        <button
          type="button"
          onClick={planning ? actions.onDiscard : actions.onClose}
          disabled={ticket.stage === "tp-hit"}
          title={planning ? "Drop this trade without taking it" : "Close at the current price"}
          className="flex-1 rounded-lg border border-gray-300 py-2.5 text-theme-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-white/5"
        >
          CLOSE
        </button>
      </div>
      {ticket.fill ? (
        <p className="text-theme-xs text-gray-400">Filled {displayStamp(ticket.fill.time)}</p>
      ) : null}
    </div>
  );
}

function ClosedForm({
  ticket,
  account,
  submitting,
  actions,
}: {
  ticket: Ticket;
  account: number;
  submitting: boolean;
  actions: PanelActions;
}) {
  const { pnl, r } = ticketPnl(ticket, account, ticket.exit?.price ?? 0);
  const fileRef = useRef<HTMLInputElement>(null);

  const previews = useMemo(
    () => ticket.screenshots.map((file) => URL.createObjectURL(file)),
    [ticket.screenshots],
  );
  useEffect(() => () => previews.forEach((url) => URL.revokeObjectURL(url)), [previews]);

  const room = MAX_SCREENSHOTS_PER_TRADE - ticket.screenshots.length;
  /** Why the last image offered was turned away, if it was. */
  const [refused, setRefused] = useState<string | null>(null);
  /** Files are being dragged over the page right now. */
  const [dragging, setDragging] = useState(false);

  const add = (files: File[]) => {
    const images = files.filter((f) => ALLOWED_TYPES.includes(f.type) && f.size <= MAX_IMAGE_BYTES);
    const kept = images.slice(0, Math.max(room, 0));
    if (kept.length > 0) actions.onPatch({ screenshots: [...ticket.screenshots, ...kept] });

    // Saying nothing made a dropped image that was too big look like a drop
    // that simply did not work.
    if (files.some((f) => f.size > MAX_IMAGE_BYTES)) setRefused("Images over 5 MB are skipped.");
    else if (files.some((f) => !ALLOWED_TYPES.includes(f.type))) setRefused("Only PNG, JPEG, WebP or AVIF images.");
    else if (images.length > kept.length) setRefused(`Up to ${MAX_SCREENSHOTS_PER_TRADE} images per trade.`);
    else setRefused(null);
  };

  // A screenshot taken with Cmd+Shift+Ctrl+4 (or Win+Shift+S) and pasted
  // anywhere on the page lands here — the panel is the only thing open that
  // takes an image.
  const addRef = useRef(add);
  useEffect(() => {
    addRef.current = add;
  });
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
      if (files.length === 0) return;
      event.preventDefault();
      addRef.current(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  // Dragging works the same way: the screenshot thumbnail macOS leaves in the
  // corner can be dropped on the Chart box — or anywhere on the page, since
  // nothing else here takes a file. Without this the browser's own handling
  // won, and a drop simply opened the image in place of the app.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

    const enter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDragging(true);
    };
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const leave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      // dragleave fires for every child crossed; only the last one out counts.
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      addRef.current(Array.from(event.dataTransfer?.files ?? []));
    };

    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  const reason = ticket.exit?.reason;

  return (
    <div className="space-y-3 px-4 py-4">
      <PnlCard pnl={pnl} r={r} caption={reason === "TP" ? "Target hit" : reason === "SL" ? (isBreakEven(ticket) ? "Stopped at break even" : "Stopped out") : "Closed by hand"} />

      <Field label="Date">
        <input
          type="date"
          value={ticket.tradeDate}
          onChange={(e) => actions.onPatch({ tradeDate: e.target.value })}
          className={INPUT}
        />
      </Field>
      <Field label="Direction">
        <Select value={ticket.direction} options={DIRECTIONS} onChange={(d) => actions.onPatch({ direction: d as Direction })} />
      </Field>
      <Field label="Bias">
        <Select value={ticket.bias} options={BIASES} onChange={(b) => actions.onPatch({ bias: b as Bias })} />
      </Field>
      <Field label="Session">
        <Select value={ticket.session} options={SESSIONS} placeholder="Select" onChange={(session) => actions.onPatch({ session })} />
      </Field>
      <Field label="Setup">
        <Select value={ticket.setup} options={SETUPS} placeholder="Select" onChange={(setup) => actions.onPatch({ setup })} />
      </Field>
      <Field label="Risk">
        <Select
          value={String(ticket.riskPercent)}
          options={RISK_PERCENTS.map(String)}
          format={(v) => `${v}%`}
          onChange={(v) => actions.onPatch({ riskPercent: Number(v), pnlOverride: null })}
        />
      </Field>
      <Field label="PnL">
        <input
          type="number"
          step="0.01"
          value={ticket.pnlOverride ?? (Math.round(pnl * 100) / 100).toString()}
          onChange={(e) => actions.onPatch({ pnlOverride: e.target.value, result: null })}
          className={`${INPUT} tnum`}
        />
      </Field>
      {/* Fixed by the session, so Home and Analytics file it where the
          session says rather than wherever the panel was last left. */}
      <Field label="Sheet">
        <span className="text-theme-sm font-medium text-gray-800 dark:text-gray-200">v{ticket.version}</span>
      </Field>

      <div
        className={`-m-1.5 rounded-lg p-1.5 transition-colors ${
          dragging ? "bg-brand-500/10 outline-2 outline-dashed outline-brand-400" : ""
        }`}
      >
        <p className="mb-1.5 text-theme-xs font-medium text-gray-500 dark:text-gray-400">Chart</p>
        <div className="flex flex-wrap gap-2">
          {previews.map((url, index) => (
            <span key={url} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt={`Chart ${index + 1}`} className="h-12 w-16 rounded-md object-cover ring-1 ring-gray-200 dark:ring-gray-700" />
              <button
                type="button"
                aria-label={`Remove chart ${index + 1}`}
                onClick={() => actions.onPatch({ screenshots: ticket.screenshots.filter((_, i) => i !== index) })}
                className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-gray-800 text-[10px] text-white ring-2 ring-white hover:bg-error-500 dark:ring-gray-900"
              >
                ×
              </button>
            </span>
          ))}
          {room > 0 ? (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              title="Add a chart image — or drop / paste a screenshot anywhere on the page"
              className={`flex h-12 w-16 items-center justify-center rounded-md border border-dashed text-lg transition-colors hover:border-brand-400 hover:text-brand-500 ${
                dragging
                  ? "border-brand-400 text-brand-500"
                  : "border-gray-300 text-gray-500 dark:border-gray-700 dark:text-gray-400"
              }`}
            >
              +
            </button>
          ) : null}
        </div>
        <p className="mt-1 text-theme-xs text-gray-400">
          {dragging ? "Drop to attach." : "Drag a screenshot here, paste it (⌘V) or press +."}
        </p>
        {refused ? <p className="mt-1 text-theme-xs text-error-500">{refused}</p> : null}
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={ALLOWED_TYPES.join(",")}
          className="hidden"
          onChange={(e) => {
            add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </div>

      <div>
        <p className="mb-1.5 text-theme-xs font-medium text-gray-500 dark:text-gray-400">Remarks</p>
        <textarea
          rows={3}
          value={ticket.remarks}
          onChange={(e) => actions.onPatch({ remarks: e.target.value })}
          placeholder="What went right, or what to fix"
          className={`${INPUT} resize-y`}
        />
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={actions.onSubmit}
          disabled={submitting}
          className="flex-1 rounded-lg bg-brand-500 py-2.5 text-theme-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-50"
        >
          {submitting ? "Saving…" : "SUBMIT"}
        </button>
        <button
          type="button"
          onClick={actions.onDiscard}
          disabled={submitting}
          title="Discard without saving"
          className="rounded-lg border border-gray-300 px-3 py-2.5 text-theme-xs font-medium text-gray-600 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-white/5"
        >
          Discard
        </button>
      </div>
    </div>
  );
}

/** Green above zero, red below — the figure the whole panel is about. */
export function PnlCard({ pnl, r, caption }: { pnl: number; r: number; caption?: string }) {
  const tone =
    pnl > 0
      ? "bg-success-50 text-success-700 dark:bg-success-500/12 dark:text-success-500"
      : pnl < 0
        ? "bg-error-50 text-error-600 dark:bg-error-500/12 dark:text-error-400"
        : "bg-gray-100 text-gray-600 dark:bg-white/5 dark:text-gray-300";
  return (
    <div className={`rounded-xl px-3 py-2.5 ${tone}`}>
      <p className="text-theme-xs opacity-80">{caption ?? "Unrealised PnL"}</p>
      <p className="tnum text-xl font-semibold">
        {formatPnl(pnl)} <span className="text-theme-sm font-medium">({r >= 0 ? "+" : "−"}{Math.abs(r).toFixed(2)}R)</span>
      </p>
    </div>
  );
}

/** Cents matter on a single trade, unlike the sheet's month totals. */
export function formatPnl(pnl: number): string {
  if (Math.abs(pnl) < 0.005) return "$0.00";
  return `${pnl > 0 ? "+" : "−"}$${Math.abs(pnl).toFixed(2)}`;
}

const INPUT =
  "w-full rounded-md border border-gray-200 bg-white px-2 py-1.5 text-theme-xs text-gray-800 outline-none focus:border-brand-400 disabled:opacity-60 dark:border-gray-700 dark:bg-white/5 dark:text-gray-200";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-16 shrink-0 text-theme-xs text-gray-500 dark:text-gray-400">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

function Select({
  value,
  options,
  onChange,
  format,
  placeholder = "—",
  disabled,
}: {
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  format?: (value: string) => string;
  placeholder?: string;
  disabled?: boolean;
}) {
  // The native arrow sits flush against the border and ignores padding, so it
  // is hidden and drawn here with room to breathe on the right.
  return (
    <span className="relative block min-w-0 flex-1">
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT} appearance-none pr-9`}
      >
        <option value="" disabled>
          {placeholder}
        </option>
        {options.map((option) => (
          <option key={option} value={option}>
            {format ? format(option) : option}
          </option>
        ))}
      </select>
      <svg
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-gray-400"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <path d="M6 9.5l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function Price({
  value,
  onChange,
  disabled,
  tone = "",
}: {
  value: number;
  onChange: (price: number) => void;
  disabled?: boolean;
  tone?: string;
}) {
  return (
    <input
      type="number"
      step={0.00001}
      value={Number(value.toFixed(5))}
      disabled={disabled}
      onChange={(e) => {
        const next = Number(e.target.value);
        if (Number.isFinite(next) && next > 0) onChange(next);
      }}
      className={`${INPUT} tnum font-medium ${tone}`}
    />
  );
}
