import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, matchPath, Navigate, NavLink, Outlet, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowUpRight,
  BookOpen,
  Menu,
  X,
  Moon,
  Search,
  CalendarDays,
  ListOrdered,
  FolderHeart,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { duas, publishedDuas, type Dua } from "./data/duas";
import { duaTopics, duaTopicPath, libraryMetadata, topicDuas } from "./data/duaTopics";
import { canUseSemanticSearch, createDuaSearcher, maximumQueryLength } from "./utils/duaSearch";
import { loadDuaSemantics, type DuaSemanticModel } from "./utils/duaSemantics";
import { useCollection } from "./state/Collection";
import { DuaCard } from "./components/DuaCard";
import { TahajjudCalculator } from "./components/TahajjudCalculator";
import "./components/arrival.css";
import { DesertHero } from "./components/DesertHero";
import { TodaysDua } from "./components/TodaysDua";
import { ReadingHistory } from "./components/ReadingHistory";
import { DiscoverReflections, DiscoverSections } from "./components/DiscoverSections";
import { TahajjudEntrance } from "./components/TahajjudEntrance";
import { TahajjudCollection } from './components/TahajjudCollection';
import "./components/dua-calendar.css";
import { collectionDate, dateKey, fullDate, routinePath } from "./utils/calendar";
import { supabase } from "./state/supabase";
import { useAuth } from "./state/Auth";
import { AuthCallback, AuthForm, AccountPage } from "./components/Account";
import { AuthWelcome, WelcomePreview } from "./components/AuthWelcome";
import { profileFirstName } from "./state/authProtocol";
import { CloudOrganizerStatus } from "./components/CloudOrganizerStatus";
import { useOnline } from "./state/useOnline";

const MyDuasPage = lazy(() => import("./components/MyDuasPage").then(({ MyDuasPage }) => ({ default: MyDuasPage })));
const DuaCalendar = lazy(() => import("./components/DuaCalendar").then(({ DuaCalendar }) => ({ default: DuaCalendar })));
const DuaProfilesPage = lazy(() => import("./components/DuaProfiles").then(({ DuaProfilesPage }) => ({ default: DuaProfilesPage })));
const DuaMomentsPage = lazy(() => import("./components/DuaMomentsPage"));
const UmmahCorner = lazy(() => import("./components/UmmahCorner"));
const UpliftersPage = lazy(() => import("./components/UpliftersPage"));
const AzkarPage = lazy(() => import("./components/AzkarPage"));
const JourneyPage = lazy(() => import("./components/JourneyPage"));
const TodayPage = lazy(() => import("./components/TodayPage"));
const RoutinesPage = lazy(() => import("./components/RoutinesPage"));
const Arrival = lazy(() => import("./components/Arrival").then(({ Arrival }) => ({ default: Arrival })));

function Navbar() {
  const [open, setOpen] = useState(false),
    c = useCollection(),
    location = useLocation();
  const menuToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);
  const home = location.pathname === "/";
  const today = location.pathname === "/today";
  return (
    <header className={`navbar desert-nav${home ? " desert-nav-home" : ""}${today ? " today-nav" : ""}`}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          setOpen(false);
          menuToggle.current?.focus();
        }
      }}>
      <Link to="/" className="brand" aria-label="Ijabah home">
        <img src="/assets/ijabah-logo-desert-sky.jpg" alt="" />
        <span>
          Ijabah{!home && <small>ONE DUA AWAY</small>}
        </span>
      </Link>
      <button
        ref={menuToggle}
        className="menu-toggle"
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        aria-controls="main-nav"
        onClick={() => setOpen(!open)}
      >
        {open ? <X /> : <Menu />}
      </button>
      <nav
        id="main-nav"
        className={open ? "open" : ""}
        aria-label="Main navigation"
        onClick={(event) => {
          const link = (event.target as Element).closest("a");
          if (open && link) {
            setOpen(false);
            requestAnimationFrame(() => document.getElementById("content")?.focus({ preventScroll: true }));
          }
        }}
      >
        <NavLink to="/discover" className={({ isActive }) => isActive || location.pathname === "/today" ? "active" : undefined}>Discover</NavLink>
        <NavLink to="/my-duas">
          My Du’as <span id="saved-dua-count" className="count">
            {c.items.length}
            {c.addition && <span key={c.addition.key} className="collection-count-gain" aria-hidden="true">+1</span>}
          </span>
        </NavLink>
        <NavLink to="/calendar">Calendar</NavLink>
        <NavLink to="/tahajjud">Tahajjud</NavLink>
        <NavLink to="/about">About</NavLink>
        <NavLink to="/account" className={({ isActive }) => isActive || location.pathname === "/journey" ? "active" : undefined}>Account</NavLink>
      </nav>
      {!home && !today && <Link className="nav-quiet" to="/my-duas">
        <BookOpen size={16} /> A moment for you
      </Link>}
    </header>
  );
}
function CollectionFeedback() {
  const { addition, items, notice } = useCollection();
  const reducedMotion = useReducedMotion();
  if (notice) return <div className="collection-toast" role="status">{notice}</div>;
  if (!addition) return null;

  const { origin, key } = addition;
  const target = document.getElementById("saved-dua-count")?.getBoundingClientRect();
  const targetVisible = target && target.width > 0 && target.top >= 0 && target.bottom <= window.innerHeight;
  const startX = origin.left + origin.width / 2;
  const startY = origin.top + origin.height / 2;
  const endX = targetVisible ? target.left + target.width / 2 : window.innerWidth / 2;
  const endY = targetVisible ? target.top + target.height / 2 : window.innerHeight - 48;
  const bend = Math.min(70, Math.abs(endX - startX) / 3 + 20);

  return <>
    {!reducedMotion && <motion.span
      key={key}
      className="collection-flight"
      aria-hidden="true"
      style={{ left: startX - 18, top: startY - 18 }}
      initial={{ x: 0, y: 0, scale: 1, opacity: 1 }}
      animate={{
        x: [0, (endX - startX) * .45, endX - startX],
        y: [0, (endY - startY) * .45 - bend, endY - startY],
        scale: [1, 1.1, .35],
        opacity: [1, 1, 0],
      }}
      transition={{ duration: .58, ease: "easeInOut" }}
    ><BookOpen size={16} /></motion.span>}
    <div key={`added-${key}`} className="collection-toast collection-added" role="status">
      <FolderHeart size={17} aria-hidden="true" />
      <strong>+1</strong> Added to My Du’as <span>· {items.length} total</span>
    </div>
  </>;
}

function Footer() {
  const today = useLocation().pathname === "/today";
  return (
    <footer className={today ? "desert-footer today-footer" : "desert-footer"}>
      <Link className="footer-brand" to="/">
        Ijabah
      </Link>
      {!today && <>
        <span>A little closer, one du’a at a time.</span>
        <span>Made for moments that matter.</span>
      </>}
    </footer>
  );
}
function Heading({
  eyebrow,
  title,
  text,
  primary = false,
}: {
  eyebrow: string;
  title: string;
  text?: string;
  primary?: boolean;
}) {
  const Title = primary ? "h1" : "h2";
  return (
    <div className="section-heading">
      <span className="eyebrow">{eyebrow}</span>
      <Title>{title}</Title>
      {text && <p>{text}</p>}
    </div>
  );
}
function CalendarLayout() {
  const { pathname } = useLocation();
  const showingRoutines = Boolean(matchPath("/calendar/routines/:id?", pathname));

  return (
    <main className={`section page calendar-page${showingRoutines ? " calendar-page--routines" : ""}`}>
      <header className="section-heading calendar-heading">
        <h1>My Du’a Calendar</h1>
        <p>Plan your du’as, reminders, and reading routines.</p>
      </header>
      <nav className="calendar-views" aria-label="Calendar sections">
        <NavLink to="/calendar" end><CalendarDays size={18} aria-hidden="true" /> Dates</NavLink>
        <NavLink to={routinePath()}><ListOrdered size={18} aria-hidden="true" /> Routines</NavLink>
      </nav>
      <Outlet />
    </main>
  );
}

function LegacyRoutineRoute() {
  const { id } = useParams();
  const { search, hash } = useLocation();
  // Existing reminder notifications and bookmarks use this route.
  return <Navigate to={{ pathname: routinePath(id), search, hash }} replace />;
}

function Home({ onReplayIntro }: { onReplayIntro: () => void }) {
  const c = useCollection();
  const { loading, session } = useAuth();
  return (
    <main className="desert-home">
      <DesertHero showSignup={Boolean(supabase && !loading && !session)} />
      <section className="intro-strip">
        <span lang="ar" dir="rtl">
          وَقَالَ رَبُّكُمُ ادْعُونِي أَسْتَجِبْ لَكُمْ
        </span>
        <p>
          “Call upon Me; I will respond to you.”{" "}
          <a href="https://quran.com/40/60" target="_blank" rel="noreferrer">
            Qur’an 40:60 ↗
          </a>
        </p>
        <div className="desert-intro-actions">
          <button type="button" className="desert-replay" onClick={onReplayIntro}>
            Replay the Three Ways intro
          </button>
        </div>
      </section>
      <TodaysDua />
      <ReadingHistory />
      <section id="featured" className="section">
        <div className="section-top">
          <Heading
            eyebrow="FROM THE LIBRARY"
            title="Du’as to read"
          />
          <Link className="underlined" to="/discover">
            Explore the library <ArrowUpRight size={16} />
          </Link>
        </div>
        <div className="dua-grid">
          {duas.slice(0, 2).map((d) => (
            <DuaCard key={d.id} dua={d} />
          ))}
        </div>
      </section>
      <section className="section categories-section">
        <Heading
          eyebrow="DISCOVER"
          title="Browse by topic"
        />
        <div className="category-grid">
          {[
            ["Everyday blessings", "Du’as for daily life"],
            ["Guidance", "Du’as for direction and steadiness"],
            ["Knowledge", "Du’as for useful knowledge"],
          ].map(([name, desc]) => (
            <Link
              key={name}
              to={duaTopicPath(duaTopics.find(topic => topic.name === name)!)}
            >
              <h3>{name}</h3>
              <p>{desc}</p>
              <ArrowUpRight size={22} />
            </Link>
          ))}
        </div>
      </section>
      <section className="night-feature">
        <div className="night-feature-image" />
        <div>
          <span className="eyebrow">TAHAJJUD TONIGHT</span>
          <h2>Find the last third of the night</h2>
          <Link className="button light" to="/tahajjud">
            Check Tahajjud time <Moon size={17} aria-hidden="true" />
          </Link>
        </div>
      </section>
      <section className="collection-invite section">
        <span className="eyebrow">YOUR PERSONAL PRAYER JOURNAL</span>
        <h2>My Du’as</h2>
        <p>{c.items.length > 0 ? `${c.items.length} saved` : "Save du’as and organize them into collections."}</p>
        <Link className="button" to="/my-duas">
          Your Du’a Collection <ArrowUpRight size={18} />
        </Link>
      </section>
      <section className="purpose">
        <span className="eyebrow">THE HEART OF IJABAH</span>
        <p>
          Making du’a should feel accessible,
          <br />
          intentional, and deeply personal.
        </p>
        <Link to="/about" className="underlined">
          Our story <ArrowUpRight size={16} />
        </Link>
      </section>
    </main>
  );
}
const searchPublishedDuas = createDuaSearcher(publishedDuas);
const searchExamples = ["I’m worried about my exams", "I need patience", "Make du’a for my parents"];

function Discover({ prophetic = false }: { prophetic?: boolean }) {
  const { topicSlug } = useParams();
  const topic = duaTopics.find(item => item.slug === topicSlug);
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState("");
  const [trans, setTrans] = useState(false);
  const [model, setModel] = useState<DuaSemanticModel | null>();
  const { hash, key: navigationKey } = useLocation();
  const searchInput = useRef<HTMLInputElement>(null);
  const category = params.get("category") || "All";
  const collection = useCollection();
  const selected = collectionDate(params.get("date"));
  const day = dateKey(selected);
  const count = collection.dayCount(day);
  const calendarDay = params.has("date") ? day : undefined;
  const library = topic ? topicDuas(duas, topic) : prophetic ? duas.filter((dua) => dua.prophet) : duas;
  const categories = ["All", ...new Set(library.filter(dua => dua.url).flatMap((d) => d.categories ?? [d.category]))];
  const activeCategory = !topic && categories.includes(category) ? category : "All";
  const scoped = library.filter(dua => activeCategory === "All" || (dua.categories ?? [dua.category]).includes(activeCategory));
  const searching = Boolean(query.trim());
  const needsModel = canUseSemanticSearch(query);
  const semanticLoading = needsModel && model === undefined;
  const scope = useMemo(() => new Set((topic ? topicDuas(publishedDuas, topic) : publishedDuas)
    .filter(dua => (!prophetic || dua.prophet) && (activeCategory === "All" || (dua.categories ?? [dua.category]).includes(activeCategory)))
    .map(dua => dua.id)), [activeCategory, prophetic, topic]);
  const results = useMemo(() => searching ? searchPublishedDuas(query, { model, scope }) : [], [query, model, scope, searching]);
  const countFound = searching ? results.length : scoped.length;

  useEffect(() => {
    if (!needsModel || model !== undefined) return;
    let active = true;
    loadDuaSemantics().then(
      value => { if (active) setModel(value); },
      () => { if (active) setModel(null); },
    );
    return () => { active = false; };
  }, [model, needsModel]);

  useEffect(() => {
    if (hash !== "#dua-search") return;
    searchInput.current?.focus();
  }, [hash, navigationKey]);

  function setCategory(value: string) {
    const next = new URLSearchParams(params);
    if (value === "All") next.delete("category");
    else next.set("category", value);
    setParams(next, { replace: true });
  }

  const groups = new Map<string, Dua[]>();
  for (const dua of searching ? [] : scoped) {
    const prophet = dua.prophetGroup ?? dua.prophet ?? "";
    const entries = groups.get(prophet);
    if (entries) entries.push(dua);
    else groups.set(prophet, [dua]);
  }
  const orderedGroups = [...groups].sort(([left], [right]) => {
    if (!left) return 1;
    if (!right) return -1;
    return left.localeCompare(right, "en");
  });
  if (topicSlug && !topic) return <Navigate to="/discover" replace />;
  return (
    <main className="section page discover-page">
      <Heading
        eyebrow="THE DU’A LIBRARY"
        title={topic?.title ?? (prophetic ? "Prophetic Du’as" : "Discover du’as")}
        text={topic?.description ?? (prophetic ? "Read and save supplications from the lives of the prophets in the Qur’an." : undefined)}
        primary
      />
      <div className="discover-toolbar">
        <div id="dua-search" className="dua-search-field" role="search" aria-label="Du’a library">
          <Search size={21} aria-hidden="true" />
          <input
            ref={searchInput}
            id="dua-search-input"
            type="search"
            aria-label="Search du’as by topic, verse, or situation"
            placeholder="Search du’as…"
            maxLength={maximumQueryLength}
            autoComplete="off"
            dir="auto"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape" && query) { event.preventDefault(); setQuery(""); } }}
          />
          {query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); searchInput.current?.focus(); }}>
            <X size={19} aria-hidden="true" />
          </button>}
        </div>
        <div className="dua-search-options">
          {!topic && <div className="discover-category">
            <label htmlFor="dua-search-category">Category</label>
            <select id="dua-search-category" value={activeCategory} onChange={(event) => setCategory(event.target.value)}>
              {categories.map((option) => <option key={option} value={option}>{option === "All" ? "All categories" : option}</option>)}
            </select>
          </div>}
          <label className="checkbox">
            <input type="checkbox" checked={trans} onChange={(e) => setTrans(e.target.checked)} />
            Show transliteration
          </label>
        </div>
        {!searching && !topic && !prophetic && <div className="discover-search-examples" aria-label="Suggested searches">
          {searchExamples.map(example => <button key={example} type="button" onClick={() => {
            setQuery(example);
            searchInput.current?.focus();
          }}>{example}</button>)}
        </div>}
      </div>
      {!searching && <DiscoverSections />}
      {!prophetic && !calendarDay && !searching && activeCategory === "All" && <>
        <nav className="discover-topic-links" aria-label="Browse du’a topics">
          {topic && <Link to="/discover">All du’as</Link>}
          {duaTopics.map(item => <NavLink key={item.slug} to={duaTopicPath(item)}>{item.name}</NavLink>)}
        </nav>
        {!topic && <DiscoverReflections />}
      </>}
      {calendarDay && <div className="daily-browse-bar">
        <div>
          <CalendarDays size={20} aria-hidden="true" />
          <span>Collecting for <strong>{fullDate.format(selected)}</strong></span>
        </div>
        <Link className="button" to={`/calendar?date=${day}`}>
          <BookOpen size={17} />
          Gathered for this day <span className="count" aria-live="polite">{count}</span>
        </Link>
      </div>
      }
      <h2 className="small dua-search-status">
        <span role="status" aria-atomic="true">
          {countFound} {countFound === 1 ? "du’a" : "du’as"}{searching && semanticLoading ? " · Checking related meanings…" : ""}
          {searching && needsModel && model === null ? " · Showing word and topic matches" : ""}
        </span>
      </h2>
      {searching ? <div className="dua-grid">
        {results.map(({ dua, reason }) => <DuaCard key={dua.id} dua={dua} transliteration={trans} day={calendarDay} searchReason={reason} />)}
      </div> : <div className="dua-library-groups">
        {orderedGroups.map(([prophet, entries]) => (
          <section className="dua-library-group" key={prophet}>
            <h2>{prophet ? `Prophet ${prophet}` : "Other du’as"}</h2>
            <div className="dua-grid">
              {entries.map(dua => (
                <DuaCard key={dua.id} dua={dua} transliteration={trans} day={calendarDay} />
              ))}
            </div>
          </section>
        ))}
      </div>}
      {!countFound && !semanticLoading && (
        <div className="empty dua-search-empty">
          <h3>No matching du’as</h3>
          <p>Try a shorter phrase such as “patience,” a different topic, or a source reference such as “20:114.”</p>
          {activeCategory !== "All" && <button className="button" type="button" onClick={() => setCategory("All")}>Search all categories</button>}
          {query && <button className="button" type="button" onClick={() => { setQuery(""); searchInput.current?.focus(); }}>Clear search</button>}
        </div>
      )}
      <p className="source-note">
        Source references accompany the du’as. English meanings and transliteration are
        reading aids. {prophetic && (
          <a href="https://quran.com/duas/prophets" target="_blank" rel="noreferrer">
            View the collection on Quran.com ↗
          </a>
        )}
      </p>
    </main>
  );
}
function Tahajjud() {
  const reduced = useReducedMotion();
  const pageLocation = useLocation();
  const [intro, setIntro] = useState(!reduced && !pageLocation.hash);
  const heading = useRef<HTMLHeadingElement>(null);
  const finishIntro = useCallback(() => setIntro(false), []);
  useEffect(() => {
    if (!pageLocation.hash) setIntro(!reduced);
  }, [pageLocation.key, pageLocation.hash, reduced]);
  useEffect(() => {
    if (pageLocation.hash !== "#calculator") return;
    const frame = requestAnimationFrame(() => {
      const calculator = document.getElementById("calculator");
      calculator?.focus({ preventScroll: true });
      calculator?.scrollIntoView();
    });
    return () => cancelAnimationFrame(frame);
  }, [pageLocation.hash, pageLocation.key]);
  return (
    <main>
      <AnimatePresence
        onExitComplete={() => {
          if (!pageLocation.hash) {
            requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
          }
        }}
      >
        {intro && !reduced && !pageLocation.hash && (
          <TahajjudEntrance onComplete={finishIntro} />
        )}
      </AnimatePresence>
      <section className="tahajjud-hero">
        <span className="eyebrow">THE NIGHT HOLDS A QUIET INVITATION</span>
        <Moon size={30} />
        <h1 ref={heading} tabIndex={-1}>
          In the quiet
          <br />
          of the <i>night.</i>
        </h1>
        <p>A moment to turn to Allah, when the world is still.</p>
        <a href="#calculator" className="text-link">
          Find the last third ↓
        </a>
      </section>
      <div className="section" id="calculator" tabIndex={-1}>
        <TahajjudCalculator />
        <TahajjudCollection />
        <div className="night-explanation">
          <Heading
            eyebrow="UNDERSTANDING THE NIGHT"
            title="A little time. A sincere heart."
          />
          <div>
            <p>
              Tahajjud is voluntary night prayer, commonly prayed after waking
              from sleep. The last third of the night is a particularly
              recommended time for du’a; night prayer is not limited to this
              interval.
            </p>
            <p>
              The calculator measures from Maghrib to the following Fajr, then
              subtracts one third of that duration from Fajr. For example, 6 PM
              to 6 AM gives a last-third window of 2 AM–6 AM. These are
              illustrative times.
            </p>
            <p>
              Begin with wudu and your intention. Pray in units of two, and make
              du’a in your own words as well as with sourced supplications. For
              detailed practice, consult a trusted teacher.
            </p>
            <a
              href="https://sunnah.com/bukhari:1145"
              target="_blank"
              rel="noreferrer"
            >
              The last third · Sahih al-Bukhari 1145 ↗
            </a>
            <br />
            <a
              href="https://sunnah.com/bukhari:990"
              target="_blank"
              rel="noreferrer"
            >
              Night prayer in pairs · Sahih al-Bukhari 990 ↗
            </a>
          </div>
        </div>
        <Heading
          eyebrow="BRING YOUR HOPES WITH YOU"
          title="Prayers to return to."
          text="Qur’anic prayers you can include in your du’a, without a claim of special night-specific wording."
        />
        <div className="dua-grid">
          {duas
            .filter((d) => d.id !== "knowledge")
            .map((d) => (
              <DuaCard key={d.id} dua={d} />
            ))}
        </div>
      </div>
    </main>
  );
}
function About() {
  return (
    <main className="about-page">
      <div className="about-painting" />
      <article>
        <span className="eyebrow" lang="ar" dir="rtl">اجتبى</span>
        <h1>
          One Du’a
          <br />
          <i>Away.</i>
        </h1>
        <p className="lead">
          Ijabah was created around a simple belief: making du’a should feel
          accessible, intentional, and personal.
        </p>
        <p>
          Sometimes the words come easily. Sometimes we need somewhere to begin.
          Ijabah is a quiet space to discover meaningful supplications,
          understand their meaning, and keep them close.
        </p>
        <p>
          Explore a sourced collection. Save what speaks to you. Write what is
          on your heart. Then return, in the ordinary moments and the difficult
          ones.
        </p>
        <p>
          Guest collections stay in this browser. When signed in, your private organizer syncs to your account.
        </p>
        <Link className="button" to="/discover">
          Find your first du’a <ArrowUpRight size={18} />
        </Link>
      </article>
    </main>
  );
}
export default function App() {
  const online = useOnline();
  const [introPending, setIntroPending] = useState(false);
  const location = useLocation(), c = useCollection();
  const { loading, session } = useAuth();
  const navigate = useNavigate();
  const [welcoming, setWelcoming] = useState(false);
  const previewingWelcome = import.meta.env.DEV && new URLSearchParams(location.search).get("preview") === "welcome";
  const finishWelcome = useCallback(() => setWelcoming(false), []);
  const welcomeRequested = location.pathname === "/" && location.state?.authWelcome === true;
  const showWelcome = Boolean(session) && location.pathname === "/" && (welcomeRequested || welcoming);
  const opening = location.pathname === "/" && introPending && !previewingWelcome && !welcomeRequested && !showWelcome;
  useEffect(() => {
    if (!welcomeRequested || loading) return;
    if (session) {
      setWelcoming(true);
      setIntroPending(false);
    }
    navigate("/", { replace: true, state: null });
  }, [welcomeRequested, loading, session, navigate]);
  useEffect(() => {
    if (location.pathname !== "/") {
      setIntroPending(false);
      setWelcoming(false);
    }
  }, [location.pathname]);
  useEffect(() => {
    if (location.hash !== "#dua-search") window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    const path = location.pathname.replace(/\/$/, "") || "/";
    const metadata = libraryMetadata(path);
    document.title =
      (metadata?.title ?? (matchPath("/calendar/routines/:id?", path) ? "Du’a Routines" : ({
        "/discover": "Discover Du’as",
        "/discover/ummah": "The Ummah Corner",
        "/discover/uplifters": "Uplifters",
        "/discover/when-to-make-dua": "When to Make Du?a",
        "/discover/prophetic": "Prophetic Du’as",
        "/discover/profiles": "Du’a Profiles",
        "/my-duas": "My Du’as",
        "/today": "Today",
        "/journey": "My Journey",
        "/discover/azkar": "Azkar",
        "/calendar": "Du’a Calendar",
        "/tahajjud": "Tahajjud",
        "/signup": "Create an account",
        "/login": "Sign in",
        "/about": "About Ijabah",
      }[path] || "One Dua Away"))) + " · Ijabah";
    document.querySelector('meta[name="description"]')?.setAttribute(
      "content", metadata?.description ?? "Discover, collect, and return to meaningful du’as. Ijabah — One Dua Away.",
    );
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    const siteUrl = import.meta.env.VITE_SITE_URL?.trim().replace(/\/$/, "");
    if (metadata && siteUrl) {
      const link = canonical ?? document.createElement("link");
      link.rel = "canonical";
      link.href = siteUrl + path;
      if (!canonical) document.head.append(link);
    } else {
      canonical?.remove();
    }
  }, [location.pathname]);
  if (previewingWelcome)
    return <WelcomePreview />;
  if (welcomeRequested && loading)
    return <main className="section page" role="status">Opening Ijabah…</main>;
  if (matchPath("/signup", location.pathname))
    return <AuthForm mode="signup" />;
  if (matchPath("/login", location.pathname))
    return <AuthForm key="login" mode="login" />;
  if (opening)
    return (
      <Suspense fallback={<main className="section page" role="status">Opening Ijabah…</main>}>
        <Arrival
          onEnter={() => {
            setIntroPending(false);
            window.scrollTo(0, 0);
          }}
        />
      </Suspense>
    );
  return (
    <>
      <div className="app-content" inert={showWelcome}>
        <a className="skip-link" href="#content">
          Skip to content
        </a>
        <Navbar />
        {!showWelcome && <CloudOrganizerStatus />}
        {!online && <div className="offline-notice" role="status">You’re offline. City prayer times and external links require a connection.</div>}
        {c.storageError && (
          <div role="alert" className="storage-warning">
            {c.storageError}
          </div>
        )}
        <div
          id="content"
          tabIndex={-1}
          className={location.pathname === "/" ? "app-view" : "app-view desert-pages"}
          key={location.pathname}
        >
          <Suspense fallback={<main className="section page" role="status">Opening page…</main>}>
            <Routes>
              <Route path="/" element={<Home onReplayIntro={() => {
                window.scrollTo(0, 0);
                setIntroPending(true);
              }} />} />
              <Route path="/discover" element={<Discover key="all" />} />
              <Route path="/discover/topics/:topicSlug" element={<Discover />} />
              <Route path="/discover/when-to-make-dua" element={<DuaMomentsPage />} />
              <Route path="/discover/ummah" element={<UmmahCorner />} />
              <Route path="/discover/uplifters" element={<UpliftersPage />} />
              <Route path="/discover/azkar" element={<AzkarPage />} />
              <Route path="/discover/prophetic" element={<Discover key="prophetic" prophetic />} />
              <Route path="/discover/profiles/:profileId?" element={<DuaProfilesPage />} />
              <Route path="/my-duas" element={<MyDuasPage />} />
              <Route path="/journey" element={<JourneyPage />} />
              <Route path="/today" element={<TodayPage />} />
              <Route path="/calendar" element={<CalendarLayout />}>
                <Route index element={<DuaCalendar />} />
                <Route path="routines/:id?" element={<RoutinesPage />} />
              </Route>
              <Route path="/routines/:id?" element={<LegacyRoutineRoute />} />
              <Route path="/tahajjud" element={<Tahajjud />} />
              <Route path="/forgot-password" element={<AuthForm key="forgot" mode="forgot" />} />
              <Route path="/auth/callback" element={<AuthCallback />} />
              <Route path="/account/password" element={<AuthForm key="password" mode="password" />} />
              <Route path="/account" element={<AccountPage />} />
              <Route path="/about" element={<About />} />
              <Route
                path="*"
                element={
                  <main className="section page">
                    <h1>A quiet wrong turn.</h1>
                    <Link className="button" to="/">
                      Return home
                    </Link>
                  </main>
                }
              />
            </Routes>
          </Suspense>
        </div>
        <Footer />
        <CollectionFeedback />
      </div>
      {showWelcome && <AuthWelcome firstName={profileFirstName(session?.user.user_metadata.display_name)} onDone={finishWelcome} />}
    </>
  );
}

