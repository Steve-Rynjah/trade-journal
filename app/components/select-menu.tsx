"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

export type MenuOption<T> = { value: T; label: string; hint?: string };

type MenuLook = {
  icon?: ReactNode;
  widthClass?: string;
  /** Up for a menu near the foot of the page, where down would run off it. */
  placement?: "down" | "up";
  /**
   * Which edge the list hangs from. A button sitting at the right of its card
   * needs `right`, or a list wider than the button spills past the card edge.
   */
  align?: "left" | "right";
  /**
   * A tighter button, for bars that have to sit inside a fixed-height strip.
   * The default size is what the journal's filters use and stays untouched.
   */
  compact?: boolean;
};

/** Open state for a menu, closed again by a click outside it or Escape. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return { open, setOpen, rootRef };
}

function MenuButton({
  label,
  text,
  open,
  onToggle,
  popup,
  icon,
  compact,
}: {
  label: string;
  text: string;
  open: boolean;
  onToggle: () => void;
  popup: "listbox" | "true";
  icon?: ReactNode;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-haspopup={popup}
      aria-expanded={open}
      aria-label={label}
      className={`inline-flex items-center rounded-lg border border-gray-300 bg-white font-medium text-gray-700 shadow-theme-xs transition-colors hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-white/5 ${
        compact ? "gap-1.5 px-2.5 py-1 text-theme-xs" : "gap-2.5 px-4 py-2.5 text-theme-sm"
      }`}
    >
      {icon}
      {text}
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`text-gray-400 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
      >
        <path
          d="M6 9.5l6 6 6-6"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

function panelClass(align: "left" | "right", placement: "down" | "up", widthClass: string): string {
  return `animate-rise absolute z-40 max-h-72 overflow-y-auto rounded-2xl border border-gray-200 bg-white p-2 shadow-theme-lg dark:border-gray-800 dark:bg-gray-dark ${
    align === "right" ? "right-0" : "left-0"
  } ${placement === "up" ? "bottom-full mb-2" : "mt-2"} ${widthClass}`;
}

/**
 * A button that opens a list — the Month and Year controls above the sheet are
 * one of these each, so either can be changed without touching the other.
 */
export function SelectMenu<T extends string | number | null>({
  label,
  value,
  options,
  onChange,
  icon,
  widthClass = "w-56",
  placement = "down",
  align = "left",
  compact = false,
  placeholder,
}: {
  label: string;
  value: T;
  options: MenuOption<T>[];
  onChange: (next: T) => void;
  /** Shown while `value` matches no option — `–` for "nothing picked yet". */
  placeholder?: string;
} & MenuLook) {
  const { open, setOpen, rootRef } = useMenu();

  const current = options.find((option) => option.value === value);

  return (
    <div className="relative" ref={rootRef}>
      <MenuButton
        label={label}
        text={current?.label ?? placeholder ?? label}
        open={open}
        onToggle={() => setOpen((value) => !value)}
        popup="listbox"
        icon={icon}
        compact={compact}
      />

      {open ? (
        <ul
          role="listbox"
          aria-label={label}
          className={panelClass(align, placement, widthClass)}
        >
          {options.map((option) => {
            const active = option.value === value;
            return (
              <li key={String(option.value)}>
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-theme-sm transition-colors ${
                    active
                      ? "bg-brand-50 font-medium text-brand-500 dark:bg-brand-500/12 dark:text-brand-400"
                      : "text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/5"
                  }`}
                >
                  {option.label}
                  {option.hint ? (
                    <span className="tnum text-theme-xs text-gray-400">{option.hint}</span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * The same button over a list of checkboxes, for picking several at once. It
 * stays open while boxes are ticked, so choosing three months is three clicks.
 */
export function CheckboxMenu<T extends string | number>({
  label,
  text,
  values,
  options,
  onChange,
  allLabel,
  icon,
  widthClass = "w-56",
  placement = "down",
  align = "left",
  compact = false,
}: {
  label: string;
  /** What the closed button reads — the caller knows how to sum up its picks. */
  text: string;
  values: readonly T[];
  options: MenuOption<T>[];
  /** Always in the order of `options`, whatever order they were ticked in. */
  onChange: (next: T[]) => void;
  /** Adds a first row that ticks or clears everything. */
  allLabel?: string;
} & MenuLook) {
  const { open, setOpen, rootRef } = useMenu();
  const all = options.length > 0 && options.every((option) => values.includes(option.value));
  const some = options.some((option) => values.includes(option.value));

  const row =
    "flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-theme-sm text-gray-700 transition-colors hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/5";
  const box = "h-4 w-4 shrink-0 cursor-pointer accent-brand-500";

  return (
    <div className="relative" ref={rootRef}>
      <MenuButton
        label={`${label}: ${text}`}
        text={text}
        open={open}
        onToggle={() => setOpen((value) => !value)}
        popup="true"
        icon={icon}
        compact={compact}
      />

      {open ? (
        <div role="group" aria-label={label} className={panelClass(align, placement, widthClass)}>
          {allLabel && options.length > 1 ? (
            <label className={`${row} font-medium`}>
              <input
                type="checkbox"
                className={box}
                checked={all}
                ref={(input) => {
                  if (input) input.indeterminate = some && !all;
                }}
                onChange={() => onChange(all ? [] : options.map((option) => option.value))}
              />
              {allLabel}
            </label>
          ) : null}
          {options.map((option) => (
            <label key={String(option.value)} className={row}>
              <input
                type="checkbox"
                className={box}
                checked={values.includes(option.value)}
                onChange={(event) =>
                  onChange(
                    options
                      .map((o) => o.value)
                      .filter((v) => (v === option.value ? event.target.checked : values.includes(v))),
                  )
                }
              />
              {option.label}
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}
