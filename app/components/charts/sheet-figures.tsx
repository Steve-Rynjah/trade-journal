import type { ReactNode } from "react";

import { Card, CardHeader } from "@/app/components/ui";
import { formatSignedCents, type DayTotal, type SheetFigures } from "@/lib/stats";

const DASH = "–";

/** Blue is made, red is lost — the same pair every chart on the page uses. */
export function moneyTone(amount: number | null): string {
  if (amount === null || Math.abs(amount) < 0.005) return "text-gray-800 dark:text-white/90";
  return amount > 0 ? "text-brand-500 dark:text-brand-400" : "text-error-600 dark:text-error-500";
}

function Tile({
  label,
  children,
  tone = "text-gray-800 dark:text-white/90",
  note,
}: {
  label: string;
  children: ReactNode;
  tone?: string;
  note?: string;
}) {
  return (
    <div className="rounded-xl border border-gray-200 px-4 py-3 dark:border-gray-800 dark:bg-white/[0.02]">
      <dt className="text-theme-xs uppercase tracking-[0.06em] text-gray-500 dark:text-gray-400">{label}</dt>
      <dd className={`tnum mt-1 text-base font-semibold ${tone}`}>
        {children}
        {note ? (
          <span className="ml-2 text-theme-xs font-normal text-gray-500 dark:text-gray-400">{note}</span>
        ) : null}
      </dd>
    </div>
  );
}

const money = (amount: number | null) => (amount === null ? DASH : formatSignedCents(amount));

/** `2026-10-25` → `Oct 25`. */
function dayLabel(day: DayTotal | null): string | undefined {
  if (!day) return undefined;
  return new Date(`${day.date}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

const count = (n: number, one: string, many: string) => (n === 0 ? DASH : `${n} ${n === 1 ? one : many}`);

/** The sheet's headline figures: what a trade is worth, and how the days ran. */
export function SheetFiguresCards({ figures }: { figures: SheetFigures }) {
  return (
    <div className="mt-5 grid gap-5 xl:grid-cols-2">
      <Card>
        <CardHeader title="Trade figures" hint="What a win and a loss are worth" />
        <dl className="grid gap-3 px-5 pb-5 sm:grid-cols-2">
          <Tile label="Avg win" tone={moneyTone(figures.avgWin)}>{money(figures.avgWin)}</Tile>
          <Tile label="Avg loss" tone={moneyTone(figures.avgLoss)}>{money(figures.avgLoss)}</Tile>
          <Tile label="Largest win" tone={moneyTone(figures.largestWin)}>{money(figures.largestWin)}</Tile>
          <Tile label="Largest loss" tone={moneyTone(figures.largestLoss)}>{money(figures.largestLoss)}</Tile>
        </dl>
      </Card>

      <Card>
        <CardHeader title="Streaks & days" hint="Longest runs, and the best and worst day" />
        <dl className="grid gap-3 px-5 pb-5 sm:grid-cols-2 lg:grid-cols-3">
          <Tile label="Best streak" tone={moneyTone(figures.winStreak || null)}>
            {count(figures.winStreak, "win", "wins")}
          </Tile>
          <Tile label="Best day" tone={moneyTone(figures.bestDay?.net ?? null)} note={dayLabel(figures.bestDay)}>
            {money(figures.bestDay?.net ?? null)}
          </Tile>
          <Tile
            label="Trading days"
            note={figures.tradingDays > 0 ? `${figures.profitDays} profit / ${figures.lossDays} loss` : undefined}
          >
            {figures.tradingDays || DASH}
          </Tile>
          <Tile label="Worst streak" tone={moneyTone(-figures.lossStreak || null)}>
            {count(figures.lossStreak, "loss", "losses")}
          </Tile>
          <Tile label="Worst day" tone={moneyTone(figures.worstDay?.net ?? null)} note={dayLabel(figures.worstDay)}>
            {money(figures.worstDay?.net ?? null)}
          </Tile>
          <Tile label="Profit factor">
            {figures.profitFactor === null ? DASH : figures.profitFactor.toFixed(2)}
          </Tile>
        </dl>
      </Card>
    </div>
  );
}
