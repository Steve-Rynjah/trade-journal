import type { ReactNode } from "react";

import { Card, CardHeader } from "@/app/components/ui";
import { formatSignedCents, type Breakdown, type LabelledBreakdown } from "@/lib/stats";

import { moneyTone } from "./sheet-figures";

const WON = "bg-brand-500";
const LOST = "bg-error-500";
const EVEN = "bg-gray-500";

function Key({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`h-2.5 w-2.5 rounded-sm ${color}`} aria-hidden="true" />
      {children}
    </span>
  );
}

/** Pushed to the bottom, so the three cards' legends share a line. */
function Legend({ children, total }: { children: ReactNode; total: ReactNode }) {
  return (
    <div className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-4 text-theme-xs text-gray-500 dark:border-gray-800 dark:text-gray-400">
      <span className="flex flex-wrap gap-4">{children}</span>
      <span className="tnum">{total}</span>
    </div>
  );
}

function segments(row: Breakdown) {
  return [
    { key: "won", count: row.wins, color: WON },
    { key: "break even", count: row.breakevens, color: EVEN },
    { key: "lost", count: row.losses, color: LOST },
  ].filter((segment) => segment.count > 0);
}

/** Wins against losses as one bar, over the money each side came to. */
export function WinLossCard({ total }: { total: Breakdown }) {
  const rows = [
    { label: "Gross profit", amount: total.grossProfit, color: WON },
    { label: "Gross loss", amount: total.grossLoss, color: LOST },
  ];

  return (
    <Card className="flex flex-col">
      <CardHeader title="Win/loss distribution" hint="Trades won and lost, and what they came to" />
      <div className="flex flex-1 flex-col px-5 pb-5">
        <div className="flex h-11 gap-0.5 overflow-hidden rounded-lg bg-gray-100 dark:bg-white/[0.04]">
          {segments(total).map((segment) => (
            <span
              key={segment.key}
              title={`${segment.count} ${segment.key}`}
              className={`tnum flex min-w-8 items-center justify-center text-theme-sm font-semibold text-white ${segment.color}`}
              style={{ flexGrow: segment.count, flexBasis: 0 }}
            >
              {segment.count}
              {segment.key === "won" ? "W" : segment.key === "lost" ? "L" : "BE"}
            </span>
          ))}
        </div>

        <dl className="my-5 flex flex-col gap-3.5 text-theme-sm">
          {rows.map((row) => (
            <div key={row.label} className="flex items-center justify-between gap-3">
              <dt className="text-gray-500 dark:text-gray-400">
                <Key color={row.color}>{row.label}</Key>
              </dt>
              <dd className={`tnum font-semibold ${moneyTone(row.amount)}`}>{formatSignedCents(row.amount)}</dd>
            </div>
          ))}
        </dl>

        <Legend
          total={
            <span className={`text-theme-sm font-semibold ${moneyTone(total.net)}`}>
              {formatSignedCents(total.net)}
            </span>
          }
        >
          <span className="text-theme-sm">Net result</span>
        </Legend>
      </div>
    </Card>
  );
}

/** How many trades each weekday took, and how they ended. */
export function TradeDistributionCard({ rows }: { rows: LabelledBreakdown[] }) {
  const max = Math.max(1, ...rows.map((row) => row.total));
  const total = rows.reduce((sum, row) => sum + row.total, 0);

  return (
    <Card className="flex flex-col">
      <CardHeader title="Trade distribution" hint="Winning and losing trades per day of the week" />
      <div className="flex flex-1 flex-col px-5 pb-5">
        <ul className="mb-5 flex flex-col gap-3">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center gap-3">
              <span className="w-8 shrink-0 text-theme-sm text-gray-500 dark:text-gray-400">{row.label}</span>
              <span className="h-7 flex-1 rounded-md bg-gray-100 dark:bg-white/[0.04]">
                <span
                  className="animate-grow-x flex h-full gap-0.5 overflow-hidden rounded-md"
                  style={{ width: `${(row.total / max) * 100}%` }}
                >
                  {segments(row).map((segment) => (
                    <span
                      key={segment.key}
                      title={`${row.label}: ${segment.count} ${segment.key}`}
                      className={`tnum flex items-center justify-center text-theme-xs font-semibold text-white ${segment.color}`}
                      style={{ flexGrow: segment.count, flexBasis: 0 }}
                    >
                      {segment.count}
                    </span>
                  ))}
                </span>
              </span>
              <span className="tnum w-7 shrink-0 text-right text-theme-sm font-semibold text-gray-800 dark:text-white/90">
                {row.total || "–"}
              </span>
            </li>
          ))}
        </ul>
        <Legend total={`${total} closed ${total === 1 ? "trade" : "trades"}`}>
          <Key color={WON}>Won</Key>
          <Key color={LOST}>Lost</Key>
          <Key color={EVEN}>Break even</Key>
        </Legend>
      </div>
    </Card>
  );
}

/** Money won against money lost per weekday, either side of one zero line. */
export function DayPerformanceCard({ rows, net }: { rows: LabelledBreakdown[]; net: number }) {
  // One scale for both directions, so a dollar lost is as long as one won.
  const down = Math.max(0, ...rows.map((row) => -row.grossLoss));
  const up = Math.max(0, ...rows.map((row) => row.grossProfit));
  const span = down + up || 1;
  const zero = down + up === 0 ? 50 : (down / span) * 100;

  return (
    <Card className="flex flex-col">
      <CardHeader title="Day performance" hint="Won vs lost by day of the week, net on the right" />
      <div className="flex flex-1 flex-col px-5 pb-5">
        <ul className="mb-4 flex flex-col gap-2">
          {rows.map((row) => (
            <li key={row.label} className="flex items-start gap-3">
              <span className="w-8 shrink-0 text-theme-sm text-gray-500 dark:text-gray-400">{row.label}</span>
              <div className="min-w-0 flex-1 pt-1">
                <div
                  className="relative h-3 rounded bg-gray-100 dark:bg-white/[0.04]"
                  title={`${row.label}: ${formatSignedCents(row.grossProfit)} won, ${formatSignedCents(row.grossLoss)} lost`}
                >
                  <span
                    className={`absolute inset-y-0 rounded-l ${LOST}`}
                    style={{ right: `${100 - zero}%`, width: `${(-row.grossLoss / span) * 100}%` }}
                  />
                  <span
                    className={`absolute inset-y-0 rounded-r ${WON}`}
                    style={{ left: `${zero}%`, width: `${(row.grossProfit / span) * 100}%` }}
                  />
                  <span
                    className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 bg-gray-300 dark:bg-gray-600"
                    style={{ left: `${zero}%` }}
                    aria-hidden="true"
                  />
                </div>
                <div className="tnum flex h-[18px] justify-between text-[11px] leading-[18px]">
                  <span className={moneyTone(row.grossLoss)}>
                    {row.grossLoss < 0 ? formatSignedCents(row.grossLoss) : ""}
                  </span>
                  <span className={moneyTone(row.grossProfit)}>
                    {row.grossProfit > 0 ? formatSignedCents(row.grossProfit) : ""}
                  </span>
                </div>
              </div>
              <span className={`tnum w-[5.5rem] shrink-0 text-right text-theme-sm font-semibold ${moneyTone(row.net)}`}>
                {row.total === 0 ? "–" : formatSignedCents(row.net)}
              </span>
            </li>
          ))}
        </ul>
        <Legend
          total={
            <>
              Net <span className={`ml-1 font-semibold ${moneyTone(net)}`}>{formatSignedCents(net)}</span>
            </>
          }
        >
          <Key color={WON}>Won</Key>
          <Key color={LOST}>Lost</Key>
        </Legend>
      </div>
    </Card>
  );
}
