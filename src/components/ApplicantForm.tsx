"use client";

import { useState } from "react";
import { supabase } from "@/lib/supabase";
import SignaturePad from "@/components/SignaturePad";
import PhotoCropper from "@/components/PhotoCropper";
import {
  SKILL_OPTIONS, COOKING_OPTIONS, HOUSEHOLD_CHORES,
  EDUCATION_OPTIONS, CONTRACT_STATUS_OPTIONS, WE_CONTRACT_STATUS_OPTIONS,
} from "@/lib/applicantOptions";
import { agesMismatch, formatAges, formatCount, kidsOf, kidsSummary } from "@/lib/kids";
import {
  DOCUMENT_LABELS, MAX_DOCUMENT_BYTES, uploadApplicantDocument, type DocumentKind,
} from "@/lib/applicantDocuments";
import {
  EMPTY_NAME, SUFFIX_OPTIONS, composeFullName, namePartsOf, tidyNameParts, type NameParts,
} from "@/lib/nameParts";

/* ── Types ──────────────────────────────────────────────────────────────── */
interface WorkExperienceEntry {
  yearsOfEmployment: string;
  dateFrom: string;
  dateTo: string;
  location: string;
  flatSize: string;
  contractStatus: string;
  terminatedReason: string;
  breakReason: string;
  householdChores: string[];
  jobDuties: string;
  coHelpers: string;
  employerNationality: string;
  familyMembers: string;
}
interface OtherExpEntry { country: string; yearsOfEmployment: string; jobDuties: string; }
interface FormState extends NameParts {
  dob: string; placeOfBirth: string; nationality: string;
  gender: string; mobile: string; currentLocation: string; height: string;
  weight: string; maritalStatus: string; religion: string;
  contractStatus: string; lastWorkingDay: string;
  // Four blanks, exactly as the printed biodata asks: Boy/s + Age/s over
  // Girl/s + Age/s. The total is derived at submit, never typed.
  boysCount: string;  boysAges: string;
  girlsCount: string; girlsAges: string;
  familyMembersCount: string;
  education: string; educationCourse: string;
  totalYearsHK: string; numberOfEmployers: string;
  langEnglish: string; langCantonese: string; langMandarin: string;
  specialSkills: string;
  skills: string[]; cookingAbilities: string[];
  preferences: { sundayOff: boolean; flexibleDayOff: boolean; willingWithOtherHelper: boolean; willingStayIn: boolean; };
  otherExperience: OtherExpEntry[];
  workExperience: WorkExperienceEntry[];
}

/**
 * The earlier application for the same name + mobile, as find_my_application
 * returns it. See supabase/migrations/20261031000100_applicant_duplicates.sql.
 */
interface PreviousApplication {
  id: string;
  full_name: string;
  date_of_birth: string | null;
  nationality: string | null;
  gender: string | null;
  mobile: string | null;
  photo_url: string | null;
  form_data: Record<string, unknown> | null;
  /** Whether a passport / visa is already on file — never the files themselves */
  has_passport?: boolean;
  has_visa?: boolean;
}

/**
 * The original being edited. update_my_application re-checks the name + mobile
 * it was found by, so those are kept exactly as they were at lookup even if the
 * applicant then corrects them in the form.
 */
interface Editing {
  id: string; lookupName: string; lookupMobile: string; photoUrl: string | null;
  /** Kept unless a new one is chosen — the edit only sends the documents that changed */
  onFile: Record<DocumentKind, boolean>;
}

/** A passport or visa picked on step 1, before it is uploaded at submit */
interface PickedDocument { file: File; preview: string }

/* ── Constants ──────────────────────────────────────────────────────────── */
const STEPS = [
  "Personal Details",
  "Education & Languages",
  "Skills & Preferences",
  "Other Country Experience",
  "HK Work Experience",
  "Review & Submit",
];

// Option strings live in one place — see the note in applicantOptions.ts about
// why drifting from them silently breaks the PDF checkboxes.

const emptyWE = (): WorkExperienceEntry => ({
  yearsOfEmployment: "", dateFrom: "", dateTo: "", location: "", flatSize: "",
  contractStatus: "", terminatedReason: "", breakReason: "",
  householdChores: [], jobDuties: "", coHelpers: "", employerNationality: "", familyMembers: "",
});

const INITIAL: FormState = {
  ...EMPTY_NAME, dob: "", placeOfBirth: "", nationality: "", gender: "",
  mobile: "", currentLocation: "", height: "", weight: "", maritalStatus: "",
  religion: "", contractStatus: "", lastWorkingDay: "",
  boysCount: "", boysAges: "", girlsCount: "", girlsAges: "", familyMembersCount: "",
  education: "", educationCourse: "", totalYearsHK: "", numberOfEmployers: "",
  langEnglish: "", langCantonese: "", langMandarin: "", specialSkills: "",
  skills: [], cookingAbilities: [],
  preferences: { sundayOff: false, flexibleDayOff: false, willingWithOtherHelper: false, willingStayIn: false },
  otherExperience: [
    { country: "", yearsOfEmployment: "", jobDuties: "" },
    { country: "", yearsOfEmployment: "", jobDuties: "" },
  ],
  workExperience: [],
};

/* ── form_data in both directions ───────────────────────────────────────── */
/** What gets saved — shared by a fresh submission and an edit of an earlier one */
function toFormData(data: FormState) {
  const kids = kidsOf(data);
  return {
    // The name as typed, part by part — full_name is built from these
    ...tidyNameParts(data),
    placeOfBirth: data.placeOfBirth, currentLocation: data.currentLocation,
    height: data.height, weight: data.weight, maritalStatus: data.maritalStatus,
    education: data.education, religion: data.religion,
    contractStatus: data.contractStatus, lastWorkingDay: data.lastWorkingDay,
    boysCount: kids.boys,   boysAges: kids.boysAges,
    girlsCount: kids.girls, girlsAges: kids.girlsAges,
    numberOfKids: kids.total,   // kept so older readers still find a total
    familyMembersCount: data.familyMembersCount,
    educationCourse: data.educationCourse, totalYearsHK: data.totalYearsHK,
    numberOfEmployers: data.numberOfEmployers,
    languages: { english: data.langEnglish, cantonese: data.langCantonese, mandarin: data.langMandarin },
    specialSkills: data.specialSkills,
    skills: data.skills, cookingAbilities: data.cookingAbilities,
    preferences: data.preferences,
    otherExperience: data.otherExperience.filter(e => e.country),
    workExperience: data.workExperience,
  };
}

const str  = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
const obj  = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** The reverse of toFormData — pre-fills the form from an earlier application */
function fromPrevious(p: PreviousApplication): FormState {
  const fd    = obj(p.form_data);
  const langs = obj(fd.languages);
  const prefs = obj(fd.preferences);
  const kids  = kidsOf({
    numberOfKids: str(fd.numberOfKids),
    boysCount: str(fd.boysCount),   boysAges: str(fd.boysAges),
    girlsCount: str(fd.girlsCount), girlsAges: str(fd.girlsAges),
  });
  const other = (Array.isArray(fd.otherExperience) ? fd.otherExperience : []).map(e => {
    const o = obj(e);
    return { country: str(o.country), yearsOfEmployment: str(o.yearsOfEmployment), jobDuties: str(o.jobDuties) };
  });
  while (other.length < 2) other.push({ country: "", yearsOfEmployment: "", jobDuties: "" });

  return {
    ...INITIAL,
    // An application sent before the name was split has no parts saved; the
    // caller keeps the parts just typed on step 1 in that case
    ...(namePartsOf(fd) ?? EMPTY_NAME), dob: p.date_of_birth ?? "",
    nationality: p.nationality ?? "", gender: p.gender ?? "", mobile: p.mobile ?? "",
    placeOfBirth: str(fd.placeOfBirth), currentLocation: str(fd.currentLocation),
    height: str(fd.height), weight: str(fd.weight),
    maritalStatus: str(fd.maritalStatus), religion: str(fd.religion),
    contractStatus: str(fd.contractStatus), lastWorkingDay: str(fd.lastWorkingDay),
    boysCount: kids.boys,   boysAges: kids.boysAges,
    girlsCount: kids.girls, girlsAges: kids.girlsAges,
    familyMembersCount: str(fd.familyMembersCount),
    education: str(fd.education), educationCourse: str(fd.educationCourse),
    totalYearsHK: str(fd.totalYearsHK), numberOfEmployers: str(fd.numberOfEmployers),
    langEnglish: str(langs.english), langCantonese: str(langs.cantonese), langMandarin: str(langs.mandarin),
    specialSkills: str(fd.specialSkills),
    skills: strs(fd.skills), cookingAbilities: strs(fd.cookingAbilities),
    preferences: {
      sundayOff:              !!prefs.sundayOff,
      flexibleDayOff:         !!prefs.flexibleDayOff,
      willingWithOtherHelper: !!prefs.willingWithOtherHelper,
      willingStayIn:          !!prefs.willingStayIn,
    },
    otherExperience: other.slice(0, 2),
    workExperience: (Array.isArray(fd.workExperience) ? fd.workExperience : []).slice(0, 4).map(w => {
      const o = obj(w);
      const we = emptyWE();
      for (const k of Object.keys(we) as (keyof WorkExperienceEntry)[]) {
        if (k !== "householdChores") we[k] = str(o[k]);
      }
      we.householdChores = strs(o.householdChores);
      return we;
    }),
  };
}

/* ── Shared style tokens ────────────────────────────────────────────────── */
const inp = "mt-1 block w-full rounded-md border border-gray-300 p-2 text-sm focus:border-blue-500 focus:outline-none text-gray-900 bg-white";
const lbl = "block text-sm font-medium text-gray-700";
const tog = (arr: string[], v: string) => arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v];

/* ── Sub-components ─────────────────────────────────────────────────────── */
function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-[11px] font-semibold text-gray-400 uppercase tracking-widest mt-6 mb-3 pb-1 border-b border-gray-100 first:mt-0">
      {children}
    </h3>
  );
}

function CheckItem({ label, checked, onChange }: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <label className="flex items-center gap-2 cursor-pointer select-none">
      <input type="checkbox" checked={checked} onChange={onChange} className="sr-only" />
      <div className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center transition-colors duration-150 ${checked ? "bg-blue-600 border-blue-600" : "border-gray-300 bg-white"}`}>
        {checked && (
          <svg className="w-3 h-3 text-white" fill="none" viewBox="0 0 10 10">
            <path d="M2 5l2.5 2.5 3.5-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>
      <span className="text-sm text-gray-700">{label}</span>
    </label>
  );
}

/**
 * One gender's line from the printed form: a narrow count box, then the ages as
 * a comma-separated list. The ages are tidied on blur rather than on every
 * keystroke, so typing "15, 3" is never fought mid-word.
 */
function KidsRow({
  label, count, ages, onCount, onAges,
}: {
  label: string; count: string; ages: string;
  onCount: (v: string) => void; onAges: (v: string) => void;
}) {
  const listed = agesMismatch(count, ages);
  return (
    <div className="grid grid-cols-3 gap-4">
      <div>
        <label className={lbl}>{label}</label>
        <input
          value={count}
          onChange={e => onCount(formatCount(e.target.value))}
          type="number" min="0" placeholder="0" className={inp}
        />
      </div>
      <div className="col-span-2">
        <label className={lbl}>Age/s</label>
        <input
          value={ages}
          onChange={e => onAges(e.target.value)}
          onBlur={e => onAges(formatAges(e.target.value))}
          type="text" placeholder="e.g. 15, 3, 4" className={inp}
        />
        {listed !== null && (
          <p className="mt-1 text-xs text-amber-600">
            {listed} age{listed === 1 ? "" : "s"} listed for {count} {label.toLowerCase()} — please check.
          </p>
        )}
      </div>
    </div>
  );
}

function LangRow({ name, label, value, onChange }: { name: string; label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center justify-between py-2.5 border-b border-gray-100 last:border-0">
      <span className="text-sm font-medium text-gray-700">{label}</span>
      <div className="flex gap-5">
        {(["Basic", "Good"] as const).map(opt => (
          <label key={opt} className="flex items-center gap-1.5 cursor-pointer">
            <input type="radio" name={name} checked={value === opt} onChange={() => onChange(opt)} className="accent-blue-600" />
            <span className="text-sm text-gray-600">{opt}</span>
          </label>
        ))}
        <label className="flex items-center gap-1.5 cursor-pointer">
          <input type="radio" name={name} checked={value === ""} onChange={() => onChange("")} className="accent-blue-600" />
          <span className="text-sm text-gray-400">N/A</span>
        </label>
      </div>
    </div>
  );
}

/**
 * One optional document — passport or visa. A tap opens the camera or the
 * gallery on a phone; the chosen image previews in place and can be removed.
 */
function DocumentPicker({
  kind, picked, onFile, onPick, onClear,
}: {
  kind: DocumentKind;
  picked: PickedDocument | null;
  /** Already uploaded with an earlier application */
  onFile: boolean;
  onPick: (f: File) => void;
  onClear: () => void;
}) {
  const label = DOCUMENT_LABELS[kind];
  return (
    <div>
      <p className="text-sm font-medium text-gray-700 mb-1.5">{label}</p>
      <div className="relative h-32 rounded-lg border-2 border-dashed border-gray-300 bg-gray-50 overflow-hidden flex items-center justify-center hover:border-blue-400 transition-colors">
        {picked ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={picked.preview} alt={label} className="h-full w-full object-contain bg-white" />
        ) : (
          <span className="text-xs text-gray-400 text-center px-3">
            {onFile ? "Already uploaded — tap to replace" : "Tap to upload your " + label.toLowerCase()}
          </span>
        )}
        <input
          type="file" accept="image/*"
          onChange={e => { const f = e.target.files?.[0]; if (f) onPick(f); e.target.value = ""; }}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          aria-label={"Upload " + label}
        />
      </div>
      {picked && (
        <button type="button" onClick={onClear} className="mt-1 text-xs text-red-500 hover:text-red-700 font-medium">
          Remove
        </button>
      )}
    </div>
  );
}

/** Which of the name / mobile on step 1 another application already uses */
interface Conflict { name: boolean; mobile: boolean }

/**
 * Shown when the name OR the mobile is already on file but not both together —
 * so it cannot be this person's own earlier application to edit. The form does
 * not go on; they can only change what they typed.
 */
function ConflictDialog({ conflict, onClose }: { conflict: Conflict; onClose: () => void }) {
  const what = conflict.name && conflict.mobile ? "this name and this WhatsApp number"
             : conflict.name ? "this name" : "this WhatsApp number";
  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div role="alertdialog" aria-modal="true" className="bg-white rounded-xl shadow-2xl border border-gray-200 max-w-sm w-full">
        <div className="p-6">
          <div className="w-12 h-12 bg-red-100 rounded-full flex items-center justify-center mb-4">
            <svg className="w-6 h-6 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M18.364 5.636A9 9 0 105.636 18.364 9 9 0 0018.364 5.636zM5.636 5.636l12.728 12.728" />
            </svg>
          </div>
          <h3 className="font-bold text-gray-900">Already on file</h3>
          <p className="text-sm text-gray-500 mt-2 leading-relaxed">
            We already have an application with <span className="font-semibold text-gray-700">{what}</span>.
            Each person can apply only once, so this application cannot continue.
          </p>
          <p className="text-sm text-gray-500 mt-2 leading-relaxed">
            If you applied before, enter your name and WhatsApp number exactly as you did then to edit that
            application. If you think this is a mistake, please contact our team.
          </p>
        </div>
        <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex justify-end">
          <button onClick={onClose}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 transition-colors">
            OK, go back
          </button>
        </div>
      </div>
    </div>
  );
}

/** Shown when the name + mobile on step 1 already has an application on file */
function DuplicateDialog({ name, onEdit, onKeep }: { name: string; onEdit: () => void; onKeep: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div role="dialog" aria-modal="true" className="bg-white rounded-xl shadow-2xl border border-gray-200 max-w-sm w-full">
        <div className="p-6">
          <div className="w-12 h-12 bg-amber-100 rounded-full flex items-center justify-center mb-4">
            <svg className="w-6 h-6 text-amber-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
          </div>
          <h3 className="font-bold text-gray-900">You have already applied</h3>
          <p className="text-sm text-gray-500 mt-2 leading-relaxed">
            We already have an application for <span className="font-semibold text-gray-700">{name}</span> with
            this WhatsApp number. Only your first application is kept, so a new one would not be used.
          </p>
          <p className="text-sm text-gray-500 mt-2 leading-relaxed">
            Would you like to edit your submission instead? We&apos;ll fill in the form with what you sent before.
          </p>
        </div>
        <div className="px-6 py-4 bg-gray-50 border-t border-gray-100 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:gap-3">
          <button onClick={onKeep}
            className="px-4 py-2 rounded-lg text-sm font-medium text-gray-700 bg-white border border-gray-300 hover:bg-gray-100 transition-colors">
            No, keep it as is
          </button>
          <button onClick={onEdit}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 transition-colors">
            Yes, edit my submission
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Main Component ─────────────────────────────────────────────────────── */
export default function ApplicantForm() {
  const [step, setStep]       = useState(0);
  const [data, setData]       = useState<FormState>(INITIAL);
  const [photo, setPhoto]     = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  // Photos are 1×1 only: a chosen file opens the cropper first. The original
  // is kept so "Adjust crop" can start again from the full picture.
  const [original, setOriginal] = useState<string | null>(null);
  const [cropping, setCropping] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // Trimmed PNG data URL from the signature pad on the final step
  const [signature, setSignature] = useState<string | null>(null);
  // Duplicate check on leaving step 1: the match awaiting a yes/no, the
  // original being edited after a yes, and the "already on file" end after a no
  const [checking, setChecking]   = useState(false);
  const [found, setFound]         = useState<PreviousApplication | null>(null);
  const [editing, setEditing]     = useState<Editing | null>(null);
  const [keptOriginal, setKeptOriginal] = useState(false);
  // The name or the mobile (not both) belongs to another application: no going on
  const [conflict, setConflict]   = useState<Conflict | null>(null);
  // Optional passport + visa, uploaded at submit. If an upload fails the
  // application still goes through — the documents were never required.
  const [docs, setDocs]           = useState<Record<DocumentKind, PickedDocument | null>>({ passport: null, visa: null });
  const [docsFailed, setDocsFailed] = useState(false);

  // "FIRST MIDDLE LAST SUFFIX" — what is saved as full_name and matched for duplicates
  const fullName = composeFullName(data);

  /* ── Updaters ── */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const set  = (k: keyof FormState, v: any)                             => setData(p => ({ ...p, [k]: v }));
  const setPref = (k: keyof FormState["preferences"], v: boolean)       => setData(p => ({ ...p, preferences: { ...p.preferences, [k]: v } }));
  const setOE   = (i: number, k: keyof OtherExpEntry, v: string)       => setData(p => { const oe = [...p.otherExperience]; oe[i] = { ...oe[i], [k]: v }; return { ...p, otherExperience: oe }; });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const setWE   = (i: number, k: keyof WorkExperienceEntry, v: any)    => setData(p => { const we = [...p.workExperience]; we[i] = { ...we[i], [k]: v }; return { ...p, workExperience: we }; });
  const addWE   = ()                                                     => { if (data.workExperience.length < 4) setData(p => ({ ...p, workExperience: [...p.workExperience, emptyWE()] })); };
  const removeWE = (i: number)                                           => setData(p => ({ ...p, workExperience: p.workExperience.filter((_, idx) => idx !== i) }));

  // Boy/s + Girl/s counts and age lists, resolved once for the running total,
  // the review summary and the submitted payload.
  const kids = kidsOf(data);

  /* ── Photo ── */
  const handlePhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";   // so choosing the same file again still opens the cropper
    if (!f) return;
    if (!f.type.startsWith("image/")) { alert("Please choose a photo (JPG or PNG)."); return; }
    if (original) URL.revokeObjectURL(original);
    setOriginal(URL.createObjectURL(f));
    setCropping(true);
  };

  const handleCropped = (file: File) => {
    if (photo && preview) URL.revokeObjectURL(preview);
    setPhoto(file);
    setPreview(URL.createObjectURL(file));
    setCropping(false);
  };

  /* ── Passport / visa ── */
  const pickDocument = (kind: DocumentKind, f: File) => {
    if (!f.type.startsWith("image/")) { alert("Please choose a photo or scan (JPG or PNG)."); return; }
    if (f.size > MAX_DOCUMENT_BYTES) { alert("That file is larger than 10 MB. Please choose a smaller photo."); return; }
    setDocs(d => ({ ...d, [kind]: { file: f, preview: URL.createObjectURL(f) } }));
  };
  const clearDocument = (kind: DocumentKind) => setDocs(d => ({ ...d, [kind]: null }));

  /* ── Validation ── */
  const canNext = () => {
    if (step === 0) return !!((photo || editing?.photoUrl) && data.firstName.trim() && data.lastName.trim() && data.dob && data.nationality && data.gender && data.mobile && data.currentLocation);
    return true;
  };

  /* ── Next — leaving step 1 checks for an earlier application ──────────────
     A matching name OR mobile stops the form. When BOTH match it is this
     person's own earlier application, and they are offered to edit it; when
     only one does, it is someone else's and the form simply will not go on.
     While editing, their own application is left out of the check.
     A failed check (say, the migration not run yet) never blocks a new
     applicant: the insert trigger still trashes a repeat on the way in. ── */
  const handleNext = async () => {
    if (step === 0) {
      setChecking(true);
      try {
        const { data: hit, error } = await supabase.rpc("check_application_conflict", {
          p_name: fullName, p_mobile: data.mobile, p_exclude: editing?.id ?? null,
        });
        if (error) console.warn("Duplicate check failed:", error.message);
        const c = (hit ?? { name: false, mobile: false }) as Conflict;

        // Both on file (or the new check unavailable): is it their own application?
        if (!editing && (error || (c.name && c.mobile))) {
          const { data: prev, error: findErr } = await supabase.rpc("find_my_application", {
            p_name: fullName, p_mobile: data.mobile,
          });
          if (findErr) console.warn("Duplicate check failed:", findErr.message);
          else if (prev) { setFound(prev as PreviousApplication); return; }
        }
        if (!error && (c.name || c.mobile)) { setConflict(c); return; }
      } finally {
        setChecking(false);
      }
    }
    setStep(s => s + 1);
  };

  const editPrevious = () => {
    if (!found) return;
    const prev = fromPrevious(found);
    // The name parts just typed are what matched, so they are kept as typed
    const typed: NameParts = { firstName: data.firstName, middleName: data.middleName, lastName: data.lastName, suffix: data.suffix };
    setData({ ...prev, ...typed });
    setPhoto(null);
    setPreview(found.photo_url);
    setEditing({
      id: found.id, lookupName: fullName, lookupMobile: data.mobile, photoUrl: found.photo_url,
      onFile: { passport: !!found.has_passport, visa: !!found.has_visa },
    });
    setFound(null);
    setStep(0);   // stay on step 1 so they see their details come back
  };

  /* ── Submit ── */
  const handleSubmit = async () => {
    if (!signature) { alert("Please sign in the box before submitting."); return; }
    setLoading(true);
    let photoUrl = editing?.photoUrl ?? "";
    let signatureUrl = "";
    try {
      if (photo) {
        const ext  = photo.name.split(".").pop();
        const path = `photos/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
        const { error: upErr } = await supabase.storage.from("applicant-photos").upload(path, photo);
        if (upErr) throw upErr;
        photoUrl = supabase.storage.from("applicant-photos").getPublicUrl(path).data.publicUrl;
      }

      // Signature — same bucket as photos, so no extra bucket or policy setup
      const sigBlob = await (await fetch(signature)).blob();
      const sigPath = `signatures/${Date.now()}-${Math.random().toString(36).slice(2)}.png`;
      const { error: sigErr } = await supabase.storage
        .from("applicant-photos")
        .upload(sigPath, sigBlob, { contentType: "image/png" });
      if (sigErr) throw sigErr;
      signatureUrl = supabase.storage.from("applicant-photos").getPublicUrl(sigPath).data.publicUrl;

      // Passport + visa — optional, so a failed upload is noted, not fatal
      const docPaths: Partial<Record<DocumentKind, string>> = {};
      for (const kind of ["passport", "visa"] as const) {
        const picked = docs[kind];
        if (!picked) continue;
        try {
          docPaths[kind] = await uploadApplicantDocument(picked.file, kind);
        } catch (e) {
          console.warn(kind + " upload failed:", e instanceof Error ? e.message : e);
          setDocsFailed(true);
        }
      }

      const row = {
        full_name:     fullName,
        date_of_birth: data.dob        || null,
        nationality:   data.nationality || null,
        gender:        data.gender      || null,
        mobile:        data.mobile      || null,
        photo_url:     photoUrl         || null,
        signature_url: signatureUrl     || null,
        form_data:     toFormData(data),
        // Only sent when uploaded, so an edit keeps the documents already on file
        ...(docPaths.passport && { passport_path: docPaths.passport }),
        ...(docPaths.visa     && { visa_path:     docPaths.visa }),
      };

      // An edit overwrites the original in place, so the first application
      // keeps its place on the board; anything else is a fresh insert.
      const { error } = editing
        ? await supabase.rpc("update_my_application", {
            p_id: editing.id, p_lookup_name: editing.lookupName, p_lookup_mobile: editing.lookupMobile,
            p_row: row,
          })
        : await supabase.from("applicants").insert([{
            ...row,
            signed_at: new Date().toISOString(),   // when they certified the details
          }]);
      if (error) throw error;
      setSubmitted(true);
    } catch (err: unknown) {
      // Supabase errors are plain objects, not Error instances — read their
      // message rather than printing "[object Object]". The database still says
      // "mobile number"; the form asks for a WhatsApp number, so say that.
      const raw = err instanceof Error ? err.message
        : (err as { message?: string } | null)?.message ?? String(err);
      const msg = raw.replace(/\bmobile number\b/gi, "WhatsApp number");
      alert(/signature_url|signed_at/.test(msg)
        ? "Signatures need a one-time database update. Ask your administrator to run:\n\n" +
          "ALTER TABLE applicants\n  ADD COLUMN IF NOT EXISTS signature_url TEXT,\n  ADD COLUMN IF NOT EXISTS signed_at     TIMESTAMPTZ;"
        : "Submission failed: " + msg);
    } finally {
      setLoading(false);
    }
  };

  /* ── Success screen ── */
  if (submitted) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6 text-gray-900">
        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-10 max-w-sm w-full text-center">
          <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-5">
            <svg className="w-8 h-8 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h2 className="text-xl font-bold text-gray-800 mb-2">{editing ? "Application Updated!" : "Application Submitted!"}</h2>
          <p className="text-sm text-gray-500 leading-relaxed">
            Thank you, <span className="font-semibold text-gray-700">{fullName}</span>.{" "}
            {editing
              ? "Your changes have been saved to your application and will be reviewed by our team shortly."
              : "Your profile has been received and will be reviewed by our team shortly."}
          </p>
          {docsFailed && (
            <p className="mt-4 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-relaxed">
              Your passport or visa could not be uploaded. That is fine — our team may ask you for it later.
            </p>
          )}
        </div>
      </div>
    );
  }

  /* ── Declined to edit — the first application stands ── */
  if (keptOriginal) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center p-6 text-gray-900">
        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-10 max-w-sm w-full text-center">
          <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-5">
            <svg className="w-8 h-8 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </div>
          <h2 className="text-xl font-bold text-gray-800 mb-2">Your Application Is on File</h2>
          <p className="text-sm text-gray-500 leading-relaxed">
            Thank you, <span className="font-semibold text-gray-700">{fullName}</span>.
            Your first application is already with our team, so there is no need to apply again.
          </p>
          <button onClick={() => { setKeptOriginal(false); setStep(0); }}
            className="mt-6 text-sm font-medium text-blue-600 hover:text-blue-700">
            ← Back to the form
          </button>
        </div>
      </div>
    );
  }

  /* ── Step renderer ── */
  const renderStep = () => {
    switch (step) {

      /* ── STEP 0 · Personal Details ─────────────────────────────────────── */
      case 0: return (
        <div>
          {/* Photo */}
          <SectionTitle>Photo</SectionTitle>
          <div className="flex items-center gap-5">
            <div className="h-28 w-28 border-2 border-dashed border-gray-300 rounded-lg flex items-center justify-center bg-gray-50 overflow-hidden relative flex-shrink-0">
              {preview
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={preview} alt="Preview" className="h-full w-full object-cover" />
                : <span className="text-gray-400 text-xs text-center px-3">Click to upload</span>}
              <input type="file" accept="image/*" onChange={handlePhoto}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" />
            </div>
            <div className="text-xs text-gray-500 leading-relaxed">
              <p>Upload a professional headshot.<br />It must be square (1×1) — you can crop it after choosing.</p>
              {editing?.photoUrl && !photo && <p className="text-gray-400">Your previous photo is kept unless you choose a new one.</p>}
              {photo && original && (
                <button type="button" onClick={() => setCropping(true)}
                  className="mt-1.5 font-semibold text-blue-600 hover:text-blue-800">
                  Adjust crop
                </button>
              )}
            </div>
          </div>

          {/* Passport & visa — optional */}
          <SectionTitle>Passport &amp; Visa (optional)</SectionTitle>
          <p className="-mt-1 mb-3 text-xs text-gray-500 leading-relaxed">
            If you have a visa and passport, please upload them. A clear photo of the page is fine.
            This is <span className="font-semibold">optional</span> — you can still apply without them.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {(["passport", "visa"] as const).map(kind => (
              <DocumentPicker
                key={kind}
                kind={kind}
                picked={docs[kind]}
                onFile={!!editing?.onFile[kind]}
                onPick={f => pickDocument(kind, f)}
                onClear={() => clearDocument(kind)}
              />
            ))}
          </div>

          {/* Identity */}
          <SectionTitle>Identity</SectionTitle>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Each part on its own, so the surname is never a guess. Names are
                kept in capitals everywhere — the database enforces it too. */}
            <div>
              <label className={lbl}>First Name *</label>
              <input value={data.firstName} onChange={e => set("firstName", e.target.value.toUpperCase())} type="text" required autoComplete="given-name" placeholder="e.g. MARIA" className={inp} />
            </div>
            <div>
              <label className={lbl}>Middle Name</label>
              <input value={data.middleName} onChange={e => set("middleName", e.target.value.toUpperCase())} type="text" autoComplete="additional-name" placeholder="Leave blank if none" className={inp} />
            </div>
            <div>
              <label className={lbl}>Last Name (Surname) *</label>
              <input value={data.lastName} onChange={e => set("lastName", e.target.value.toUpperCase())} type="text" required autoComplete="family-name" placeholder="e.g. DELA CRUZ" className={inp} />
            </div>
            <div>
              <label className={lbl}>Suffix</label>
              <select value={data.suffix} onChange={e => set("suffix", e.target.value)} className={inp}>
                <option value="">None</option>
                {SUFFIX_OPTIONS.map(v => <option key={v}>{v}</option>)}
              </select>
            </div>
            {fullName && (
              <p className="md:col-span-2 -mt-2 text-xs text-gray-500">
                Your name will appear as <span className="font-semibold text-gray-700">{fullName}</span>
              </p>
            )}
            <div>
              <label className={lbl}>Date of Birth *</label>
              <input value={data.dob} onChange={e => set("dob", e.target.value)} type="date" required className={inp} />
            </div>
            <div>
              <label className={lbl}>Place of Birth</label>
              <input value={data.placeOfBirth} onChange={e => set("placeOfBirth", e.target.value)} type="text" placeholder="City, Country" className={inp} />
            </div>
            <div>
              <label className={lbl}>Nationality *</label>
              <select value={data.nationality} onChange={e => set("nationality", e.target.value)} required className={inp}>
                <option value="">Please select...</option>
                <option>Filipino</option><option>Indonesian</option>
              </select>
            </div>
            <div>
              <label className={lbl}>Gender *</label>
              <select value={data.gender} onChange={e => set("gender", e.target.value)} required className={inp}>
                <option value="">Please select...</option>
                <option>Female</option><option>Male</option>
              </select>
            </div>
            <div>
              {/* Stored as `mobile`: the duplicate check and the "edit my earlier
                  application" lookup match on it, so numbers given before this
                  was asked as a WhatsApp number still find their application */}
              <label className={lbl}>WhatsApp Number *</label>
              <input value={data.mobile} onChange={e => set("mobile", e.target.value)} type="tel" required placeholder="+852 / +63 ..." className={inp} />
              <p className="mt-1 text-[11px] text-gray-400">The number you use on WhatsApp, with the country code — it&apos;s how we&apos;ll contact you.</p>
            </div>
            <div>
              <label className={lbl}>Current Location *</label>
              <select value={data.currentLocation} onChange={e => set("currentLocation", e.target.value)} required className={inp}>
                <option value="">Please select...</option>
                <option>Hong Kong</option><option>Philippines</option>
                <option>Indonesia</option><option>Others</option>
              </select>
            </div>
            <div>
              <label className={lbl}>Height (cm)</label>
              <input value={data.height} onChange={e => set("height", e.target.value)} type="number" placeholder="e.g. 158" className={inp} />
            </div>
            <div>
              <label className={lbl}>Weight (kg)</label>
              <input value={data.weight} onChange={e => set("weight", e.target.value)} type="number" placeholder="e.g. 55" className={inp} />
            </div>
            <div>
              <label className={lbl}>Marital Status</label>
              <select value={data.maritalStatus} onChange={e => set("maritalStatus", e.target.value)} className={inp}>
                <option value="">Please select...</option>
                {["Single","Married","Separated","Divorced","Widowed"].map(v => <option key={v}>{v}</option>)}
              </select>
            </div>
            <div>
              <label className={lbl}>Religion</label>
              <select value={data.religion} onChange={e => set("religion", e.target.value)} className={inp}>
                <option value="">Please select...</option>
                {["Catholic","Christian","Moslem","Buddhist","Hindu","Islam","Others"].map(v => <option key={v}>{v}</option>)}
              </select>
            </div>
          </div>

          {/* Family — one row per gender, mirroring the printed biodata:
              "Boy/s: ___ Age/s: ___" over "Girl/s: ___ Age/s: ___" */}
          <SectionTitle>Family</SectionTitle>
          <p className="-mt-1 mb-3 text-xs text-gray-400">
            Give each child&apos;s age, separated by commas — e.g. <span className="font-medium text-gray-500">15, 3, 4</span>
          </p>
          <div className="space-y-4">
            <KidsRow
              label="Boy/s" count={data.boysCount} ages={data.boysAges}
              onCount={v => set("boysCount", v)} onAges={v => set("boysAges", v)}
            />
            <KidsRow
              label="Girl/s" count={data.girlsCount} ages={data.girlsAges}
              onCount={v => set("girlsCount", v)} onAges={v => set("girlsAges", v)}
            />
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className={lbl}>Total No. of Kids</label>
                {/* Adds up the two counts above — nothing to type, nothing to contradict */}
                <input value={kids.total} readOnly tabIndex={-1} placeholder="0"
                  className={`${inp} bg-gray-50 text-gray-500 cursor-default`} />
              </div>
              <div>
                <label className={lbl}>Family Members</label>
                <input value={data.familyMembersCount} onChange={e => set("familyMembersCount", e.target.value)} type="number" min="0" placeholder="0" className={inp} />
              </div>
            </div>
          </div>

          {/* Contract status */}
          <SectionTitle>Current Contract Status</SectionTitle>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className={lbl}>Status</label>
              <select value={data.contractStatus} onChange={e => set("contractStatus", e.target.value)} className={inp}>
                <option value="">Please select...</option>
                {CONTRACT_STATUS_OPTIONS.map(v => <option key={v}>{v}</option>)}
              </select>
            </div>
            {data.contractStatus && data.contractStatus !== "First-Timer (No HK Experience)" && (
              <div>
                <label className={lbl}>Last Working Day</label>
                <input value={data.lastWorkingDay} onChange={e => set("lastWorkingDay", e.target.value)} type="date" className={inp} />
              </div>
            )}
          </div>
        </div>
      );

      /* ── STEP 1 · Education & Languages ────────────────────────────────── */
      case 1: return (
        <div>
          <SectionTitle>Education</SectionTitle>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className={lbl}>Education Level</label>
              <select value={data.education} onChange={e => set("education", e.target.value)} className={inp}>
                <option value="">Please select...</option>
                {EDUCATION_OPTIONS.map(v => <option key={v}>{v}</option>)}
              </select>
            </div>
            {["College Undergraduate","College Graduate","Vocational Course"].includes(data.education) && (
              <div>
                <label className={lbl}>Course / Field of Study</label>
                <input value={data.educationCourse} onChange={e => set("educationCourse", e.target.value)} type="text" placeholder="e.g. Nursing, HRM..." className={inp} />
              </div>
            )}
            <div>
              <label className={lbl}>Total Years in Hong Kong</label>
              <input value={data.totalYearsHK} onChange={e => set("totalYearsHK", e.target.value)} type="number" min="0" placeholder="0" className={inp} />
            </div>
            <div>
              <label className={lbl}>Total Number of Employers</label>
              <input value={data.numberOfEmployers} onChange={e => set("numberOfEmployers", e.target.value)} type="number" min="0" placeholder="0" className={inp} />
            </div>
          </div>

          <SectionTitle>Spoken Languages</SectionTitle>
          <div className="border border-gray-200 rounded-lg overflow-hidden">
            <LangRow name="langEn" label="English"   value={data.langEnglish}   onChange={v => set("langEnglish", v)} />
            <LangRow name="langCa" label="Cantonese" value={data.langCantonese} onChange={v => set("langCantonese", v)} />
            <LangRow name="langMa" label="Mandarin"  value={data.langMandarin}  onChange={v => set("langMandarin", v)} />
          </div>

          <SectionTitle>Special Skills</SectionTitle>
          <textarea
            value={data.specialSkills}
            onChange={e => set("specialSkills", e.target.value)}
            rows={3}
            placeholder="Describe any special skills, certifications, or awards..."
            className={inp + " resize-none"}
          />
        </div>
      );

      /* ── STEP 2 · Skills & Preferences ─────────────────────────────────── */
      case 2: return (
        <div>
          <SectionTitle>My Skills</SectionTitle>
          <div className="grid grid-cols-2 gap-3">
            {SKILL_OPTIONS.map(s => (
              <CheckItem key={s} label={s} checked={data.skills.includes(s)} onChange={() => set("skills", tog(data.skills, s))} />
            ))}
          </div>

          <SectionTitle>Cooking Abilities</SectionTitle>
          <div className="space-y-3">
            {COOKING_OPTIONS.map(c => (
              <CheckItem key={c} label={c} checked={data.cookingAbilities.includes(c)} onChange={() => set("cookingAbilities", tog(data.cookingAbilities, c))} />
            ))}
          </div>

          <SectionTitle>Preferences</SectionTitle>
          <div className="space-y-3">
            <CheckItem label="Prefer Sunday Off"                          checked={data.preferences.sundayOff}              onChange={() => setPref("sundayOff", !data.preferences.sundayOff)} />
            <CheckItem label="Flexible Day Off"                           checked={data.preferences.flexibleDayOff}         onChange={() => setPref("flexibleDayOff", !data.preferences.flexibleDayOff)} />
            <CheckItem label="Willing to work with another helper"        checked={data.preferences.willingWithOtherHelper} onChange={() => setPref("willingWithOtherHelper", !data.preferences.willingWithOtherHelper)} />
            <CheckItem label="Willing to stay in with employer"           checked={data.preferences.willingStayIn}          onChange={() => setPref("willingStayIn", !data.preferences.willingStayIn)} />
          </div>
        </div>
      );

      /* ── STEP 3 · Other Country Experience ──────────────────────────────── */
      case 3: return (
        <div>
          <p className="text-sm text-gray-500 mb-4">Work experience outside Hong Kong. Leave blank if not applicable.</p>
          {(["A","B"] as const).map((letter, i) => (
            <div key={letter} className="border border-gray-200 rounded-lg p-4 space-y-3 mb-4 last:mb-0">
              <h4 className="text-sm font-semibold text-gray-700">Experience {letter}</h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className={lbl}>Country</label>
                  <input value={data.otherExperience[i].country} onChange={e => setOE(i, "country", e.target.value)} type="text" placeholder="e.g. Singapore" className={inp} />
                </div>
                <div>
                  <label className={lbl}>Years of Employment</label>
                  <input value={data.otherExperience[i].yearsOfEmployment} onChange={e => setOE(i, "yearsOfEmployment", e.target.value)} type="number" min="0" step="0.5" placeholder="0" className={inp} />
                </div>
                <div className="md:col-span-2">
                  <label className={lbl}>Job Duties</label>
                  <textarea value={data.otherExperience[i].jobDuties} onChange={e => setOE(i, "jobDuties", e.target.value)} rows={2} placeholder="Describe your main duties..." className={inp + " resize-none"} />
                </div>
              </div>
            </div>
          ))}
        </div>
      );

      /* ── STEP 4 · HK Work Experience ────────────────────────────────────── */
      case 4: return (
        <div>
          <div className="bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 text-sm text-blue-700 mb-4">
            This section is optional. Skip to the next step if you have no Hong Kong work experience.
          </div>

          {data.workExperience.map((we, i) => (
            <div key={i} className="border border-gray-200 rounded-lg overflow-hidden mb-4">
              <div className="flex items-center justify-between bg-gray-50 px-4 py-2.5 border-b border-gray-200">
                <h4 className="text-sm font-semibold text-gray-700">Work Experience #{i + 1}</h4>
                <button type="button" onClick={() => removeWE(i)} className="text-xs text-red-500 hover:text-red-700 font-medium">Remove</button>
              </div>
              <div className="p-4 space-y-4">

                {/* Dates & location */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div>
                    <label className={lbl}>Years of Employment</label>
                    <input value={we.yearsOfEmployment} onChange={e => setWE(i, "yearsOfEmployment", e.target.value)} type="number" min="0" step="0.5" placeholder="0" className={inp} />
                  </div>
                  <div>
                    <label className={lbl}>Date From (MM/YYYY)</label>
                    <input value={we.dateFrom} onChange={e => setWE(i, "dateFrom", e.target.value)} type="text" placeholder="01/2020" className={inp} />
                  </div>
                  <div>
                    <label className={lbl}>Date To (MM/YYYY)</label>
                    <input value={we.dateTo} onChange={e => setWE(i, "dateTo", e.target.value)} type="text" placeholder="12/2022" className={inp} />
                  </div>
                </div>

                {/* Employer info */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className={lbl}>Location</label>
                    <input value={we.location} onChange={e => setWE(i, "location", e.target.value)} type="text" placeholder="e.g. Kowloon" className={inp} />
                  </div>
                  <div>
                    <label className={lbl}>Size of Flat / House (sq. ft.)</label>
                    <input value={we.flatSize} onChange={e => setWE(i, "flatSize", e.target.value)} type="text" placeholder="e.g. 500" className={inp} />
                  </div>
                  <div>
                    <label className={lbl}>Employer Nationality</label>
                    <input value={we.employerNationality} onChange={e => setWE(i, "employerNationality", e.target.value)} type="text" placeholder="e.g. Chinese" className={inp} />
                  </div>
                  <div>
                    <label className={lbl}>Family Members</label>
                    <input value={we.familyMembers} onChange={e => setWE(i, "familyMembers", e.target.value)} type="number" min="0" placeholder="0" className={inp} />
                  </div>
                  <div>
                    <label className={lbl}>No. of Co-Helpers</label>
                    <input value={we.coHelpers} onChange={e => setWE(i, "coHelpers", e.target.value)} type="number" min="0" placeholder="0" className={inp} />
                  </div>
                  <div>
                    <label className={lbl}>Contract Status</label>
                    <select value={we.contractStatus} onChange={e => setWE(i, "contractStatus", e.target.value)} className={inp}>
                      <option value="">Please select...</option>
                      {WE_CONTRACT_STATUS_OPTIONS.map(v => <option key={v}>{v}</option>)}
                    </select>
                  </div>
                </div>

                {/* Conditional reason fields */}
                {we.contractStatus === "Terminated" && (
                  <div>
                    <label className={lbl}>Reason for Termination</label>
                    <input value={we.terminatedReason} onChange={e => setWE(i, "terminatedReason", e.target.value)} type="text" placeholder="Please explain..." className={inp} />
                  </div>
                )}
                {(we.contractStatus === "Break" || we.contractStatus === "Plan to Break") && (
                  <div>
                    <label className={lbl}>Reason for Break</label>
                    <input value={we.breakReason} onChange={e => setWE(i, "breakReason", e.target.value)} type="text" placeholder="Please explain..." className={inp} />
                  </div>
                )}

                {/* Household chores */}
                <div>
                  <label className={lbl + " mb-2"}>Household Chores Performed</label>
                  <div className="grid grid-cols-2 gap-2.5">
                    {HOUSEHOLD_CHORES.map(c => (
                      <CheckItem key={c} label={c} checked={we.householdChores.includes(c)} onChange={() => setWE(i, "householdChores", tog(we.householdChores, c))} />
                    ))}
                  </div>
                </div>

                {/* Job duties */}
                <div>
                  <label className={lbl}>Job Duties</label>
                  <textarea value={we.jobDuties} onChange={e => setWE(i, "jobDuties", e.target.value)} rows={2} placeholder="Describe your main duties..." className={inp + " resize-none"} />
                </div>
              </div>
            </div>
          ))}

          {data.workExperience.length < 4 && (
            <button type="button" onClick={addWE}
              className="w-full border-2 border-dashed border-gray-300 rounded-lg py-3 text-sm text-gray-500 hover:border-blue-400 hover:text-blue-600 transition-colors">
              + Add Work Experience Entry {data.workExperience.length > 0 && `(${data.workExperience.length} / 4)`}
            </button>
          )}
        </div>
      );

      /* ── STEP 5 · Review & Submit ────────────────────────────────────────── */
      case 5: return (
        <div>
          <p className="text-sm text-gray-500 mb-4">Please review your information before submitting.</p>

          {/* Identity card */}
          <div className="flex items-center gap-4 p-4 bg-gray-50 rounded-lg border border-gray-200 mb-4">
            {preview && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="" className="w-16 h-16 rounded-lg object-cover border border-gray-200 flex-shrink-0" />
            )}
            <div>
              <p className="font-semibold text-gray-800">{fullName || "—"}</p>
              <p className="text-sm text-gray-500">{[data.nationality, data.gender].filter(Boolean).join(" · ")}</p>
              {data.mobile && <p className="text-xs text-gray-400 mt-0.5">WhatsApp {data.mobile}</p>}
            </div>
          </div>

          {/* Key fields grid */}
          <div className="grid grid-cols-2 gap-2 mb-4">
            {([
              ["Date of Birth",  data.dob],
              ["Location",       data.currentLocation],
              ["Religion",       data.religion],
              ["Marital Status", data.maritalStatus],
              ["Height / Weight", data.height || data.weight ? `${data.height || "—"} cm / ${data.weight || "—"} kg` : "—"],
              ["Education",      data.education],
              ["Total Years HK", data.totalYearsHK],
              ["No. of Employers", data.numberOfEmployers],
              ["Contract Status", data.contractStatus],
              ["Kids",           kidsSummary(data)],
              ["Family Members", data.familyMembersCount],
            ] as [string, string][]).map(([k, v]) => (
              <div key={k} className="p-2.5 bg-white border border-gray-100 rounded-lg">
                <p className="text-[10px] text-gray-400 uppercase tracking-wider">{k}</p>
                <p className="text-sm font-medium text-gray-700 mt-0.5 truncate">{v || "—"}</p>
              </div>
            ))}
          </div>

          {/* Languages */}
          {(data.langEnglish || data.langCantonese || data.langMandarin) && (
            <div className="mb-3">
              <p className="text-xs text-gray-400 mb-1.5 uppercase tracking-wider">Languages</p>
              <div className="flex flex-wrap gap-2">
                {data.langEnglish   && <span className="text-xs bg-blue-100 text-blue-700 px-2.5 py-1 rounded-full font-medium">English — {data.langEnglish}</span>}
                {data.langCantonese && <span className="text-xs bg-blue-100 text-blue-700 px-2.5 py-1 rounded-full font-medium">Cantonese — {data.langCantonese}</span>}
                {data.langMandarin  && <span className="text-xs bg-blue-100 text-blue-700 px-2.5 py-1 rounded-full font-medium">Mandarin — {data.langMandarin}</span>}
              </div>
            </div>
          )}

          {/* Skills */}
          {data.skills.length > 0 && (
            <div className="mb-3">
              <p className="text-xs text-gray-400 mb-1.5 uppercase tracking-wider">Skills ({data.skills.length})</p>
              <div className="flex flex-wrap gap-1.5">
                {data.skills.map(s => <span key={s} className="text-xs bg-emerald-100 text-emerald-700 px-2.5 py-1 rounded-full font-medium">{s}</span>)}
              </div>
            </div>
          )}

          {/* Work experience summary */}
          <p className="text-sm text-gray-600 mb-4">
            <span className="font-semibold">{data.workExperience.length}</span> HK work experience entr{data.workExperience.length === 1 ? "y" : "ies"} on record.
          </p>

          {/* Disclaimer */}
          <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 text-xs text-gray-500 leading-relaxed">
            I hereby certify that the above information is true and correct to the best of my ability and agree that{" "}
            <strong className="text-gray-700">CASTILLO DEL REY CONSULTANCY</strong> may disclose my personal profile
            to potential employers for the purpose of seeking employment as Foreign Domestic Helper.
          </div>

          {/* Signature — required, and what gets stamped onto the biodata PDF */}
          <div className="mt-5">
            <SignaturePad onChange={setSignature} />
          </div>
        </div>
      );

      default: return null;
    }
  };

  /* ── Main render ────────────────────────────────────────────────────────── */
  return (
    <div className="min-h-screen bg-gray-50 py-10 px-4 text-gray-900">
      <div className="max-w-2xl mx-auto bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">

        {/* Progress header */}
        <div className="px-6 pt-5 pb-4 bg-gray-50 border-b border-gray-200">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-gray-800">{STEPS[step]}</h2>
            <span className="text-xs text-gray-400">Step {step + 1} of {STEPS.length}</span>
          </div>
          {/* Bar */}
          <div className="w-full bg-gray-200 rounded-full h-1.5 mb-2">
            <div className="bg-blue-600 h-1.5 rounded-full transition-all duration-500"
              style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} />
          </div>
          {/* Step dots */}
          <div className="flex justify-between px-0.5">
            {STEPS.map((s, i) => (
              <div key={i} title={s}
                className={`w-2 h-2 rounded-full transition-colors duration-300 ${i < step ? "bg-blue-600" : i === step ? "bg-blue-400" : "bg-gray-300"}`}
              />
            ))}
          </div>
        </div>

        {editing && (
          <div className="mx-6 mt-5 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 text-sm text-amber-800">
            You are editing your earlier application. Submitting will save your changes over it.
          </div>
        )}

        {/* Step content */}
        <div className="p-6">{renderStep()}</div>

        {/* Navigation */}
        <div className="px-6 pb-6 flex gap-3">
          {step > 0 && (
            <button type="button" onClick={() => setStep(s => s - 1)}
              className="flex-1 border border-gray-300 text-gray-700 py-3 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors">
              ← Back
            </button>
          )}
          {step < STEPS.length - 1 ? (
            <button type="button" onClick={handleNext} disabled={!canNext() || checking}
              className="flex-1 bg-blue-600 text-white py-3 rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors disabled:bg-gray-300 disabled:cursor-not-allowed">
              {checking ? "Checking…" : "Next →"}
            </button>
          ) : (
            <button type="button" onClick={handleSubmit} disabled={loading || !signature}
              title={!signature ? "Please sign before submitting" : undefined}
              className="flex-1 bg-blue-600 text-white py-3 rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors disabled:bg-gray-400 disabled:cursor-not-allowed">
              {loading ? "Submitting…" : !signature ? "Sign to Submit" : editing ? "Save Changes" : "Submit Application"}
            </button>
          )}
        </div>

      </div>

      {cropping && original && (
        <PhotoCropper src={original} onCancel={() => setCropping(false)} onDone={handleCropped} />
      )}

      {conflict && <ConflictDialog conflict={conflict} onClose={() => setConflict(null)} />}

      {found && (
        <DuplicateDialog
          name={found.full_name}
          onEdit={editPrevious}
          onKeep={() => { setFound(null); setKeptOriginal(true); }}
        />
      )}
    </div>
  );
}