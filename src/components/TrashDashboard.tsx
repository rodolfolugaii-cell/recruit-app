"use client";

/**
 * TrashDashboard.tsx — /dashboard/trash
 *
 * Two sections, one per kind of record, each offering the same two exits:
 *
 *   Helpers     applicants whose status is "Deleted"
 *               Restore → back to the board it came from (deleted_from)
 *
 *   Employers   employers with deleted_at set
 *               Restore → back on the Employers page
 *
 *   Contracts   contracts with deleted_at set
 *               Restore → back in its employer's folder on the Contracts
 *               page, its signing link works again, and its helper is
 *               placed with the employer again
 *
 *   Delete      removes the row AND its images from Storage, for good.
 *               Helpers are never deleted with an employer or a contract.
 *
 * Contracts and employers that went to the Trash together (lib/placements)
 * come back together and are deleted together: restoring or deleting any one
 * of them acts on its whole group, and the row says so. Deleting an employer
 * for good also deletes every other contract of it that is in the Trash.
 * Employers trashed before that kept their helpers' links, and still bring
 * those helpers back on restore.
 *
 * A list rather than the card grid used elsewhere: this is a recovery screen,
 * so "who / when / where from" matters more than the full profile.
 *
 * ── Requires ────────────────────────────────────────────────────────────────
 * applicants.deleted_at / deleted_from   20260818000100_applicants.sql
 * applicants.duplicate_of                20261031000100_applicant_duplicates.sql
 * employers.deleted_at                   20261031000300_employer_trash.sql
 * contracts.deleted_at                   20261215000200_contract_trash.sql
 * ────────────────────────────────────────────────────────────────────────────
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { DELETED_STATUS, PHOTO_BUCKET, storagePathFromUrl } from "@/components/TrashZone";
import { employerInitials, employerTint, type Employer } from "@/lib/employers";
import Pagination from "@/components/Pagination";
import { invalidatePaged, pageCountFor, pageSlice } from "@/lib/pagedCache";
import { removeApplicantDocuments } from "@/lib/applicantDocuments";
import { type Contract } from "@/lib/contracts";
import { describeGroup, purgeSet, restoreGroup, trashGroup, type TrashGroup } from "@/lib/placements";

interface TrashedApplicant {
  id: string;
  created_at: string;
  full_name: string;
  nationality: string | null;
  gender: string | null;
  mobile: string | null;
  photo_url: string | null;
  deleted_at: string | null;
  deleted_from: string | null;
  /** Set when /apply trashed a repeat submission — the id of the application kept */
  duplicate_of: string | null;
  employee_code: string | null;
  passport_path: string | null;
  visa_path: string | null;
}

type TrashedEmployer = Employer & { deleted_at: string | null };

/** A trashed contract, with the names it is shown by */
type TrashedContract = Contract & {
  helperName:   string;
  helperPhoto:  string | null;
  employerName: string | null;
  employerCode: string | null;
};

type Section = "helpers" | "employers" | "contracts";

/** What the permanent-delete dialog is about to erase */
type PurgeTarget =
  | { kind: "helper";   item: TrashedApplicant }
  | { kind: "employer"; item: TrashedEmployer }
  | { kind: "contract"; item: TrashedContract };

/** The signature images stored with a contract — its own uploads, not the helper's */
const contractImages = (c: Contract) =>
  [c.helper_signature, c.employer_signature, c.employer_witness_signature, c.helper_witness_signature];

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Remove images from Storage. Logged, never thrown — an orphaned image is a
 *  smaller problem than a record that refuses to go away. */
async function removeImages(urls: (string | null | undefined)[]) {
  const paths = urls.map(storagePathFromUrl).filter(Boolean) as string[];
  if (!paths.length) return;
  const { error } = await supabase.storage.from(PHOTO_BUCKET).remove(paths);
  if (error) console.warn("Could not remove some images:", error.message);
}

const trashedWhen = (at: string | null) =>
  at ? `Trashed ${new Date(at).toLocaleString()}` : "Trashed earlier";

/* ── Confirmation overlay (permanent delete + empty trash) ────────────────── */
function DangerConfirm({
  open, title, body, confirmLabel, busy, onCancel, onConfirm,
}: {
  open: boolean; title: string; body: string; confirmLabel: string;
  busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-[10000]"
      onClick={() => { if (!busy) onCancel(); }}
    >
      <div className="bg-white rounded-xl shadow-2xl border border-gray-200 max-w-sm w-full" onClick={(e) => e.stopPropagation()}>
        <div className="p-6">
          <h3 className="font-bold text-gray-900">{title}</h3>
          <p className="text-sm text-gray-500 mt-2 leading-snug">{body}</p>
          <p className="text-xs text-red-600 font-medium mt-3">This cannot be undone.</p>
        </div>
        <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex justify-end gap-3">
          <button
            onClick={onCancel} disabled={busy}
            className="px-4 py-2 rounded-lg text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-100 transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={onConfirm} disabled={busy}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-red-600 hover:bg-red-700 transition-colors disabled:bg-gray-300"
          >
            {busy ? "Deleting…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Marks a row that is restored and deleted together with others. */
function LinkedChip({ others }: { others: string }) {
  if (!others) return null;
  return (
    <span title={`Went to the Trash together with ${others}. Restore and Delete act on all of them.`}
      className="ml-2 align-middle text-[10px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-medium">
      🔗 Linked
    </span>
  );
}

/* ── One row: thumbnail, who, where from, Restore + Delete ────────────────── */
function TrashRow({
  thumb, title, badge, subtitle, origin, when, busy, onRestore, onDelete,
}: {
  thumb: React.ReactNode; title: string; badge?: React.ReactNode; subtitle: string;
  origin: string; when: string; busy: boolean; onRestore: () => void; onDelete: () => void;
}) {
  return (
    <div className="flex items-center gap-4 p-4 hover:bg-gray-50/70 transition-colors">
      <div className="w-12 h-12 bg-gray-100 rounded-lg overflow-hidden flex-shrink-0 border">{thumb}</div>

      <div className="min-w-0 flex-1">
        <p className="font-semibold text-gray-800 truncate">{title}{badge}</p>
        <p className="text-xs text-gray-400 truncate">{subtitle || "—"}</p>
      </div>

      <div className="hidden md:block text-right flex-shrink-0">
        <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 font-medium">{origin}</span>
        <p className="text-[11px] text-gray-400 mt-1">{when}</p>
      </div>

      <div className="flex items-center gap-2 flex-shrink-0">
        <button
          onClick={onRestore} disabled={busy}
          className="text-xs font-semibold px-3 py-1.5 rounded-md bg-emerald-600 text-white hover:bg-emerald-700 transition-colors disabled:bg-gray-300 whitespace-nowrap"
        >
          {busy ? "Restoring…" : "Restore"}
        </button>
        <button
          onClick={onDelete} disabled={busy} title="Delete permanently"
          className="text-xs font-medium px-3 py-1.5 rounded-md text-red-600 border border-red-200 hover:bg-red-50 transition-colors disabled:opacity-40 whitespace-nowrap"
        >
          Delete
        </button>
      </div>
    </div>
  );
}

export default function TrashDashboard() {
  const [section, setSection]   = useState<Section>("helpers");
  // 15 rows a page, kept per section so switching tabs does not lose your place
  const [pages, setPages]       = useState<Record<Section, number>>({ helpers: 1, employers: 1, contracts: 1 });
  const rootRef = useRef<HTMLDivElement>(null);
  const [helpers, setHelpers]   = useState<TrashedApplicant[]>([]);
  const [employers, setEmployers] = useState<TrashedEmployer[]>([]);
  const [contracts, setContracts] = useState<TrashedContract[]>([]);
  const [contractErr, setContractErr] = useState<string | null>(null);
  // How many helpers still point at each trashed employer — restoring reconnects them
  const [linked, setLinked]     = useState<Record<string, number>>({});
  const [loading, setLoading]   = useState(true);
  // Loaded separately, so one section's missing migration never blanks the other
  const [helperErr, setHelperErr]     = useState<string | null>(null);
  const [employerErr, setEmployerErr] = useState<string | null>(null);
  const [busyId, setBusyId]     = useState<string | null>(null);

  const [purgeTarget, setPurgeTarget] = useState<PurgeTarget | null>(null);
  const [emptyOpen, setEmptyOpen]     = useState(false);
  const [purging, setPurging]         = useState(false);

  /* ── Fetch — bump reloadKey to refetch (used by Retry) ── */
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [h, e, c] = await Promise.all([
        supabase
          .from("applicants")
          .select("id, created_at, full_name, nationality, gender, mobile, photo_url, deleted_at, deleted_from, duplicate_of, employee_code, passport_path, visa_path")
          .eq("status", DELETED_STATUS)
          .order("deleted_at", { ascending: false, nullsFirst: false }),
        supabase
          .from("employers")
          .select("*")
          .not("deleted_at", "is", null)
          .order("deleted_at", { ascending: false }),
        supabase
          .from("contracts")
          .select("*")
          .not("deleted_at", "is", null)
          .order("deleted_at", { ascending: false }),
      ]);
      if (!alive) return;

      // Trashed contracts, named by their helper and employer — either of
      // which may itself be in the Trash, so neither lookup filters on that
      setContractErr(c.error?.message ?? null);
      const rawContracts = c.error ? [] : ((c.data ?? []) as Contract[]);
      if (rawContracts.length) {
        const [ha, em] = await Promise.all([
          supabase.from("applicants").select("id, full_name, photo_url")
            .in("id", [...new Set(rawContracts.map(x => x.applicant_id))]),
          supabase.from("employers").select("id, name, employer_code")
            .in("id", [...new Set(rawContracts.map(x => x.employer_id).filter((x): x is string => !!x))]),
        ]);
        if (!alive) return;
        const helperById = new Map(((ha.data ?? []) as { id: string; full_name: string; photo_url: string | null }[])
          .map(x => [x.id, x]));
        const employerById = new Map(((em.data ?? []) as { id: string; name: string; employer_code: string | null }[])
          .map(x => [x.id, x]));
        setContracts(rawContracts.map(x => ({
          ...x,
          helperName:   helperById.get(x.applicant_id)?.full_name ?? "Unknown helper",
          helperPhoto:  helperById.get(x.applicant_id)?.photo_url ?? null,
          employerName: x.employer_id ? employerById.get(x.employer_id)?.name ?? null : null,
          employerCode: x.employer_id ? employerById.get(x.employer_id)?.employer_code ?? null : null,
        })));
      } else {
        setContracts([]);
      }

      setHelperErr(h.error?.message ?? null);
      setHelpers(h.error ? [] : ((h.data ?? []) as TrashedApplicant[]));

      setEmployerErr(e.error?.message ?? null);
      const emps = e.error ? [] : ((e.data ?? []) as TrashedEmployer[]);
      setEmployers(emps);

      if (emps.length) {
        const { data } = await supabase
          .from("applicants")
          .select("employer_id")
          .in("employer_id", emps.map((x) => x.id))
          .or(`status.is.null,status.neq.${DELETED_STATUS}`);
        if (!alive) return;
        const tally: Record<string, number> = {};
        (data as { employer_id: string }[] | null)?.forEach((r) => {
          tally[r.employer_id] = (tally[r.employer_id] ?? 0) + 1;
        });
        setLinked(tally);
      }
      setLoading(false);
    })();
    return () => { alive = false; };
  }, [reloadKey]);

  const retry = () => { setLoading(true); setReloadKey((k) => k + 1); };

  /* ── Restore ── */
  const restoreHelper = useCallback(async (item: TrashedApplicant) => {
    setBusyId(item.id);
    try {
      const { error } = await supabase
        .from("applicants")
        .update({ status: item.deleted_from || "New", deleted_at: null, deleted_from: null })
        .eq("id", item.id);
      if (error) throw error;
      setHelpers((p) => p.filter((i) => i.id !== item.id));
      invalidatePaged("applicants:");   // back on a board — its cached pages are stale
    } catch (e) {
      alert("Failed to restore: " + errText(e));
    } finally {
      setBusyId(null);
    }
  }, []);

  /* ── Contracts and employers: by group ── */
  const groupOf = useCallback(
    (kind: "contract" | "employer", id: string) => trashGroup({ kind, id }, contracts, employers),
    [contracts, employers],
  );

  /** Take a group's rows off the page once it has been restored or erased. */
  const dropGroup = useCallback((g: TrashGroup<TrashedContract, TrashedEmployer>) => {
    const cs = new Set(g.contracts.map((c) => c.id));
    const es = new Set(g.employers.map((e) => e.id));
    setContracts((p) => p.filter((i) => !cs.has(i.id)));
    setEmployers((p) => p.filter((i) => !es.has(i.id)));
  }, []);

  const restoreLinked = useCallback(async (kind: "contract" | "employer", id: string, name: string) => {
    const g = groupOf(kind, id);
    const others = describeGroup(g, kind === "contract" ? { contractId: id } : { employerId: id }, (c) => c.helperName);
    if (others && !confirm(`Restore ${name}?\n\nIt went to the Trash together with ${others}, so they come back too.`)) return;
    setBusyId(id);
    try {
      await restoreGroup(g);
      dropGroup(g);
    } catch (e) {
      alert("Failed to restore: " + errText(e));
    } finally {
      setBusyId(null);
    }
  }, [groupOf, dropGroup]);

  /* ── Permanent delete: images first, then the row ── */
  const handlePurge = useCallback(async () => {
    const t = purgeTarget;
    if (!t) return;
    setPurging(true);
    try {
      if (t.kind === "helper") {
        await removeImages([t.item.photo_url]);
        await removeApplicantDocuments([t.item.passport_path, t.item.visa_path]);
        const { error } = await supabase.from("applicants").delete().eq("id", t.item.id);
        if (error) throw error;
        setHelpers((p) => p.filter((i) => i.id !== t.item.id));
      } else {
        // The whole group, and every other trashed contract of its employers,
        // with their images. Contracts first: nothing then points at an
        // employer that is gone. Helpers are untouched.
        const set = purgeSet(groupOf(t.kind, t.item.id), contracts);
        await removeImages([
          ...set.contracts.flatMap(contractImages),
          ...set.employers.flatMap((e) => [e.banner_url, e.logo_url]),
        ]);
        if (set.contracts.length) {
          const { error } = await supabase.from("contracts").delete().in("id", set.contracts.map((c) => c.id));
          if (error) throw error;
        }
        if (set.employers.length) {
          const { error } = await supabase.from("employers").delete().in("id", set.employers.map((e) => e.id));
          if (error) throw error;
        }
        dropGroup(set);
      }
      setPurgeTarget(null);
    } catch (e) {
      alert("Failed to delete: " + errText(e));
    } finally {
      setPurging(false);
    }
  }, [purgeTarget, groupOf, contracts, dropGroup]);

  /* ── Empty Trash: both sections ── */
  const handleEmptyTrash = useCallback(async () => {
    setPurging(true);
    try {
      await removeImages([
        ...helpers.map((i) => i.photo_url),
        ...employers.flatMap((i) => [i.banner_url, i.logo_url]),
        ...contracts.flatMap(contractImages),
      ]);
      await removeApplicantDocuments(helpers.flatMap((i) => [i.passport_path, i.visa_path]));
      if (helpers.length) {
        const { error } = await supabase.from("applicants").delete().eq("status", DELETED_STATUS);
        if (error) throw error;
        setHelpers([]);
      }
      if (employers.length) {
        const { error } = await supabase.from("employers").delete().not("deleted_at", "is", null);
        if (error) throw error;
        setEmployers([]);
      }
      if (contracts.length) {
        const { error } = await supabase.from("contracts").delete().not("deleted_at", "is", null);
        if (error) throw error;
        setContracts([]);
      }
      setEmptyOpen(false);
    } catch (e) {
      alert("Failed to empty trash: " + errText(e));
    } finally {
      setPurging(false);
    }
  }, [helpers, employers, contracts]);

  /* ── Render ── */
  if (loading) return <div className="text-center py-12 text-gray-500">Loading trash…</div>;

  const total = helpers.length + employers.length + contracts.length;

  // A delete can leave a section past its last page — show the last one instead
  const counts: Record<Section, number> = {
    helpers: helpers.length, employers: employers.length, contracts: contracts.length,
  };
  const list      = counts[section];
  const pageCount = pageCountFor(list);
  const pageNow   = Math.min(pages[section], pageCount);
  const goToPage  = (p: number) => {
    setPages((prev) => ({ ...prev, [section]: p }));
    rootRef.current?.scrollIntoView({ block: "start" });
  };
  const err = section === "helpers" ? helperErr : section === "employers" ? employerErr : contractErr;

  const emptyParts = [
    helpers.length   && `${helpers.length} helper${helpers.length === 1 ? "" : "s"} (with their photos)`,
    employers.length && `${employers.length} employer${employers.length === 1 ? "" : "s"} (with their banners and logos)`,
    contracts.length && `${contracts.length} contract${contracts.length === 1 ? "" : "s"} (with their signatures)`,
  ].filter(Boolean) as string[];
  const emptyBody = emptyParts.length > 1
    ? `${emptyParts.slice(0, -1).join(", ")} and ${emptyParts[emptyParts.length - 1]}`
    : emptyParts.join("");

  // What else a permanent delete takes: its group, and for an employer every
  // other contract of it in the Trash
  const purgeAlso = !purgeTarget || purgeTarget.kind === "helper" ? ""
    : describeGroup(
        purgeSet(groupOf(purgeTarget.kind, purgeTarget.item.id), contracts),
        purgeTarget.kind === "contract" ? { contractId: purgeTarget.item.id } : { employerId: purgeTarget.item.id },
        (c) => c.helperName,
      );
  const purgeBody = !purgeTarget ? ""
    : purgeTarget.kind === "helper"
      ? `${purgeTarget.item.full_name} will be erased from the database, along with their photo, passport and visa.`
    : purgeTarget.kind === "employer"
      ? `${purgeTarget.item.name} will be erased from the database, along with its banner and logo` +
        (purgeAlso ? `, and ${purgeAlso}.` : ".") +
        ((linked[purgeTarget.item.id] ?? 0)
          ? ` The ${linked[purgeTarget.item.id]} helper${linked[purgeTarget.item.id] === 1 ? "" : "s"} still linked to it will be left unassigned.`
          : "") +
        " Helpers are not deleted."
      : `${purgeTarget.item.helperName}'s contract` +
        (purgeTarget.item.employerName ? ` with ${purgeTarget.item.employerName}` : "") +
        " will be erased from the database, along with any signatures on it" +
        (purgeAlso ? `, and so will ${purgeAlso}.` : ".") +
        " The helper is not deleted.";

  return (
    <div ref={rootRef} className="space-y-4 scroll-mt-4">

      {/* ── Header: sections + Empty Trash ── */}
      <div className="flex flex-wrap items-center gap-3 pb-4 border-b border-gray-200">
        <div className="inline-flex rounded-lg border border-gray-200 bg-white p-1">
          {([
            ["helpers",   "Helpers",   helpers.length],
            ["employers", "Employers", employers.length],
            ["contracts", "Contracts", contracts.length],
          ] as const).map(([key, label, n]) => (
            <button
              key={key}
              onClick={() => setSection(key)}
              className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
                section === key ? "bg-slate-800 text-white" : "text-gray-500 hover:text-gray-800 hover:bg-gray-50"
              }`}
            >
              {label}
              <span className={`ml-1.5 text-[11px] px-1.5 py-px rounded-full ${
                section === key ? "bg-white/20 text-white" : "bg-gray-100 text-gray-500"
              }`}>{n}</span>
            </button>
          ))}
        </div>
        <p className="text-xs text-gray-400 italic">
          {section === "helpers"
            ? "Restoring puts a candidate back on the board it came from."
            : section === "employers"
              ? "Restoring puts an employer back, with the contracts trashed with it and their helpers."
              : "Restoring puts a contract back in its employer's folder, places its helper with that employer again, and its signing link works again."}
        </p>
        <div className="flex-1" />
        {total > 0 && (
          <button
            onClick={() => setEmptyOpen(true)}
            className="px-3 py-1.5 text-sm font-medium text-red-600 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors"
          >
            Empty Trash
          </button>
        )}
      </div>

      {/* ── Load error for this section ── */}
      {err && (
        <div className="bg-white rounded-lg border border-red-200 p-6">
          <p className="font-semibold text-red-700 text-sm">
            Could not load the {section} in the trash
          </p>
          <p className="text-sm text-gray-600 mt-2">{err}</p>
          <p className="text-sm text-gray-500 mt-4">
            This usually means a database update has not been run yet. Run the files in{" "}
            <code className="bg-gray-100 px-1 rounded">supabase/migrations/</code> in the Supabase SQL Editor —{" "}
            for this section,{" "}
            <code className="bg-gray-100 px-1 rounded">
              {section === "helpers" ? "20261031000100_applicant_duplicates.sql"
                : section === "employers" ? "20261031000300_employer_trash.sql"
                : "20261215000200_contract_trash.sql"}
            </code>.
          </p>
          <button onClick={retry} className="mt-4 px-4 py-2 rounded-lg text-sm font-medium bg-slate-800 text-white hover:bg-slate-700 transition-colors">
            Retry
          </button>
        </div>
      )}

      {/* ── Empty section ── */}
      {!err && !list && (
        <div className="text-center py-16 bg-white rounded-lg border border-gray-200 p-8">
          <div className="text-4xl mb-3">🗑️</div>
          <p className="text-gray-500">No {section} in the trash.</p>
          <p className="text-gray-400 text-sm mt-1">
            {section === "helpers"
              ? "Drag a card onto the bin on the Candidates or For Review board to send it here."
              : section === "employers"
                ? "Use the red trash icon on an employer's card on the Employers page to send it here."
                : "Use 🗑 Move to Trash on a contract on the Contracts page to send it here."}
          </p>
        </div>
      )}

      {/* ── Helpers ── */}
      {!err && section === "helpers" && helpers.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl divide-y divide-gray-100 overflow-hidden">
          {pageSlice(helpers, pageNow).map((item) => (
            <TrashRow
              key={item.id}
              thumb={item.photo_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.photo_url} alt="" className="w-full h-full object-cover grayscale" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-gray-400 text-[10px]">No Photo</div>
              )}
              title={item.full_name}
              badge={item.duplicate_of && (
                <span title="Same name or WhatsApp number as an earlier application — sent here automatically"
                  className="ml-2 align-middle text-[10px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 font-medium">
                  Duplicate
                </span>
              )}
              subtitle={[item.employee_code && `ID ${item.employee_code}`, item.nationality, item.gender, item.mobile].filter(Boolean).join(" · ")}
              origin={`was in ${item.deleted_from === "For Review" ? "For Review" : "Candidates"}`}
              when={trashedWhen(item.deleted_at)}
              busy={busyId === item.id}
              onRestore={() => restoreHelper(item)}
              onDelete={() => setPurgeTarget({ kind: "helper", item })}
            />
          ))}
        </div>
      )}

      {/* ── Employers ── */}
      {!err && section === "employers" && employers.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl divide-y divide-gray-100 overflow-hidden">
          {pageSlice(employers, pageNow).map((item) => {
            const tint = employerTint(item.name);
            const n    = linked[item.id] ?? 0;
            const g    = groupOf("employer", item.id);
            const nc   = g.contracts.length;
            return (
              <TrashRow
                key={item.id}
                thumb={item.logo_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.logo_url} alt="" className="w-full h-full object-cover grayscale" />
                ) : (
                  <div className={`w-full h-full flex items-center justify-center text-sm font-black ${tint.bg} ${tint.text}`}>
                    {employerInitials(item.name)}
                  </div>
                )}
                title={item.name}
                badge={<LinkedChip others={describeGroup(g, { employerId: item.id }, (c) => c.helperName)} />}
                subtitle={[item.employer_code && `ID ${item.employer_code}`, item.contact_person, item.phone, item.email].filter(Boolean).join(" · ")}
                origin={nc ? `${nc} contract${nc === 1 ? "" : "s"} with it`
                  : n ? `${n} helper${n === 1 ? "" : "s"} linked` : "no contracts"}
                when={trashedWhen(item.deleted_at)}
                busy={busyId === item.id}
                onRestore={() => restoreLinked("employer", item.id, item.name)}
                onDelete={() => setPurgeTarget({ kind: "employer", item })}
              />
            );
          })}
        </div>
      )}

      {/* ── Contracts ── */}
      {!err && section === "contracts" && contracts.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl divide-y divide-gray-100 overflow-hidden">
          {pageSlice(contracts, pageNow).map((item) => (
            <TrashRow
              key={item.id}
              thumb={item.helperPhoto ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.helperPhoto} alt="" className="w-full h-full object-cover grayscale" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-gray-400 text-lg">📄</div>
              )}
              title={item.helperName}
              badge={<LinkedChip others={describeGroup(groupOf("contract", item.id), { contractId: item.id }, (c) => c.helperName)} />}
              subtitle={[
                item.employerName
                  ? `with ${item.employerName}${item.employerCode ? ` (ID ${item.employerCode})` : ""}`
                  : "no employer",
                item.terms?.wages && `HK$ ${item.terms.wages}/month`,
                `created ${new Date(item.created_at).toLocaleDateString()}`,
              ].filter(Boolean).join(" · ")}
              origin={item.status}
              when={trashedWhen(item.deleted_at ?? null)}
              busy={busyId === item.id}
              onRestore={() => restoreLinked("contract", item.id, `${item.helperName}'s contract`)}
              onDelete={() => setPurgeTarget({ kind: "contract", item })}
            />
          ))}
        </div>
      )}

      {!err && <Pagination page={pageNow} pageCount={pageCount} total={list} onChange={goToPage} />}

      <DangerConfirm
        open={!!purgeTarget}
        title="Delete permanently?"
        body={purgeBody}
        confirmLabel="Delete Permanently"
        busy={purging}
        onCancel={() => setPurgeTarget(null)}
        onConfirm={handlePurge}
      />

      <DangerConfirm
        open={emptyOpen}
        title="Empty the trash?"
        body={`Everything in the trash will be erased from the database: ${emptyBody}.`}
        confirmLabel="Empty Trash"
        busy={purging}
        onCancel={() => setEmptyOpen(false)}
        onConfirm={handleEmptyTrash}
      />
    </div>
  );
}
