-- The Journal gains an account phase (Phase 1, Phase 2, Live — the prop-firm
-- stages), swaps Bias for the Instrument traded, RR for the Risk % taken, and
-- Result for the PnL actually made. The result is still stored, but the app now
-- derives it from the sign of the PnL: above zero a win, below a loss, zero BE.
--
-- Bias and ratio are kept, made optional, so nothing already typed is lost.
-- Existing entries land on Phase 1 and EUR/USD; their risk and PnL stay empty
-- and the analytics keep estimating them from the stored result and ratio.

alter table public.journal_entries
  add column if not exists phase text not null default 'PHASE_1',
  add column if not exists instrument text not null default 'EURUSD',
  add column if not exists risk_percent numeric(4, 2),
  add column if not exists pnl numeric(12, 2);

alter table public.journal_entries
  drop constraint if exists journal_entries_phase_values,
  drop constraint if exists journal_entries_instrument_values,
  drop constraint if exists journal_entries_risk_values;

alter table public.journal_entries
  add constraint journal_entries_phase_values
    check (phase in ('PHASE_1', 'PHASE_2', 'LIVE')),
  add constraint journal_entries_instrument_values
    check (instrument in ('EURUSD', 'XAUUSD')),
  add constraint journal_entries_risk_values
    check (risk_percent is null or risk_percent in (0.5, 1, 1.5, 2));

alter table public.journal_entries
  alter column bias  drop not null,
  alter column ratio drop not null;

drop index if exists public.journal_entries_owner_idx;
create index if not exists journal_entries_owner_idx
  on public.journal_entries (user_id, phase, version, trade_date desc, created_at desc);
