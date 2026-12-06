import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { BellRing, ChevronLeft, ChevronRight, Download, EyeOff, HandHeart, NotebookPen, Pencil, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useAuth } from "../state/Auth";
import { useCollection } from "../state/Collection";
import { profileFirstName } from "../state/authProtocol";
import { useJourney } from "../state/useJourney";
import { useLocalMinute } from "../state/useLocalMinute";
import { addDays, deviceTimeZone, localDay, reflectionLimit, summarize, type JourneySummary, type Moment, type Reflection } from "../state/journey";
import { duas } from "../data/duas";
import { duaProfileTitle } from "../data/duaProfiles";
import { nextOccurrence } from "../utils/schedules";
import "./journey.css";

const dayLabel = (day: string, options: Intl.DateTimeFormatOptions = { weekday: "long", month: "long", day: "numeric" }) =>
  new Date(day + "T12:00:00").toLocaleDateString(undefined, options);
const timeLabel = (moment: Moment) =>
  new Date(moment.recordedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: moment.timeZone });
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export default function JourneyPage() {
  const { session } = useAuth();
  const owner = session?.user.id;
  // A new key per account (or guest) gives each one a completely fresh journal state.
  return <Journey key={owner ?? "guest"} owner={owner} firstName={profileFirstName(session?.user.user_metadata.display_name)} />;
}

function Journey({ owner, firstName }: { owner?: string; firstName: string }) {
  const j = useJourney(owner);
  const now = useLocalMinute();
  const zone = deviceTimeZone();
  const today = localDay(now, zone);
  const summary = useMemo(() => summarize(j.journey, today), [j.journey, today]);
  const [selected, setSelected] = useState(today);
  const [justRecorded, setJustRecorded] = useState(false);
  const { prefs } = j.journey;
  const isNew = summary.total === 0 && j.journey.reflections.length === 0;

  function record(day?: string) {
    const result = j.record(day);
    if (result === "recorded" && !day) setJustRecorded(true);
  }

  return (
    <main className="journey-page">
      <header className="journey-hero">
        <span className="journey-arabic" lang="ar" dir="rtl">رحلتي</span>
        <h1>My Journey</h1>
        <p className="journey-greeting">
          {firstName ? `As-salamu alaykum, ${firstName}.` : "As-salamu alaykum."} Your du’a activity and reflections are private.
        </p>
      </header>

      {j.guestWaiting && <GuestImport j={j} />}
      {j.notice && <p className="journey-notice" role="status">{j.notice} <button type="button" className="underlined" onClick={j.clearNotice}>Dismiss</button></p>}
      {j.status === "loading" && <p className="journey-sync" role="status">Opening your journal…</p>}
      {j.status === "offline" && <p className="journey-sync" role="status">You’re offline or the connection dropped. {j.pending ? `${plural(j.pending, "change is", "changes are")} saved on this device and will sync when you’re back.` : ""}</p>}
      {j.status === "error" && <p className="journey-sync" role="alert">Your journey couldn’t be loaded. <button type="button" className="underlined" onClick={j.reload}>Try again</button></p>}

      <section className="journey-today" aria-labelledby="journey-today-title">
        <h2 id="journey-today-title" className="visually-hidden">Today</h2>
        <p className="journey-date">{dayLabel(today)}</p>
        {!prefs.trackingEnabled ? (
          <div className="journey-today-body">
            <p>Recording is paused. Your history is kept, and nothing new is recorded.</p>
            <button type="button" className="button outline" onClick={() => j.setPrefs({ trackingEnabled: true })}>Resume recording</button>
          </div>
        ) : summary.today.length === 0 ? (
          <div className="journey-today-body">
            <button type="button" className="journey-made-dua" onClick={() => record()} disabled={j.status === "loading"}>
              <HandHeart size={22} aria-hidden="true" /> I made du’a today
            </button>
          </div>
        ) : (
          <div className="journey-today-body journey-recorded" aria-live="polite">
            <p className="journey-recorded-line">
              {justRecorded ? "Recorded. May Allah accept it from you." : "You recorded du’a today."}
              <span> {plural(summary.today.length, "moment", "moments")} today</span>
            </p>
            <button type="button" className="button outline" onClick={() => record()}>
              <Plus size={16} aria-hidden="true" /> I made du’a again
            </button>
          </div>
        )}
      </section>

      <section className="journey-overview" aria-labelledby="journey-overview-title">
        <h2 id="journey-overview-title">Activity</h2>
        <div className="journey-columns">
          <ActivityGrid summary={summary} today={today} selected={selected} onSelect={setSelected} />
          <Stats summary={summary} hideStreaks={prefs.hideStreaks} />
        </div>
      </section>
      <DayDetail j={j} day={selected} today={today} moments={summary.byDay.get(selected) ?? []} tracking={prefs.trackingEnabled} />
      <details className="journey-calendar-disclosure">
        <summary>Browse older dates</summary>
        <MonthCalendar summary={summary} today={today} selected={selected} onSelect={setSelected} />
      </details>
      {isNew && <p className="journey-empty"><Link className="underlined" to="/today">Read today’s du’a</Link></p>}

      {summary.recent.length > 0 && (
        <section className="journey-panel" aria-labelledby="journey-recent">
          <h2 id="journey-recent">Recent moments</h2>
          <ol className="journey-recent">
            {summary.recent.map(moment => (
              <li key={moment.id}>
                <button type="button" onClick={() => setSelected(moment.day)}>
                  <span>{dayLabel(moment.day, { weekday: "short", month: "short", day: "numeric" })}</span>
                  <small>{timeLabel(moment)}</small>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}

      <UpcomingReminders today={today} now={now} />
      <Reflections j={j} today={today} selected={selected} />
      <Controls j={j} />
    </main>
  );
}

type JourneyApi = ReturnType<typeof useJourney>;

function Stats({ summary, hideStreaks }: { summary: JourneySummary; hideStreaks: boolean }) {
  const saved = useCollection().items.length;
  const tiles: [string, number, string][] = [
    ...(hideStreaks ? [] : [
      ["Days in a row", summary.current, summary.current ? "and counting, by Allah’s grace" : "Begin again any day"],
      ["Longest stretch", summary.longest, plural(summary.longest, "day", "days")],
    ] as [string, number, string][]),
    ["Du’a moments", summary.total, "that you recorded"],
    ["Days with du’a", summary.uniqueDays, "on your calendar"],
    ["Saved du’as", saved, "in My Du’as"],
  ];
  return (
    <section className="journey-stats" aria-label="Your journey so far">
      {tiles.map(([label, value, hint]) => (
        <div className="journey-stat" key={label}>
          <span className="journey-stat-value">{value}</span>
          <span className="journey-stat-label">{label}</span>
          <small>{hint}</small>
        </div>
      ))}
    </section>
  );
}

function ActivityGrid({ summary, today, selected, onSelect }: {
  summary: JourneySummary; today: string; selected: string; onSelect: (day: string) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const grid = scroll.current;
    if (grid) grid.scrollLeft = grid.scrollWidth;
  }, [today]);
  const weeks = 13;
  const weekday = new Date(today + "T12:00:00Z").getUTCDay();
  const first = addDays(today, -((weeks - 1) * 7 + weekday));
  const days = Array.from({ length: weeks * 7 }, (_, index) => addDays(first, index));
  const activeDay = selected < first || selected > today ? today : selected;
  return (
    <div className="journey-activity">
      <h3 id="journey-activity-dates">13-week activity</h3>
      <p>{dayLabel(first, { month: "short", day: "numeric" })} – {dayLabel(today, { month: "short", day: "numeric" })}</p>
      <div className="journey-activity-scroll" ref={scroll}>
        <div className="journey-activity-dots" role="group" aria-labelledby="journey-activity-dates">
          {days.map(day => {
            if (day > today) return <span key={day} aria-hidden="true" />;
            const count = summary.byDay.get(day)?.length ?? 0;
            const label = `${dayLabel(day)}: ${plural(count, "du’a moment", "du’a moments")}`;
            return <button key={day} type="button" aria-label={label} title={label} data-day={day}
              tabIndex={day === activeDay ? 0 : -1}
              aria-pressed={day === selected} data-level={Math.min(count, 3)}
              onKeyDown={event => {
                const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key];
                if (!step) return;
                event.preventDefault();
                const next = addDays(day, step);
                if (next < first || next > today) return;
                onSelect(next);
                scroll.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus();
              }}
              onClick={() => onSelect(day)} />;
          })}
        </div>
      </div>
      <p className="journey-activity-selection" aria-live="polite">
        {dayLabel(selected)} · {plural(summary.byDay.get(selected)?.length ?? 0, "du’a moment", "du’a moments")}
      </p>
      <p className="journey-activity-legend">Darker blocks show more recorded moments.</p>
    </div>
  );
}

function MonthCalendar({ summary, today, selected, onSelect }: {
  summary: JourneySummary; today: string; selected: string; onSelect: (day: string) => void;
}) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const first = `${month}-01`;
  const [year, monthNumber] = month.split("-").map(Number);
  const length = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const leading = new Date(first + "T12:00:00Z").getUTCDay();
  const shift = (amount: number) => setMonth(new Date(Date.UTC(year, monthNumber - 1 + amount, 1)).toISOString().slice(0, 7));
  const weekdays = Array.from({ length: 7 }, (_, index) => new Date(Date.UTC(2026, 10, 1 + index)).toLocaleDateString(undefined, { weekday: "narrow", timeZone: "UTC" }));
  return (
    <section className="journey-panel journey-calendar" aria-labelledby="journey-calendar-title">
      <div className="journey-calendar-head">
        <button type="button" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft size={18} /></button>
        <h2 id="journey-calendar-title">{new Date(first + "T12:00:00").toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h2>
        <button type="button" onClick={() => shift(1)} aria-label="Next month" disabled={month >= today.slice(0, 7)}><ChevronRight size={18} /></button>
      </div>
      <div className="journey-grid" role="grid" aria-labelledby="journey-calendar-title">
        {weekdays.map((name, index) => <span key={index} className="journey-weekday" aria-hidden="true">{name}</span>)}
        {Array.from({ length: leading }, (_, index) => <span key={"blank" + index} />)}
        {Array.from({ length }, (_, index) => {
          const day = addDays(first, index);
          const count = summary.byDay.get(day)?.length ?? 0;
          return (
            <button
              type="button" key={day}
              className={"journey-day" + (count ? " has-dua" : "") + (day === today ? " is-today" : "") + (day === selected ? " is-selected" : "")}
              aria-pressed={day === selected}
              aria-label={`${dayLabel(day)}: ${count ? plural(count, "du’a moment", "du’a moments") : "nothing recorded"}`}
              onClick={() => onSelect(day)} disabled={day > today}
            >
              <span>{index + 1}</span>
              {count > 0 && <i className="journey-dots" aria-hidden="true">{"•".repeat(Math.min(count, 3))}</i>}
            </button>
          );
        })}
      </div>
      {month !== today.slice(0, 7) && <button type="button" className="underlined journey-back-today" onClick={() => { setMonth(today.slice(0, 7)); onSelect(today); }}>Back to today</button>}
    </section>
  );
}

function DayDetail({ j, day, today, moments, tracking }: { j: JourneyApi; day: string; today: string; moments: Moment[]; tracking: boolean }) {
  const [moving, setMoving] = useState<string | null>(null);
  const [target, setTarget] = useState(day);
  return (
    <section className="journey-panel journey-day-detail" aria-labelledby="journey-day-title" aria-live="polite">
      <h2 id="journey-day-title">{day === today ? "Today" : dayLabel(day)}</h2>
      {moments.length === 0 ? <p className="journey-muted">Nothing recorded {day === today ? "yet today" : "on this day"}.</p> : (
        <ul className="journey-moments">
          {moments.map(moment => (
            <li key={moment.id}>
              <span>Du’a moment · recorded {timeLabel(moment)}</span>
              {moving === moment.id ? (
                <form className="journey-move" onSubmit={event => { event.preventDefault(); if (j.moveMoment(moment.id, target)) setMoving(null); }}>
                  <label>Move to <input type="date" value={target} max={today} onChange={event => setTarget(event.target.value)} required /></label>
                  <button type="submit" className="underlined">Move</button>
                  <button type="button" className="underlined" onClick={() => setMoving(null)}>Cancel</button>
                </form>
              ) : (
                <span className="journey-moment-actions">
                  <button type="button" className="underlined" onClick={() => { setMoving(moment.id); setTarget(moment.day); }}>Change day</button>
                  <button type="button" className="underlined" onClick={() => j.deleteMoment(moment.id)} aria-label={`Delete the moment recorded at ${timeLabel(moment)}`}>Remove</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {tracking && day < today && (
        <button type="button" className="button outline journey-add-past" onClick={() => j.record(day)}>
          <Plus size={16} aria-hidden="true" /> I made du’a on this day
        </button>
      )}
    </section>
  );
}

function UpcomingReminders({ today, now }: { today: string; now: Date }) {
  const c = useCollection();
  const time = now.toTimeString().slice(0, 5);
  const upcoming = c.data.schedules
    .filter(schedule => !schedule.paused)
    .map(schedule => ({ schedule, date: nextOccurrence(schedule, today, time) }))
    .filter((entry): entry is { schedule: typeof entry.schedule; date: string } => Boolean(entry.date))
    .sort((a, b) => (a.date + a.schedule.time).localeCompare(b.date + b.schedule.time))
    .slice(0, 3);
  const title = ({ kind, id }: { kind: string; id: string }) =>
    kind === "dua" ? (duas.find(dua => dua.id === id) ?? c.data.personal.find(dua => dua.id === id))?.title ?? "A du’a"
      : kind === "collection" ? c.data.collections.find(collection => collection.id === id)?.name ?? "A collection"
        : duaProfileTitle(id) ?? "A du’a profile";
  return (
    <section className="journey-panel" aria-labelledby="journey-reminders">
      <h2 id="journey-reminders"><BellRing size={18} aria-hidden="true" /> Upcoming reminders</h2>
      {upcoming.length === 0 ? (
        <p className="journey-muted">No reminders scheduled. You can schedule any du’a from its card. <Link className="underlined" to="/calendar">Open the calendar</Link></p>
      ) : (
        <ul className="journey-reminders">
          {upcoming.map(({ schedule, date }) => (
            <li key={schedule.id}>
              <strong>{title(schedule.target)}</strong>
              <span>{date === today ? "Today" : dayLabel(date, { weekday: "short", month: "short", day: "numeric" })} at {schedule.time}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Reflections({ j, today, selected }: { j: JourneyApi; today: string; selected: string }) {
  const [draft, setDraft] = useState("");
  const [linkDay, setLinkDay] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [edit, setEdit] = useState("");
  const reflections = [...j.journey.reflections].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <section className="journey-panel journey-reflections" aria-labelledby="journey-reflections-title">
      <h2 id="journey-reflections-title"><NotebookPen size={18} aria-hidden="true" /> Reflections</h2>
      <p className="journey-muted">Private notes for yourself. They are never shared, shown publicly, or sent in notifications.</p>
      <form onSubmit={event => { event.preventDefault(); if (j.addReflection(draft, linkDay ? selected : null)) setDraft(""); }}>
        <label className="visually-hidden" htmlFor="journey-reflection">Write a reflection</label>
        <textarea id="journey-reflection" value={draft} maxLength={reflectionLimit} rows={3}
          placeholder="What is on your heart today?" onChange={event => setDraft(event.target.value)} />
        <div className="journey-reflection-actions">
          <label className="checkbox"><input type="checkbox" checked={linkDay} onChange={event => setLinkDay(event.target.checked)} /> Link to {selected === today ? "today" : dayLabel(selected, { month: "short", day: "numeric" })}</label>
          <small>{draft.length} / {reflectionLimit}</small>
          <button type="submit" className="button" disabled={!draft.trim()}>Save reflection</button>
        </div>
      </form>
      <ul className="journey-reflection-list">
        {reflections.map((reflection: Reflection) => (
          <li key={reflection.id}>
            <small>{reflection.day ? dayLabel(reflection.day, { month: "long", day: "numeric", year: "numeric" }) : new Date(reflection.createdAt).toLocaleDateString()}</small>
            {editing === reflection.id ? (
              <form onSubmit={event => { event.preventDefault(); if (j.editReflection(reflection.id, edit)) setEditing(null); }}>
                <label className="visually-hidden" htmlFor={"edit-" + reflection.id}>Edit reflection</label>
                <textarea id={"edit-" + reflection.id} value={edit} maxLength={reflectionLimit} rows={3} onChange={event => setEdit(event.target.value)} />
                <div className="journey-reflection-actions">
                  <button type="submit" className="button" disabled={!edit.trim()}>Save</button>
                  <button type="button" className="underlined" onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </form>
            ) : (
              <>
                <p>{reflection.body}</p>
                <span className="journey-moment-actions">
                  <button type="button" className="underlined" onClick={() => { setEditing(reflection.id); setEdit(reflection.body); }}><Pencil size={14} aria-hidden="true" /> Edit</button>
                  <button type="button" className="underlined" onClick={() => j.deleteReflection(reflection.id)}><Trash2 size={14} aria-hidden="true" /> Delete</button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Controls({ j }: { j: JourneyApi }) {
  const [confirming, setConfirming] = useState(false);
  const { prefs } = j.journey;
  return (
    <section className="journey-panel journey-controls" aria-labelledby="journey-privacy">
      <h2 id="journey-privacy"><ShieldCheck size={18} aria-hidden="true" /> Privacy & controls</h2>
      <p className="journey-muted">
        {j.signedIn
          ? "Your journey is saved privately to your account so it follows you across devices. Only you can read it, and deleting your account deletes it."
          : "You’re not signed in, so your journey stays in this browser on this device only. Clearing browser data removes it. Sign in to keep it across devices."}
        {" "}Nothing is recorded unless you press a button; opening a page never counts as a du’a.
      </p>
      <label className="checkbox"><input type="checkbox" checked={prefs.hideStreaks} onChange={event => j.setPrefs({ hideStreaks: event.target.checked })} /> <EyeOff size={15} aria-hidden="true" /> Hide streaks</label>
      <label className="checkbox"><input type="checkbox" checked={!prefs.trackingEnabled} onChange={event => j.setPrefs({ trackingEnabled: !event.target.checked })} /> Pause recording (keeps your history)</label>
      <div className="journey-control-actions">
        <button type="button" className="button outline" onClick={j.download}><Download size={16} aria-hidden="true" /> Download my journey</button>
        {confirming ? (
          <span className="journey-confirm" role="alert">
            Delete every moment, reflection and setting{j.signedIn ? " from your account" : " in this browser"}? This can’t be undone.
            <button type="button" className="button journey-danger" onClick={() => { j.deleteAll(); setConfirming(false); }}>Delete everything</button>
            <button type="button" className="underlined" onClick={() => setConfirming(false)}>Keep it</button>
          </span>
        ) : (
          <button type="button" className="underlined" onClick={() => setConfirming(true)}><Trash2 size={15} aria-hidden="true" /> Delete my journey</button>
        )}
      </div>
    </section>
  );
}

function GuestImport({ j }: { j: JourneyApi }) {
  const guest = j.guestSummary();
  return (
    <section className="journey-import" aria-labelledby="journey-import-title">
      <h2 id="journey-import-title">Bring your journey into your account?</h2>
      <p>
        This browser has {plural(guest.moments.length, "du’a moment", "du’a moments")}
        {guest.reflections.length ? ` and ${plural(guest.reflections.length, "reflection", "reflections")}` : ""} from before you signed in.
        Moving them adds them to your account (anything already there is kept, nothing is overwritten) and removes the copy kept in this browser.
      </p>
      <div className="journey-control-actions">
        <button type="button" className="button" onClick={j.importGuest}>Move them to my account</button>
        <button type="button" className="underlined" onClick={j.keepGuestSeparate}>Not now</button>
      </div>
    </section>
  );
}
