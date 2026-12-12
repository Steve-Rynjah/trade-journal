-- The session a trade was taken in gets its own column (London Open or New
-- York Open), instead of riding in the setups list. Setups become the three
-- the journal now uses: Asia Sweep, FIB Retracement, Continuation Trade.
--
-- Existing rows: a 'London Open' / 'NY Open' tag moves into `session`, and any
-- setup no longer on the list is dropped from the array.

alter table public.trades
  add column if not exists session text;

alter table public.trades
  drop constraint if exists trades_session_known;

alter table public.trades
  add constraint trades_session_known
    check (session is null or session in ('London Open', 'New York Open'));

update public.trades
set session = case
  when 'London Open' = any (setups) then 'London Open'
  when 'NY Open' = any (setups) then 'New York Open'
end
where session is null
  and (setups && array['London Open', 'NY Open']::text[]);

alter table public.trades
  drop constraint if exists trades_setups_known;

update public.trades
set setups = array(
  select s from unnest(setups) s
  where s in ('Asia Sweep', 'FIB Retracement', 'Continuation Trade')
)
where not (setups <@ array['Asia Sweep', 'FIB Retracement', 'Continuation Trade']::text[]);

alter table public.trades
  add constraint trades_setups_known check (
    setups <@ array['Asia Sweep', 'FIB Retracement', 'Continuation Trade']::text[]
  );
