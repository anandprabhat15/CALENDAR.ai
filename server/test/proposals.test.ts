import { describe, expect, it } from "vitest";
import { PROPOSAL_TTL_MS, ProposalError, ProposalStore } from "../src/proposals.js";

const draft = {
  action: "create" as const,
  title: "Roadmap sync",
  start: "2026-11-30T10:00:00.000+05:30",
  end: "2026-11-30T10:30:00.000+05:30",
  attendees: [],
  warnings: [],
};

function setup() {
  let clock = 1_000_000;
  const store = new ProposalStore(() => clock);
  let writes = 0;
  const proposal = store.create(draft, async () => {
    writes++;
  });
  return { store, proposal, writes: () => writes, advance: (ms: number) => (clock += ms) };
}

describe("ProposalStore", () => {
  it("starts pending and changes nothing until confirmed", () => {
    const { proposal, writes } = setup();
    expect(proposal.status).toBe("pending");
    expect(writes()).toBe(0);
  });

  it("is idempotent: confirming twice, even at the same moment, writes once", async () => {
    const { store, proposal, writes } = setup();
    const [a, b] = await Promise.all([store.confirm(proposal.id), store.confirm(proposal.id)]);
    const c = await store.confirm(proposal.id);
    expect([a.status, b.status, c.status]).toEqual(["confirmed", "confirmed", "confirmed"]);
    expect(writes()).toBe(1);
  });

  it("can't be confirmed after it was cancelled", async () => {
    const { store, proposal, writes } = setup();
    expect(store.cancel(proposal.id).status).toBe("cancelled");
    await expect(store.confirm(proposal.id)).rejects.toMatchObject({ status: 409 });
    expect(writes()).toBe(0);
  });

  it("expires, so a stale card can't book an old slot", async () => {
    const { store, proposal, writes, advance } = setup();
    advance(PROPOSAL_TTL_MS + 1);
    expect(store.get(proposal.id)?.status).toBe("expired");
    await expect(store.confirm(proposal.id)).rejects.toBeInstanceOf(ProposalError);
    expect(writes()).toBe(0);
  });

  it("reports a failed write instead of pretending it worked", async () => {
    const store = new ProposalStore();
    const proposal = store.create(draft, async () => {
      throw new Error("calendar API down");
    });
    expect((await store.confirm(proposal.id)).status).toBe("failed");
  });

  it("returns 404 for unknown ids", async () => {
    await expect(new ProposalStore().confirm("nope")).rejects.toMatchObject({ status: 404 });
  });
});
