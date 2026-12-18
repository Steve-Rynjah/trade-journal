"use client";

import { useMemo, useState } from "react";

import type { BacktestSession } from "@/lib/backtest/sessions";

import {
  DayPerformanceCard,
  TradeDistributionCard,
  WinLossCard,
} from "@/app/components/charts/distribution-cards";
import { LongShortCard } from "@/app/components/charts/long-short-card";
import { PerformanceCard } from "@/app/components/charts/performance-card";
import { PnlCard } from "@/app/components/charts/pnl-card";
import { SetupsChart } from "@/app/components/charts/setups-chart";
import { SheetFiguresCards } from "@/app/components/charts/sheet-figures";
import { TradeCalendar } from "@/app/components/charts/trade-calendar";
import { WinLoseDonut } from "@/app/components/charts/win-lose-donut";
import { CALENDAR_ICON, SHEET_ICON } from "@/app/components/period-filter";
import { CheckboxMenu, SelectMenu } from "@/app/components/select-menu";
import { useSessions, useTrades } from "@/app/components/shell/app-data";
import { Card, CardHeader } from "@/app/components/ui";
import {
  ACCOUNT_SIZES,
  MONTHS,
  accountOf,
  availableVersions,
  breakdown,
  latestSheet,
  computePnl,
  filterVersion,
  formatMoney,
  monthOf,
  monthsCovered,
  setupScores,
  sheetFigures,
  splitResults,
  versionLabel,
  weekdayBreakdown,
  yearOf,
} from "@/lib/stats";

/** `5000` → `5k`, the way an account size is usually written. */
function accountLabel(size: number): string {
  return size % 1000 === 0 ? `${size / 1000}k` : formatMoney(size);
}

/** `2026-08` keys for every month a session's replay has covered so far. */
function sessionMonths(session: BacktestSession): string[] {
  const keys: string[] = [];
  const at = new Date(session.startTime * 1000);
  const end = new Date(session.cursorTime * 1000);
  let y = at.getUTCFullYear();
  let m = at.getUTCMonth() + 1;
  while (y < end.getUTCFullYear() || (y === end.getUTCFullYear() && m <= end.getUTCMonth() + 1)) {
    keys.push(`${y}-${String(m).padStart(2, "0")}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return keys;
}

const DASH = "–";

const periodKey = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;

/** `February`, `Feb, Mar, Apr`, then `4 months` once names would not fit. */
function monthsText(months: number[]): string {
  if (months.length === 0) return DASH;
  if (months.length === 1) return MONTHS[months[0] - 1];
  if (months.length <= 3) return months.map((month) => MONTHS[month - 1].slice(0, 3)).join(", ");
  return `${months.length} months`;
}

export default function AnalyticsPage() {
  const trades = useTrades();

  /**
   * The backtest sessions, which decide what can be picked at all: only the
   * versions they use, and only the months they (and their trades) cover.
   */
  const sessions = useSessions();

  // Nothing is picked on arrival: Analytics opens on "–" rather than on a
  // sheet chosen for you, which only ever showed an empty December.
  // …unless a trade exists: then it opens on the latest one's sheet, so a trade
  // just submitted from the chart is what you land on.
  const [opening] = useState(() => latestSheet(trades));
  const [version, setVersion] = useState<number | null>(opening?.version ?? null);
  /** Calendar order, any number of them; every figure below reads them together. */
  const [months, setMonths] = useState<number[]>(opening ? [opening.month] : []);
  const [year, setYear] = useState<number | null>(opening?.year ?? null);

  const versionSessions = useMemo(
    () => sessions.filter((s) => s.version === version),
    [sessions, version],
  );

  const runTrades = useMemo(
    () => (version === null ? [] : filterVersion(trades, version)),
    [trades, version],
  );

  /** Every `YYYY-MM` the chosen version has a session or a trade in. */
  const periods = useMemo(() => {
    const keys = new Set<string>();
    for (const session of versionSessions) for (const key of sessionMonths(session)) keys.add(key);
    for (const trade of runTrades) keys.add(trade.tradeDate.slice(0, 7));
    return [...keys].sort();
  }, [versionSessions, runTrades]);

  const versionChoices = useMemo(() => availableVersions(trades, sessions), [trades, sessions]);
  const yearChoices = [...new Set(periods.map((key) => Number(key.slice(0, 4))))];
  const monthChoices = [
    ...new Set(
      periods
        .filter((key) => year === null || Number(key.slice(0, 4)) === year)
        .map((key) => Number(key.slice(5, 7))),
    ),
  ].sort((a, b) => a - b);

  const picked = version !== null && months.length > 0 && year !== null;

  // One version, however many months: two runs of August are two different
  // answers to "how did August go", so those are never averaged together.
  const scoped = useMemo(
    () => runTrades.filter((trade) => yearOf(trade) === year && months.includes(monthOf(trade))),
    [runTrades, months, year],
  );

  // Not a choice: the account the version's backtest sessions were created
  // with, as carried on the trades submitted from them.
  const sessionAccount = accountOf(
    versionSessions.map((s) => ({ accountSize: s.balance })),
  );
  const accountKnown = version !== null && (versionSessions.length > 0 || runTrades.some((t) => t.accountSize !== null));
  const accountSize = !accountKnown
    ? ACCOUNT_SIZES[0]
    : runTrades.some((t) => t.accountSize !== null)
      ? accountOf(scoped, runTrades)
      : sessionAccount;

  const periodLabel = picked ? `${monthsText(months)} ${year} · ${versionLabel(version)}` : "the sheet";

  // Everything below the top-left card answers for the months ticked.
  const sheetSplit = splitResults(scoped);
  // Each trade counts the money it recorded — no risk to choose here.
  const pnl = computePnl(scoped, accountSize);

  // The exception: the run itself, read across every month it has been tried
  // against. Picking v1 asks "how is my first pass doing" — Jan v1 and Aug v1
  // are the same attempt at different months, so they are judged together.
  const runSplit = splitResults(runTrades);
  const runPnl = computePnl(runTrades, accountSize);
  const total = breakdown(scoped, accountSize);
  const weekdays = weekdayBreakdown(scoped, accountSize);
  const setups = setupScores(scoped);

  return (
    <div className="mx-auto flex w-full max-w-[100rem] flex-col">
      {/* Before the first backtest session there is nothing to scope to, so the
          pickers are left out entirely rather than shown as dashes. */}
      {versionChoices.length === 0 ? null : (
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SelectMenu
            label="Version sheet"
            value={version}
            placeholder={DASH}
            options={versionChoices.map((value) => ({ value, label: versionLabel(value) }))}
            onChange={(next) => {
              setVersion(next);
              // A month the new version never covered would leave an empty
              // sheet that looks like a bad run rather than no run at all.
              setMonths([]);
              setYear(null);
            }}
            icon={SHEET_ICON}
            widthClass="w-40"
          />
          <CheckboxMenu
            label="Months"
            text={monthsText(months)}
            values={months}
            allLabel="All months"
            options={monthChoices.map((value) => ({ value, label: MONTHS[value - 1] }))}
            onChange={(next) => {
              // A month alone says nothing without a year, so ticking one first
              // takes the latest year it was traded in.
              const inYear = year ?? Math.max(
                ...periods
                  .filter((key) => next.includes(Number(key.slice(5, 7))))
                  .map((key) => Number(key.slice(0, 4))),
              );
              if (next.length > 0) setYear(inYear);
              setMonths(next.filter((month) => periods.includes(periodKey(inYear, month))));
            }}
            icon={CALENDAR_ICON}
            widthClass="w-48"
          />
          <SelectMenu
            label="Year"
            value={year}
            placeholder={DASH}
            options={yearChoices.map((value) => ({ value, label: String(value) }))}
            onChange={(next) => {
              setYear(next);
              setMonths(months.filter((month) => next !== null && periods.includes(periodKey(next, month))));
            }}
            widthClass="w-40"
          />
          <span
            title={
              accountKnown
                ? `Account size — set when the backtest session was created (${formatMoney(accountSize)})`
                : "Account size — pick a version to see it"
            }
            className="inline-flex items-center gap-2.5 rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-theme-sm font-medium text-gray-700 shadow-theme-xs dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300"
          >
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="text-gray-500 dark:text-gray-400">
              <rect x="2.8" y="5.5" width="18.4" height="13" rx="3" stroke="currentColor" strokeWidth="1.6" />
              <circle cx="12" cy="12" r="2.6" stroke="currentColor" strokeWidth="1.6" />
            </svg>
            {accountKnown ? accountLabel(accountSize) : DASH}
          </span>
        </div>
        <p className="tnum text-theme-sm text-gray-500 dark:text-gray-400">
          {picked ? (
            <>
              <span className="font-semibold text-gray-800 dark:text-white/90">{scoped.length}</span>{" "}
              {scoped.length === 1 ? "trade" : "trades"} on {periodLabel}
            </>
          ) : (
            "Pick a version and one or more months"
          )}
        </p>
      </div>
      )}

      {/* Row 1 — the run so far, and what this sheet was worth.
          `items-stretch` so the two cards share a height and the figures inside
          them line up rather than each floating in its own box. */}
      <div className="grid items-stretch gap-4 sm:grid-cols-2">
        <PerformanceCard
          label={version === null ? "Performance — in %" : `${versionLabel(version)} performance — in %`}
          hint={version === null ? "Pick a version" : `Every ${versionLabel(version)} sheet, across all months`}
          netPercent={runPnl.netPercent}
          split={runSplit}
          months={monthsCovered(runTrades)}
        />
        <PnlCard pnl={pnl} trades={scoped.length} known={accountKnown} />
      </div>

      {/* Row 2 — the figures behind that, then who wins, when, and for how much. */}
      <SheetFiguresCards figures={sheetFigures(scoped, accountSize)} />

      <div className="mt-5 grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <WinLossCard total={total} />
        <TradeDistributionCard rows={weekdays} />
        <DayPerformanceCard rows={weekdays} net={total.net} />
      </div>

      {/* Row 3 — the split drawn, then the two directions against each other. */}
      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader
            title="Win, Lose & BE %"
            hint={
              sheetSplit.total === 0
                ? `Nothing logged in ${periodLabel}`
                : `${sheetSplit.wins} of ${sheetSplit.total} trades won${
                    sheetSplit.breakevens > 0 ? `, ${sheetSplit.breakevens} break even` : ""
                  }`
            }
          />
          <div className="px-5 pb-6">
            <WinLoseDonut split={sheetSplit} />
          </div>
        </Card>

        <LongShortCard
          trades={scoped}
          accountSize={accountSize}
        />
      </div>

      {/* Row 4 — which setups get taken, beside where they
          fall in the month. `items-start` so the left column stacks at its own
          height rather than stretching to the calendar's. */}
      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="flex flex-col gap-5">
          <Card>
            <CardHeader title="Setups" hint="Winning trades minus losing trades, by setup" />
            <SetupsChart rows={setups} empty="No tagged setups in this period" />
          </Card>
        </div>

        <Card>
          <CardHeader
            title={picked ? periodLabel : "Calendar"}
            hint="Green closed the day up, red closed it down"
          />
          {picked ? (
            <div className={months.length > 1 ? "grid gap-x-2 gap-y-4 lg:grid-cols-2" : ""}>
              {months.map((month) => (
                <section key={month}>
                  {months.length > 1 ? (
                    <h3 className="px-5 pb-3 text-theme-sm font-semibold text-gray-800 dark:text-white/90">
                      {MONTHS[month - 1]} {year}
                    </h3>
                  ) : null}
                  {/* Only its own trades: a neighbour's would otherwise show
                      on the days each grid borrows from the next month. */}
                  <TradeCalendar
                    trades={scoped.filter((trade) => monthOf(trade) === month)}
                    month={month}
                    year={year}
                  />
                </section>
              ))}
            </div>
          ) : (
            <p className="px-5 pb-6 text-theme-sm text-gray-500 dark:text-gray-400">
              Pick a version and one or more months to see them here.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
