"use client";

import { useState } from "react";

import { displayStamp } from "@/lib/backtest/display-time";
import {
  FIB_LEVELS,
  FONT_SIZES,
  styleOf,
  type Drawing,
  type FibExtend,
  type FibLevel,
  type LineDash,
} from "@/lib/backtest/drawings";
import { ColourButton, ColourPicker } from "./colour-picker";

type Tab = "style" | "levels" | "coordinates";

/**
 * The fib retracement's settings, laid out like TradingView's dialog.
 *
 * Split into tabs rather than one long scroll: the colour palettes hang off
 * their swatches as popovers, and a scrolling panel would clip them.
 */
export function FibSettings({
  drawing,
  set,
}: {
  drawing: Drawing;
  set: (patch: Partial<Drawing>) => void;
}) {
  const style = styleOf(drawing);
  const [tab, setTab] = useState<Tab>("style");
  /** Which swatch has its palette open, if any. */
  const [open, setOpen] = useState<string | null>(null);

  const setLevel = (index: number, patch: Partial<FibLevel>) =>
    set({
      fibLevels: style.fibLevels.map((level, i) => (i === index ? { ...level, ...patch } : level)),
    });

  return (
    <div className="space-y-3">
      <div className="flex gap-4 border-b border-gray-100 dark:border-gray-800">
        {(["style", "levels", "coordinates"] as const).map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => {
              setTab(name);
              setOpen(null);
            }}
            className={`-mb-px border-b-2 pb-2 text-theme-xs font-medium capitalize transition-colors ${
              tab === name
                ? "border-brand-500 text-gray-900 dark:text-white"
                : "border-transparent text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
            }`}
          >
            {name}
          </button>
        ))}
      </div>

      {tab === "style" ? (
        <div className="space-y-3">
          <Row
            label={
              <Check
                checked={style.showTrendLine}
                onChange={(showTrendLine) => set({ showTrendLine })}
                label="Trend line"
              />
            }
          >
            <Swatch
              id="trend"
              open={open}
              setOpen={setOpen}
              value={style.line}
              onChange={(color) => set({ color })}
            />
            <Dash value={style.trendDash} onChange={(trendDash) => set({ trendDash })} />
            <Width value={style.lineWidth} onChange={(lineWidth) => set({ lineWidth })} />
          </Row>

          <Row label="Levels line">
            <Dash value={style.levelsDash} onChange={(levelsDash) => set({ levelsDash })} />
            <Width value={style.levelsWidth} onChange={(levelsWidth) => set({ levelsWidth })} />
          </Row>

          <Row label="Extend">
            <Select
              value={style.fibExtend}
              onChange={(fibExtend) => set({ fibExtend: fibExtend as FibExtend })}
              options={[
                ["none", "Don't extend"],
                ["left", "Extend left"],
                ["right", "Extend right"],
                ["both", "Extend both"],
              ]}
              label="Extend"
            />
          </Row>

          <Row
            label={
              <Check
                checked={style.oneColor !== null}
                onChange={(on) => set({ oneColor: on ? style.fibLevels.find((l) => l.enabled)?.color ?? "#2962ff" : null })}
                label="Use one color"
              />
            }
          >
            {style.oneColor !== null ? (
              <Swatch
                id="one"
                open={open}
                setOpen={setOpen}
                value={style.oneColor}
                onChange={(oneColor) => set({ oneColor })}
              />
            ) : null}
          </Row>

          <Row
            label={
              <Check
                checked={style.showFill}
                onChange={(showFill) => set({ showFill })}
                label="Background"
              />
            }
          >
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={style.fillOpacity}
              disabled={!style.showFill}
              onChange={(event) => set({ fillOpacity: Number(event.target.value) })}
              aria-label="Background opacity"
              className="w-36 accent-brand-500 disabled:opacity-40"
            />
            <span className="w-9 text-right text-theme-xs tabular-nums text-gray-500">
              {Math.round(style.fillOpacity * 100)}%
            </span>
          </Row>

          <div className="flex gap-5">
            <Check checked={style.reverse} onChange={(reverse) => set({ reverse })} label="Reverse" />
            <Check checked={style.showPrices} onChange={(showPrices) => set({ showPrices })} label="Prices" />
          </div>

          <Row
            label={
              <Check
                checked={style.showLevelLabels}
                onChange={(showLevelLabels) => set({ showLevelLabels })}
                label="Levels"
              />
            }
          >
            <Select
              value={style.levelFormat}
              onChange={(levelFormat) => set({ levelFormat: levelFormat as "percent" | "value" })}
              options={[
                ["value", "Values"],
                ["percent", "Percents"],
              ]}
              label="Level format"
            />
          </Row>

          <Row label="Labels">
            <Select
              value={style.labelX}
              onChange={(labelX) => set({ labelX: labelX as "left" | "center" | "right" })}
              options={[
                ["left", "Left"],
                ["center", "Center"],
                ["right", "Right"],
              ]}
              label="Label horizontal position"
            />
            <Select
              value={style.labelY}
              onChange={(labelY) => set({ labelY: labelY as "top" | "middle" | "bottom" })}
              options={[
                ["top", "Top"],
                ["middle", "Middle"],
                ["bottom", "Bottom"],
              ]}
              label="Label vertical position"
            />
          </Row>

          <Row label="Font size">
            <Select
              value={String(style.fontSize)}
              onChange={(size) => set({ fontSize: Number(size) })}
              options={FONT_SIZES.map((size) => [String(size), String(size)])}
              label="Font size"
            />
          </Row>
        </div>
      ) : null}

      {tab === "levels" ? (
        <div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            {style.fibLevels.map((level, index) => (
              <div key={index} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={level.enabled}
                  onChange={(event) => setLevel(index, { enabled: event.target.checked })}
                  aria-label={`Show level ${level.value}`}
                  className="h-3.5 w-3.5 shrink-0 accent-brand-500"
                />
                <input
                  type="number"
                  step={0.001}
                  value={level.value}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (event.target.value !== "" && Number.isFinite(value)) setLevel(index, { value });
                  }}
                  aria-label="Level"
                  className={`w-full min-w-0 rounded-md border border-gray-200 bg-white px-2 py-1 text-theme-xs tabular-nums outline-none focus:border-brand-400 dark:border-gray-700 dark:bg-white/5 ${
                    level.enabled ? "text-gray-800 dark:text-gray-200" : "text-gray-400 dark:text-gray-500"
                  }`}
                />
                <Swatch
                  id={`level-${index}`}
                  open={open}
                  setOpen={setOpen}
                  value={level.color}
                  onChange={(color) => setLevel(index, { color })}
                  align={index % 2 ? "right" : "left"}
                />
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => set({ fibLevels: FIB_LEVELS })}
            className="mt-3 text-theme-xs font-medium text-brand-500 hover:text-brand-600"
          >
            Reset levels
          </button>
        </div>
      ) : null}

      {tab === "coordinates" ? (
        <div className="space-y-3">
          {(["#1 · 100%", "#2 · 0%"] as const).map((name, index) => {
            const point = drawing.points[index];
            if (!point) return null;
            return (
              <Row key={name} label={name}>
                <input
                  type="number"
                  step={0.0001}
                  value={Number(point.price.toFixed(5))}
                  onChange={(event) => {
                    const price = Number(event.target.value);
                    if (event.target.value === "" || !Number.isFinite(price)) return;
                    set({ points: drawing.points.map((p, i) => (i === index ? { ...p, price } : p)) });
                  }}
                  aria-label={`Point ${index + 1} price`}
                  className="w-28 rounded-md border border-gray-200 bg-white px-2 py-1 text-theme-xs tabular-nums text-gray-800 outline-none focus:border-brand-400 dark:border-gray-700 dark:bg-white/5 dark:text-gray-200"
                />
                <span className="text-theme-xs tabular-nums text-gray-500 dark:text-gray-400">
                  {displayStamp(point.time)}
                </span>
              </Row>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <div className="w-28 shrink-0 text-theme-xs text-gray-500 dark:text-gray-400">{label}</div>
      <div className="flex flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

function Check({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-1.5 text-theme-xs text-gray-600 dark:text-gray-300">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="h-3.5 w-3.5 accent-brand-500"
      />
      {label}
    </label>
  );
}

const SELECT =
  "appearance-none rounded-md border border-gray-200 bg-white py-1 pl-2 pr-7 text-theme-xs text-gray-800 outline-none focus:border-brand-400 dark:border-gray-700 dark:bg-white/5 dark:text-gray-200";

/**
 * A select with its own chevron. The native arrow sits flush against the
 * right border with no way to pad it, so it is hidden and drawn inset instead.
 */
function Select({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  options: [string, string][];
  label: string;
}) {
  return (
    <span className="relative inline-flex">
      <select value={value} onChange={(event) => onChange(event.target.value)} aria-label={label} className={SELECT}>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
      <svg
        className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-gray-400"
        width="12"
        height="12"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <path d="M6 9.5l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

function Dash({ value, onChange }: { value: LineDash; onChange: (value: LineDash) => void }) {
  return (
    <Select
      value={value}
      onChange={(next) => onChange(next as LineDash)}
      options={[
        ["solid", "────"],
        ["dashed", "- - - -"],
        ["dotted", "· · · · ·"],
      ]}
      label="Line style"
    />
  );
}

function Width({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <Select
      value={String(value)}
      onChange={(next) => onChange(Number(next))}
      options={[1, 2, 3, 4].map((w) => [String(w), `${w}px`])}
      label="Line width"
    />
  );
}

function Swatch({
  id,
  open,
  setOpen,
  value,
  onChange,
  align,
}: {
  id: string;
  open: string | null;
  setOpen: (id: string | null) => void;
  value: string;
  onChange: (value: string) => void;
  align?: "left" | "right";
}) {
  return (
    <div className="relative shrink-0">
      <ColourButton value={value} title="Pick a colour" onClick={() => setOpen(open === id ? null : id)} />
      {open === id ? (
        <ColourPicker value={value} onChange={onChange} onClose={() => setOpen(null)} align={align} />
      ) : null}
    </div>
  );
}
