"use client";

/**
 * BoardFilterBar.tsx — search, age and contract-status filters above a board.
 *
 * Shared by the Candidates and For Review boards. Typing (the search and the
 * two ages) is held here and handed up after a short pause, so each keystroke
 * is not a database query; ticking a status applies at once. The board does
 * the filtering itself, in its query — see lib/boardFilters.
 */

import { useEffect, useRef, useState } from "react";
import { CONTRACT_FILTERS, EMPTY_BOARD_FILTERS, isFiltering, type BoardFilters } from "@/lib/boardFilters";

const TYPING_PAUSE_MS = 350;

export default function BoardFilterBar({
  value, onChange, matching,
}: {
  value: BoardFilters;
  onChange: (next: BoardFilters) => void;
  /** How many helpers match, shown while a filter is on. */
  matching: number;
}) {
  const [query, setQuery]   = useState(value.query);
  const [minAge, setMinAge] = useState(value.minAge);
  const [maxAge, setMaxAge] = useState(value.maxAge);

  // Hand the typed boxes up once typing pauses
  useEffect(() => {
    if (query === value.query && minAge === value.minAge && maxAge === value.maxAge) return;
    const t = window.setTimeout(() => onChange({ ...value, query, minAge, maxAge }), TYPING_PAUSE_MS);
    return () => window.clearTimeout(t);
  }, [query, minAge, maxAge, value, onChange]);

  const toggleStatus = (label: string) => {
    const statuses = value.statuses.includes(label)
      ? value.statuses.filter(s => s !== label)
      : [...value.statuses, label];
    // Whatever is typed so far goes with it, rather than waiting on the pause
    onChange({ query, minAge, maxAge, statuses });
  };

  const clear = () => {
    setQuery(""); setMinAge(""); setMaxAge("");
    onChange(EMPTY_BOARD_FILTERS);
  };

  /* ── Contract status dropdown ──
     A button that opens the four checkboxes. It stays open while ticking, so
     several can be chosen in one go, and closes on a click elsewhere or Esc. */
  const [statusOpen, setStatusOpen] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!statusOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (!statusRef.current?.contains(e.target as Node)) setStatusOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      // Marked as handled, so an Esc meant for this list closes nothing else
      if (e.key === "Escape") { e.preventDefault(); setStatusOpen(false); }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [statusOpen]);

  const picked = CONTRACT_FILTERS.filter(c => value.statuses.includes(c.label)).map(c => c.label);
  const statusLabel = !picked.length ? "Any status"
    : picked.length === 1 ? picked[0]
    : `${picked.length} statuses`;
  const clearStatuses = () => onChange({ query, minAge, maxAge, statuses: [] });

  const on = isFiltering({ query, minAge, maxAge, statuses: value.statuses });
  const ageBox = "w-16 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900 focus:border-blue-500 focus:outline-none";

  return (
    <div className="mb-5 rounded-xl border border-gray-200 bg-white p-3 shadow-sm flex flex-wrap items-center gap-x-5 gap-y-3">
      {/* Search */}
      <div className="relative flex-1 min-w-[220px] max-w-md">
        <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400">
          <path fillRule="evenodd" d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.45 4.39l3.08 3.08a.75.75 0 11-1.06 1.06l-3.08-3.08A7 7 0 012 9z" clipRule="evenodd" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search name, WhatsApp number or ID…"
          aria-label="Search helpers"
          className="w-full rounded-md border border-gray-300 bg-white pl-8 pr-2 py-1.5 text-sm text-gray-900 focus:border-blue-500 focus:outline-none"
        />
      </div>

      {/* Age */}
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Age</span>
        <input type="number" inputMode="numeric" min={0} max={99} value={minAge}
          onChange={e => setMinAge(e.target.value)} placeholder="min" aria-label="Minimum age" className={ageBox} />
        <span className="text-xs text-gray-400">to</span>
        <input type="number" inputMode="numeric" min={0} max={99} value={maxAge}
          onChange={e => setMaxAge(e.target.value)} placeholder="max" aria-label="Maximum age" className={ageBox} />
      </div>

      {/* Contract status — a dropdown of checkboxes; any ticked one matches */}
      <div className="flex items-center gap-1.5">
        <span className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Contract</span>
        <div ref={statusRef} className="relative">
          <button
            type="button"
            onClick={() => setStatusOpen(o => !o)}
            aria-haspopup="true"
            aria-expanded={statusOpen}
            className={`flex items-center gap-2 min-w-[150px] justify-between rounded-md border px-2.5 py-1.5 text-sm transition-colors ${
              picked.length
                ? "border-blue-400 bg-blue-50 text-blue-800"
                : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
            }`}
          >
            <span className="truncate max-w-[160px]">{statusLabel}</span>
            <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"
              className={`w-4 h-4 flex-shrink-0 text-gray-400 transition-transform ${statusOpen ? "rotate-180" : ""}`}>
              <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.06l3.71-3.83a.75.75 0 111.08 1.04l-4.25 4.39a.75.75 0 01-1.08 0L5.21 8.27a.75.75 0 01.02-1.06z" clipRule="evenodd" />
            </svg>
          </button>

          {statusOpen && (
            <div
              role="group"
              aria-label="Contract status"
              className="absolute left-0 top-full mt-1 z-30 w-56 rounded-lg border border-gray-200 bg-white py-1 shadow-lg"
            >
              {CONTRACT_FILTERS.map(({ label }) => (
                <label key={label}
                  className="flex items-center gap-2 px-3 py-1.5 text-sm text-gray-700 cursor-pointer select-none hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={value.statuses.includes(label)}
                    onChange={() => toggleStatus(label)}
                    className="w-4 h-4 accent-blue-600"
                  />
                  {label}
                </label>
              ))}
              {picked.length > 0 && (
                <div className="mt-1 border-t border-gray-100 px-3 pt-1.5 pb-1">
                  <button type="button" onClick={clearStatuses}
                    className="text-xs font-semibold text-blue-600 hover:underline">
                    Clear
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {on && (
        <div className="flex items-center gap-3 ml-auto">
          <span className="text-xs text-gray-500 tabular-nums">
            {matching} match{matching === 1 ? "" : "es"}
          </span>
          <button
            type="button"
            onClick={clear}
            className="px-2.5 py-1 rounded-md text-xs font-semibold text-gray-600 hover:bg-gray-100 transition-colors"
          >
            Clear
          </button>
        </div>
      )}
    </div>
  );
}
