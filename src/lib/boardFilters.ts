/**
 * boardFilters.ts — search and filters for the Candidates and For Review boards.
 *
 * The boards load one page at a time (pagedCache), so a filter applied to the
 * cards on screen would miss everyone on the other pages. Instead the filters
 * become part of each board's database query: the count, the pages and the
 * Pagination all describe the filtered list. Every filter combination is cached
 * under its own key, which still starts with "applicants:", so anything that
 * already invalidates the boards invalidates filtered views too.
 */

export interface BoardFilters {
  /** Matched against the name, WhatsApp number and employee ID. */
  query: string;
  /** Ages as typed; blank means no limit that way. */
  minAge: string;
  maxAge: string;
  /** Labels from CONTRACT_FILTERS; a helper with any one of them matches. */
  statuses: string[];
}

export const EMPTY_BOARD_FILTERS: BoardFilters = { query: "", minAge: "", maxAge: "", statuses: [] };

/**
 * The contract-status choices, as the biodata's checkboxes name them, and the
 * form_data.contractStatus values each one covers. /apply saves "Break of
 * Contract"; "Break" is the shorter wording used elsewhere, so both count.
 */
export const CONTRACT_FILTERS: { label: string; values: string[] }[] = [
  { label: "Finished Contract", values: ["Finished Contract"] },
  { label: "Plan to Break",     values: ["Plan to Break"] },
  { label: "Terminated",        values: ["Terminated"] },
  { label: "Break",             values: ["Break of Contract", "Break"] },
];

/** A whole number of years, or null when the box is blank or not a number. */
function ageOf(raw: string): number | null {
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n >= 0 && n < 150 ? n : null;
}

/** Today minus `years`, as the yyyy-mm-dd a date_of_birth column compares with. */
function yearsAgo(years: number): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isFiltering(f: BoardFilters): boolean {
  return !!(f.query.trim() || ageOf(f.minAge) !== null || ageOf(f.maxAge) !== null || f.statuses.length);
}

/** A stable cache-key suffix for these filters; "" when nothing is filtered. */
export function boardFiltersKey(f: BoardFilters): string {
  if (!isFiltering(f)) return "";
  return "?" + JSON.stringify([
    f.query.trim().toLowerCase(), ageOf(f.minAge), ageOf(f.maxAge), [...f.statuses].sort(),
  ]);
}

/**
 * The query pieces for these filters, for a board's fetch to add to its own
 * Supabase query (each piece is null when that filter is not in use):
 *
 *   search          one .or() over name, WhatsApp number and employee ID
 *   statuses        .in("form_data->>contractStatus", …)
 *   bornOnOrBefore  .lte("date_of_birth", …) — at least the minimum age
 *   bornAfter       .gt("date_of_birth", …)  — at most the maximum age
 *
 * The typed search loses the characters PostgREST's filter syntax reserves —
 * commas, brackets, quotes, wildcards — so a stray one cannot break the query.
 */
export function boardFilterParts(f: BoardFilters): {
  search: string | null;
  statuses: string[] | null;
  bornOnOrBefore: string | null;
  bornAfter: string | null;
} {
  const q = f.query.replace(/[,()"\\*%]/g, " ").replace(/\s+/g, " ").trim();
  const min = ageOf(f.minAge);
  const max = ageOf(f.maxAge);
  const statuses = CONTRACT_FILTERS
    .filter(c => f.statuses.includes(c.label))
    .flatMap(c => c.values);
  return {
    search: q ? `full_name.ilike.*${q}*,mobile.ilike.*${q}*,employee_code.ilike.*${q}*` : null,
    statuses: statuses.length ? statuses : null,
    // Aged at least `min` today: born on or before this date `min` years ago
    bornOnOrBefore: min !== null ? yearsAgo(min) : null,
    // Aged at most `max` today: born after this date `max + 1` years ago
    bornAfter: max !== null ? yearsAgo(max + 1) : null,
  };
}
