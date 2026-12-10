"use client";

/**
 * EmployeeIdEditor.tsx — a helper's ID, edited in place in a biodata header.
 *
 * Used by the profile pop-up (For Review, Employers) and the Candidates board's
 * biodata pop-up. Shows the ID tag with a pencil; clicking it opens a small box
 * that saves on its own, like the employer picker. The caller only mirrors the
 * saved ID into whatever it draws.
 *
 * A typed ID follows the same rule as a newly generated one: five digits,
 * 10000–99999, never starting with 0 (20261104000300). Older IDs with letters,
 * e.g. 49SD3, are kept as they are until someone retypes them here. The
 * database keeps the ID unique across every helper, the Trash included
 * (applicants_employee_code_idx).
 *
 * A blank ID is refused here: the database would answer a blank by drawing a
 * fresh random one, which is never what clearing the box means.
 */

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import EmployeeId from "@/components/EmployeeId";

const EMPLOYEE_CODE_RE = /^[1-9][0-9]{4}$/;

export default function EmployeeIdEditor({
  applicantId, code, onSaved,
}: {
  applicantId: string;
  code?: string | null;
  /** The ID as the database stored it — already written when this is called. */
  onSaved: (code: string) => void;
}) {
  const [open, setOpen]     = useState(false);
  const [value, setValue]   = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState<string | null>(null);

  // An old lettered ID starts the box empty rather than as a half-stripped number
  const start  = () => {
    const current = code ?? "";
    setValue(EMPLOYEE_CODE_RE.test(current) ? current : "");
    setError(null);
    setOpen(true);
  };
  const cancel = () => { if (!saving) setOpen(false); };

  const save = async () => {
    const next = value.trim();
    if (next === (code ?? "")) { setOpen(false); return; }
    if (!next) { setError("The ID cannot be empty."); return; }
    if (!EMPLOYEE_CODE_RE.test(next)) { setError("The ID must be five digits, 10000–99999."); return; }

    setSaving(true);
    setError(null);
    try {
      const { data, error: err } = await supabase
        .from("applicants")
        .update({ employee_code: next })
        .eq("id", applicantId)
        .select("employee_code")
        .single();
      if (err) {
        if (err.code === "23505" || /applicants_employee_code_idx|duplicate key/i.test(err.message)) {
          throw new Error(`ID ${next} already belongs to another helper (check the Trash too).`);
        }
        if (err.code === "PGRST116") throw new Error("This helper's record could not be updated.");
        throw new Error(err.message);
      }
      onSaved((data as { employee_code: string | null }).employee_code ?? next);
      setOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={start}
        title="Edit employee ID"
        className="group inline-flex items-center gap-1 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
      >
        {code
          ? <EmployeeId code={code} />
          : <span className="text-[11px] font-semibold text-amber-600 normal-case tracking-normal">+ Set ID</span>}
        <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"
          className="w-3.5 h-3.5 text-gray-300 group-hover:text-gray-600 transition-colors">
          <path d="M13.586 3.586a2 2 0 112.828 2.828l-.793.793-2.828-2.828.793-.793zM11.379 5.793L3 14.172V17h2.828l8.38-8.379-2.83-2.828z" />
        </svg>
      </button>
    );
  }

  // normal-case / tracking-normal undo the header's uppercase, wide-tracked
  // title styling for the buttons and any error message.
  return (
    <span className="inline-flex items-center gap-1.5 normal-case tracking-normal font-normal">
      <span className="text-[11px] font-semibold text-gray-400">ID</span>
      <input
        autoFocus
        value={value}
        onChange={e => setValue(e.target.value.replace(/\D/g, "").slice(0, 5))}
        onKeyDown={e => {
          if (e.key === "Enter")  { e.preventDefault(); void save(); }
          if (e.key === "Escape") { e.preventDefault(); cancel(); }
        }}
        inputMode="numeric"
        maxLength={5}
        placeholder="43400"
        disabled={saving}
        aria-label="Employee ID"
        className="w-24 rounded-md border border-gray-300 px-2 py-1 font-mono text-sm font-bold tracking-wider text-gray-900 bg-white focus:border-amber-500 focus:outline-none disabled:opacity-60"
      />
      <button
        type="button" onClick={() => void save()} disabled={saving}
        className="rounded-md bg-slate-800 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-700 transition-colors disabled:opacity-50"
      >
        {saving ? "Saving…" : "Save"}
      </button>
      <button
        type="button" onClick={cancel} disabled={saving}
        className="px-1.5 py-1 text-xs text-gray-500 hover:text-gray-800 disabled:opacity-50"
      >
        Cancel
      </button>
      {error && <span className="text-[11px] text-red-600">{error}</span>}
    </span>
  );
}
