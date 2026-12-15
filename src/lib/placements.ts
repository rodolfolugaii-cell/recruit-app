/**
 * placements.ts — helper ⇄ contract ⇄ employer, kept in step.
 *
 * A contract ties one helper to one employer, so the three are deleted, and
 * brought back, together:
 *
 *   Contract to the Trash   its helper becomes Unassigned. When it was the
 *                           employer's last contract, the employer goes to the
 *                           Trash with it, and any helper still placed with
 *                           that employer becomes Unassigned too.
 *   Employer to the Trash   every contract it has goes with it, and every
 *                           helper placed with it becomes Unassigned.
 *   Helper taken off an     (the ✕ on the Employers branch, or a different
 *   employer                employer picked) their contract with it goes to
 *                           the Trash, which, as above, can take the employer.
 *
 * Everything moved in one go is stamped with the same deleted_at, and that
 * stamp is the group: the Trash page restores a group, or deletes it for good,
 * as one (trashGroup). Restoring puts each helper on a restored contract back
 * with its employer.
 *
 * Unassigning clears applicants.employer_id for real, so For Review shows the
 * helper as Unassigned and a new placement can start. Employers trashed before
 * this module kept their helpers' links instead; those still reconnect on
 * restore, as they always did.
 *
 * This runs in the browser as several requests, in an order where stopping
 * part-way leaves nothing pointing at a missing record. A failure is reported,
 * and doing the same action again finishes the rest.
 */

import { supabase } from "./supabase";
import { invalidatePaged } from "./pagedCache";
import { contractSetupHint, needsContractTrashMigration, type Contract } from "./contracts";
import { employerSetupHint, type Employer } from "./employers";

/* ── Data the planner works from ───────────────────────────────────────────── */

interface LiveContract { id: string; applicant_id: string; employer_id: string | null }
interface AssignedHelper { id: string; full_name: string; employer_id: string }

/** What a move to the Trash will do, worked out before anything is written. */
export interface TrashPlan {
  /** One stamp for everything below — it is what groups them in the Trash */
  at: string;
  contracts: { id: string; helperId: string; helperName: string; employerName: string | null }[];
  employers: { id: string; name: string }[];
  /** Helpers whose employer is cleared, with their names for the confirm text */
  unassign: { id: string; name: string }[];
}

const TRASH_HINT =
  "Moving contracts and employers to the Trash needs the database updates in " +
  "supabase/migrations/ (20261031000300_employer_trash.sql and 20261215000200_contract_trash.sql).";

function readable(message: string): string {
  if (needsContractTrashMigration(message)) return TRASH_HINT;
  return contractSetupHint(message) ?? employerSetupHint(message) ?? message;
}

async function loadLive() {
  const [c, e, a] = await Promise.all([
    supabase.from("contracts").select("id, applicant_id, employer_id").is("deleted_at", null),
    supabase.from("employers").select("id, name").is("deleted_at", null),
    supabase.from("applicants").select("id, full_name, employer_id").not("employer_id", "is", null),
  ]);
  const failed = c.error ?? e.error ?? a.error;
  if (failed) throw new Error(readable(failed.message));
  return {
    contracts: (c.data ?? []) as LiveContract[],
    employers: new Map(((e.data ?? []) as { id: string; name: string }[]).map(x => [x.id, x.name])),
    assigned:  (a.data ?? []) as AssignedHelper[],
  };
}

/**
 * Follow the links out from a starting set until nothing more is pulled in.
 *
 *   start.contractIds   contracts being deleted
 *   start.employerIds   employers being deleted
 *   start.helper        a helper leaving their employer: every contract of
 *                       theirs not with `keep` goes (keep = the employer they
 *                       move to, or null when they are just unassigned)
 */
async function plan(start: {
  contractIds?: string[];
  employerIds?: string[];
  helper?: { id: string; keep: string | null };
}): Promise<TrashPlan> {
  const live = await loadLive();
  const contracts = new Set(start.contractIds ?? []);
  const employers = new Set((start.employerIds ?? []).filter(id => live.employers.has(id)));
  const unassign  = new Set<string>();

  if (start.helper) {
    const { id, keep } = start.helper;
    live.contracts
      .filter(c => c.applicant_id === id && c.employer_id !== keep)
      .forEach(c => contracts.add(c.id));
    if (keep === null) unassign.add(id);
  }

  // Each pass can only add, and there are finitely many rows, so this ends
  for (let changed = true; changed; ) {
    changed = false;
    for (const empId of employers) {
      for (const c of live.contracts) {
        if (c.employer_id === empId && !contracts.has(c.id)) { contracts.add(c.id); changed = true; }
      }
      for (const h of live.assigned) {
        if (h.employer_id === empId && !unassign.has(h.id)) { unassign.add(h.id); changed = true; }
      }
    }
    for (const c of live.contracts) {
      if (!contracts.has(c.id)) continue;
      // The helper on a deleted contract is no longer placed with that employer
      const h = live.assigned.find(x => x.id === c.applicant_id);
      if (h && h.employer_id === c.employer_id && !unassign.has(h.id) && h.id !== start.helper?.id) {
        unassign.add(h.id); changed = true;
      }
      // An employer goes with its last contract
      const empId = c.employer_id;
      if (empId && live.employers.has(empId) && !employers.has(empId)) {
        const othersLeft = live.contracts.some(o => o.employer_id === empId && !contracts.has(o.id));
        if (!othersLeft) { employers.add(empId); changed = true; }
      }
    }
  }

  const contractRows = live.contracts.filter(c => contracts.has(c.id));
  // Names of helpers on those contracts who are not currently assigned anywhere
  const nameIds = contractRows.map(c => c.applicant_id).filter(id => !live.assigned.some(h => h.id === id));
  const extraNames = new Map<string, string>();
  if (nameIds.length) {
    const { data } = await supabase.from("applicants").select("id, full_name").in("id", [...new Set(nameIds)]);
    ((data ?? []) as { id: string; full_name: string }[]).forEach(x => extraNames.set(x.id, x.full_name));
  }
  const nameOf = (id: string) =>
    live.assigned.find(h => h.id === id)?.full_name ?? extraNames.get(id) ?? "A helper";

  return {
    at: new Date().toISOString(),
    contracts: contractRows.map(c => ({
      id: c.id,
      helperId: c.applicant_id,
      helperName: nameOf(c.applicant_id),
      employerName: c.employer_id ? live.employers.get(c.employer_id) ?? null : null,
    })),
    employers: [...employers].map(id => ({ id, name: live.employers.get(id) ?? "An employer" })),
    unassign: [...unassign].map(id => ({ id, name: nameOf(id) })),
  };
}

/* ── Planning, one per action ──────────────────────────────────────────────── */

export const planContractTrash = (contractId: string) => plan({ contractIds: [contractId] });
export const planEmployerTrash = (employerId: string) => plan({ employerIds: [employerId] });
/** A helper moving to `toEmployerId`, or becoming Unassigned when it is null. */
export const planHelperMove = (helperId: string, toEmployerId: string | null) =>
  plan({ helper: { id: helperId, keep: toEmployerId } });

/** True when the plan touches nothing beyond the helper's own employer field. */
export function planIsQuiet(p: TrashPlan): boolean {
  return !p.contracts.length && !p.employers.length;
}

const list = (names: string[]) =>
  names.length <= 1 ? names.join("")
  : names.length <= 4 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
  : `${names.slice(0, 3).join(", ")} and ${names.length - 3} others`;

/**
 * The knock-on effects, one line each, for a confirm dialog. `skip` leaves out
 * the record the user is acting on, which the dialog's first line names.
 */
export function describePlan(
  p: TrashPlan,
  skip: { contractId?: string; employerId?: string; helperId?: string } = {},
): string[] {
  const lines: string[] = [];
  const contracts = p.contracts.filter(c => c.id !== skip.contractId);
  if (contracts.length === 1) {
    const c = contracts[0];
    lines.push(`${c.helperName}'s contract${c.employerName ? ` with ${c.employerName}` : ""} goes to the Trash.`);
  } else if (contracts.length > 1) {
    lines.push(`${contracts.length} contracts go to the Trash: ${list(contracts.map(c => c.helperName))}.`);
  }
  const employers = p.employers.filter(e => e.id !== skip.employerId);
  employers.forEach(e => lines.push(`${e.name} has no other contracts, so it goes to the Trash too.`));
  const helpers = p.unassign.filter(h => h.id !== skip.helperId);
  if (helpers.length) {
    lines.push(`${list(helpers.map(h => h.name))} ${helpers.length === 1 ? "becomes" : "become"} Unassigned.`);
  }
  if (contracts.length || employers.length) {
    lines.push("Restoring from the Trash brings these back together.");
  }
  return lines;
}

/* ── Doing it ──────────────────────────────────────────────────────────────── */

async function stamp(table: "contracts" | "employers", ids: string[], at: string | null) {
  if (!ids.length) return;
  const { error } = await supabase.from(table).update({ deleted_at: at }).in("id", ids);
  if (error) throw new Error(readable(error.message));
}

/**
 * Carry out a plan. `move` places the helper with their new employer at the
 * end — after the old contract is gone, so they are never on two at once.
 */
export async function applyPlan(p: TrashPlan, move?: { helperId: string; employerId: string }): Promise<void> {
  await stamp("contracts", p.contracts.map(c => c.id), p.at);
  await stamp("employers", p.employers.map(e => e.id), p.at);
  if (p.unassign.length) {
    const { error } = await supabase.from("applicants")
      .update({ employer_id: null }).in("id", p.unassign.map(h => h.id));
    if (error) throw new Error(readable(error.message));
  }
  if (move) {
    const { error } = await supabase.from("applicants")
      .update({ employer_id: move.employerId }).eq("id", move.helperId);
    if (error) throw new Error(readable(error.message));
  }
  invalidatePaged("applicants:");   // the boards' employer badges
}

/** Plan and carry out a helper's move, with no questions asked. */
export async function moveHelper(helperId: string, toEmployerId: string | null): Promise<TrashPlan> {
  const p = await planHelperMove(helperId, toEmployerId);
  await applyPlan(p, toEmployerId ? { helperId, employerId: toEmployerId } : undefined);
  return p;
}

/**
 * Ask before a helper's move, when it takes anything else with it, then make
 * it. Returns false when the user said no. `question` heads the dialog.
 */
export async function confirmAndMoveHelper(
  helperId: string, toEmployerId: string | null, question: string,
): Promise<boolean> {
  const p = await planHelperMove(helperId, toEmployerId);
  if (!planIsQuiet(p)) {
    const lines = describePlan(p, { helperId });
    if (!confirm(`${question}\n\n${lines.map(l => `• ${l}`).join("\n")}`)) return false;
  }
  await applyPlan(p, toEmployerId ? { helperId, employerId: toEmployerId } : undefined);
  return true;
}

/* ── The Trash page: groups ────────────────────────────────────────────────── */

/** A Trash page's rows: any contract and employer shape, extra fields kept. */
export interface TrashGroup<C extends Contract = Contract, E extends Employer = Employer> {
  contracts: C[];
  employers: E[];
}

const sameStamp = (a?: string | null, b?: string | null) =>
  !!a && !!b && Date.parse(a) === Date.parse(b);

/**
 * Everything that has to come back, or go for good, with one Trash item: what
 * was trashed in the same go, plus, for a contract whose employer is also in
 * the Trash, that employer and what went with it (a contract cannot come back
 * to an employer that is not there).
 */
export function trashGroup<C extends Contract, E extends Employer>(
  item: { kind: "contract" | "employer"; id: string },
  contracts: C[],
  employers: E[],
): TrashGroup<C, E> {
  const cs = new Set<string>();
  const es = new Set<string>();
  const stamps: string[] = [];
  const addStamp = (at?: string | null) => {
    if (!at || stamps.some(s => sameStamp(s, at))) return;
    stamps.push(at);
  };
  if (item.kind === "contract") {
    cs.add(item.id);
    addStamp(contracts.find(c => c.id === item.id)?.deleted_at);
  } else {
    es.add(item.id);
    addStamp(employers.find(e => e.id === item.id)?.deleted_at);
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of contracts) {
      if (!cs.has(c.id) && stamps.some(s => sameStamp(s, c.deleted_at))) { cs.add(c.id); changed = true; }
    }
    for (const e of employers) {
      if (!es.has(e.id) && stamps.some(s => sameStamp(s, e.deleted_at))) { es.add(e.id); changed = true; }
    }
    for (const c of contracts) {
      if (!cs.has(c.id) || !c.employer_id) continue;
      const emp = employers.find(e => e.id === c.employer_id);
      if (emp && !es.has(emp.id)) { es.add(emp.id); addStamp(emp.deleted_at); changed = true; }
    }
  }
  return {
    contracts: contracts.filter(c => cs.has(c.id)),
    employers: employers.filter(e => es.has(e.id)),
  };
}

/**
 * For erasing a group: also every other trashed contract of its employers,
 * since a contract is meaningless without the employer it was made with.
 */
export function purgeSet<C extends Contract, E extends Employer>(
  group: TrashGroup<C, E>, contracts: C[],
): TrashGroup<C, E> {
  const empIds = new Set(group.employers.map(e => e.id));
  const ids = new Set(group.contracts.map(c => c.id));
  return {
    employers: group.employers,
    contracts: contracts.filter(c => ids.has(c.id) || (!!c.employer_id && empIds.has(c.employer_id))),
  };
}

/** Everything else in a group, one line, for the Trash page's dialogs. */
export function describeGroup<C extends Contract, E extends Employer>(
  g: TrashGroup<C, E>, skip: { contractId?: string; employerId?: string },
  helperName: (c: C) => string,
): string {
  const parts: string[] = [];
  const emps = g.employers.filter(e => e.id !== skip.employerId);
  if (emps.length) parts.push(`the employer${emps.length === 1 ? "" : "s"} ${list(emps.map(e => e.name))}`);
  const cs = g.contracts.filter(c => c.id !== skip.contractId);
  if (cs.length === 1) parts.push(`${helperName(cs[0])}'s contract`);
  else if (cs.length > 1) parts.push(`${cs.length} contracts (${list(cs.map(helperName))})`);
  return list(parts);
}

/**
 * Bring a group back: employers first, so no restored contract ever points at
 * one still in the Trash, then the contracts, then each contract's helper back
 * with its employer.
 *
 * Refuses, before writing anything, when a helper on one of the contracts has
 * since been placed with a different employer.
 */
export async function restoreGroup(g: TrashGroup): Promise<void> {
  const helperIds = [...new Set(g.contracts.map(c => c.applicant_id))];
  const { data: hs, error: hErr } = helperIds.length
    ? await supabase.from("applicants").select("id, full_name, employer_id").in("id", helperIds)
    : { data: [], error: null };
  if (hErr) throw new Error(readable(hErr.message));
  const helpers = (hs ?? []) as { id: string; full_name: string; employer_id: string | null }[];

  const elsewhere = helpers.filter(h => {
    const c = g.contracts.find(x => x.applicant_id === h.id);
    return h.employer_id && c?.employer_id && h.employer_id !== c.employer_id;
  });
  if (elsewhere.length) {
    const { data: le } = await supabase.from("employers").select("id, name")
      .in("id", elsewhere.map(h => h.employer_id as string)).is("deleted_at", null);
    const liveNames = new Map(((le ?? []) as { id: string; name: string }[]).map(e => [e.id, e.name]));
    const blocking = elsewhere.filter(h => liveNames.has(h.employer_id as string));
    if (blocking.length) {
      throw new Error(blocking.map(h =>
        `${h.full_name} is now placed with ${liveNames.get(h.employer_id as string)}.`).join("\n") +
        "\n\nRemove them from that employer first, then restore.");
    }
  }

  for (const e of g.employers) {
    const { error } = await supabase.from("employers").update({ deleted_at: null }).eq("id", e.id);
    if (error) {
      // IDs only have to be unique among live employers, so one may have been
      // re-used while this employer sat in the Trash
      throw new Error(/employers_employer_code_idx|duplicate key/i.test(error.message)
        ? `Another employer is now using the ID ${e.employer_code}. Change that employer's ID first, then restore this one.`
        : readable(error.message));
    }
  }
  await stamp("contracts", g.contracts.map(c => c.id), null);
  for (const c of g.contracts) {
    if (!c.employer_id) continue;
    const h = helpers.find(x => x.id === c.applicant_id);
    if (!h || h.employer_id === c.employer_id) continue;
    const { error } = await supabase.from("applicants").update({ employer_id: c.employer_id }).eq("id", h.id);
    if (error) throw new Error(readable(error.message));
  }
  invalidatePaged("applicants:");
}
