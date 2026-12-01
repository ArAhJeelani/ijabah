import { useState } from "react";
import { ArrowUpRight, CalendarDays } from "lucide-react";
import { Link } from "react-router-dom";
import type { Dua } from "../data/duas";
import { useCollection } from "../state/Collection";
import { useLocalMinute } from "../state/useLocalMinute";
import { dateKey } from "../utils/calendar";
import { nextOccurrence } from "../utils/schedules";
import { DuaReader } from "./DuaReader";
import "./todays-dua.css";

const scheduledClock = new Intl.DateTimeFormat(undefined, { timeStyle: "short", timeZone: "UTC" });
const scheduledDay = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });

export function TodaysDua() {
  const collection = useCollection();
  const [reading, setReading] = useState<Dua[] | null>(null);
  const now = useLocalMinute();
  const today = dateKey(now);
  const localTime = now.toTimeString().slice(0, 5);
  const upcoming = collection.calendarSchedules.flatMap((schedule) => {
    const date = nextOccurrence(schedule, today, localTime);
    if (!date) return [];
    const items = collection.targetItems(schedule.target);
    return items.length ? [{ schedule, date, items }] : [];
  }).sort((a, b) => (a.date + a.schedule.time).localeCompare(b.date + b.schedule.time));
  const next = upcoming[0];
  const timeLabel = next && scheduledClock.format(new Date(`2000-01-01T${next.schedule.time}Z`));
  const dayLabel = next && (next.date === today ? "Today" : scheduledDay.format(new Date(`${next.date}T12:00:00`)));

  return (
    <section className="section todays-dua" aria-labelledby="todays-dua-heading">
      <div className="todays-dua-copy">
        <h2 id="todays-dua-heading">Today’s Du’a</h2>
        {next ? <>
          <p className="todays-dua-appointment">
            <CalendarDays size={16} aria-hidden="true" />
            <time dateTime={`${next.date}T${next.schedule.time}`}>{dayLabel} · {timeLabel}</time>
          </p>
          <h3>{collection.targetName(next.schedule.target)}</h3>
        </> : <p>Choose a du’a to return to today.</p>}
      </div>
      <div className="todays-dua-actions">
        {next ? <>
          <button type="button" className="button" onClick={() => setReading(next.items)}>Read du’a</button>
          <Link className="underlined" to={`/calendar?date=${next.date}`}>View in Calendar <ArrowUpRight size={16} aria-hidden="true" /></Link>
        </> : <Link className="button" to="/discover">Choose a du’a <ArrowUpRight size={16} aria-hidden="true" /></Link>}
      </div>
      {reading && <DuaReader items={reading} onClose={() => setReading(null)} />}
    </section>
  );
}
