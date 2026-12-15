"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "@/lib/supabase";
import {
  TrashDropZone, DeleteConfirmDialog, UndoToast,
  isPointOverTrash, DELETED_STATUS,
} from "@/components/TrashZone";
import { kidsOf } from "@/lib/kids";
import { applicationNoOf } from "@/lib/applicationNo";
import { BIODATA_TEXT_ZOOM } from "@/lib/biodataView";
import { useEscapeToClose } from "@/lib/useEscapeToClose";
import { EmployerBadge, useEmployerDirectory } from "@/components/EmployerAssign";
import EmployeeId from "@/components/EmployeeId";
import EmployeeIdEditor from "@/components/EmployeeIdEditor";
import ApplicantDocuments from "@/components/ApplicantDocuments";
import Pagination from "@/components/Pagination";
import BoardFilterBar from "@/components/BoardFilterBar";
import { invalidatePaged, loadPage, needsRevalidate, pageCountFor } from "@/lib/pagedCache";
import {
  EMPTY_BOARD_FILTERS, boardFilterParts, boardFiltersKey, isFiltering, type BoardFilters,
} from "@/lib/boardFilters";

interface WorkExperienceEntry {
  yearsOfEmployment: string; dateFrom: string; dateTo: string;
  location: string; flatSize: string; contractStatus: string;
  terminatedReason: string; breakReason: string; householdChores: string[];
  jobDuties: string; coHelpers: string; employerNationality: string; familyMembers: string;
}
interface Applicant {
  id: string;
  created_at: string;
  full_name: string;
  date_of_birth: string;
  nationality: string;
  gender: string;
  mobile: string;
  photo_url: string;
  signature_url?: string | null;
  signed_at?: string | null;
  status: string;
  /** The employer this helper is placed with — null until she is assigned. */
  employer_id?: string | null;
  /** Five-character ID from the database, letters and digits, e.g. 4K7Q2 — see EmployeeId.tsx */
  employee_code?: string | null;
  /** Uploaded on /apply, in the private documents bucket — see lib/applicantDocuments.ts */
  passport_path?: string | null;
  visa_path?:     string | null;
  form_data: {
    applicationNo?: string;      // typed by a recruiter — see lib/applicationNo
    placeOfBirth?: string;       currentLocation?: string;
    height?: string;             weight?: string;
    maritalStatus?: string;      education?: string;
    religion?: string;           contractStatus?: string;
    lastWorkingDay?: string;     numberOfKids?: string;
    boysCount?: string;          boysAges?: string;
    girlsCount?: string;         girlsAges?: string;
    familyMembersCount?: string; educationCourse?: string;
    totalYearsHK?: string;       numberOfEmployers?: string;
    languages?: { english?: string; cantonese?: string; mandarin?: string; };
    specialSkills?: string;
    skills?: string[];           cookingAbilities?: string[];
    preferences?: { sundayOff?: boolean; flexibleDayOff?: boolean; willingWithOtherHelper?: boolean; willingStayIn?: boolean; };
    otherExperience?: { country?: string; yearsOfEmployment?: string; jobDuties?: string; }[];
    workExperience?: WorkExperienceEntry[];
  };
}

interface DragState {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  isOverReview: boolean;
  isOverTrash: boolean;
  overIndex: number;
}

/** A trashed card held aside so Undo can put it back where it was */
interface PendingUndo {
  applicant: Applicant;
  index: number;       // position it occupied in sortedIds
  prevStatus: string;  // status to restore
}

/* ── Read-only card used inside the drag ghost (no buttons/events) ── */
function CardSnapshot({ applicant }: { applicant: Applicant }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden flex flex-col h-full">
      <div className="p-6 flex items-start space-x-4 border-b border-gray-100">
        <div className="w-20 h-20 bg-gray-100 rounded-lg overflow-hidden flex-shrink-0 border">
          {applicant.photo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={applicant.photo_url} alt="" className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">No Photo</div>
          )}
        </div>
        <div className="overflow-hidden">
          <EmployeeId code={applicant.employee_code} className="mb-1.5" />
          <h3 className="font-bold text-gray-900 truncate">{applicant.full_name}</h3>
          <p className="text-xs text-blue-600 font-medium mt-1">{applicant.nationality}</p>
          <span className="inline-block mt-2 text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-semibold">
            {applicant.status || "New"}
          </span>
        </div>
      </div>
      <div className="p-6 space-y-2 text-sm text-gray-600 flex-grow">
        <div className="flex justify-between">
          <span className="text-gray-400">Gender:</span>
          <span className="font-medium">{applicant.gender}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-gray-400">Location:</span>
          <span className="font-medium">{applicant.form_data?.currentLocation || "N/A"}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-gray-400">Education:</span>
          <span className="font-medium">{applicant.form_data?.education || "N/A"}</span>
        </div>
      </div>
      <div className="px-4 py-3 bg-gray-50 border-t border-gray-100">
        <span className="text-xs text-gray-400">
          Applied: {new Date(applicant.created_at).toLocaleDateString()}
        </span>
      </div>
    </div>
  );
}

/* ── Modal helper components ──────────────────────────────────────────── */
function ModalSection({ title }: { title: string }) {
  return (
    <h4 className="text-[11px] font-semibold text-gray-400 uppercase tracking-widest mt-5 mb-3 pb-1 border-b border-gray-100 first:mt-0">
      {title}
    </h4>
  );
}
function ModalField({ label, value }: { label: string; value?: string | null }) {
  if (!value) return null;
  return (
    <div className="pb-2 border-b border-gray-50">
      <p className="text-[10px] text-gray-400 uppercase tracking-wider font-medium">{label}</p>
      <p className="text-sm font-semibold text-gray-800 mt-0.5">{value}</p>
    </div>
  );
}

/* ── Biodata form helpers ──────────────────────────────────────────────── */
function BiodataCB({ checked }: { checked?: boolean }) {
  return (
    <span className="inline-flex items-center justify-center w-[13px] h-[13px] border border-gray-600 text-[12px] leading-none flex-shrink-0 align-middle">
      {checked ? "✓" : ""}
    </span>
  );
}
function BiodataFL({ label, value, cls }: { label: string; value?: string | null; cls?: string }) {
  return (
    <div className={`flex items-baseline gap-0.5 min-w-0 ${cls ?? ""}`}>
      <span className="text-[11px] text-gray-500 whitespace-nowrap flex-shrink-0">{label}</span>
      <span className="border-b border-gray-300 flex-1 font-medium text-[12px] min-h-[14px] overflow-hidden leading-tight">
        {value ?? ""}
      </span>
    </div>
  );
}
function BiodataWE({ entry }: { entry: WorkExperienceEntry | null }) {
  const e = entry;
  return (
    <div className="text-[12px] space-y-1.5">
      <div className="flex gap-2">
        <BiodataFL label="Yrs of Employment:" value={e?.yearsOfEmployment} cls="flex-1" />
        <BiodataFL label="Date From (mm/yyyy):" value={e?.dateFrom} cls="flex-1" />
        <BiodataFL label="To (mm/yyyy):" value={e?.dateTo} cls="flex-1" />
      </div>
      <div className="flex gap-2">
        <BiodataFL label="Location:" value={e?.location} cls="flex-[2]" />
        <BiodataFL label="Flat Size:" value={e?.flatSize ? `${e.flatSize} sq.ft.` : ""} cls="flex-1" />
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5">
        {(["Finished Contract", "Plan to Break", "Terminated", "Break"] as const).map((s) => (
          <span key={s} className="flex items-center gap-1">
            <BiodataCB checked={e?.contractStatus === s} /> {s}
          </span>
        ))}
      </div>
      {e?.terminatedReason && (
        <div className="flex items-baseline gap-1">
          <span className="text-gray-500 whitespace-nowrap">Terminated/ Reason:</span>
          <span className="border-b border-gray-300 flex-1 font-medium">{e.terminatedReason}</span>
        </div>
      )}
      {e?.breakReason && (
        <div className="flex items-baseline gap-1">
          <span className="text-gray-500 whitespace-nowrap">Break/ Reason:</span>
          <span className="border-b border-gray-300 flex-1 font-medium">{e.breakReason}</span>
        </div>
      )}
      <div>
        <p className="font-semibold text-[11px] uppercase mb-1">Household Chores</p>
        <div className="flex flex-wrap gap-x-2 gap-y-0.5">
          {["Cooking", "Child Care", "New Born Care", "Special Child Care", "Elderly Care",
            "Disabled Person Care", "Pet Care", "Driving", "Car Washing", "Plant Care / Gardening"].map((c) => (
            <span key={c} className="flex items-center gap-0.5">
              <BiodataCB checked={e?.householdChores?.includes(c)} /> {c}
            </span>
          ))}
        </div>
      </div>
      <div className="flex items-start gap-1">
        <span className="text-gray-500 whitespace-nowrap text-[11px] uppercase font-semibold flex-shrink-0">JOB DUTIES:</span>
        <span className="border-b border-gray-300 flex-1 font-medium min-h-[14px]">{e?.jobDuties ?? ""}</span>
      </div>
      <div className="flex gap-2">
        <BiodataFL label="No. of Co-helper:" value={e?.coHelpers} cls="flex-1" />
        <BiodataFL label="Nationality of Employer:" value={e?.employerNationality} cls="flex-[2]" />
      </div>
      <BiodataFL label="Family Members:" value={e?.familyMembers} />
    </div>
  );
}


/* ── One page of the Candidates board ─────────────────────────────────────────
   Everything not For Review and not in the Trash, newest first. Only the page
   on screen is fetched (and so only its photos load); pagedCache keeps each
   page once seen. ── */
const CANDIDATES_KEY = "applicants:candidates";

async function fetchCandidatesPage(from: number, to: number, filters: BoardFilters) {
  let q = supabase
    .from("applicants")
    .select("*", { count: "exact" })
    .or(`status.is.null,status.not.in.("For Review","${DELETED_STATUS}")`);
  // Search, age and contract status narrow the query itself, so every page
  // and the count describe the filtered list (lib/boardFilters)
  const f = boardFilterParts(filters);
  if (f.search)         q = q.or(f.search);
  if (f.statuses)       q = q.in("form_data->>contractStatus", f.statuses);
  if (f.bornOnOrBefore) q = q.lte("date_of_birth", f.bornOnOrBefore);
  if (f.bornAfter)      q = q.gt("date_of_birth", f.bornAfter);
  const { data, error, count } = await q
    .order("created_at", { ascending: false })
    .range(from, to);
  if (error) throw error;
  return { rows: (data ?? []) as Applicant[], total: count ?? 0 };
}

export default function RecruiterDashboard() {
  const [applicants, setApplicants]         = useState<Applicant[]>([]);
  const [loading, setLoading]               = useState(true);
  // Employer names for the card badges — never blocks the applicant list
  const { byId: employersById } = useEmployerDirectory();
  const [selectedApplicant, setSelected]    = useState<Applicant | null>(null);
  const [sendingId, setSendingId]           = useState<string | null>(null);
  const [pressingId, setPressingId]         = useState<string | null>(null);
  const [dragState, setDragState]           = useState<DragState | null>(null);
  const [sortedIds, setSortedIds]           = useState<string[]>([]);

  /* ── Pages ── */
  const [page, setPage]                     = useState(1);
  const [total, setTotal]                   = useState(0);
  const [pageLoading, setPageLoading]       = useState(false);
  // Bumped after a change here, so the open page refetches and refills to 15
  const [reloadKey, setReloadKey]           = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  /* ── Search and filters ── */
  const [filters, setFilters]               = useState<BoardFilters>(EMPTY_BOARD_FILTERS);
  const filtering = isFiltering(filters);
  // A new filter starts again from page 1 of what it matches
  const changeFilters = useCallback((next: BoardFilters) => {
    setFilters(next);
    setPage(1);
    setPageLoading(true);
  }, []);

  /* ── Trash ── */
  const [confirmDelete, setConfirmDelete]   = useState<Applicant | null>(null);
  const [deleting, setDeleting]             = useState(false);
  const [pendingUndo, setPendingUndo]       = useState<PendingUndo | null>(null);
  const [undoing, setUndoing]               = useState(false);

  // Refs so event-listener closures always see fresh state
  const cardRefs          = useRef<Map<string, HTMLDivElement>>(new Map());
  const cardRectsSnapshot = useRef<Map<string, DOMRect>>(new Map()); // stable snapshot taken at drag-start
  const dragRef           = useRef<DragState | null>(null);
  const sortedRef     = useRef<string[]>([]);
  const applicantsRef = useRef<Applicant[]>([]);   // fresh list for drag-end handlers
  const wasDragging   = useRef(false);         // suppresses click-to-open after a drag

  useEffect(() => { dragRef.current   = dragState;  }, [dragState]);
  useEffect(() => { sortedRef.current = sortedIds; }, [sortedIds]);
  useEffect(() => { applicantsRef.current = applicants; }, [applicants]);

  /* ── Fetch the page on screen (from the cache when it has been seen) ── */
  useEffect(() => {
    let alive = true;
    // Each filter combination is its own cached list
    const key = CANDIDATES_KEY + boardFiltersKey(filters);
    const fetchPage = (from: number, to: number) => fetchCandidatesPage(from, to, filters);
    (async () => {
      try {
        let res = await loadPage(key, page, fetchPage);
        if (!alive) return;
        // Removing the last card on the last page leaves it empty — step back
        if (!res.rows.length && page > 1) { setPage(pageCountFor(res.total)); return; }
        const show = (r: typeof res) => {
          setApplicants(r.rows);
          setSortedIds(r.rows.map((a) => a.id));
          setTotal(r.total);
        };
        show(res);
        // An older cached page is shown at once, then re-checked in the background
        if (needsRevalidate(res)) {
          setLoading(false);
          res = await loadPage(key, page, fetchPage, { force: true });
          if (alive) show(res);
        }
      } catch (e) {
        console.error(e instanceof Error ? e.message : e);
      } finally {
        if (alive) { setLoading(false); setPageLoading(false); }
      }
    })();
    return () => { alive = false; };
  }, [page, reloadKey, filters]);

  const goToPage = useCallback((p: number) => {
    setPageLoading(true);
    setPage(p);
    rootRef.current?.scrollIntoView({ block: "start" });
  }, []);

  /** A card moved boards or bins: every applicant list is now out of date. */
  const listsChanged = useCallback(() => {
    invalidatePaged("applicants:");
    setReloadKey((k) => k + 1);
  }, []);

  /* ── Employee ID edited in the biodata header ── */
  // EmployeeIdEditor has already written it. The card here is updated in place;
  // cached copies on the other boards are not, so they are dropped.
  const handleEmployeeCodeSaved = useCallback((id: string, code: string) => {
    setApplicants((p) => p.map((a) => (a.id === id ? { ...a, employee_code: code } : a)));
    setSelected((p) => (p?.id === id ? { ...p, employee_code: code } : p));
    invalidatePaged("applicants:");
  }, []);

  // Esc closes the biodata pop-up — after the ID editor or the document
  // viewer, if one of those is open (useEscapeToClose)
  useEscapeToClose(!!selectedApplicant, () => setSelected(null));

  /* ── Send for Review (also called from drag-drop) ── */
  const handleSendForReview = useCallback(async (id: string) => {
    setSendingId(id);
    try {
      const { error } = await supabase
        .from("applicants")
        .update({ status: "For Review" })
        .eq("id", id);
      if (error) throw error;
      setApplicants((p) => p.filter((a) => a.id !== id));
      setSortedIds((p) => p.filter((i) => i !== id));
      setSelected((p) => (p?.id === id ? null : p));
      listsChanged();
    } catch (err: any) {
      alert("Failed to send for review: " + err.message);
    } finally {
      setSendingId(null);
    }
  }, [listsChanged]);

  /* ── Trash (soft delete) ──────────────────────────────────────────────────
     Sets status to "Deleted" rather than removing the row, so a mis-drop is
     recoverable — from the Undo toast, or later from the database. ── */
  const handleConfirmDelete = useCallback(async () => {
    const target = confirmDelete;
    if (!target) return;
    setDeleting(true);
    try {
      const { error } = await supabase
        .from("applicants")
        .update({
          status:       DELETED_STATUS,
          deleted_at:   new Date().toISOString(),
          deleted_from: target.status || "New",   // the Trash page restores to this
        })
        .eq("id", target.id);
      if (error) throw error;

      const index = sortedRef.current.indexOf(target.id);
      setApplicants((p) => p.filter((a) => a.id !== target.id));
      setSortedIds((p) => p.filter((i) => i !== target.id));
      setSelected((p) => (p?.id === target.id ? null : p));
      setConfirmDelete(null);
      setPendingUndo({ applicant: target, index, prevStatus: target.status || "New" });
      listsChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      alert(/deleted_at|deleted_from/.test(msg)
        ? "Trash needs a one-time database update. Run this in the Supabase SQL Editor:\n\n" +
          "ALTER TABLE applicants\n  ADD COLUMN IF NOT EXISTS deleted_at   TIMESTAMPTZ,\n  ADD COLUMN IF NOT EXISTS deleted_from TEXT;"
        : "Failed to move to trash: " + msg);
    } finally {
      setDeleting(false);
    }
  }, [confirmDelete, listsChanged]);

  const handleUndoDelete = useCallback(async () => {
    const u = pendingUndo;
    if (!u) return;
    setUndoing(true);
    try {
      const { error } = await supabase
        .from("applicants")
        .update({ status: u.prevStatus, deleted_at: null, deleted_from: null })
        .eq("id", u.applicant.id);
      if (error) throw error;

      setApplicants((p) => (p.some((a) => a.id === u.applicant.id) ? p : [...p, u.applicant]));
      setSortedIds((p) => {
        if (p.includes(u.applicant.id)) return p;
        const next = [...p];
        next.splice(u.index < 0 ? next.length : Math.min(u.index, next.length), 0, u.applicant.id);
        return next;
      });
      setPendingUndo(null);
      listsChanged();
    } catch (err) {
      alert("Failed to restore: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setUndoing(false);
    }
  }, [pendingUndo, listsChanged]);

  const dismissUndo = useCallback(() => setPendingUndo(null), []);

  /* ── Find which grid slot the cursor is hovering over ── */
  const findOverIndex = useCallback((mx: number, my: number, dragId: string): number => {
    const ids = sortedRef.current;
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] === dragId) continue;
      // Use the snapshot taken at drag-start — immune to live preview reordering
      const r = cardRectsSnapshot.current.get(ids[i]);
      if (!r) continue;
      // Only trigger when cursor is inside the centre 60% of the card.
      // The outer 20% on each side acts as a dead zone, preventing the
      // rapid back-and-forth caused by cards shifting under the cursor.
      const insetX = r.width  * 0.20;
      const insetY = r.height * 0.20;
      if (mx >= r.left + insetX && mx <= r.right  - insetX &&
          my >= r.top  + insetY && my <= r.bottom - insetY) {
        return i;
      }
    }
    return -1;
  }, []);

  /* ── Card mousedown — starts the press / activates drag after 8px movement ── */
  const handleCardPointerDown = useCallback((e: React.PointerEvent, applicant: Applicant) => {
    if ((e.pointerType === "mouse" && e.button !== 0) || sendingId) return;
    e.preventDefault();

    const el = cardRefs.current.get(applicant.id);
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const ox = e.clientX, oy = e.clientY;

    // Snapshot every card's rect now, while the grid is in its natural order.
    // We use this stable snapshot for the entire drag so live preview reordering
    // doesn't cause oscillation during hover detection.
    const snap = new Map<string, DOMRect>();
    cardRefs.current.forEach((cardEl, id) => { snap.set(id, cardEl.getBoundingClientRect()); });
    cardRectsSnapshot.current = snap;
    setPressingId(applicant.id);

    const activate = (mx: number, my: number) => {
      wasDragging.current = true;
      document.body.classList.add("ht-drag-active");
      setPressingId(null);
      setDragState({ id: applicant.id, x: mx, y: my, w: width, h: height, isOverReview: false, isOverTrash: false, overIndex: -1 });
    };

    const onMove = (me: PointerEvent) => {
      if (Math.hypot(me.clientX - ox, me.clientY - oy) >= 8) { cleanup(); activate(me.clientX, me.clientY); }
    };
    const onUp   = () => { setPressingId(null); cleanup(); };
    const cleanup = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointercancel", onUp);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
    document.addEventListener("pointercancel", onUp);
  }, [sendingId]);

  /* ── Active drag tracking (position + review-zone detection + reorder preview) ── */
  useEffect(() => {
    if (!dragState) return;

    const reviewEl = () => document.querySelector<HTMLElement>("[data-review-drop]");

    const onMove = (e: PointerEvent) => {
      // Trash wins over every other target — once the cursor is on the bin,
      // neither the review link nor a reorder slot should light up.
      const isOverTrash = isPointOverTrash(e.clientX, e.clientY);

      const el = reviewEl();
      let isOverReview = false;
      if (el) {
        const r = el.getBoundingClientRect();
        isOverReview = !isOverTrash &&
                       e.clientX >= r.left && e.clientX <= r.right &&
                       e.clientY >= r.top  && e.clientY <= r.bottom;
        el.classList.toggle("drag-hover", isOverReview);
      }
      const overIndex = isOverTrash ? -1 : findOverIndex(e.clientX, e.clientY, dragRef.current!.id);
      setDragState((p) => p ? { ...p, x: e.clientX, y: e.clientY, isOverReview, isOverTrash, overIndex } : null);
    };

    const onUp = () => {
      const ds = dragRef.current;
      reviewEl()?.classList.remove("drag-hover");
      document.body.classList.remove("ht-drag-active");
      setDragState(null);
      // Briefly keep wasDragging true so the card's onClick doesn't fire
      setTimeout(() => { wasDragging.current = false; }, 50);
      if (!ds) return;
      if (ds.isOverTrash) {
        // Ask first — nothing is written until the dialog is confirmed
        const target = applicantsRef.current.find((a) => a.id === ds.id);
        if (target) setConfirmDelete(target);
      } else if (ds.isOverReview) {
        handleSendForReview(ds.id);
      } else if (ds.overIndex !== -1) {
        setSortedIds((prev) => {
          const from = prev.indexOf(ds.id);
          const to   = ds.overIndex;
          if (from === to || from === -1) return prev;
          const next = [...prev];
          next.splice(from, 1);
          next.splice(to, 0, ds.id);
          return next;
        });
      }
    };

    const noSelect = (e: Event) => e.preventDefault();
    document.addEventListener("selectstart", noSelect);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      document.removeEventListener("selectstart", noSelect);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      reviewEl()?.classList.remove("drag-hover");
      document.body.classList.remove("ht-drag-active");
    };
  }, [dragState?.id, findOverIndex, handleSendForReview]);

  /* ── Live reorder preview: inject dragged card at hover position for display ── */
  const displayedApplicants = (() => {
    const sorted = sortedIds
      .map((id) => applicants.find((a) => a.id === id))
      .filter(Boolean) as Applicant[];
    if (!dragState || dragState.overIndex === -1) return sorted;
    const from = sortedIds.indexOf(dragState.id);
    const to   = dragState.overIndex;
    if (from === to || from === -1) return sorted;
    const result = [...sorted];
    const [item] = result.splice(from, 1);
    result.splice(to, 0, item);
    return result;
  })();

  const activeApplicant = dragState ? applicants.find((a) => a.id === dragState.id) : null;
  // Ghost shrinks further when hovering over the For Review link or the bin
  const dragScale = dragState?.isOverReview || dragState?.isOverTrash ? 0.22 : 0.52;

  if (loading) return <div className="text-center py-12 text-gray-500">Loading submissions...</div>;

  return (
    <div ref={rootRef} className="scroll-mt-4">
      <BoardFilterBar value={filters} onChange={changeFilters} matching={total} />

      {applicants.length === 0 ? (
        <div className="text-center py-12 bg-white rounded-lg border border-gray-200 p-8 text-gray-500">
          {filtering
            ? "No candidates match this search and these filters."
            : "No new submissions. All candidates may have been sent for review!"}
        </div>
      ) : (
        <div
          className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6"

        >
          {displayedApplicants.map((applicant) => {
            const isDragging = dragState?.id === applicant.id;
            const isPressing = pressingId === applicant.id;

            /* Placeholder ghost slot while card is being dragged */
            if (isDragging) {
              return (
                <div
                  key={applicant.id}
                  ref={(el) => { el ? cardRefs.current.set(applicant.id, el) : cardRefs.current.delete(applicant.id); }}
                  className="rounded-xl border-2 border-dashed border-gray-300 bg-gray-50/60 transition-all duration-200"
                  style={{ height: dragState.h }}
                />
              );
            }

            return (
              <div
                key={applicant.id}
                ref={(el) => { el ? cardRefs.current.set(applicant.id, el) : cardRefs.current.delete(applicant.id); }}
                onClick={() => { if (!wasDragging.current) setSelected(applicant); }}
                style={{
                  transform:  isPressing ? "scale(0.88)" : "scale(1)",
                  transition: "transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.18s ease",
                  userSelect: "none",
                  position:   "relative",   // anchor for the absolute overlay
                }}
                className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden flex flex-col hover:shadow-md"
              >
                {/* ── Invisible centre-zone drag overlay (60 % × 60 %, centred) ──
                    Only this region has touch-action:none — the card edges
                    keep touch-action:auto so mobile scroll still works there. ── */}
                <div
                  onPointerDown={(e) => handleCardPointerDown(e, applicant)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!wasDragging.current) setSelected(applicant);
                  }}
                  style={{
                    position:    "absolute",
                    top:         "20%",
                    left:        "20%",
                    width:       "60%",
                    height:      "60%",
                    touchAction: "none",
                    cursor:      isPressing ? "grabbing" : "grab",
                    zIndex:      10,
                    borderRadius: "6px",
                  }}
                />
                {/* ── Photo + name ── */}
                <div className="p-6 flex items-start space-x-4 border-b border-gray-100">
                  <div className="w-20 h-20 bg-gray-100 rounded-lg overflow-hidden flex-shrink-0 border">
                    {applicant.photo_url ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={applicant.photo_url} alt={applicant.full_name} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-gray-400 text-xs">No Photo</div>
                    )}
                  </div>
                  <div className="overflow-hidden">
                    <EmployeeId code={applicant.employee_code} className="mb-1.5" />
                    <h3 className="font-bold text-gray-900 truncate" title={applicant.full_name}>{applicant.full_name}</h3>
                    <p className="text-xs text-blue-600 font-medium mt-1">{applicant.nationality}</p>
                    <span className="inline-block mt-2 text-[10px] bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded-full font-semibold">
                      {applicant.status || "New"}
                    </span>
                    <EmployerBadge
                      employer={applicant.employer_id ? employersById.get(applicant.employer_id) : null}
                      className="mt-1.5 block w-fit"
                    />
                    {applicant.form_data?.contractStatus && (
                      <span className="inline-block mt-1 text-[10px] bg-gray-100 text-gray-500 px-2 py-0.5 rounded-full">
                        {applicant.form_data.contractStatus}
                      </span>
                    )}
                  </div>
                </div>

                {/* ── Details ── */}
                <div className="p-6 space-y-2 text-sm text-gray-600 flex-grow">
                  <div className="flex justify-between">
                    <span className="text-gray-400">Gender:</span>
                    <span className="font-medium">{applicant.gender}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">WhatsApp:</span>
                    <span className="font-medium">{applicant.mobile}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">Location:</span>
                    <span className="font-medium">{applicant.form_data?.currentLocation || "N/A"}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-400">Education:</span>
                    <span className="font-medium truncate max-w-[150px]" title={applicant.form_data?.education}>
                      {applicant.form_data?.education || "N/A"}
                    </span>
                  </div>
                </div>

                {/* ── Footer ── */}
                <div className="px-4 py-3 bg-gray-50 border-t border-gray-100 flex justify-between items-center gap-2">
                  <span className="text-xs text-gray-400">Applied: {new Date(applicant.created_at).toLocaleDateString()}</span>
                  {/* stopPropagation on the wrapper prevents drag from starting on button clicks */}
                  <div
                    className="flex items-center gap-2 flex-shrink-0"
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={(e) => { e.stopPropagation(); handleSendForReview(applicant.id); }}
                      disabled={!!sendingId}
                      className="text-[11px] bg-amber-500 text-white px-2.5 py-1 rounded-md font-semibold hover:bg-amber-600 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      {sendingId === applicant.id ? "Sending…" : "Send for Review"}
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); setSelected(applicant); }}
                      className="text-xs text-blue-600 hover:text-blue-800 font-semibold whitespace-nowrap"
                    >
                      View
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Pagination
        page={page}
        pageCount={pageCountFor(total)}
        total={total}
        busy={pageLoading}
        onChange={goToPage}
      />

      {/* ── Drag ghost portal ─────────────────────────────────────────────────
          Outer div: follows cursor (no transition — updates every mousemove)
          Inner div: handles scale with a smooth CSS transition
          This split lets scale animate while position stays crisp.
      ─────────────────────────────────────────────────────────────────────── */}
      {dragState && activeApplicant && typeof document !== "undefined" &&
        createPortal(
          <div
            style={{
              position: "fixed",
              left: dragState.x,
              top:  dragState.y,
              pointerEvents: "none",
              zIndex: 9999,
              willChange: "left, top",
            }}
          >
            <div
              style={{
                width:  dragState.w,
                height: dragState.h,
                /* Center the scaled card on the cursor */
                transform: `translate(${-(dragState.w * dragScale) / 2}px, ${-(dragState.h * dragScale) / 2}px) scale(${dragScale})`,
                transformOrigin: "top left",
                transition: "transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1)",
                filter: "drop-shadow(0 20px 40px rgba(0,0,0,0.28))",
              }}
            >
              <CardSnapshot applicant={activeApplicant} />
            </div>
          </div>,
          document.body
        )
      }

      {/* ── Drag-to-trash ── */}
      <TrashDropZone
        visible={applicants.length > 0}
        dragging={!!dragState}
        isOver={!!dragState?.isOverTrash}
      />
      <DeleteConfirmDialog
        applicant={confirmDelete}
        deleting={deleting}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={handleConfirmDelete}
      />
      <UndoToast
        name={pendingUndo?.applicant.full_name ?? null}
        undoing={undoing}
        onUndo={handleUndoDelete}
        onDismiss={dismissUndo}
      />

      {/* ── Profile Modal ── */}
      {selectedApplicant && (
        <div
          // Near full screen, like the For Review pop-up: a narrow margin keeps
          // the board behind in view
          className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-2 sm:p-4 backdrop-blur-sm"
          onClick={() => setSelected(null)}
        >
          <div
            // Header and footer stay put; only the biodata scrolls
            className="bg-white rounded-xl w-full h-full shadow-xl border border-gray-200 flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-3 border-b border-gray-200 flex justify-between items-center bg-white flex-shrink-0">
              <h2 className="text-xs font-bold text-gray-600 uppercase tracking-widest flex items-center gap-2">
                Applicant Biodata{" "}
                <EmployeeIdEditor
                  key={selectedApplicant.id}
                  applicantId={selectedApplicant.id}
                  code={selectedApplicant.employee_code}
                  onSaved={(code) => handleEmployeeCodeSaved(selectedApplicant.id, code)}
                />
              </h2>
              <button onClick={() => setSelected(null)} title="Close (Esc)" className="text-gray-400 hover:text-gray-600 text-2xl font-semibold leading-none p-2">&times;</button>
            </div>

            {/* The biodata, 20% larger to be readable (BIODATA_TEXT_ZOOM) */}
            <div className="flex-1 min-h-0 overflow-y-auto bg-white">
            <div className="p-5 text-gray-900 leading-tight" style={{ fontSize: "13px", zoom: BIODATA_TEXT_ZOOM }}>
              {(() => {
                const fd = selectedApplicant.form_data;
                const ap = selectedApplicant;
                const dob = ap.date_of_birth ? new Date(ap.date_of_birth) : null;
                const age = dob ? String(new Date().getFullYear() - dob.getFullYear()) : "";
                const kids = kidsOf(fd);

                return (
                  <>
                    {/* ── Company Header ── */}
                    <div className="text-center mb-3 pb-3 border-b-2 border-gray-800">
                      <p className="font-bold tracking-widest" style={{ fontSize: "15px" }}>CASTILLO DEL REY CONSULTANCY</p>
                      <p className="text-gray-500 text-[9px] mt-0.5">Shop D1, 1/F, Planet Square, 1-15 Tal Man Street, Hung Hom, Kowloon, Hong Kong</p>
                    </div>

                    {/* ── Section title + contract status ── */}
                    <div className="mb-2 pb-2 border-b border-gray-300">
                      <div className="flex items-baseline justify-between gap-3 mb-1.5">
                        <p className="font-bold text-[10px]">
                          PERSONAL PARTICULAR{" "}
                          <span className="font-normal">(Please write in BOLD/CAPITAL Letters)</span>
                        </p>
                        <span className="text-[10px] whitespace-nowrap">
                          Application No.:&nbsp;
                          <span className="border-b border-gray-400 inline-block min-w-[80px] font-medium">
                            {applicationNoOf(ap)}
                          </span>
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px]">
                        {["Finished Contract", "Terminated", "Break of Contract", "Plan to Break"].map((s) => (
                          <span key={s} className="flex items-center gap-1">
                            <BiodataCB checked={fd?.contractStatus === s} /> {s}
                          </span>
                        ))}
                        <span className="flex items-center gap-1 ml-1">
                          Last working day:&nbsp;
                          <span className="border-b border-gray-400 inline-block min-w-[80px] font-medium">
                            {fd?.lastWorkingDay ? new Date(fd.lastWorkingDay).toLocaleDateString() : ""}
                          </span>
                        </span>
                      </div>
                    </div>

                    {/* ── Photo (LEFT) + Personal Info ── */}
                    <div className="flex gap-4 mb-2 pb-2 border-b border-gray-300">
                      {/* Photo — LEFT side */}
                      <div className="w-28 flex-shrink-0 flex flex-col items-center gap-1">
                        <div className="w-28 h-36 border-2 border-gray-500 overflow-hidden flex items-center justify-center bg-gray-50">
                          {ap.photo_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={ap.photo_url} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <span className="text-[11px] text-gray-400 text-center">Photo</span>
                          )}
                        </div>
                        <p className="text-[10px] text-gray-400 text-center">Photo</p>
                        <BiodataFL label="Basic:" value="" cls="w-full" />
                      </div>
                      {/* Personal info — RIGHT side */}
                      <div className="flex-1 space-y-1.5 text-[12px]">
                        <div className="flex gap-2">
                          <BiodataFL label="Name:" value={ap.full_name} cls="flex-[2]" />
                          <BiodataFL label="Date of Birth:" value={dob ? dob.toLocaleDateString() : ""} cls="flex-1" />
                          <BiodataFL label="Nationality:" value={ap.nationality} cls="flex-1" />
                        </div>
                        <div className="flex gap-2">
                          <BiodataFL label="Religion:" value={fd?.religion} cls="flex-1" />
                          <BiodataFL label="Height:" value={fd?.height ? `${fd.height} cm` : ""} cls="flex-1" />
                          <BiodataFL label="Weight:" value={fd?.weight ? `${fd.weight} kg` : ""} cls="flex-1" />
                          <BiodataFL label="Age:" value={age} cls="w-14" />
                        </div>
                        <div className="flex gap-2">
                          <BiodataFL label="Marital Status:" value={fd?.maritalStatus} cls="flex-1" />
                          <BiodataFL label="Gender:" value={ap.gender} cls="flex-1" />
                        </div>
                        {/* Four blanks, as on the printed form: Boy/s + Age/s, Girl/s + Age/s */}
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className="text-gray-500 whitespace-nowrap">Kids — Boy/s:</span>
                          <span className="border-b border-gray-300 w-6 font-medium">{kids.boys}</span>
                          <span className="text-gray-500 whitespace-nowrap">Age/s:</span>
                          <span className="border-b border-gray-300 w-16 font-medium">{kids.boysAges}</span>
                          <span className="text-gray-500 whitespace-nowrap">Girl/s:</span>
                          <span className="border-b border-gray-300 w-6 font-medium">{kids.girls}</span>
                          <span className="text-gray-500 whitespace-nowrap">Age/s:</span>
                          <span className="border-b border-gray-300 w-16 font-medium">{kids.girlsAges}</span>
                          <span className="text-gray-500 whitespace-nowrap">Family Members:</span>
                          <span className="border-b border-gray-300 w-8 font-medium">{fd?.familyMembersCount ?? ""}</span>
                        </div>
                        <div className="flex gap-2">
                          <BiodataFL label="WhatsApp:" value={ap.mobile} cls="flex-1" />
                          <BiodataFL label="Place of Birth:" value={fd?.placeOfBirth} cls="flex-1" />
                          <BiodataFL label="Current Location:" value={fd?.currentLocation} cls="flex-1" />
                        </div>
                      </div>
                    </div>

                    {/* ── Spoken Language ── */}
                    <div className="mb-2 pb-2 border-b border-gray-300">
                      <span className="font-bold text-[10px] uppercase">Spoken Language</span>
                      <div className="flex flex-wrap gap-x-8 gap-y-0.5 mt-1 text-[10px]">
                        {(["English", "Cantonese", "Mandarin"] as const).map((lang) => {
                          const key = lang.toLowerCase() as "english" | "cantonese" | "mandarin";
                          return (
                            <div key={lang} className="flex items-center gap-2">
                              <span className="text-gray-600 font-medium">{lang}</span>
                              <span className="flex items-center gap-1">
                                <BiodataCB checked={fd?.languages?.[key] === "Basic"} /> Basic
                              </span>
                              <span className="flex items-center gap-1">
                                <BiodataCB checked={fd?.languages?.[key] === "Good"} /> Good
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* ── Education ── */}
                    <div className="mb-2 pb-2 border-b border-gray-300 text-[10px]">
                      <span className="font-bold uppercase">Educational Background</span>
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5 mt-1">
                        {[
                          { label: "High School Graduate", val: "High School Graduate" },
                          { label: "College Undergraduate", val: "College Undergraduate" },
                          { label: "College Graduate",     val: "College Graduate"     },
                          { label: "Vocational Course",    val: "Vocational Course"    },
                        ].map(({ label, val }) => (
                          <span key={val} className="flex items-center gap-1">
                            <BiodataCB checked={fd?.education === val} /> {label}
                            {["College Graduate","College Undergraduate","Vocational Course"].includes(val) &&
                              fd?.education === val && fd?.educationCourse && (
                              <span className="ml-1 text-gray-600">
                                Course/: <span className="font-medium">{fd.educationCourse}</span>
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                      <div className="flex gap-6 mt-1">
                        <span>
                          Total Years in Hong Kong:{" "}
                          <span className="border-b border-gray-300 inline-block w-8 font-medium">{fd?.totalYearsHK ?? ""}</span>
                        </span>
                        <span>
                          How Many Employers:{" "}
                          <span className="border-b border-gray-300 inline-block w-8 font-medium">{fd?.numberOfEmployers ?? ""}</span>
                        </span>
                      </div>
                    </div>

                    {/* ── Special Skills ── */}
                    <div className="mb-2 pb-2 border-b border-gray-300 text-[10px]">
                      <span className="font-bold uppercase">SPECIAL SKILLS</span>
                      <div className="border-b border-gray-300 mt-1 min-h-[16px] font-medium">{fd?.specialSkills ?? ""}</div>
                      <div className="border-b border-gray-300 min-h-[14px]" />
                    </div>

                    {/* ── Other Country Experience ── */}
                    <div className="mb-2 pb-2 border-b border-gray-300 text-[10px]">
                      <span className="font-bold uppercase">OTHER COUNTRY EXPERIENCE</span>
                      <div className="grid grid-cols-2 gap-4 mt-1">
                        {(["A", "B"] as const).map((letter, i) => {
                          const exp = fd?.otherExperience?.[i];
                          return (
                            <div key={letter}>
                              <div className="flex items-baseline gap-1 mb-1">
                                <span className="font-bold">{letter}.</span>
                                <span className="border-b border-gray-300 flex-1 font-medium">{exp?.country ?? ""}</span>
                              </div>
                              <BiodataFL label="Yrs. of Employment:" value={exp?.yearsOfEmployment} cls="mb-1" />
                              <div>
                                <span className="text-gray-500">Job Duties:</span>
                                <div className="border-b border-gray-300 min-h-[14px] font-medium mt-0.5">{exp?.jobDuties ?? ""}</div>
                                <div className="border-b border-gray-300 min-h-[14px]" />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* ── Current HK Work Experience + Skills (2-column) ── */}
                    <div className="flex mb-2 border-b border-gray-300 pb-2">
                      {/* Left: Work Experience */}
                      <div className="flex-1 pr-3 border-r border-gray-400 text-[10px]">
                        <p className="font-bold text-[9px] uppercase mb-2 tracking-wide">
                          CURRENT WORKING EXPERIENCE in Hong Kong
                        </p>
                        {fd?.workExperience && fd.workExperience.length > 0
                          ? <BiodataWE entry={fd.workExperience[0]} />
                          : <BiodataWE entry={null} />}
                      </div>
                      {/* Right: Skills */}
                      <div className="w-[43%] pl-3 text-[10px]">
                        <p className="font-bold text-[9px] uppercase mb-1.5 tracking-wide">MY SKILLS</p>
                        <div className="grid grid-cols-2 gap-x-1 gap-y-0.5 mb-3">
                          {["Cooking","Child Care","New Born Care","Special Child Care",
                            "Elderly Care","Disabled Person Care","Pet Care","Driving",
                            "Car Washing","Plant Care","Kids Tutorial","Nursing Aide"].map((s) => (
                            <span key={s} className="flex items-center gap-1">
                              <BiodataCB checked={fd?.skills?.includes(s)} /> {s}
                            </span>
                          ))}
                        </div>
                        <p className="font-bold text-[9px] uppercase mb-1 tracking-wide">COOKING ABILITIES</p>
                        <div className="space-y-0.5 mb-3">
                          {["Western Food","Asian Food","Mediterranean Food","Baking","Can follow Recipe and Cook Book"].map((c) => (
                            <span key={c} className="flex items-center gap-1">
                              <BiodataCB checked={fd?.cookingAbilities?.includes(c)} /> {c}
                            </span>
                          ))}
                        </div>
                        <div className="space-y-0.5">
                          <span className="flex items-center gap-1"><BiodataCB checked={fd?.preferences?.sundayOff}              /> Prefer Sunday Off</span>
                          <span className="flex items-center gap-1"><BiodataCB checked={fd?.preferences?.flexibleDayOff}         /> Flexible Day off</span>
                          <span className="flex items-center gap-1"><BiodataCB checked={fd?.preferences?.willingWithOtherHelper} /> Willing to Work with other helper</span>
                          <span className="flex items-center gap-1"><BiodataCB checked={fd?.preferences?.willingStayIn}          /> Willing to work with stay in employer</span>
                        </div>
                      </div>
                    </div>

                    {/* ── Additional HK Work Experience entries ── */}
                    {fd?.workExperience && fd.workExperience.length > 1 &&
                      fd.workExperience.slice(1).map((we, i) => (
                        <div key={i} className="mb-2 pb-2 border-b border-gray-300 text-[10px]">
                          <p className="font-bold text-[9px] uppercase mb-2 tracking-wide">
                            WORK EXPERIENCE in Hong Kong #{i + 2}/
                          </p>
                          <BiodataWE entry={we} />
                        </div>
                      ))
                    }

                    {/* ── Disclaimer + Signature ── */}
                    <div className="mt-4 pt-3 border-t border-gray-300 text-[9px] text-gray-600 leading-relaxed">
                      <p>
                        I hereby certify that the above information is true and correct to the best of my ability and agree that{" "}
                        <strong className="text-gray-800">CASTILLO DEL REY CONSULTANCY</strong> may disclose my personal profile
                        to potential employers for the purpose of seeking employment as Foreign Domestic Helper.
                      </p>
                      <p className="font-bold text-[10px] text-center tracking-[0.25em] mt-2 text-gray-700">
                        CASTILLODELREYCONSULTANCY
                      </p>
                      <div className="mt-4 flex justify-start">
                        <div className="text-center">
                          {/* Captured signature sits on the ruled line; blank for
                              applicants who submitted before signing existed */}
                          <div className="h-10 flex items-end justify-center">
                            {ap.signature_url && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={ap.signature_url} alt="Signature" className="max-h-10 max-w-[176px] object-contain" />
                            )}
                          </div>
                          <div className="border-t border-gray-500 w-44 pt-1 text-[9px]">Signature of Applicant</div>
                          {ap.signed_at && (
                            <div className="text-[8px] text-gray-400 mt-0.5">
                              Signed {new Date(ap.signed_at).toLocaleDateString()}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* ── Passport & Visa — optional uploads from /apply ── */}
                    <ApplicantDocuments key={ap.id} passportPath={ap.passport_path} visaPath={ap.visa_path} />
                  </>
                );
              })()}
            </div>
            </div>

            <div className="p-6 border-t border-gray-100 bg-gray-50 flex justify-between items-center gap-3 flex-shrink-0">
              <button
                onClick={() => handleSendForReview(selectedApplicant.id)}
                disabled={sendingId === selectedApplicant.id}
                className="bg-amber-500 text-white px-5 py-2.5 rounded-lg text-sm font-medium hover:bg-amber-600 transition-colors disabled:bg-gray-300"
              >
                {sendingId === selectedApplicant.id ? "Sending…" : "Send for Review"}
              </button>
              <button
                onClick={() => setSelected(null)}
                className="bg-gray-200 text-gray-700 px-5 py-2.5 rounded-lg text-sm font-medium hover:bg-gray-300 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}