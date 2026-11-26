import { ProposalStore } from "./proposals.js";
import type { CalendarProvider } from "./providers/CalendarProvider.js";
import { DemoCalendarProvider } from "./providers/DemoCalendarProvider.js";
import type { SessionData } from "./session.js";

/** Everything one visitor works with: their calendar and the proposals waiting for them. */
export interface Workspace {
  provider: CalendarProvider;
  proposals: ProposalStore;
  lastUsed: number;
}

export const WORKSPACE_IDLE_MS = 2 * 60 * 60_000;

/**
 * One workspace per session, kept in memory. Demo visitors each get their own demo calendar in
 * their own time zone, and proposals are scoped to the session, so nobody can see or confirm
 * someone else's. Workspaces are rebuilt on demand (e.g. after a restart).
 */
export class Workspaces {
  private readonly byId = new Map<string, Workspace>();

  constructor(private readonly now: () => number = Date.now) {}

  get(session: Required<Pick<SessionData, "id" | "mode" | "timeZone">>): Workspace {
    let workspace = this.byId.get(session.id);
    if (!workspace) {
      workspace = { provider: this.createProvider(session), proposals: new ProposalStore(), lastUsed: this.now() };
      this.byId.set(session.id, workspace);
    }
    workspace.lastUsed = this.now();
    return workspace;
  }

  drop(id: string): void {
    this.byId.delete(id);
  }

  /** Forgets workspaces nobody has used for a while, and expired proposals in the rest. */
  sweep(): void {
    for (const [id, workspace] of this.byId) {
      if (this.now() - workspace.lastUsed > WORKSPACE_IDLE_MS) this.byId.delete(id);
      else workspace.proposals.sweep();
    }
  }

  get size(): number {
    return this.byId.size;
  }

  private createProvider(session: Required<Pick<SessionData, "mode" | "timeZone">>): CalendarProvider {
    if (session.mode === "demo") return new DemoCalendarProvider(session.timeZone);
    throw new Error("Google Calendar isn't connected yet"); // Phase 4, part B
  }
}
