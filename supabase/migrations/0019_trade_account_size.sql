-- The account a trade was sized off, carried over from the backtest session it
-- was taken in. Analytics reads the sheet's account from its trades instead of
-- asking for one. Optional: a row typed in by hand has no session behind it.

alter table public.trades
  add column if not exists account_size numeric(12, 2)
    check (account_size is null or account_size in (5000, 10000, 25000, 50000, 100000));
