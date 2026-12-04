import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  ArrowUpRight, BellRing, BookOpen, CalendarDays, Compass, FolderHeart, Globe, HandHeart, Moon, NotebookPen, Plus, RefreshCw,
} from "lucide-react";
import { useAuth } from "../state/Auth";
import { useCollection } from "../state/Collection";
import { profileFirstName } from "../state/authProtocol";
import { useJourney } from "../state/useJourney";
import { useLocalMinute } from "../state/useLocalMinute";
import { useOnline } from "../state/useOnline";
import { deviceTimeZone, summarize } from "../state/journey";
import { featuredToday, localClock, scheduleSignals, type Interest, type Recommendation } from "../state/personalization";
import { parseTodayPrefs, storeTodayPrefs, todayPrefsKey, withFeatured, type TodayPrefs } from "../state/todayPrefs";
import { duas, type Dua } from "../data/duas";
import { duaProfiles } from "../data/duaProfiles";
import { ummahDua } from "../data/ummahDua";
import { occursOn } from "../utils/schedules";
import { SaveDuaButton } from "./DuaCard";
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

function welcome(minute: number) {
  const hour = Math.floor(minute / 60);
  if (hour >= 4 && hour < 11) return { part: "morning", line: "Before the day fills up, a moment for du’a." };
  if (hour >= 11 && hour < 17) return { part: "afternoon", line: "A pause in the middle of the day, for whatever is on your heart." };
  if (hour >= 17 && hour < 21) return { part: "evening", line: "The day is winding down. Bring what it held to Allah." };
  return { part: "night", line: "The world is quiet. Take your time." };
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
  const schedules = c.calendarSchedules;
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

  const greeting = welcome(minuteOfDay);
  const hijri = hijriDate(today);

  return (
    <main className="today-page">
      <header className="today-hero">
        <p className="today-date">
          <time dateTime={today}>{longDate(today)}</time>
          {hijri && <span title="Umm al-Qura calendar. Your local Islamic date may differ by a day."> · {hijri}</span>}
        </p>
        <h1>{firstName ? `As-salamu alaykum, ${firstName}.` : "As-salamu alaykum."}</h1>
        <p className="today-welcome">{greeting.line}</p>
      </header>

      {!online && <p className="today-note" role="status">You’re offline. Everything here still works; anything you record is kept on this device and synced when you’re back.</p>}

      <div className="today-grid">
        <FeaturedDua
          item={shown}
          index={Math.min(choice, Math.max(ranking.length - 1, 0))}
          count={ranking.length}
          loading={!settled}
          personalized={personalized}
          onNext={() => setChoice(value => (value + 1) % Math.max(ranking.length, 1))}
        />
        <div className="today-side">
          <JourneyCard j={j} summary={summary} today={today} />
          <RemindersCard today={today} time={time} featured={shown?.dua} />
        </div>
      </div>

      <div className="today-grid today-grid-even">
        <SavedCard />
        <UmmahCard />
      </div>

      <Paths minute={minuteOfDay} followed={c.data.followedProfiles} hasSchedules={schedules.length > 0} />

      <details className="today-how">
        <summary>How today’s du’a is chosen</summary>
        <p>Ijabah picks from sourced du’as in the library (Qur’an or hadith, with Arabic and a link to the source). Personal du’as and composed prayers are never featured, and nothing you write leaves your device for this.</p>
        <p>Each du’a starts with 1 point, then gains points if it fits a profile you follow (+3), you’ve scheduled it for later today (+2.5), you saved it (+2) or it shares a theme with what you saved (+1.5), you usually return to it around this time (+1.5), or, if you allow it, it relates to what you read recently (+1). Du’as featured in the last 7 days wait their turn. Ties are settled by a fixed daily order, so the same situation always gives the same result.</p>
        <label className="checkbox">
          <input type="checkbox" checked={prefs.useReadingHistory}
            onChange={event => updatePrefs(value => ({ ...value, useReadingHistory: event.target.checked }))} />
          Let du’as I’ve recently read shape suggestions (stays on this device)
        </label>
        <button type="button" className="underlined" disabled={!prefs.featured.length}
          onClick={() => updatePrefs(value => ({ ...value, featured: value.featured.filter(entry => entry.day === today) }))}>
          Forget which du’as were featured before today
        </button>
      </details>

      {diagnostics && <Suspense fallback={null}><TodayDiagnostics metrics={metrics.current} /></Suspense>}
    </main>
  );
}

function TodaySkeleton() {
  return <>
    <span className="visually-hidden" role="status">Preparing your day…</span>
    <div className="today-hero today-skeleton" aria-hidden="true"><span /><span /><span /></div>
    <div className="today-grid" aria-hidden="true">
      <div className="today-card today-featured today-skeleton"><span /><span /><span /></div>
      <div className="today-side"><div className="today-card today-skeleton"><span /><span /></div><div className="today-card today-skeleton"><span /><span /></div></div>
    </div>
  </>;
}

function FeaturedDua({ item, index, count, loading, personalized, onNext }: {
  item?: Recommendation; index: number; count: number; loading: boolean; personalized: boolean; onNext: () => void;
}) {
  const [modal, setModal] = useState<"read" | "schedule" | null>(null);
  if (!item) {
    return <section className="today-card today-featured" aria-labelledby="today-featured-title" aria-busy={loading}>
      <span className="eyebrow">TODAY’S DU’A</span>
      {loading ? <>
        <h2 id="today-featured-title" className="visually-hidden">Today’s du’a</h2>
        <div className="today-skeleton" aria-hidden="true"><span /><span /><span /></div>
        <p className="visually-hidden" role="status">Choosing today’s du’a…</p>
      </> : <>
        <h2 id="today-featured-title">A du’a in your own words</h2>
        <p className="today-translation">No sourced du’as are available in this version of Ijabah right now. You can always make du’a in your own words.</p>
        <Link className="underlined" to="/discover">Open the library <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </>}
    </section>;
  }
  const { dua, reasons } = item;
  return (
    <section className="today-card today-featured" aria-labelledby="today-featured-title">
      <div className="today-featured-top">
        <span className="eyebrow">TODAY’S DU’A · {dua.categories?.[0] ?? dua.category}</span>
        {count > 1 && <button type="button" className="today-another" onClick={onNext}>
          <RefreshCw size={15} aria-hidden="true" /> Show another
        </button>}
      </div>
      <p className="visually-hidden" role="status">{count > 1 ? `Suggestion ${index + 1} of ${count}: ${dua.title}` : ""}</p>
      <h2 id="today-featured-title">{dua.title}</h2>
      {dua.arabic && <p className="arabic today-arabic" lang="ar" dir="rtl">{dua.arabic}</p>}
      <p className="today-translation">{dua.translation}</p>
      <a className="today-source" href={dua.url} target="_blank" rel="noreferrer">
        {dua.reference} <ArrowUpRight size={14} aria-hidden="true" /><span className="visually-hidden"> (opens the source in a new tab)</span>
      </a>
      <div className="today-actions">
        <button type="button" className="button" onClick={() => setModal("read")}><BookOpen size={17} aria-hidden="true" /> Read du’a</button>
        <SaveDuaButton id={dua.id} />
        <button type="button" className="button outline" onClick={() => setModal("schedule")}><CalendarDays size={17} aria-hidden="true" /> Schedule a reminder</button>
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
    </section>
  );
}

function JourneyCard({ j, summary, today }: { j: ReturnType<typeof useJourney>; summary: ReturnType<typeof summarize>; today: string }) {
  const [justRecorded, setJustRecorded] = useState(false);
  const month = today.slice(0, 7);
  const daysThisMonth = [...summary.byDay.keys()].filter(day => day.startsWith(month)).length;
  const { prefs } = j.journey;
  let body;
  if (j.status === "loading") {
    body = <div className="today-skeleton" aria-hidden="true"><span /><span /></div>;
  } else if (j.status === "error") {
    body = <p className="small" role="alert">Your journey couldn’t be loaded. <button type="button" className="underlined" onClick={j.reload}>Try again</button></p>;
  } else if (!prefs.trackingEnabled) {
    body = <p className="small">Recording is paused. You can resume it in <Link className="underlined" to="/journey">My Journey</Link>.</p>;
  } else {
    body = <>
      {summary.today.length === 0
        ? <button type="button" className="today-record" onClick={() => setJustRecorded(j.record() === "recorded")}>
          <HandHeart size={20} aria-hidden="true" /> I made du’a today
        </button>
        : <p className="today-recorded" aria-live="polite">
          {justRecorded ? "Recorded. May Allah accept it from you." : "You recorded du’a today."}{" "}
          <button type="button" className="underlined" onClick={() => j.record()}><Plus size={14} aria-hidden="true" /> Again</button>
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
    <section className="today-card" aria-labelledby="today-journey-title" aria-busy={j.status === "loading"}>
      <h2 id="today-journey-title"><NotebookPen size={18} aria-hidden="true" /> My Journey</h2>
      <p className="small">Only you see this. Nothing is recorded unless you press the button.</p>
      {body}
      {j.notice && <p className="small" role="status">{j.notice}</p>}
      <Link className="underlined" to="/journey">Open My Journey <ArrowUpRight size={14} aria-hidden="true" /></Link>
    </section>
  );
}

function notificationPermission() {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

function RemindersCard({ today, time, featured }: { today: string; time: string; featured?: Dua }) {
  const c = useCollection();
  const [reading, setReading] = useState<Dua[] | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const list = c.calendarSchedules
    .filter(schedule => occursOn(schedule, today))
    .map(schedule => ({ schedule, items: c.targetItems(schedule.target) }))
    .filter(entry => entry.items.length > 0)
    .sort((a, b) => a.schedule.time.localeCompare(b.schedule.time));
  const permission = notificationPermission();
  return (
    <section className="today-card" aria-labelledby="today-reminders-title">
      <h2 id="today-reminders-title"><BellRing size={18} aria-hidden="true" /> Today’s reminders</h2>
      {list.length === 0 ? <>
        <p className="small">No reminders today. A reminder is a gentle invitation to return, never an obligation.</p>
        <div className="today-inline">
          {featured && <button type="button" className="underlined" onClick={() => setScheduling(true)}>Schedule today’s du’a</button>}
          <Link className="underlined" to="/calendar">Open Calendar</Link>
        </div>
      </> : <ol className="today-reminders">
        {list.map(({ schedule, items }) => {
          const done = schedule.time < time;
          return <li key={schedule.id} className={done ? "is-past" : undefined}>
            <time dateTime={`${today}T${schedule.time}`}>{clockLabel(schedule.time)}</time>
            <span>{c.targetName(schedule.target)}{done && <small> · earlier today</small>}</span>
            <button type="button" className="underlined" onClick={() => setReading(items)} aria-label={`Read ${c.targetName(schedule.target)}`}>Read</button>
          </li>;
        })}
      </ol>}
      {list.length > 0 && permission !== "granted" && <p className="small">
        These show here whenever you open Ijabah. To be reminded while it’s closed, turn on notifications in <Link className="underlined" to="/calendar">Calendar</Link>.
      </p>}
      {reading && <DuaReader items={reading} onClose={() => setReading(null)} />}
      {scheduling && featured && <ScheduleDialog target={{ kind: "dua", id: featured.id }} date={today} onClose={() => setScheduling(false)} />}
    </section>
  );
}

function SavedCard() {
  const c = useCollection();
  const recent = [...c.items]
    .filter(dua => !dua.personal)
    .sort((a, b) => (c.data.savedAt[b.id] ?? "").localeCompare(c.data.savedAt[a.id] ?? ""))
    .slice(0, 3);
  const collections = c.data.collections.slice(0, 4);
  return (
    <section className="today-card" aria-labelledby="today-saved-title">
      <h2 id="today-saved-title"><FolderHeart size={18} aria-hidden="true" /> From My Du’as</h2>
      {c.items.length === 0 ? <>
        <p className="small">Nothing saved yet. When a du’a speaks to you, save it and it will wait for you here.</p>
        <Link className="underlined" to="/discover">Find a du’a to keep <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </> : <>
        <ul className="today-saved">
          {recent.map(dua => <li key={dua.id}><span>{dua.title}</span><small>{dua.reference}</small></li>)}
          {recent.length === 0 && <li><span>Your personal du’as</span><small>Kept privately in My Du’as</small></li>}
        </ul>
        {collections.length > 0 && <ul className="today-chips" aria-label="Your collections">
          {collections.map(group => <li key={group.id}>
            <Link to={`/my-duas?collection=${encodeURIComponent(group.id)}`}>{group.name} <small>{c.collectionItems(group.id).length}</small></Link>
          </li>)}
        </ul>}
        <Link className="underlined" to="/my-duas">All {c.items.length} saved du’as <ArrowUpRight size={14} aria-hidden="true" /></Link>
      </>}
    </section>
  );
}

function UmmahCard() {
  const firstLine = ummahDua.translation.split("\n")[1] ?? ummahDua.translation;
  return (
    <section className="today-card today-ummah" aria-labelledby="today-ummah-title">
      <h2 id="today-ummah-title"><Globe size={18} aria-hidden="true" /> Don’t forget the Ummah</h2>
      <p className="today-ummah-line">“{firstLine}”</p>
      <p className="small">{ummahDua.reference}</p>
      <Link className="underlined" to="/discover/ummah">Keep them in your du’a today <ArrowUpRight size={14} aria-hidden="true" /></Link>
    </section>
  );
}

function Paths({ minute, followed, hasSchedules }: { minute: number; followed: string[]; hasSchedules: boolean }) {
  const hour = Math.floor(minute / 60);
  const night = hour >= 20 || hour < 4;
  const profile = duaProfiles.find(item => followed.includes(item.id));
  const paths = [
    night && { to: "/tahajjud", icon: Moon, title: "Tahajjud tonight", text: "Find the last third of your night" },
    profile
      ? { to: `/discover/profiles/${profile.id}`, icon: Compass, title: profile.title, text: "The profile you follow" }
      : { to: "/discover/profiles", icon: Compass, title: "Du’a Profiles", text: "Follow one to shape suggestions" },
    { to: "/discover/azkar", icon: BookOpen, title: "Azkar", text: "Remembrance after salah" },
    hasSchedules
      ? { to: "/calendar", icon: CalendarDays, title: "Your calendar", text: "See the week ahead" }
      : { to: "/calendar", icon: CalendarDays, title: "Plan a time", text: "Set a reminder to return" },
    { to: "/discover", icon: ArrowUpRight, title: "The library", text: "Words for every season" },
  ].filter(Boolean).slice(0, 4) as { to: string; icon: typeof Moon; title: string; text: string }[];
  return (
    <nav className="today-paths" aria-label="Continue in Ijabah">
      {paths.map(({ to, icon: Icon, title, text }) => (
        <Link key={to + title} to={to}>
          <Icon size={20} aria-hidden="true" />
          <strong>{title}</strong>
          <span>{text}</span>
        </Link>
      ))}
    </nav>
  );
}
