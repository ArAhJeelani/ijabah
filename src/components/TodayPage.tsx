import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  ArrowRight, ArrowUpRight, BookOpen, CalendarDays, FolderPlus, Plus,
} from "lucide-react";
import { useAuth } from "../state/Auth";
import { useCollection } from "../state/Collection";
import { profileFirstName } from "../state/authProtocol";
import { useJourney } from "../state/useJourney";
import { useLocalMinute } from "../state/useLocalMinute";
import { useOnline } from "../state/useOnline";
import { deviceTimeZone, localDay, summarize } from "../state/journey";
import { featuredToday, localClock, scheduleSignals, type Interest, type Recommendation } from "../state/personalization";
import { parseTodayPrefs, storeTodayPrefs, todayPrefsKey, withFeatured, type TodayPrefs } from "../state/todayPrefs";
import { duas, type Dua } from "../data/duas";
import { duaProfiles } from "../data/duaProfiles";
import { routinePath } from "../utils/calendar";
import { nextScheduleTime, occursOn, timeOnCalendarDay } from "../utils/schedules";
import { SaveDuaButton } from "./DuaCard";
import { CollectionMembershipDialog } from "./CollectionMembershipDialog";
import { ScheduleDialog } from "./ScheduleDialog";
import { DuaReader } from "./DuaReader";
import "./today.css";

// Loaded only when the page is opened with ?diagnostics, so it never weighs on normal visits.
const TodayDiagnostics = lazy(() => import("./TodayDiagnostics"));

export interface TodayMetrics {
  mountedAt: number;
  readyAt: number | null;
  renders: number;
  rankings: number;
  lastRankingMs: number;
}

const clockFormat = new Intl.DateTimeFormat(undefined, { timeStyle: "short", timeZone: "UTC" });
const clockLabel = (time: string) => clockFormat.format(new Date(`2000-01-01T${time}:00Z`));
const longDate = (day: string) => new Date(day + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
function hijriDate(day: string) {
  try {
    return new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", { day: "numeric", month: "long", year: "numeric" })
      .format(new Date(day + "T12:00:00"));
  } catch {
    return "";
  }
}

const storage = () => {
  try { return window.localStorage; } catch { return null; }
};

/** The dashboard's private, per-account store (opt-in flag and featured history). */
function useTodayPrefs(owner?: string) {
  const key = todayPrefsKey(owner);
  const [prefs, setPrefs] = useState<TodayPrefs>(() => {
    try { return parseTodayPrefs(storage()?.getItem(key) ?? null); } catch { return parseTodayPrefs(null); }
  });
  const current = useRef(prefs);
  const update = useCallback((change: (value: TodayPrefs) => TodayPrefs) => {
    const next = change(current.current);
    if (next === current.current) return;
    current.current = next;
    storeTodayPrefs(storage(), key, next); // If storage is unavailable, the page keeps working from memory.
    setPrefs(next);
  }, [key]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== key) return;
      current.current = parseTodayPrefs(event.newValue);
      setPrefs(current.current);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  return [prefs, update] as const;
}

export default function TodayPage() {
  const { session, loading } = useAuth();
  if (loading) return <main className="today-page" aria-busy="true"><TodaySkeleton /></main>;
  const owner = session?.user.id;
  // A fresh state per account (or guest): nothing from one person carries into another's view.
  return <Today key={owner ?? "guest"} owner={owner} firstName={profileFirstName(session?.user.user_metadata.display_name)} />;
}

function Today({ owner, firstName }: { owner?: string; firstName: string }) {
  const c = useCollection();
  const j = useJourney(owner);
  const online = useOnline();
  const now = useLocalMinute();
  const zone = deviceTimeZone();
  const { day: today, minuteOfDay, time } = localClock(now, zone);
  const [prefs, updatePrefs] = useTodayPrefs(owner);
  const diagnostics = new URLSearchParams(useLocation().search).has("diagnostics");

  const metrics = useRef<TodayMetrics>({ mountedAt: performance.now(), readyAt: null, renders: 0, rankings: 0, lastRankingMs: 0 });
  metrics.current.renders++;

  // Signed-in organizers load from Supabase; wait for them so the pick doesn't change under the reader.
  const organizerState = c.cloud ? c.cloud.state : "saved";
  const settled = organizerState !== "loading";
  const personalized = organizerState !== "load-error";

  const interests = useMemo<Interest[]>(() => duaProfiles
    .filter(profile => c.data.followedProfiles.includes(profile.id))
    .map(profile => ({ label: profile.title, categories: profile.categories, duaIds: profile.duaIds })), [c.data.followedProfiles]);

  const { targetItems } = c;
  const schedules = c.calendarSchedules.filter(schedule=>schedule.target.kind!=='routine');
  const signals = useMemo(
    () => scheduleSignals(schedules, schedule => targetItems(schedule.target).map(dua => dua.id), today, time),
    // targetItems is rebuilt every render but only reads c.data, which the schedules come from,
    // so c.data is the dependency that matters.
    [c.data, today, time],
  );

  const ranking = useMemo(() => {
    const started = performance.now();
    const result = featuredToday({
      catalog: duas,
      today,
      minuteOfDay,
      savedIds: personalized ? c.data.ids : [],
      interests: personalized ? interests : [],
      recentlyRead: prefs.useReadingHistory ? c.recentlyRead : null,
      featured: prefs.featured,
      schedules: personalized ? signals : [],
    });
    metrics.current.rankings++;
    metrics.current.lastRankingMs = performance.now() - started;
    return result;
  }, [today, minuteOfDay, personalized, c.data.ids, interests, prefs.useReadingHistory, c.recentlyRead, prefs.featured, signals]);

  const [choice, setChoice] = useState(0);
  const shown = settled ? ranking[Math.min(choice, ranking.length - 1)] : undefined;
  const shownId = shown?.dua.id;
  useEffect(() => {
    if (shownId) updatePrefs(value => withFeatured(value, today, shownId));
  }, [shownId, today, updatePrefs]);

  const summary = useMemo(() => summarize(j.journey, today), [j.journey, today]);
  const ready = settled && j.status !== "loading";
  if (ready && metrics.current.readyAt === null) metrics.current.readyAt = performance.now();

  const hijri = hijriDate(today);

  return (
    <main className="today-page">
      <header className="today-hero">
        <h1>{firstName ? `As-salamu alaykum, ${firstName}.` : "As-salamu alaykum."}</h1>
        <p className="today-date">
          <time dateTime={today}>{longDate(today)}</time>
          {hijri && <span title="Umm al-Qura calendar. Your local Islamic date may differ by a day.">{hijri}</span>}
        </p>
      </header>

      {!online && <p className="today-note" role="status">You’re offline. Changes are saved on this device.</p>}

      <div className="today-layout">
        <FeaturedDua
          item={shown}
          index={Math.min(choice, Math.max(ranking.length - 1, 0))}
          count={ranking.length}
          loading={!settled}
          personalized={personalized}
          onNext={() => setChoice(value => (value + 1) % Math.max(ranking.length, 1))}
        />
        <aside className="today-sidebar" aria-labelledby="today-activity-title">
          <h2 id="today-activity-title">Today’s activity</h2>
          <TodayReminders today={today} time={time} featured={shown?.dua} />
          <TodayRoutines today={today} now={now} zone={zone} />
          <TodayJourney j={j} summary={summary} today={today} />
          <TodaySaved />
        </aside>
      </div>
      <TodayPaths minute={minuteOfDay} followed={c.data.followedProfiles} />

      <details className="today-how">
        <summary>How today’s du’a is chosen</summary>
        <p>Featured du’as come from the Qur’an or hadith and include Arabic and a source link.</p>
        <p>Each du’a starts with 1 point. It earns more for a profile you follow (+3), a reminder later today (+2.5), a save (+2) or a shared theme with your saves (+1.5), a reminder around this time (+1.5), or a connection to your recent reading if enabled (+1). Ijabah gives priority to du’as it hasn’t featured in the past seven days. A fixed daily order breaks ties.</p>
        <label className="checkbox">
          <input type="checkbox" checked={prefs.useReadingHistory}
            onChange={event => updatePrefs(value => ({ ...value, useReadingHistory: event.target.checked }))} />
          Use my recent reading on this device
        </label>
        <button type="button" className="today-link" disabled={!prefs.featured.length}
          onClick={() => updatePrefs(value => ({ ...value, featured: value.featured.filter(entry => entry.day === today) }))}>
          Clear past featured du’as
        </button>
      </details>

      <TodayUmmah />
      {diagnostics && <Suspense fallback={null}><TodayDiagnostics metrics={metrics.current} /></Suspense>}
    </main>
  );
}

function TodaySkeleton() {
  return <>
    <span className="visually-hidden" role="status">Loading Today…</span>
    <div className="today-hero today-skeleton" aria-hidden="true"><span /><span /></div>
    <div className="today-featured today-skeleton" aria-hidden="true"><span /><span /><span /></div>
  </>;
}

function FeaturedDua({ item, index, count, loading, personalized, onNext }: {
  item?: Recommendation; index: number; count: number; loading: boolean; personalized: boolean; onNext: () => void;
}) {
  const [modal, setModal] = useState<"read" | "schedule" | "collections" | null>(null);
  if (!item) {
    return <section className="today-featured" aria-labelledby="today-featured-title" aria-busy={loading}>
      <span className="today-marker">Today’s du’a</span>
      {loading ? <>
        <h2 id="today-featured-title" className="visually-hidden">Today’s du’a</h2>
        <div className="today-skeleton" aria-hidden="true"><span /><span /><span /></div>
        <p className="visually-hidden" role="status">Choosing today’s du’a…</p>
      </> : <>
        <h2 id="today-featured-title">A du’a in your own words</h2>
        <p className="today-translation">No sourced du’as are available right now.</p>
        <Link className="today-link" to="/discover">Open the library <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </>}
    </section>;
  }
  const { dua, reasons } = item;
  return (
    <section className="today-featured" aria-labelledby="today-featured-title">
      <div className="today-featured-top">
        <span className="today-marker">Today’s du’a</span>
        {count > 1 && <div className="today-picker">
          <span className="today-position">{index + 1} of {count}</span>
          <button type="button" className="today-control" onClick={onNext}>
            Show another <ArrowRight size={16} aria-hidden="true" />
          </button>
        </div>}
      </div>
      <p className="visually-hidden" role="status">{count > 1 ? `Suggestion ${index + 1} of ${count}: ${dua.title}` : ""}</p>
      <div className="today-stage">
        <div className="today-featured-heading">
          <p className="today-category">{dua.categories?.[0] ?? dua.category}</p>
          <h2 id="today-featured-title">{dua.title}</h2>
        </div>
        <div className="today-actions">
          <button type="button" className="today-control today-control-primary" onClick={() => setModal("read")}><BookOpen size={17} aria-hidden="true" /> Read du’a</button>
          <SaveDuaButton id={dua.id} className="today-control" compact />
          <button type="button" className="today-control" aria-label="Schedule a reminder" onClick={() => setModal("schedule")}><CalendarDays size={17} aria-hidden="true" /> Schedule</button>
          <button type="button" className="today-control" onClick={() => setModal("collections")}><FolderPlus size={17} aria-hidden="true" /> Collections</button>
        </div>
        {dua.arabic && <p key={dua.id} className="today-arabic" lang="ar" dir="rtl">{dua.arabic}</p>}
      </div>
      <div className="today-reading">
        <p className="today-translation">{dua.translation}</p>
        <a className="today-source" href={dua.url} target="_blank" rel="noreferrer">
          <span>{dua.reference} <ArrowUpRight size={13} aria-hidden="true" /></span>
          <span className="visually-hidden"> (opens the source in a new tab)</span>
        </a>
      </div>
      <details className="today-why">
        <summary>Why this du’a?</summary>
        <ul>
          {reasons.map(reason => <li key={reason.code}>{reason.text}{reason.points ? <small> +{reason.points}</small> : null}</li>)}
        </ul>
        {!personalized && <p className="small">Your saved du’as couldn’t be loaded, so this pick uses the library only.</p>}
      </details>
      {modal === "read" && <DuaReader items={[dua]} onClose={() => setModal(null)} />}
      {modal === "schedule" && <ScheduleDialog target={{ kind: "dua", id: dua.id }} onClose={() => setModal(null)} />}
      {modal === "collections" && <CollectionMembershipDialog dua={dua} onClose={() => setModal(null)} />}
    </section>
  );
}

function TodayJourney({ j, summary, today }: { j: ReturnType<typeof useJourney>; summary: ReturnType<typeof summarize>; today: string }) {
  const [justRecorded, setJustRecorded] = useState(false);
  const month = today.slice(0, 7);
  const daysThisMonth = [...summary.byDay.keys()].filter(day => day.startsWith(month)).length;
  const { prefs } = j.journey;
  let body;
  if (j.status === "loading") {
    body = <div className="today-skeleton" aria-hidden="true"><span /><span /></div>;
  } else if (j.status === "error") {
    body = <p className="small" role="alert">Your journey couldn’t be loaded. <button type="button" className="today-link" onClick={j.reload}>Try again</button></p>;
  } else if (!prefs.trackingEnabled) {
    body = <p className="small">Recording is paused. You can resume it in <Link className="today-link" to="/journey">My Journey</Link>.</p>;
  } else {
    body = <>
      {summary.today.length === 0
        ? <button type="button" className="today-control" onClick={() => setJustRecorded(j.record() === "recorded")}>
          <Plus size={16} aria-hidden="true" /> I made du’a today
        </button>
        : <p className="today-recorded" aria-live="polite">
          {justRecorded ? "Recorded for today." : "You recorded du’a today."}{" "}
          <button type="button" className="today-link" onClick={() => j.record()}><Plus size={14} aria-hidden="true" /> Again</button>
        </p>}
      <dl className="today-stats">
        {!prefs.hideStreaks && <div><dt>Current streak</dt><dd>{summary.current} {summary.current === 1 ? "day" : "days"}</dd></div>}
        <div><dt>Days this month</dt><dd>{daysThisMonth}</dd></div>
        <div><dt>All moments</dt><dd>{summary.total}</dd></div>
      </dl>
      {j.pending > 0 && <p className="small">{j.pending} {j.pending === 1 ? "change is" : "changes are"} waiting to sync.</p>}
    </>;
  }
  return (
    <section className="today-subsection" aria-labelledby="today-journey-title" aria-busy={j.status === "loading"}>
      <h3 id="today-journey-title">My Journey</h3>
      {body}
      {j.notice && <p className="small" role="status">{j.notice}</p>}
      <Link className="today-link" to="/journey">Open My Journey <ArrowUpRight size={14} aria-hidden="true" /></Link>
    </section>
  );
}

function notificationPermission() {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

function TodayReminders({ today, time, featured }: { today: string; time: string; featured?: Dua }) {
  const c = useCollection();
  const [reading, setReading] = useState<Dua[] | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const list = c.calendarSchedules
    .filter(schedule => schedule.target.kind!=='routine' && occursOn(schedule, today))
    .map(schedule => ({ schedule, items: c.targetItems(schedule.target) }))
    .filter(entry => entry.items.length > 0)
    .sort((a, b) => a.schedule.time.localeCompare(b.schedule.time));
  const permission = notificationPermission();
  const next = list.find(({ schedule }) => schedule.time >= time)?.schedule.id;
  return (
    <section className="today-subsection" aria-labelledby="today-reminders-title">
      <h3 id="today-reminders-title">Reminders</h3>
      {list.length === 0 ? <>
        <p className="small">No reminders today.</p>
        <div className="today-inline">
          {featured && <button type="button" className="today-link" onClick={() => setScheduling(true)}>Schedule today’s du’a</button>}
          <Link className="today-link" to="/calendar">Open Calendar</Link>
        </div>
      </> : <ol className="today-reminders">
        {list.map(({ schedule, items }) => {
          const done = schedule.time < time;
          return <li key={schedule.id} className={done ? "is-past" : undefined}>
            <time dateTime={`${today}T${schedule.time}`}>{clockLabel(schedule.time)}</time>
            <span>{c.targetName(schedule.target)}{(done || schedule.id === next) && <small>{done ? "Earlier today" : "Next reminder"}</small>}</span>
            <button type="button" className="today-link" onClick={() => setReading(items)} aria-label={`Read ${c.targetName(schedule.target)}`}>Read</button>
          </li>;
        })}
      </ol>}
      {list.length > 0 && permission !== "granted" && <p className="small">
        To get reminders when Ijabah is closed, enable notifications in <Link className="today-link" to="/calendar">Calendar</Link>.
      </p>}
      {reading && <DuaReader items={reading} onClose={() => setReading(null)} />}
      {scheduling && featured && <ScheduleDialog target={{ kind: "dua", id: featured.id }} date={today} onClose={() => setScheduling(false)} />}
    </section>
  );
}

function TodayRoutines({today,now,zone}:{today:string;now:Date;zone:string}) {
  const c=useCollection(),navigate=useNavigate();
  const {routines,sessions,completions}=c.data.routineState;
  if(!routines.length)return null;
  const reminders=c.calendarSchedules.filter(schedule=>schedule.target.kind==='routine');
  const times=new Map<string,Set<string>>();
  for(const reminder of reminders){
    const time=timeOnCalendarDay(reminder,today,zone);
    if(time){
      const routineTimes=times.get(reminder.target.id)??new Set<string>();
      routineTimes.add(time);
      times.set(reminder.target.id,routineTimes);
    }
  }
  const next=reminders.flatMap(reminder=>{
    const occurrence=nextScheduleTime(reminder,now.getTime(),zone);
    return occurrence?[{...occurrence,id:reminder.target.id}]:[];
  }).sort((a,b)=>a.at-b.at)[0];
  const completed=new Set(completions.filter(record=>localDay(record.completedAt,zone)===today).map(record=>record.routineId));
  const draftIds=new Set(sessions.map(session=>session.routineId));
  const relevant=routines.filter(routine=>times.has(routine.id)||draftIds.has(routine.id)||completed.has(routine.id)||next?.id===routine.id);
  const display=relevant.length?relevant:routines.filter(routine=>!routine.paused).slice(0,1);
  return <section className="today-subsection" aria-labelledby="today-routines-title">
    <h3 id="today-routines-title">Routines</h3>
    {next&&<p className="small">Next reminder {next.day===today?'today':longDate(next.day)} at {clockLabel(next.time)}</p>}
    {display.length>0 && <ul className="today-reminders">{display.map(routine=>{
      const labels=[...(times.get(routine.id)??[])].sort().map(clockLabel);
      if(completed.has(routine.id))labels.push('Recorded today');
      if(routine.paused)labels.push('Paused');
      return <li key={routine.id}>
        <span><Link to={routinePath(routine.id)}>{routine.name}</Link>{labels.length>0&&<small>{labels.join(' · ')}</small>}</span>
        {!routine.paused&&<button type="button" className="today-link" onClick={()=>{
          if(c.startRoutine(routine.id))navigate(`${routinePath(routine.id)}?read=1`);
          else c.announce('The routine could not be saved. Check your organizer sync status.');
        }}>{draftIds.has(routine.id)?'Resume routine':'Start routine'}</button>}
      </li>;
    })}</ul>}
    <Link className="today-link" to={routinePath()}>All routines <ArrowUpRight size={14} aria-hidden="true"/></Link>
  </section>;
}

function TodaySaved() {
  const c = useCollection();
  const [reading, setReading] = useState<Dua[] | null>(null);
  const readCount = c.items.filter(dua => c.read.includes(dua.id)).length;
  const recent = [...c.items]
    .filter(dua => !dua.personal)
    .sort((a, b) => (c.data.savedAt[b.id] ?? "").localeCompare(c.data.savedAt[a.id] ?? ""))
    .slice(0, 3);
  const collections = c.data.collections.slice(0, 4);
  return (
    <section className="today-subsection" aria-labelledby="today-saved-title">
      <div className="today-section-heading">
        <h3 id="today-saved-title">Saved du’as</h3>
        <Link className="today-link" to="/my-duas">My Du’as <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </div>
      {c.items.length > 0 && <div className="today-library-progress">
        <label htmlFor="today-library-progress">{readCount} of {c.items.length} marked as read</label>
        <progress id="today-library-progress" max={c.items.length} value={readCount} />
        <button type="button" className="today-control" onClick={() => setReading(c.items)}>Read saved du’as</button>
      </div>}
      <div>
        {recent.length > 0 ? <details className="today-recent">
          <summary>Recently saved</summary>
          <ul className="today-saved">
            {recent.map(dua => <li key={dua.id}>
              <button type="button" onClick={() => setReading([dua])}>{dua.title}<ArrowUpRight size={14} aria-hidden="true" /></button>
              <small>{dua.reference}</small>
            </li>)}
          </ul>
        </details> : c.items.length === 0 && <div>
          <p className="small">No saved du’as yet.</p>
          <Link className="today-link" to="/discover">Browse the library <ArrowUpRight size={14} aria-hidden="true" /></Link>
        </div>}
        {collections.length > 0 && <div>
          <h4>Collections</h4>
          <ul className="today-collections">
            {collections.map(group => <li key={group.id}>
              <Link to={`/my-duas?collection=${encodeURIComponent(group.id)}`}>{group.name}<small>{c.collectionItems(group.id).length}</small></Link>
            </li>)}
          </ul>
        </div>}
      </div>
      {reading && <DuaReader items={reading} onClose={() => setReading(null)} />}
    </section>
  );
}

function TodayUmmah() {
  return (
    <section className="today-section today-ummah" aria-labelledby="today-ummah-title">
      <h2 id="today-ummah-title">Remember the Ummah</h2>
      <Link className="today-control" to="/discover/ummah">Open the Ummah Corner <ArrowUpRight size={16} aria-hidden="true" /></Link>
    </section>
  );
}

function TodayPaths({ minute, followed }: { minute: number; followed: string[] }) {
  const hour = Math.floor(minute / 60);
  const profile = duaProfiles.find(item => followed.includes(item.id));
  return (
    <nav className="today-paths" aria-label="Explore Ijabah">
      {(hour >= 20 || hour < 4) && <Link to="/tahajjud">Tahajjud</Link>}
      <Link to={profile ? `/discover/profiles/${profile.id}` : "/discover/profiles"}>{profile?.title ?? "Du’a Profiles"}</Link>
      <Link to="/discover/azkar">Azkar</Link>
      <Link to="/calendar">Calendar</Link>
      <Link to="/discover">Du’a library</Link>
    </nav>
  );
}
