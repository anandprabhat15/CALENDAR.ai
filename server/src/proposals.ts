import { randomUUID } from "node:crypto";
import type { Proposal, ProposalEdit } from "@calendar-ai/shared";

export const PROPOSAL_TTL_MS = 10 * 60_000;

type Draft = Omit<Proposal, "id" | "status" | "expiresAt">;

/** Builds a replacement proposal from the user's edits, or explains why it can't. */
export type Reviser = (edit: ProposalEdit) => Promise<Proposal | { error: string }>;

interface Entry {
  proposal: Proposal;
  /** Performs the change. Runs at most once. */
  apply: () => Promise<void>;
  /** Present when the proposal can be edited before confirming (create and update). */
  revise?: Reviser;
  /** Set while (or after) apply runs, so concurrent confirms share one write. */
  applying?: Promise<Proposal>;
}

export class ProposalError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
  }
}

/**
 * Changes the AI has suggested, waiting for the user. The AI can only create proposals;
 * the calendar changes only when the user confirms one through the API.
 *
 * Confirming is idempotent: the proposal ID is the idempotency key, so a double click or a
 * retried request returns the first result instead of changing the calendar twice.
 */
export class ProposalStore {
  private readonly entries = new Map<string, Entry>();

  /** `now` is injectable so tests control expiry; revisions also read the time from it. */
  constructor(readonly now: () => number = Date.now) {}

  create(draft: Draft, apply: () => Promise<void>, revise?: Reviser): Proposal {
    const proposal: Proposal = {
      ...draft,
      id: randomUUID(),
      status: "pending",
      expiresAt: new Date(this.now() + PROPOSAL_TTL_MS).toISOString(),
    };
    this.entries.set(proposal.id, { proposal, apply, revise });
    return proposal;
  }

  /**
   * Replaces a pending proposal with an edited one (new ID, fresh warnings and expiry).
   * The old proposal is cancelled so it can't be confirmed as well.
   */
  async revise(id: string, edit: ProposalEdit): Promise<Proposal> {
    const entry = this.require(id);
    this.expireIfDue(entry);
    if (entry.applying || entry.proposal.status !== "pending") {
      throw new ProposalError(`This proposal is ${entry.proposal.status}.`, 409);
    }
    if (!entry.revise) throw new ProposalError("This proposal can't be edited.", 409);
    const result = await entry.revise(edit);
    if ("error" in result) throw new ProposalError(result.error, 400);
    // The await above may have let a confirm slip in; never cancel something already applied.
    if (entry.applying) throw new ProposalError("This proposal was confirmed meanwhile.", 409);
    entry.proposal = { ...entry.proposal, status: "cancelled" };
    return result;
  }

  get(id: string): Proposal | undefined {
    const entry = this.entries.get(id);
    if (entry) this.expireIfDue(entry);
    return entry?.proposal;
  }

  async confirm(id: string): Promise<Proposal> {
    const entry = this.require(id);
    if (entry.applying) return entry.applying; // already confirmed, or confirming right now
    this.expireIfDue(entry);
    if (entry.proposal.status !== "pending") {
      throw new ProposalError(`This proposal is ${entry.proposal.status}.`, 409);
    }
    entry.applying = entry.apply().then(
      () => (entry.proposal = { ...entry.proposal, status: "confirmed" }),
      (err: unknown) => {
        console.error(`Proposal ${id} failed:`, err);
        return (entry.proposal = { ...entry.proposal, status: "failed" });
      },
    );
    return entry.applying;
  }

  cancel(id: string): Proposal {
    const entry = this.require(id);
    this.expireIfDue(entry);
    if (entry.proposal.status === "pending") entry.proposal = { ...entry.proposal, status: "cancelled" };
    return entry.proposal;
  }

  /** Forgets proposals that expired a while ago. */
  sweep(): void {
    for (const [id, entry] of this.entries) {
      if (Date.parse(entry.proposal.expiresAt) + PROPOSAL_TTL_MS < this.now()) this.entries.delete(id);
    }
  }

  private require(id: string): Entry {
    const entry = this.entries.get(id);
    if (!entry) throw new ProposalError("This proposal no longer exists. Ask the assistant again.", 404);
    return entry;
  }

  private expireIfDue(entry: Entry): void {
    if (entry.proposal.status === "pending" && Date.parse(entry.proposal.expiresAt) <= this.now()) {
      entry.proposal = { ...entry.proposal, status: "expired" };
    }
  }
}
