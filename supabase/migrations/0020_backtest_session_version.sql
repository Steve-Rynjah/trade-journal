-- Which version sheet (v1–v5) a backtest session files its trades under, chosen
-- when the session is created. Analytics lists only the versions sessions use.
-- Existing sessions become v1, which is where their trades already went.

alter table public.backtest_sessions
  add column if not exists version integer not null default 1
    check (version between 1 and 5);
