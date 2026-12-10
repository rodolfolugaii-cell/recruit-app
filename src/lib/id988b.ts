/**
 * id988b.ts — the ID 988B application for employment of a domestic helper.
 *
 * ── The sheets ──────────────────────────────────────────────────────────────
 * Booklet imposition like ID 407, not reading order like ID 988A:
 *
 *   sheet 1  =  form page 4 (left)  |  form page 1 (right)
 *   sheet 2  =  form page 2 (left)  |  form page 3 (right)
 *
 * Form page 4 is the Statement of Purpose — printed matter with nothing to
 * fill in — so no field is declared for it. The scan measures 1222 x 838 pt,
 * the same as ID 988A.
 *
 * ── Whose form this is ──────────────────────────────────────────────────────
 * ID 988A is completed by the helper; this one is completed by the EMPLOYER.
 * That inverts where the values come from: the employer record fills most of
 * it, and the helper contributes little more than her name.
 *
 * The employer signs and dates every page by hand: the agency posts them the
 * printed form, they sign it and post it back, and the overlay is printed onto
 * that same sheet. So there are no signature boxes here, and the date lines
 * print blank unless a recruiter types a date on the sheet.
 *
 * ── Where these coordinates came from ───────────────────────────────────────
 * The same measuring as ID 988A: the embedded JPEG was decoded, every tick box
 * found by flood-filling the white square inside its border, and the text lines
 * read off magnified grids. Tick boxes are exact; lines are close. Nudge them
 * in PDF Mapper.
 *
 * What the app has never collected — the employer's own date of birth, HKID,
 * travel document, household income, bedroom count, and the names of household
 * members — is left blank for a recruiter to type onto the sheet.
 */

import type { FieldValues } from "./pdfDraw";
import type { Contract } from "./contracts";
import type { Employer } from "./employers";
import type { FieldDef, FormSection } from "./pdfForms";
import { splitName, type Id988aApplicant } from "./id988a";
import { combCellFields, combCellId, combCellPosition, type CombSpec } from "./pdfCombs";

/** Measured from the supplied scan. */
export const ID988B_PAGE_W = 1222;
export const ID988B_PAGE_H = 838;

/** Free text that runs over a run of ruled lines. */
export const ID988B_PARAGRAPHS: string[][] = [
  ["id988b_residential_1",    "id988b_residential_2",    "id988b_residential_3"],
  ["id988b_correspondence_1", "id988b_correspondence_2", "id988b_correspondence_3"],
];

/**
 * A dd / mm / yyyy date boxed a digit at a time, as on ID 988A: 2 + 2 + 4
 * cells, each part a comb of its own so a day typed on the sheet can never run
 * into the month. The part ids are the ones the single-box trio used, so
 * values typed before carry over, and a box already placed for a part is split
 * into its cells until those are placed. The cell sizes share the old boxes'
 * widths (30, 30 and 44pt) between their digits.
 */
const dateCombs = (
  prefix: string, label: string, page: number, y: number, ddX: number, mmX: number, yyyyX: number,
): CombSpec[] => [
  { base: `${prefix}_dd`,   label: `${label} — dd`,   page, x: ddX,   y, w: 15, h: 14, pitch: 15, count: 2 },
  { base: `${prefix}_mm`,   label: `${label} — mm`,   page, x: mmX,   y, w: 15, h: 14, pitch: 15, count: 2 },
  { base: `${prefix}_yyyy`, label: `${label} — yyyy`, page, x: yyyyX, y, w: 11, h: 14, pitch: 11, count: 4 },
];

/** Where the two page-2 tables' rows sit; measured off the first row. */
const memberRowY = (n: number) => parseFloat((406 + (n - 1) * 26.5).toFixed(1));
const helperRowY = (n: number) => parseFloat((605 + (n - 1) * 27).toFixed(1));

/**
 * Every HKID number on this form is printed as a row of little squares, one
 * per character, as on ID 988A — the employer's, the helper being replaced,
 * and one per row of both page-2 tables. Eight boxes each (the longest HKID
 * is two letters and six digits), filled from the first; a check digit, where
 * the form asks for one, keeps its own box.
 *
 * Each was once a single box. One already placed is split into its eight
 * cells until they are placed (cellsFromBaseBoxes), so the figures here are
 * only the start when nothing was placed at all: the old box's position, its
 * width shared eight ways. If the printed count differs, add or remove boxes
 * in PDF Mapper — the number fills whatever is placed.
 */
const hkidComb = (
  base: string, label: string, page: number, x: number, y: number, oldW: number,
): CombSpec => {
  const cell = parseFloat((oldW / 8).toFixed(1));
  return { base, label, page, x, y, w: cell, h: 14, pitch: cell, count: 8 };
};

/**
 * The contact block on form page 1 is boxed a character per square too, as on
 * ID 988A: Contact telephone 12, Ext. 4, Fax 8, Home telephone 12, E-mail 30.
 * Those counts are a starting point, not measured — adjust them in PDF Mapper.
 * Each was once a single box and is split the same way as the HKIDs.
 */
const contactComb = (base: string, label: string, x: number, y: number, count: number): CombSpec =>
  ({ base, label, page: 1, x, y, w: 12, h: 14, pitch: 13, count });

export const ID988B_COMBS: CombSpec[] = [
  ...dateCombs("id988b_dob",         "Employer — Date of birth", 1, 236, 878, 915, 952),
  ...dateCombs("id988b_termination", "Date of termination",      1, 668, 995, 1038, 1085),
  contactComb("id988b_contact_tel", "Contact telephone no.",  750, 425, 12),
  contactComb("id988b_contact_ext", "Ext.",                   950, 425, 4),
  contactComb("id988b_fax",         "Fax no.",               1010, 425, 8),
  contactComb("id988b_home_tel",    "Home telephone no.",     750, 455, 12),
  contactComb("id988b_email",       "E-mail address",         750, 484, 30),
  hkidComb("id988b_hkid",          "Employer — HKID no.",          1, 800, 266, 88),
  hkidComb("id988b_replaced_hkid", "Helper being replaced — HKID", 1, 990, 645, 128),
  ...[1, 2, 3, 4, 5].map(n =>
    hkidComb(`id988b_member${n}_hkid`, `Household member ${n} — HKID`, 2, 445, memberRowY(n), 116)),
  ...[1, 2, 3].map(n =>
    hkidComb(`id988b_helper${n}_hkid`, `Current helper ${n} — HKID`, 2, 250, helperRowY(n), 92)),
];

/** Every cell of the named comb, as fields the mapper can place. */
const combFields = (base: string): FieldDef[] => {
  const spec = ID988B_COMBS.find(c => c.base === base);
  if (!spec) throw new Error(`No comb declared for ${base}`);
  return combCellFields(spec);
};

/** The dd, mm and yyyy cells of a date declared with dateCombs. */
const dateCombFields = (prefix: string): FieldDef[] => [
  ...combFields(`${prefix}_dd`),
  ...combFields(`${prefix}_mm`),
  ...combFields(`${prefix}_yyyy`),
];

/** One row of the household-members table on form page 2. */
const memberRow = (n: number): FieldDef[] => [
  { id: `id988b_member${n}_name`,  label: `Household member ${n} — Name`,         type: "text", defaultW: 80  },
  { id: `id988b_member${n}_yob`,   label: `Household member ${n} — Year of birth`, type: "text", defaultW: 80  },
  { id: `id988b_member${n}_rel`,   label: `Household member ${n} — Relationship`,  type: "text", defaultW: 128 },
  ...combFields(`id988b_member${n}_hkid`),
  { id: `id988b_member${n}_check`, label: `Household member ${n} — HKID check`,    type: "text", defaultW: 16  },
];

/** One row of the "helpers currently employed" table on form page 2. */
const currentHelperRow = (n: number): FieldDef[] => [
  { id: `id988b_helper${n}_name`,     label: `Current helper ${n} — Name`,     type: "text", defaultW: 160 },
  ...combFields(`id988b_helper${n}_hkid`),
  { id: `id988b_helper${n}_until`,    label: `Current helper ${n} — Until`,    type: "text", defaultW: 122 },
  { id: `id988b_helper${n}_employer`, label: `Current helper ${n} — Employer`, type: "text", defaultW: 84  },
];

export const ID988B_SECTIONS: FormSection[] = [
  {
    title: "Employer & helper (form page 1)", page: 1,
    fields: [
      { id: "id988b_name_chinese", label: "Employer — Name in Chinese",     type: "text", defaultW: 360 },
      { id: "id988b_surname",      label: "Employer — Surname in English",  type: "text", defaultW: 460 },
      { id: "id988b_given_names",  label: "Employer — Given names",         type: "text", defaultW: 460 },
      { id: "id988b_sex_male",     label: "Employer — Sex Male",            type: "checkbox" },
      { id: "id988b_sex_female",   label: "Employer — Sex Female",          type: "checkbox" },
      ...dateCombFields("id988b_dob"),
      ...combFields("id988b_hkid"),
      { id: "id988b_hkid_check",  label: "Employer — HKID check",     type: "text", defaultW: 18 },
      { id: "id988b_nationality", label: "Employer — Nationality",    type: "text", defaultW: 68 },
      { id: "id988b_occupation",  label: "Employer — Occupation",     type: "text", defaultW: 88 },
      { id: "id988b_travel_doc_held", label: "Employer — Travel document held", type: "text", defaultW: 170 },
      { id: "id988b_travel_doc_no",   label: "Employer — Travel document no.",  type: "text", defaultW: 155 },

      { id: "id988b_residential_1", label: "Residential address (line 1)", type: "text", defaultW: 240 },
      { id: "id988b_residential_2", label: "Residential address (line 2)", type: "text", defaultW: 240 },
      { id: "id988b_residential_3", label: "Residential address (line 3)", type: "text", defaultW: 240 },
      { id: "id988b_correspondence_1", label: "Correspondence address (line 1)", type: "text", defaultW: 240 },
      { id: "id988b_correspondence_2", label: "Correspondence address (line 2)", type: "text", defaultW: 240 },
      { id: "id988b_correspondence_3", label: "Correspondence address (line 3)", type: "text", defaultW: 240 },

      // One box per character, like ID 988A's contact block
      ...combFields("id988b_contact_tel"),
      ...combFields("id988b_contact_ext"),
      ...combFields("id988b_fax"),
      ...combFields("id988b_home_tel"),
      ...combFields("id988b_email"),

      { id: "id988b_helper_name",     label: "Name of the Helper",            type: "text", defaultW: 410 },
      { id: "id988b_helper_ref",      label: "Helper's application ref. no.", type: "text", defaultW: 145 },
      { id: "id988b_relationship",    label: "Relationship with the Helper",  type: "text", defaultW: 52  },

      { id: "id988b_emp_first",       label: "First Time Employment",         type: "checkbox" },
      { id: "id988b_emp_renewal",     label: "Contract Renewal, Same Helper", type: "checkbox" },
      { id: "id988b_emp_replacement", label: "Replacement",                   type: "checkbox" },
      { id: "id988b_emp_additional",  label: "Additional",                    type: "checkbox" },

      { id: "id988b_replaced_name",  label: "Helper being replaced — Name",  type: "text", defaultW: 205 },
      ...combFields("id988b_replaced_hkid"),
      { id: "id988b_replaced_check", label: "Helper being replaced — check", type: "text", defaultW: 18  },
      ...dateCombFields("id988b_termination"),

      { id: "id988b_p1_date", label: "P1 Date",      type: "date",      defaultW: 130 },
    ],
  },
  {
    title: "Home leave & household (form page 2)", page: 2,
    fields: [
      { id: "id988b_leave_before", label: "Home leave — take before new contract", type: "checkbox" },
      { id: "id988b_leave_defer",  label: "Home leave — defer up to one year",     type: "checkbox" },
      { id: "id988b_leave_reason", label: "Home leave — reason for deferring",     type: "text", defaultW: 240 },

      { id: "id988b_income_yes", label: "Household income — Yes", type: "checkbox" },
      { id: "id988b_income_no",  label: "Household income — No",  type: "checkbox" },
      { id: "id988b_income",     label: "Monthly household income (HK$)", type: "text", defaultW: 120 },
      { id: "id988b_bedrooms",   label: "Number of bedroom(s)",           type: "text", defaultW: 40  },
      { id: "id988b_servant_room_yes", label: "Separate servant room — Yes", type: "checkbox" },
      { id: "id988b_servant_room_no",  label: "Separate servant room — No",  type: "checkbox" },

      ...memberRow(1), ...memberRow(2), ...memberRow(3), ...memberRow(4), ...memberRow(5),
      ...currentHelperRow(1), ...currentHelperRow(2), ...currentHelperRow(3),

      { id: "id988b_p2_date", label: "P2 Date",      type: "date",      defaultW: 80  },
    ],
  },
  {
    title: "Declaration & undertaking (form page 3)", page: 2,
    fields: [
      { id: "id988b_place_of_origin", label: "Helper's place of origin", type: "text", defaultW: 122 },
      { id: "id988b_contract_no_zh",  label: "D.H. Contract No. (Chinese line)", type: "text", defaultW: 135 },
      { id: "id988b_contract_no_en",  label: "D.H. Contract No. (English line)", type: "text", defaultW: 95  },
      { id: "id988b_p3_date", label: "P3 Date",      type: "date",      defaultW: 100 },
    ],
  },
];

/** Measured starting positions. Tick boxes exact, text lines close. */
export const ID988B_DEFAULT_POSITIONS: Record<string, { page: number; x: number; y: number }> = {
  // ── form page 1 (sheet 1, right half) ──
  id988b_name_chinese: { page: 1, x: 830, y: 172 },
  id988b_surname:      { page: 1, x: 730, y: 192 },
  id988b_given_names:  { page: 1, x: 730, y: 213 },
  id988b_sex_male:     { page: 1, x: 709, y: 242 },
  id988b_sex_female:   { page: 1, x: 760, y: 242 },
  // Date of birth cells come from ID988B_COMBS
  // HKID number cells come from ID988B_COMBS, below
  id988b_hkid_check:   { page: 1, x: 900, y: 266 },
  id988b_nationality:  { page: 1, x: 985, y: 266 },
  id988b_occupation:   { page: 1, x: 1105, y: 266 },
  id988b_travel_doc_held: { page: 1, x: 750, y: 300 },
  id988b_travel_doc_no:   { page: 1, x: 1040, y: 300 },

  id988b_residential_1: { page: 1, x: 660, y: 345 },
  id988b_residential_2: { page: 1, x: 660, y: 368 },
  id988b_residential_3: { page: 1, x: 660, y: 391 },
  id988b_correspondence_1: { page: 1, x: 955, y: 345 },
  id988b_correspondence_2: { page: 1, x: 955, y: 368 },
  id988b_correspondence_3: { page: 1, x: 955, y: 391 },

  // Telephone, Ext., Fax, Home telephone and E-mail cells come from ID988B_COMBS

  id988b_helper_name:  { page: 1, x: 780, y: 528 },
  id988b_helper_ref:   { page: 1, x: 830, y: 555 },
  id988b_relationship: { page: 1, x: 1140, y: 555 },

  id988b_emp_first:       { page: 1, x: 679, y: 586 },
  id988b_emp_renewal:     { page: 1, x: 679, y: 602 },
  id988b_emp_replacement: { page: 1, x: 679, y: 621 },
  id988b_emp_additional:  { page: 1, x: 679, y: 694 },

  id988b_replaced_name:  { page: 1, x: 990, y: 620 },
  id988b_replaced_check: { page: 1, x: 1135, y: 645 },
  // Date of termination cells come from ID988B_COMBS

  id988b_p1_date: { page: 1, x: 845, y: 762 },

  // ── form page 2 (sheet 2, left half) ──
  id988b_leave_before: { page: 2, x: 85, y: 100 },
  id988b_leave_defer:  { page: 2, x: 85, y: 125 },
  id988b_leave_reason: { page: 2, x: 330, y: 122 },

  id988b_income_yes: { page: 2, x: 65, y: 263 },
  id988b_income_no:  { page: 2, x: 65, y: 292 },
  id988b_income:     { page: 2, x: 260, y: 274 },
  id988b_bedrooms:   { page: 2, x: 218, y: 318 },
  id988b_servant_room_yes: { page: 2, x: 336, y: 320 },
  id988b_servant_room_no:  { page: 2, x: 405, y: 320 },

  id988b_p2_date: { page: 2, x: 310, y: 782 },

  // ── form page 3 (sheet 2, right half) ──
  id988b_place_of_origin: { page: 2, x: 810, y: 206 },
  id988b_contract_no_zh:  { page: 2, x: 950, y: 302 },
  id988b_contract_no_en:  { page: 2, x: 905, y: 344 },
  id988b_p3_date: { page: 2, x: 690, y: 752 },
};

// The two tables step down evenly; measured header and first-row positions.
// Their HKID columns are combs, placed with the others below.
const MEMBER_COLS: Record<string, number> = {
  name: 140, yob: 225, rel: 310, check: 570,
};
for (let n = 1; n <= 5; n++) {
  Object.entries(MEMBER_COLS).forEach(([col, x]) => {
    ID988B_DEFAULT_POSITIONS[`id988b_member${n}_${col}`] = { page: 2, x, y: memberRowY(n) };
  });
}
const HELPER_COLS: Record<string, number> = {
  name: 75, until: 350, employer: 520,
};
for (let n = 1; n <= 3; n++) {
  Object.entries(HELPER_COLS).forEach(([col, x]) => {
    ID988B_DEFAULT_POSITIONS[`id988b_helper${n}_${col}`] = { page: 2, x, y: helperRowY(n) };
  });
}

// Each HKID cell starts on its own square, stepping across by the comb's pitch
ID988B_COMBS.forEach(spec => {
  for (let n = 1; n <= spec.count; n++) {
    ID988B_DEFAULT_POSITIONS[combCellId(spec.base, n)] = combCellPosition(spec, n);
  }
});

/**
 * Build the field-value map.
 *
 * The employer record carries most of this. Their own particulars — date of
 * birth, HKID, travel document, household income and the people living with
 * them — have never been asked for anywhere in the app, so those stay blank
 * rather than being invented.
 */
export function buildId988bValues(
  applicant: Id988aApplicant,
  employer: Employer | null,
  contract: Contract | null,
): FieldValues {
  const ed    = employer?.employer_data ?? {};
  const terms = contract?.terms ?? {};
  const name  = splitName(employer?.name);
  const residence = ed.residenceAddress || employer?.address || "";

  // Clause 2 of the contract says which kind of employment this is
  const clause = terms.clause2;

  return {
    // The employer record holds one name, so it is split the way the form asks
    id988b_surname:     name.surname,
    id988b_given_names: name.given,

    id988b_residential_1:    residence,
    id988b_correspondence_1: employer?.address && employer.address !== residence
      ? employer.address : "",

    // Digits only (and a leading +): a box per character, none spent on a dash
    id988b_contact_tel: (employer?.phone ?? "").replace(/[^\d+]/g, ""),
    id988b_email:       employer?.email ?? "",

    id988b_helper_name:  applicant.full_name ?? "",
    id988b_relationship: employer ? "Employer" : "",

    id988b_emp_first:       clause === "A",
    id988b_emp_renewal:     clause === "B",
    id988b_emp_replacement: false,
    id988b_emp_additional:  false,

    // The only household fact the app actually holds
    id988b_servant_room_yes: ed.servantRoom === "Yes",
    id988b_servant_room_no:  ed.servantRoom === "No",

    id988b_place_of_origin: terms.placeOfOrigin ?? applicant.nationality ?? "",
    id988b_contract_no_zh:  terms.contractNo ?? "",
    id988b_contract_no_en:  terms.contractNo ?? "",

    // Dated by the employer, by hand, when they sign the printed form
    id988b_p1_date: "",
    id988b_p2_date: "",
    id988b_p3_date: "",
  };
}

/** What is still missing before this form can be filed. */
export function id988bGaps(
  applicant: Id988aApplicant,
  employer: Employer | null,
  contract: Contract | null,
): string[] {
  const ed = employer?.employer_data ?? {};
  const gaps: string[] = [];
  if (!employer)                    gaps.push("no employer assigned");
  if (!employer?.name)              gaps.push("employer's name");
  if (!(ed.residenceAddress || employer?.address)) gaps.push("residential address");
  if (!employer?.phone)             gaps.push("contact telephone");
  if (!applicant.full_name)         gaps.push("helper's name");
  if (!contract?.terms?.contractNo) gaps.push("D. H. Contract No.");
  if (!ed.servantRoom)              gaps.push("separate servant room");
  // Never captured anywhere in the app — always typed onto the sheet
  gaps.push("employer's HKID, date of birth, household income and members (typed on the sheet)");
  return gaps;
}
