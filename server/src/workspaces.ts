import { clientForUser } from "./googleAuth.js";
import { ProposalStore } from "./proposals.js";
import type { CalendarProvider } from "./providers/CalendarProvider.js";
import { DemoCalendarProvider } from "./providers/DemoCalendarProvider.js";
import { GoogleCalendarProvider } from "./providers/GoogleCalendarProvider.js";
import type { SessionData } from "./session.js";

/** Everything one visitor works with: their calendar and the proposals waiting for them. */
export interface Workspace {
  provider: CalendarProvider;
  proposals: ProposalStore;
  lastUsed: number;
}

/** The session fields a workspace is built from. */
export type WorkspaceSession = Required<Pick<SessionData, "id" | "mode" | "timeZone">> & Pick<SessionData, "google">;

export const WORKSPACE_IDLE_MS = 2 * 60 * 60_000;

/**
 * One workspace per session, kept in memory. Demo visitors each get their own demo calendar in
 * their own time zone; Google users get their real calendar. Proposals are scoped to the session,
 * so nobody can see or confirm someone else's. Workspaces are rebuilt on demand (e.g. after a
 * restart): for Google users from the refresh token in their cookie.
 */
export class Workspaces {
  private readonly byId = new Map<string, Workspace>();

  constructor(private readonly now: () => number = Date.now) {}

  get(session: WorkspaceSession): Workspace {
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

  private createProvider(session: WorkspaceSession): CalendarProvider {
    if (session.mode === "demo") return new DemoCalendarProvider(session.timeZone);
    if (!session.google) throw new Error("Google session without tokens");
    const { refreshToken, email, name } = session.google;
    return GoogleCalendarProvider.connect(clientForUser(refreshToken), { email, name });
  }
}
