import type {
  DateSelectArg,
  DayHeaderContentArg,
  EventChangeArg,
  EventClickArg,
  EventContentArg,
  EventInput,
  EventSourceFuncArg,
} from "@fullcalendar/core";
import interactionPlugin from "@fullcalendar/interaction";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import { useEffect, useRef, useState } from "react";
import type { CalendarEvent } from "@calendar-ai/shared";
import { fetchEvents, updateEvent } from "../api";
import { eventKind } from "../eventKind";
import EventDialog, { type DialogTarget } from "./EventDialog";

function toEventInput(event: CalendarEvent): EventInput {
  return {
    id: event.id,
    title: event.title,
    start: event.start,
    end: event.end,
    // Unanswered invitations are drawn outlined, as in Google Calendar.
    classNames: [`ev-${eventKind(event)}`, ...(event.attendees.find((a) => a.self)?.responseStatus === "needsAction" ? ["ev-invite"] : [])],
    extendedProps: { event },
  };
}

// FullCalendar calls this whenever the visible range changes (e.g. next/previous week),
// so the grid only ever asks the server for the dates on screen.
async function loadEvents({ startStr, endStr }: EventSourceFuncArg): Promise<EventInput[]> {
  const events = await fetchEvents(startStr, endStr);
  return events.map(toEventInput);
}

// Google-style column header: small weekday above a large date, today circled.
function DayHeader({ date, isToday }: DayHeaderContentArg) {
  return (
    <div className={`day-header${isToday ? " today" : ""}`}>
      <span className="day-name">{date.toLocaleDateString(undefined, { weekday: "short" })}</span>
      <span className="day-number">{date.getDate()}</span>
    </div>
  );
}

function EventBlock({ event, timeText }: EventContentArg) {
  const data = event.extendedProps.event as CalendarEvent | undefined; // undefined while drawing a new selection
  const guests = data?.attendees.filter((a) => !a.self).length ?? 0;
  const minutes = event.end && event.start ? (event.end.getTime() - event.start.getTime()) / 60_000 : 60;

  // Short events get one line; longer ones show time and guests underneath.
  if (minutes < 45) {
    return (
      <div className="event compact">
        <span className="event-title">{event.title || "New event"}</span>
        <span className="event-meta">{timeText}</span>
      </div>
    );
  }
  return (
    <div className="event">
      <span className="event-title">{event.title || "New event"}</span>
      <span className="event-meta">{timeText}</span>
      {guests > 0 && <span className="event-meta">{guests === 1 ? "1 guest" : `${guests} guests`}</span>}
      {data?.location && <span className="event-meta">{data.location}</span>}
    </div>
  );
}

export default function CalendarView({ version }: { version: number }) {
  const calendarRef = useRef<FullCalendar>(null);
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refetch = () => calendarRef.current?.getApi().refetchEvents();

  // A new version means the data changed elsewhere (e.g. a confirmed proposal): reload.
  useEffect(() => {
    if (version > 0) refetch();
  }, [version]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  function onEventClick({ event }: EventClickArg) {
    setDialog({ kind: "edit", event: event.extendedProps.event as CalendarEvent });
  }

  // Dragging across empty time opens a new event for that span.
  function onSelect({ start, end, view }: DateSelectArg) {
    view.calendar.unselect();
    setDialog({ kind: "create", start, end });
  }

  // Drag to move or drag the bottom edge to resize. Saved straight away; undone on failure.
  async function onEventChange({ event, revert }: EventChangeArg) {
    try {
      await updateEvent(event.id, { start: event.startStr, end: event.endStr });
      refetch();
    } catch (err) {
      revert();
      setNotice(err instanceof Error ? err.message : "Couldn't save that change.");
    }
  }

  return (
    <>
      <FullCalendar
        ref={calendarRef}
        plugins={[timeGridPlugin, interactionPlugin]}
        initialView="timeGridWeek"
        headerToolbar={{ left: "title", center: "", right: "today prev,next timeGridWeek,timeGridDay" }}
        buttonText={{ today: "Today", week: "Week", day: "Day" }}
        titleFormat={{ month: "long", year: "numeric" }}
        firstDay={1}
        weekends={false}
        slotMinTime="08:00:00"
        slotMaxTime="20:00:00"
        snapDuration="00:15:00"
        slotLabelFormat={{ hour: "numeric", meridiem: "short" }}
        eventTimeFormat={{ hour: "numeric", minute: "2-digit", meridiem: "short" }}
        allDaySlot={false}
        nowIndicator
        expandRows
        height="100%"
        editable
        selectable
        selectMirror
        dayHeaderContent={DayHeader}
        eventContent={EventBlock}
        eventClick={onEventClick}
        select={onSelect}
        eventChange={(arg) => void onEventChange(arg)}
        events={loadEvents}
      />
      {notice && <div className="toast">{notice}</div>}
      {dialog && <EventDialog target={dialog} onClose={() => setDialog(null)} onSaved={refetch} />}
    </>
  );
}
