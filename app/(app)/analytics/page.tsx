"use client";

import { useMemo, useState } from "react";

import type { BacktestSession } from "@/lib/backtest/sessions";

import { LongShortCard } from "@/app/components/charts/long-short-card";
import { PerformanceCard } from "@/app/components/charts/performance-card";
import { PnlCard } from "@/app/components/charts/pnl-card";
import { SetupsChart } from "@/app/components/charts/setups-chart";
import { TradingDaysChart } from "@/app/components/charts/trading-days-chart";
import { TradeCalendar } from "@/app/components/charts/trade-calendar";
import { WinLoseDonut } from "@/app/components/charts/win-lose-donut";
import { CALENDAR_ICON, SHEET_ICON } from "@/app/components/period-filter";
import { SelectMenu } from "@/app/components/select-menu";
import { useSessions, useTrades } from "@/app/components/shell/app-data";
import { Card, CardHeader } from "@/app/components/ui";
import {
  ACCOUNT_SIZES,
  MONTHS,
  accountOf,
  availableVersions,
  latestSheet,
  computePnl,
  filterSheet,
  filterVersion,
  formatMoney,
  monthsCovered,
  sessionScores,
  setupScores,
  splitResults,
  versionLabel,
  tradingDaysByWeekday,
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
  const [month, setMonth] = useState<number | null>(opening?.month ?? null);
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

  const picked = version !== null && month !== null && year !== null;

  // One sheet, not one month: two runs of August are two different answers to
  // "how did August go", and averaging them together would answer neither.
  const scoped = useMemo(
    () => (picked ? filterSheet(trades, month, year, version) : []),
    [picked, trades, month, year, version],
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

  const periodLabel = picked ? `${MONTHS[month - 1]} ${year} · ${versionLabel(version)}` : "the sheet";

  // Everything below the top-left card answers for this one sheet.
  const sheetSplit = splitResults(scoped);
  // Each trade counts the money it recorded — no risk to choose here.
  const pnl = computePnl(scoped, accountSize);

  // The exception: the run itself, read across every month it has been tried
  // against. Picking v1 asks "how is my first pass doing" — Jan v1 and Aug v1
  // are the same attempt at different months, so they are judged together.
  const runSplit = splitResults(runTrades);
  const runPnl = computePnl(runTrades, accountSize);
  const weekdays = tradingDaysByWeekday(scoped);
  const setups = setupScores(scoped);
  const sessionOpens = sessionScores(scoped);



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
              setMonth(null);
              setYear(null);
            }}
            icon={SHEET_ICON}
            widthClass="w-40"
          />
          <SelectMenu
            label="Month"
            value={month}
            placeholder={DASH}
            options={monthChoices.map((value) => ({ value, label: MONTHS[value - 1] }))}
            onChange={setMonth}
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
              if (month !== null && !periods.includes(`${next}-${String(month).padStart(2, "0")}`)) {
                setMonth(null);
              }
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
            "Pick a version, month and year"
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

      {/* Row 2 — the split drawn, then the two directions against each other. */}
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

      {/* Row 3 — which days pay and which setups get taken, beside where they
          fall in the month. `items-start` so the left column stacks at its own
          height rather than stretching to the calendar's. */}
      <div className="mt-5 grid items-start gap-5 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="flex flex-col gap-5">
          <Card>
            <CardHeader
              title="Trading days"
              hint="Winning days minus losing days, by weekday"
            />
            <TradingDaysChart rows={weekdays} />
          </Card>

          <Card>
            <CardHeader title="Sessions" hint="Winning trades minus losing trades, London Open and New York Open" />
            <SetupsChart rows={sessionOpens} empty="No London Open or New York Open trades this month" />
          </Card>

          <Card>
            <CardHeader title="Setups" hint="Winning trades minus losing trades, by setup" />
            <SetupsChart rows={setups} empty="No tagged setups this month" />
          </Card>
        </div>

        <Card>
          <CardHeader
            title={picked ? periodLabel : "Calendar"}
            hint="Green closed the day up, red closed it down"
          />
          {picked ? (
            <TradeCalendar trades={scoped} month={month} year={year} />
          ) : (
            <p className="px-5 pb-6 text-theme-sm text-gray-500 dark:text-gray-400">
              Pick a version, month and year to see the month.
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
