import { describe, expect, it } from "vitest";
import { WORKSPACE_IDLE_MS, Workspaces } from "../src/workspaces.js";

const week = { start: new Date("2026-11-22T00:00:00Z"), end: new Date("2026-12-07T00:00:00Z") };

describe("Workspaces", () => {
  it("gives each session its own demo calendar and proposals", async () => {
    const workspaces = new Workspaces();
    const alice = workspaces.get({ id: "alice", mode: "demo", timeZone: "Asia/Kolkata" });
    const bob = workspaces.get({ id: "bob", mode: "demo", timeZone: "Asia/Kolkata" });
    expect(alice.provider).not.toBe(bob.provider);
    expect(alice.proposals).not.toBe(bob.proposals);

    const [first] = await alice.provider.listEvents(week);
    await alice.provider.deleteEvent(first.id);
    expect(await alice.provider.getEvent(first.id)).toBeUndefined();
    expect(await bob.provider.getEvent(first.id)).toBeDefined(); // Bob's calendar is untouched
  });

  it("returns the same workspace for the same session", () => {
    const workspaces = new Workspaces();
    const session = { id: "s1", mode: "demo" as const, timeZone: "Asia/Kolkata" };
    expect(workspaces.get(session)).toBe(workspaces.get(session));
  });

  it("lays the demo week out in the visitor's own time zone", async () => {
    const workspaces = new Workspaces();
    const india = workspaces.get({ id: "in", mode: "demo", timeZone: "Asia/Kolkata" });
    const newYork = workspaces.get({ id: "ny", mode: "demo", timeZone: "America/New_York" });
    const standupStart = async (w: typeof india) =>
      (await w.provider.listEvents(week)).find((e) => e.title === "Daily standup")!.start;
    // Both see the standup at 09:30 on their own clock.
    expect(await standupStart(india)).toMatch(/T09:30:00\.000\+05:30$/);
    expect(await standupStart(newYork)).toMatch(/T09:30:00\.000-05:00$/);
  });

  it("forgets workspaces after they sit idle", () => {
    let clock = 0;
    const workspaces = new Workspaces(() => clock);
    workspaces.get({ id: "old", mode: "demo", timeZone: "UTC" });
    clock += WORKSPACE_IDLE_MS / 2;
    workspaces.get({ id: "recent", mode: "demo", timeZone: "UTC" });
    clock += WORKSPACE_IDLE_MS / 2 + 1;
    workspaces.sweep();
    expect(workspaces.size).toBe(1);
  });
});
