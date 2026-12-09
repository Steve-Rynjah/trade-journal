import "server-only";

import { createClient } from "./supabase/server";
import { SCREENSHOT_BUCKET, SIGNED_URL_TTL_SECONDS } from "./supabase/config";
import { rowToEntry, type JournalEntryWithCharts, type JournalRow } from "./journal";

const JOURNAL_SELECT =
  "id, trade_date, version, phase, instrument, direction, news, risk_percent, pnl, ratio, result, journal, screenshot_paths, created_at";

export type JournalLoad =
  | { ok: true; entries: JournalEntryWithCharts[] }
  | { ok: false; error: string };

/**
 * Every journal entry, newest first, each chart with a freshly signed URL.
 *
 * Read by the Journal page itself rather than the (app) layout: the backtest
 * tabs never show these, so signing their charts on every navigation would be
 * work for nothing.
 */
export async function getJournalEntries(): Promise<JournalLoad> {
  try {
    const supabase = await createClient();

    const { data, error } = await supabase
      .from("journal_entries")
      .select(JOURNAL_SELECT)
      .order("trade_date", { ascending: false })
      .order("created_at", { ascending: false });

    if (error) {
      const missingColumn = error.code === "42703";
      const missingTable = !missingColumn && (error.code === "PGRST205" || error.message.includes("journal_entries"));
      return {
        ok: false,
        error: missingColumn
          ? "The journal needs its new columns — run supabase/migrations/0021_journal_phase_instrument_risk_pnl.sql."
          : missingTable
            ? "The journal table does not exist yet — run supabase/migrations/0013_journal_entries.sql."
            : `Could not load the journal: ${error.message}`,
      };
    }

    const entries = (data as unknown as JournalRow[]).map(rowToEntry);
    const paths = entries.flatMap((entry) => entry.screenshotPaths);

    const urlByPath = new Map<string, string>();
    if (paths.length > 0) {
      const { data: signed } = await supabase.storage
        .from(SCREENSHOT_BUCKET)
        .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
      for (const item of signed ?? []) {
        if (item.path && item.signedUrl && !item.error) urlByPath.set(item.path, item.signedUrl);
      }
    }

    return {
      ok: true,
      entries: entries.map((entry) => ({
        ...entry,
        screenshots: entry.screenshotPaths.flatMap((path) => {
          const url = urlByPath.get(path);
          return url ? [{ path, url }] : [];
        }),
      })),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not load the journal.",
    };
  }
}
