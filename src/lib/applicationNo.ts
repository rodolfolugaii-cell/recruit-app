/**
 * applicationNo.ts — the Application No. on the biodata.
 *
 * Unless a recruiter has typed one, it is the first eight characters of the
 * record's id in capitals, e.g. 3F9A1C2E — what every biodata has always
 * printed. A typed number replaces it everywhere: the biodata view, the agency
 * PDF's Application No. box and the general biodata's Ref. No.
 *
 * The typed value lives in form_data.applicationNo rather than its own column.
 * When an applicant edits her application from /apply, update_my_application
 * MERGES form_data, and the apply form never sends this key, so her edit
 * cannot wipe out the recruiter's number.
 */

/** The number a record gets when nobody has typed one. */
export function defaultApplicationNo(id: string | null | undefined): string {
  return (id ?? "").substring(0, 8).toUpperCase();
}

/** The number to show and print: the typed one, else the default. */
export function applicationNoOf(ap: {
  id?: string | null;
  form_data?: { applicationNo?: string } | null;
}): string {
  return ap.form_data?.applicationNo?.trim() || defaultApplicationNo(ap.id);
}
