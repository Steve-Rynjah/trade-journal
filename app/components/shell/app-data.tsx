"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

import type { BacktestSession } from "@/lib/backtest/sessions";
import {
  ACCOUNT_SIZES,
  DEFAULT_RISK_PERCENT,
  FIRST_VERSION,
  MONTHS,
  availableVersions,
  latestSheet,
  versionLabel,
  type AccountSize,
  type RiskPercent,
} from "@/lib/stats";
import type { TradeWithScreenshot } from "@/lib/types";

/* ---------------------------------------------------------------------------
   The journal is read once, in the (app) layout, and handed to both tabs from
   here. Layouts survive navigation, so switching between Home and Analytics
   costs no round trip at all.
   --------------------------------------------------------------------------- */

const TradesContext = createContext<TradeWithScreenshot[] | null>(null);

export function useTrades(): TradeWithScreenshot[] {
  const trades = useContext(TradesContext);
  if (trades === null) {
    throw new Error("useTrades must be used inside <AppData>.");
  }
  return trades;
}

/** The sheet both tabs are scoped to — always a concrete month, year and run. */
type PeriodStore = {
  month: number;
  year: number;
  /** The version sheet: v1 is the first run of the month, v2 the next. */
  version: number;
  /** Drives the PnL figure on Analytics; kept here so it survives a tab switch. */
  accountSize: AccountSize;
  /** How much of the balance rides on each trade — the other half of the PnL. */
  riskPercent: RiskPercent;
  setMonth: (month: number) => void;
  setYear: (year: number) => void;
  setVersion: (version: number) => void;
  setAccountSize: (size: AccountSize) => void;
  setRiskPercent: (percent: RiskPercent) => void;
};

const PeriodContext = createContext<PeriodStore | null>(null);

const SessionsContext = createContext<BacktestSession[]>([]);

/** Every backtest session, for the pages that are scoped by them. */
export function useSessions(): BacktestSession[] {
  return useContext(SessionsContext);
}

export function usePeriod(): PeriodStore {
  const period = useContext(PeriodContext);
  if (period === null) {
    throw new Error("usePeriod must be used inside <AppData>.");
  }
  return period;
}

export type Sheet = {
  month: number;
  year: number;
  version: number;
  /**
   * The versions on offer: those backtest sessions use, plus any holding
   * trades. Empty before the first session, when no picker is shown at all.
   */
  versions: readonly number[];
  /** `August 2026 · v2` — one phrase both tabs title themselves with. */
  label: string;
};

/** The sheet on screen: the month, the year and the run, as one thing. */
export function useSheet(): Sheet {
  const { month, year, version } = usePeriod();
  const trades = useTrades();
  const sessions = useSessions();
  const versions = availableVersions(trades, sessions);
  // Stay on the chosen version while it exists; otherwise the first one that
  // does, or v1 when there is nothing yet (a trade typed by hand lands there).
  const active = versions.includes(version) ? version : (versions[0] ?? FIRST_VERSION);

  return {
    month,
    year,
    version: active,
    versions,
    label: `${MONTHS[month - 1]} ${year} · ${versionLabel(active)}`,
  };
}

export function AppData({
  trades,
  sessions,
  children,
}: {
  trades: TradeWithScreenshot[];
  sessions: BacktestSession[];
  children: ReactNode;
}) {
  const today = new Date();
  // Opens on the sheet of the latest trade (e.g. one just submitted from the
  // chart), falling back to this month when nothing is logged yet.
  const [opening] = useState(() => latestSheet(trades));
  const [month, setMonth] = useState(opening?.month ?? today.getUTCMonth() + 1);
  const [year, setYear] = useState(opening?.year ?? today.getUTCFullYear());
  // Typed wider than the literal FIRST_VERSION so the setter takes any sheet.
  const [version, setVersion] = useState<number>(opening?.version ?? FIRST_VERSION);
  const [accountSize, setAccountSize] = useState<AccountSize>(ACCOUNT_SIZES[0]);
  const [riskPercent, setRiskPercent] = useState<RiskPercent>(DEFAULT_RISK_PERCENT);

  // No useMemo: the React Compiler handles this, and hand-rolling it here made
  // the setters look like dependencies.
  const period = {
    month,
    year,
    version,
    accountSize,
    riskPercent,
    setMonth,
    setYear,
    setVersion,
    setAccountSize,
    setRiskPercent,
  };

  return (
    <TradesContext.Provider value={trades}>
      <SessionsContext.Provider value={sessions}>
        <PeriodContext.Provider value={period}>{children}</PeriodContext.Provider>
      </SessionsContext.Provider>
    </TradesContext.Provider>
  );
}
