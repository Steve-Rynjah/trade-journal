-- Trades taken in the backtest replay arrive with what the chart already knows:
-- the risk they were sized at and the money they actually made or lost. Both
-- stay optional, so a row typed in by hand on the sheet is still valid without
-- them. The session the trade was taken in joins the setups list.

alter table public.trades
  add column if not exists risk_percent numeric(4, 2)
    check (risk_percent is null or risk_percent in (0.5, 1, 1.5, 2)),
  add column if not exists pnl numeric(12, 2);

alter table public.trades
  drop constraint if exists trades_setups_known;

alter table public.trades
  add constraint trades_setups_known check (
    setups <@ array[
      'Asia Sweep',
      'Asia Support',
      'Asia Resistance',
      'Equal Highs',
      'Equal Lows',
      'Nearest $ HTF',
      'London Continuation',
      'Asia Range',
      'Asia Trend',
      'Support >> Resistance',
      'Resistance >> Support',
      'Asia N-Pattern',
      'London Open',
      'NY Open'
    ]::text[]
  );
