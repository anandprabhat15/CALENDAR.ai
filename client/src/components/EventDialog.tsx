import type { CalendarEvent } from "@calendar-ai/shared";
import { type FormEvent, useEffect, useState } from "react";
import { createEvent, deleteEvent, updateEvent } from "../api";
import { dateInput, fromInputs, timeInput, toLocalIso } from "../format";

export type DialogTarget = { kind: "edit"; event: CalendarEvent } | { kind: "create"; start: Date; end: Date };

interface Props {
  target: DialogTarget;
  onClose: () => void;
  /** Called after a successful save or delete, so the grid can reload. */
  onSaved: () => void;
}

// View, edit, create or delete an event: the user's own changes, saved directly.
export default function EventDialog({ target, onClose, onSaved }: Props) {
  const initial =
    target.kind === "edit"
      ? { ...target.event, startDate: new Date(target.event.start), endDate: new Date(target.event.end) }
      : { title: "", location: "", description: "", startDate: target.start, endDate: target.end };

  const [title, setTitle] = useState(initial.title);
  const [date, setDate] = useState(dateInput(initial.startDate));
  const [start, setStart] = useState(timeInput(initial.startDate));
  const [end, setEnd] = useState(timeInput(initial.endDate));
  const [location, setLocation] = useState(initial.location ?? "");
  const [description, setDescription] = useState(initial.description ?? "");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function run(action: () => Promise<unknown>) {
    setSaving(true);
    setError(null);
    try {
      await action();
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setSaving(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const startAt = fromInputs(date, start);
    const endAt = fromInputs(date, end);
    if (!title.trim()) return setError("Add a title.");
    if (endAt <= startAt) return setError("End must be after start.");
    const fields = {
      title: title.trim(),
      start: toLocalIso(startAt),
      end: toLocalIso(endAt),
      // Sent even when empty, so clearing a field in the form clears it on the event.
      location: location.trim(),
      description: description.trim(),
    };
    void run(() => (target.kind === "edit" ? updateEvent(target.event.id, fields) : createEvent(fields)));
  }

  const guests = target.kind === "edit" ? target.event.attendees.filter((a) => !a.self) : [];

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="dialog" onSubmit={onSubmit} aria-label={target.kind === "edit" ? "Edit event" : "New event"}>
        <div className="dialog-heading">{target.kind === "edit" ? "Edit event" : "New event"}</div>

        <input className="dialog-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add title" maxLength={120} autoFocus />

        <div className="field-row">
          <label className="field grow">
            <span>Date</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label className="field">
            <span>Start</span>
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} step={300} required />
          </label>
          <label className="field">
            <span>End</span>
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} step={300} required />
          </label>
        </div>

        <label className="field">
          <span>Location</span>
          <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Room, address or video link" maxLength={200} />
        </label>

        <label className="field">
          <span>Notes</span>
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} placeholder="Agenda or notes" maxLength={2000} />
        </label>

        {guests.length > 0 && (
          <div className="field">
            <span>Guests</span>
            <div className="guest-list">
              {guests.map((g) => (
                <span key={g.email} className="guest" title={g.email}>
                  {g.name ?? g.email}
                </span>
              ))}
            </div>
          </div>
        )}

        {error && <div className="dialog-error">{error}</div>}

        <div className="dialog-actions">
          {target.kind === "edit" &&
            (confirmDelete ? (
              <span className="delete-confirm">
                Delete this event?
                <button type="button" className="danger" disabled={saving} onClick={() => void run(() => deleteEvent(target.event.id))}>
                  Delete
                </button>
                <button type="button" disabled={saving} onClick={() => setConfirmDelete(false)}>
                  Keep
                </button>
              </span>
            ) : (
              <button type="button" className="ghost-danger" disabled={saving} onClick={() => setConfirmDelete(true)}>
                Delete
              </button>
            ))}
          <span className="spacer" />
          <button type="button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
