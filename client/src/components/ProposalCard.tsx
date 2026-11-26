import type { Proposal } from "@calendar-ai/shared";
import { type FormEvent, useState } from "react";
import { cancelProposal, confirmProposal, reviseProposal } from "../api";
import { browserTimeZone, dateInput, formatSpan, timeInput } from "../format";

const heading: Record<Proposal["action"], string> = {
  create: "New event",
  update: "Change event",
  delete: "Remove event",
  rsvp: "Reply to invitation",
};

const rsvpLabel = { accepted: "Accept", declined: "Decline", tentative: "Reply maybe" } as const;

const outcome: Record<Exclude<Proposal["status"], "pending">, string> = {
  confirmed: "Done",
  cancelled: "Cancelled",
  expired: "Expired: ask again for fresh options",
  failed: "Couldn't save the change. Please try again.",
};

function confirmLabel(p: Proposal): string {
  if (p.action === "rsvp") return rsvpLabel[p.response ?? "accepted"];
  return { create: "Add to calendar", update: "Apply change", delete: "Remove" }[p.action];
}

interface Props {
  proposal: Proposal;
  /** `replaces` is set when an edit produced a new proposal that takes this one's place. */
  onChange: (proposal: Proposal, replaces?: string) => void;
}

// A change the assistant prepared. Nothing happens to the calendar until Confirm is pressed.
// Before that, the user can edit it; the server re-checks the edited version.
export default function ProposalCard({ proposal, onChange }: Props) {
  const [working, setWorking] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = new Date(proposal.start);
  const minutes = Math.round((Date.parse(proposal.end) - start.getTime()) / 60_000);
  const [form, setForm] = useState({ title: proposal.title, date: dateInput(start), start: timeInput(start), minutes });

  async function act(action: () => Promise<void>) {
    setWorking(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setWorking(false);
    }
  }

  function onSaveEdit(e: FormEvent) {
    e.preventDefault();
    void act(async () => {
      const revised = await reviseProposal(proposal.id, {
        title: form.title.trim() || undefined,
        date: form.date,
        start: form.start,
        durationMinutes: form.minutes,
        timeZone: browserTimeZone,
      });
      setEditing(false);
      onChange(revised, proposal.id);
    });
  }

  const editable = proposal.status === "pending" && (proposal.action === "create" || proposal.action === "update");

  return (
    <div className={`proposal ${proposal.action} status-${proposal.status}`}>
      <div className="proposal-heading">{heading[proposal.action]}</div>

      {editing ? (
        <form className="proposal-edit" onSubmit={onSaveEdit}>
          <input
            className="proposal-edit-title"
            value={form.title}
            onChange={(e) => setForm({ ...form, title: e.target.value })}
            maxLength={120}
            aria-label="Title"
            autoFocus
          />
          <div className="field-row">
            <label className="field grow">
              <span>Date</span>
              <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required />
            </label>
            <label className="field">
              <span>Start</span>
              <input type="time" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} step={300} required />
            </label>
            <label className="field narrow">
              <span>Minutes</span>
              <input
                type="number"
                value={form.minutes}
                onChange={(e) => setForm({ ...form, minutes: Number(e.target.value) })}
                min={5}
                max={480}
                step={5}
                required
              />
            </label>
          </div>
          <div className="proposal-actions">
            <button type="submit" className="primary" disabled={working}>
              {working ? "Checking…" : "Update card"}
            </button>
            <button type="button" disabled={working} onClick={() => setEditing(false)}>
              Back
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="proposal-title">{proposal.title}</div>
          {proposal.previous && (
            <div className="proposal-row previous">{formatSpan(proposal.previous.start, proposal.previous.end)}</div>
          )}
          <div className="proposal-row when">
            {proposal.previous && <span className="arrow">→ </span>}
            {formatSpan(proposal.start, proposal.end)}
          </div>
          {proposal.attendees.length > 0 && <div className="proposal-row">With {proposal.attendees.join(", ")}</div>}
          {proposal.location && <div className="proposal-row">{proposal.location}</div>}

          {proposal.warnings.length > 0 && (
            <ul className="proposal-warnings">
              {proposal.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          {proposal.status === "pending" ? (
            <div className="proposal-actions">
              <button
                type="button"
                className="primary"
                disabled={working}
                onClick={() => void act(async () => onChange(await confirmProposal(proposal.id)))}
              >
                {working ? "Saving…" : confirmLabel(proposal)}
              </button>
              {editable && (
                <button type="button" disabled={working} onClick={() => setEditing(true)}>
                  Edit
                </button>
              )}
              <button type="button" disabled={working} onClick={() => void act(async () => onChange(await cancelProposal(proposal.id)))}>
                Cancel
              </button>
            </div>
          ) : (
            <div className="proposal-outcome">{outcome[proposal.status]}</div>
          )}
        </>
      )}
      {error && <div className="proposal-error">{error}</div>}
    </div>
  );
}
