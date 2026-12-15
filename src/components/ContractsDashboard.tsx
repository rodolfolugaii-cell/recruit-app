"use client";

/**
 * ContractsDashboard.tsx — /dashboard/contracts
 *
 * Every ID 407 in flight, and where each one has got to. A contract is created
 * from For Review once a helper has an employer assigned; this page is where the
 * terms get set and the helper's signing link gets sent out.
 *
 * Only the helper signs online. The employer signs the printed forms by hand
 * and posts them back, and Print Overlay fills in the rest on those sheets —
 * so there is no employer link here (see lib/contracts).
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import ContractTermsForm from "@/components/ContractTermsForm";
import Pagination from "@/components/Pagination";
import { pageCountFor, pageSlice } from "@/lib/pagedCache";
import { supabase } from "@/lib/supabase";
import {
  CONTRACT_STATUSES, fetchContracts, signingLink, signingProgress, updateContract,
  type Contract,
} from "@/lib/contracts";
import { applyPlan, describePlan, planContractTrash } from "@/lib/placements";
import { employerInitials, employerTint, fetchEmployers, type Employer } from "@/lib/employers";
import { exportContractPdf } from "@/lib/exportContractPdf";
import { id407Gaps } from "@/lib/id407";

const STATUS_STYLE: Record<string, string> = {
  Draft:           "bg-gray-200 text-gray-700",
  Sent:            "bg-blue-100 text-blue-700",
  "Partly Signed": "bg-amber-100 text-amber-800",
  Signed:          "bg-emerald-100 text-emerald-800",
};

/* ── Folders in the address bar ───────────────────────────────────────────────
   The open folder is ?employer=<id> in the URL, so the browser's Back button
   returns to the folders and a folder can be bookmarked or sent to a colleague.
   Read with useSyncExternalStore rather than Next's useSearchParams, which
   would need a Suspense boundary around the whole page to build. */
const FOLDER_PARAM   = "employer";
const NO_EMPLOYER    = "none";               // the folder for contracts with no employer
const LOCATION_EVENT = "contracts:location";  // pushState fires no event of its own

function subscribeToLocation(onChange: () => void) {
  window.addEventListener("popstate", onChange);
  window.addEventListener(LOCATION_EVENT, onChange);
  return () => {
    window.removeEventListener("popstate", onChange);
    window.removeEventListener(LOCATION_EVENT, onChange);
  };
}

function folderInLocation(): string | null {
  return new URLSearchParams(window.location.search).get(FOLDER_PARAM);
}

function goToFolder(key: string | null) {
  const url = new URL(window.location.href);
  if (key) url.searchParams.set(FOLDER_PARAM, key);
  else url.searchParams.delete(FOLDER_PARAM);
  window.history.pushState(null, "", url);
  window.dispatchEvent(new Event(LOCATION_EVENT));
}

const NO_EMPLOYER_TINT = { bg: "bg-gray-100", text: "text-gray-500", ring: "ring-gray-200" };

/** A folder shape in the employer's colour, carrying their logo or initials. */
function FolderIcon({ emp, size = "lg" }: { emp: Employer | null; size?: "lg" | "sm" }) {
  const tint = emp ? employerTint(emp.name) : NO_EMPLOYER_TINT;
  const box  = size === "lg" ? "w-14 h-12" : "w-8 h-7";
  return (
    <div className={`relative flex-shrink-0 ${box}`} aria-hidden="true">
      <div className={`absolute left-0 top-0 w-[45%] h-[28%] rounded-t-md ${tint.bg} brightness-95`} />
      <div className={`absolute inset-x-0 top-[18%] bottom-0 rounded-md rounded-tl-none ring-1 ${tint.bg} ${tint.ring} flex items-center justify-center overflow-hidden`}>
        {emp?.logo_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={emp.logo_url} alt="" className={`${size === "lg" ? "w-7 h-7" : "w-4 h-4"} rounded object-cover`} />
        ) : (
          <span className={`${size === "lg" ? "text-xs" : "text-[8px]"} font-black ${tint.text}`}>
            {emp ? employerInitials(emp.name) : "?"}
          </span>
        )}
      </div>
    </div>
  );
}

/** A signing link with a copy button. Read-only — the token is never editable. */
function LinkRow({
  title, token, signed, signedBy, signedAt,
}: {
  title: string; token: string;
  signed: boolean; signedBy?: string | null; signedAt?: string | null;
}) {
  const [copied, setCopied] = useState(false);
  const url = signingLink(token);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard is blocked outside a secure context — the input is selectable
      alert(url);
    }
  };

  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <span className="text-[11px] font-semibold text-gray-500 uppercase tracking-wider">{title}</span>
        {signed ? (
          <span className="text-[11px] text-emerald-600 font-medium truncate" title={signedBy ?? ""}>
            ✓ signed{signedAt ? ` ${new Date(signedAt).toLocaleDateString()}` : ""}
          </span>
        ) : (
          <span className="text-[11px] text-gray-400">not signed yet</span>
        )}
      </div>
      <div className="flex gap-1.5">
        <input
          readOnly value={url}
          onFocus={e => e.currentTarget.select()}
          className="flex-1 min-w-0 rounded-md border border-gray-200 bg-gray-50 px-2 py-1.5 text-[11px] text-gray-600 font-mono focus:outline-none focus:border-blue-400"
        />
        <button onClick={copy}
          className="flex-shrink-0 px-2.5 py-1.5 rounded-md text-[11px] font-semibold bg-slate-800 text-white hover:bg-slate-700 transition-colors">
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

export default function ContractsDashboard() {
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [employers, setEmployers] = useState<Map<string, Employer>>(new Map());
  const [helpers, setHelpers]     = useState<Map<string, { full_name: string; nationality: string | null; signature_url: string | null }>>(new Map());
  const [exporting, setExporting] = useState<string | null>(null);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState<string | null>(null);
  const [editing, setEditing]     = useState<Contract | null>(null);
  // 15 contracts a page; only the page on screen renders, so only its logos load
  const [page, setPage]           = useState(1);
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const rows = await fetchContracts();
      setContracts(rows);

      // Employer names for the cards. A missing employers table just means no
      // names — it must not take the contract list down with it.
      try {
        // Trashed employers included: a contract still names who it was signed with
        setEmployers(new Map((await fetchEmployers({ includeTrashed: true })).map(e => [e.id, e])));
      } catch { /* leave the map empty */ }

      const ids = [...new Set(rows.map(r => r.applicant_id))];
      if (ids.length) {
        const { data } = await supabase
          .from("applicants")
          .select("id, full_name, nationality, signature_url")
          .in("id", ids);
        if (data) {
          setHelpers(new Map(
            (data as { id: string; full_name: string; nationality: string | null; signature_url: string | null }[])
              .map(a => [a.id, a])
          ));
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { (async () => { await load(); })(); }, [load]);

  const markSent = async (c: Contract) => {
    try {
      const saved = await updateContract(c.id, { status: "Sent" });
      setContracts(prev => prev.map(x => (x.id === saved.id ? saved : x)));
    } catch (e) {
      alert("Could not update: " + (e instanceof Error ? e.message : String(e)));
    }
  };

  // The export deliberately does not require a complete contract — a recruiter
  // often needs the form on paper before it is finished. Gaps are reported, and
  // confirmed, rather than blocking the download.
  const handleExport = async (c: Contract) => {
    const helper = helpers.get(c.applicant_id);
    if (!helper) { alert("Could not load the helper's record for this contract."); return; }
    const employer = c.employer_id ? employers.get(c.employer_id) ?? null : null;

    const gaps = id407Gaps(employer, c);
    if (gaps.length && !confirm(
      "This contract is not complete yet. The form will print with these left blank:\n\n" +
      gaps.map(g => `  · ${g}`).join("\n") +
      "\n\nExport anyway?"
    )) return;

    setExporting(c.id);
    try {
      await exportContractPdf(helper, employer, c);
    } catch (e) {
      alert("Could not export: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setExporting(null);
    }
  };

  const handleSaved = (saved: Contract) => {
    setContracts(prev => prev.map(c => (c.id === saved.id ? saved : c)));
    setEditing(null);
  };

  /* ── Move one contract to the Trash ──
     It keeps everything and can be restored from the Trash page; while it is
     there its signing link stops working and the helper's profile no longer
     shows it. Through lib/placements: the helper becomes Unassigned, and the
     employer goes to the Trash too when this was its last contract. */
  const [trashingId, setTrashingId] = useState<string | null>(null);
  const handleTrash = async (c: Contract) => {
    const who = helpers.get(c.applicant_id)?.full_name ?? "this helper";
    const emp = c.employer_id ? employers.get(c.employer_id)?.name : null;
    setTrashingId(c.id);
    try {
      const plan  = await planContractTrash(c.id);
      const lines = describePlan(plan, { contractId: c.id });
      if (!confirm(
        `Move ${who}'s contract${emp ? ` with ${emp}` : ""} to the Trash?\n\n` +
        (lines.length ? lines.map(l => `• ${l}`).join("\n") + "\n\n" : "") +
        "Its signing link stops working until it is restored. You can restore it, " +
        "or delete it for good, from the Trash page."
      )) return;
      await applyPlan(plan);
      setContracts(prev => prev.filter(x => x.id !== c.id));
    } catch (e) {
      alert("Could not move it to the Trash: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setTrashingId(null);
    }
  };

  const sorted = useMemo(
    () => [...contracts].sort((a, b) => (a.status === "Signed" ? 1 : 0) - (b.status === "Signed" ? 1 : 0)),
    [contracts],
  );

  /* ── Folders: one per employer ─────────────────────────────────────────────
     The page opens on a folder for each employer, like a file browser, and a
     folder holds that employer's contracts. Contracts with no employer, or one
     no longer on record, share a "No employer" folder, listed last. Folders go
     A–Z; inside one the order is the old one, anything not yet signed first. */
  const folders = useMemo(() => {
    const groups = new Map<string, Contract[]>();
    for (const c of sorted) {
      const key = c.employer_id && employers.has(c.employer_id) ? c.employer_id : NO_EMPLOYER;
      const list = groups.get(key);
      if (list) list.push(c);
      else groups.set(key, [c]);
    }
    return [...groups.entries()]
      .map(([key, list]) => {
        const emp = key === NO_EMPLOYER ? null : employers.get(key) ?? null;
        const counts: Record<string, number> = {};
        list.forEach(c => { counts[c.status] = (counts[c.status] ?? 0) + 1; });
        return {
          key, emp, contracts: list, counts,
          name: emp?.name ?? "No employer",
          latest: list.reduce((m, c) => (c.created_at > m ? c.created_at : m), ""),
        };
      })
      .sort((a, b) =>
        ((a.key === NO_EMPLOYER ? 1 : 0) - (b.key === NO_EMPLOYER ? 1 : 0)) ||
        a.name.localeCompare(b.name));
  }, [sorted, employers]);

  // Search the folders by employer name or ID, or by a helper inside one
  const [query, setQuery] = useState("");
  const [folderPage, setFolderPage] = useState(1);
  const shownFolders = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return folders;
    return folders.filter(f =>
      f.name.toLowerCase().includes(q) ||
      (f.emp?.employer_code ?? "").toLowerCase().includes(q) ||
      f.contracts.some(c => (helpers.get(c.applicant_id)?.full_name ?? "").toLowerCase().includes(q)));
  }, [folders, query, helpers]);

  // The open folder, from the address bar — null while showing the folders
  const folder = useSyncExternalStore(subscribeToLocation, folderInLocation, () => null);
  const openFolder = (key: string) => {
    goToFolder(key);
    setPage(1);
    rootRef.current?.scrollIntoView({ block: "start" });
  };
  const closeFolder = () => goToFolder(null);

  const openGroup     = folder ? folders.find(f => f.key === folder) ?? null : null;
  const openContracts = openGroup?.contracts ?? [];
  const pageCount = pageCountFor(openContracts.length);
  const pageNow   = Math.min(page, pageCount);
  const folderPageCount = pageCountFor(shownFolders.length);
  const folderPageNow   = Math.min(folderPage, folderPageCount);

  if (loading) return <div className="text-gray-500 text-sm">Loading contracts…</div>;

  return (
    <div ref={rootRef} className="scroll-mt-4">
      {error && (
        <div className="mb-6 p-4 rounded-lg bg-red-50 border border-red-100 text-sm text-red-700">{error}</div>
      )}

      {!error && !contracts.length && (
        <div className="p-10 rounded-xl border border-dashed border-gray-300 bg-white text-center">
          <p className="text-4xl mb-3">📄</p>
          <h3 className="font-semibold text-gray-800">No contracts yet</h3>
          <p className="mt-1 text-sm text-gray-500 max-w-md mx-auto">
            Assign a helper to an employer in <span className="font-medium">For Review</span>,
            then create her contract from the same panel. It will appear here, in
            that employer&apos;s folder, with the helper&apos;s signing link.
          </p>
        </div>
      )}

      {/* ── The folders: one per employer ── */}
      {!folder && contracts.length > 0 && (
        <>
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <input
              value={query}
              onChange={e => { setQuery(e.target.value); setFolderPage(1); }}
              placeholder="Search employer, employer ID or helper…"
              aria-label="Search employers"
              className="w-full sm:w-80 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none"
            />
            <span className="text-xs text-gray-500">
              {folders.length} employer{folders.length === 1 ? "" : "s"} · {contracts.length} contract{contracts.length === 1 ? "" : "s"}
            </span>
          </div>

          {!shownFolders.length && (
            <p className="text-sm text-gray-500">No employer or helper matches “{query.trim()}”.</p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {pageSlice(shownFolders, folderPageNow).map(f => (
              <button
                key={f.key}
                onClick={() => openFolder(f.key)}
                title={`Open ${f.name}`}
                className="group text-left bg-white rounded-xl border border-gray-200 shadow-sm p-4 flex items-start gap-3 hover:shadow-md hover:border-gray-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition"
              >
                <FolderIcon emp={f.emp} />
                <div className="min-w-0 flex-1">
                  <h3 className="font-bold text-gray-900 truncate group-hover:text-blue-700 transition-colors">{f.name}</h3>
                  <p className="text-xs text-gray-500 truncate">
                    {f.emp?.employer_code ? `ID ${f.emp.employer_code} · ` : ""}
                    {f.contracts.length} contract{f.contracts.length === 1 ? "" : "s"}
                    {f.emp?.deleted_at ? " · in Trash" : ""}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {CONTRACT_STATUSES.filter(s => f.counts[s]).map(s => (
                      <span key={s} className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${STATUS_STYLE[s]}`}>
                        {f.counts[s]} {s}
                      </span>
                    ))}
                  </div>
                </div>
                {f.latest && (
                  <span className="text-[10px] text-gray-400 whitespace-nowrap" title="Most recent contract in this folder">
                    {new Date(f.latest).toLocaleDateString()}
                  </span>
                )}
              </button>
            ))}
          </div>

          <Pagination
            page={folderPageNow}
            pageCount={folderPageCount}
            total={shownFolders.length}
            onChange={p => { setFolderPage(p); rootRef.current?.scrollIntoView({ block: "start" }); }}
          />
        </>
      )}

      {/* ── Inside a folder: that employer's contracts ── */}
      {folder && contracts.length > 0 && (
        <>
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <button
              onClick={closeFolder}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-300 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              ← All employers
            </button>
            <span className="text-gray-300">/</span>
            <FolderIcon emp={openGroup?.emp ?? null} size="sm" />
            <span className="font-bold text-gray-900">{openGroup?.name ?? "Folder not found"}</span>
            {openGroup?.emp?.employer_code && (
              <span className="text-xs text-gray-500">ID {openGroup.emp.employer_code}</span>
            )}
            {openGroup && (
              <span className="text-xs text-gray-400">
                · {openContracts.length} contract{openContracts.length === 1 ? "" : "s"}
              </span>
            )}
          </div>

          {!openGroup && (
            <p className="text-sm text-gray-500">
              This employer has no contracts any more. Go back to all employers to pick another folder.
            </p>
          )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {pageSlice(openContracts, pageNow).map(c => {
          const emp  = c.employer_id ? employers.get(c.employer_id) : null;
          const tint = employerTint(emp?.name ?? "—");
          return (
            <div key={c.id} className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">

              {/* Header */}
              <div className="p-5 flex items-start gap-3 border-b border-gray-100">
                <div className={`w-11 h-11 rounded-lg flex-shrink-0 overflow-hidden flex items-center justify-center ${tint.bg}`}>
                  {emp?.logo_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={emp.logo_url} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <span className={`text-xs font-black ${tint.text}`}>{employerInitials(emp?.name ?? "?")}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h3 className="font-bold text-gray-900 truncate">
                    {helpers.get(c.applicant_id)?.full_name ?? "Unknown helper"}
                  </h3>
                  <p className="text-xs text-gray-500 truncate">
                    {emp?.name ?? "No employer"}
                    {emp?.employer_code ? ` (ID ${emp.employer_code})` : ""}
                    {c.terms?.wages ? ` · HK$ ${c.terms.wages}/month` : ""}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1 flex-shrink-0">
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${STATUS_STYLE[c.status] ?? STATUS_STYLE.Draft}`}>
                    {c.status}
                  </span>
                  <span className="text-[10px] text-gray-400">{signingProgress(c)}</span>
                </div>
              </div>

              {/* Links */}
              <div className="p-5 space-y-3">
                <LinkRow
                  title="Helper's signing link" token={c.helper_token}
                  signed={!!c.helper_signed_at} signedBy={c.helper_name} signedAt={c.helper_signed_at}
                />
                <p className="text-[11px] text-gray-500 leading-snug">
                  <span className="font-semibold text-gray-600">Employer</span> signs the printed forms
                  by hand. Once they come back, feed them through the printer with{" "}
                  <span className="font-semibold">Print Overlay</span> to add the rest.
                </p>
              </div>

              {/* Actions */}
              <div className="px-5 py-3 bg-gray-50 border-t border-gray-100 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-gray-400">
                    Created {new Date(c.created_at).toLocaleDateString()}
                  </span>
                  <button onClick={() => handleTrash(c)} disabled={trashingId === c.id}
                    title="Move this contract to the Trash — it can be restored from there"
                    className="px-2 py-1 rounded-md text-xs font-medium text-red-600 hover:bg-red-50 transition-colors disabled:opacity-50">
                    {trashingId === c.id ? "Moving…" : "🗑 Move to Trash"}
                  </button>
                </div>
                <div className="flex items-center gap-1">
                  {c.status === "Draft" && (
                    <button onClick={() => markSent(c)}
                      className="px-2.5 py-1 rounded-md text-xs font-semibold text-blue-600 hover:bg-blue-50 transition-colors">
                      Mark as sent
                    </button>
                  )}
                  <button onClick={() => setEditing(c)}
                    className="px-2.5 py-1 rounded-md text-xs font-semibold text-gray-600 hover:bg-gray-200 transition-colors">
                    Terms
                  </button>
                  <button onClick={() => handleExport(c)} disabled={exporting === c.id}
                    title="Values only, to print onto the real pre-printed ID 407. Print at actual size — any scaling moves every value off its line."
                    className="px-2.5 py-1 rounded-md text-xs font-semibold bg-slate-800 text-white hover:bg-slate-700 transition-colors disabled:opacity-50">
                    {exporting === c.id ? "Building…" : "📄 Print Overlay"}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <Pagination
        page={pageNow}
        pageCount={pageCount}
        total={openContracts.length}
        onChange={p => { setPage(p); rootRef.current?.scrollIntoView({ block: "start" }); }}
      />
        </>
      )}

      {editing && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center p-4 overflow-y-auto"
          onClick={() => setEditing(null)}>
          <div className="bg-white rounded-2xl w-full max-w-3xl my-8 overflow-hidden shadow-xl"
            onClick={e => e.stopPropagation()}>
            <div className="px-5 py-3 border-b border-gray-200 flex items-center justify-between">
              <h2 className="text-xs font-bold text-gray-600 uppercase tracking-widest">Contract Terms</h2>
              <button onClick={() => setEditing(null)}
                className="text-gray-400 hover:text-gray-600 text-2xl leading-none">&times;</button>
            </div>
            <ContractTermsForm
              contract={editing}
              onCancel={() => setEditing(null)}
              onSaved={handleSaved}
            />
          </div>
        </div>
      )}
    </div>
  );
}
