/**
 * Downloads EURUSD 1-minute candles from Dukascopy and packs them into the
 * binary file the Backtest tab reads.
 *
 * Dukascopy is a bulk file feed, not a quote API: no account, no key, no rate
 * limit. That is the whole reason it was chosen — the app never calls it at
 * runtime, so a backtest replays identically no matter what any vendor does
 * later. Re-run this by hand when you want a wider window or fresher candles.
 *
 *   node scripts/ingest-eurusd.mjs [fromISO] [toISO]
 *   node scripts/ingest-eurusd.mjs 2025-01-01 2026-08-27
 *
 * Candles already in the file from before `fromISO` are kept, so extending the
 * data is just the new range — `node scripts/ingest-eurusd.mjs 2026-08-26
 * 2026-12-01` — rather than re-downloading years Dukascopy already sent.
 * Anything at or after `fromISO` is replaced by what was fetched.
 *
 * EURUSD_TF=m5 fetches 5-minute bars into eurusd_m5.bin instead — the file the
 * app falls back to while no 1-minute file exists. Extend that one this way so
 * the history it already holds is kept.
 *
 * EURUSD_OUT=/some/path writes somewhere else — for building a long range in
 * pieces without the app picking up a half-finished file.
 */
import { getHistoricalRates } from "dukascopy-node";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Bytes per packed candle: int32 time + 4x int32 price + float32 volume. */
export const BAR_BYTES = 24;
/**
 * Prices are stored as whole "points" (1.15736 -> 115736) rather than floats.
 * EURUSD quotes to five decimals, so this is exact — a float32 would round the
 * last digit and quietly move levels a strategy is being judged against.
 */
export const POINT_SCALE = 100_000;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/**
 * One-minute bars: the finest step the replay can take. Every higher timeframe,
 * 5m included, is folded up from these in the browser.
 */
const TIMEFRAME = process.env.EURUSD_TF ?? "m1";
if (TIMEFRAME !== "m1" && TIMEFRAME !== "m5") throw new Error(`EURUSD_TF must be m1 or m5, not ${TIMEFRAME}`);
const OUT = process.env.EURUSD_OUT
  ? resolve(process.env.EURUSD_OUT)
  : resolve(root, `public/data/eurusd_${TIMEFRAME}.bin`);

const from = new Date(process.argv[2] ?? "2025-01-01");
const to = new Date(process.argv[3] ?? new Date());

console.log(`EURUSD ${TIMEFRAME}  ${from.toISOString().slice(0, 10)} -> ${to.toISOString().slice(0, 10)}`);

const started = Date.now();
const bars = await getHistoricalRates({
  instrument: "eurusd",
  dates: { from, to },
  timeframe: TIMEFRAME,
  format: "json",
  // Bid, not mid: it is the side a long exits on, so levels drawn here line up
  // with what a real fill would have been.
  priceType: "bid",
  // Small, spaced batches with retries. The datafeed answers a burst of
  // requests with 429s; failing loudly beats a silent hole in the data.
  batchSize: 1,
  pauseBetweenBatchesMs: 1500,
  retryCount: 10,
  pauseBetweenRetriesMs: 10000,
  failAfterRetryCount: true,
});

if (bars.length === 0) throw new Error("Dukascopy returned no candles for that range");

// Keep what the file already holds before `from`, decoded back into the same
// shape the fetch returns so one writer handles both.
const kept = [];
if (existsSync(OUT)) {
  const old = readFileSync(OUT);
  for (let offset = 0; offset + BAR_BYTES <= old.length; offset += BAR_BYTES) {
    const timestamp = old.readInt32LE(offset) * 1000;
    if (timestamp >= bars[0].timestamp) break;
    const [open, high, low, close] = [0, 1, 2, 3].map(
      (slot) => old.readInt32LE(offset + 4 + slot * 4) / POINT_SCALE,
    );
    kept.push({ timestamp, open, high, low, close, volume: old.readFloatLE(offset + 20) });
  }
  if (kept.length > 0) console.log(`keeping ${kept.length.toLocaleString()} candles already on disk`);
}
const all = kept.concat(bars);

const buf = Buffer.alloc(all.length * BAR_BYTES);
let previous = 0;

all.forEach((bar, i) => {
  // Guard the two things that would corrupt a replay silently rather than
  // loudly: bars arriving out of order, and a price that does not survive the
  // integer round trip.
  if (bar.timestamp <= previous && i > 0) {
    throw new Error(`Candle ${i} goes backwards in time (${bar.timestamp} after ${previous})`);
  }
  previous = bar.timestamp;

  const offset = i * BAR_BYTES;
  buf.writeInt32LE(Math.round(bar.timestamp / 1000), offset);

  [bar.open, bar.high, bar.low, bar.close].forEach((price, slot) => {
    const points = Math.round(price * POINT_SCALE);
    if (Math.abs(points / POINT_SCALE - price) > 1e-9) {
      throw new Error(`Candle ${i} price ${price} does not fit the point scale`);
    }
    buf.writeInt32LE(points, offset + 4 + slot * 4);
  });

  buf.writeFloatLE(bar.volume, offset + 20);
});

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, buf);

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`fetched ${bars.length.toLocaleString()} candles in ${seconds}s`);
console.log(`${all.length.toLocaleString()} candles -> ${(buf.length / 1048576).toFixed(2)} MB`);
console.log(`first ${new Date(all[0].timestamp).toISOString()}`);
console.log(`last  ${new Date(all.at(-1).timestamp).toISOString()}`);
console.log(OUT);
