import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUpRight, BookOpen, CalendarClock, FolderHeart, HandHeart, Share2 } from "lucide-react";
import type { Dua } from "../data/duas";
import type { ScheduleTarget } from "../data/organizer";
import {
  communities, findCommunity, resourcesCheckedOn, sourceLabel, ummahCollectionName, type Community, type CommunityId,
} from "../data/ummahCorner";
import { useAuth } from "../state/Auth";
import { useCollection } from "../state/Collection";
import { trackDonationClick } from "../state/donationClicks";
import { clearRemembered, readRemembered, recordRemembered, rememberedKey, type Remembered } from "../state/ummahReflection";
import { dateKey } from "../utils/calendar";
import { DuaCard } from "./DuaCard";
import { DuaReader } from "./DuaReader";
import { ScheduleDialog } from "./ScheduleDialog";
import "./ummah-corner.css";

const longDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" });
const formatDay = (day: string) => longDate.format(new Date(`${day}T12:00:00`));
const storage = () => { try { return window.localStorage; } catch { return null; } };

function CommunityFlag({ id }: { id: CommunityId }) {
  if (id === "congo") {
    return <svg className="ummah-community-flag" viewBox="0 0 800 600" aria-hidden="true" focusable="false">
      <path fill="#007fff" d="M0 0h800v600H0z" />
      <path fill="#f7d618" d="M0 525 700 0h100v75L100 600H0z" />
      <path fill="#ce1021" d="M0 550 733.33 0H800v50L66.67 600H0z" />
      <path fill="#f7d618" d="m160 44 24 74h78l-63 46 24 74-63-46-63 46 24-74-63-46h78z" />
    </svg>;
  }
  const palestine = id === "palestine";
  return <svg className="ummah-community-flag" viewBox="0 0 6 3" aria-hidden="true" focusable="false">
    <path fill={palestine ? "#000" : "#d21034"} d="M0 0h6v1H0z" />
    <path fill="#fff" d="M0 1h6v1H0z" />
    <path fill={palestine ? "#009639" : "#000"} d="M0 2h6v1H0z" />
    <path fill={palestine ? "#ee002a" : "#007229"} d={palestine ? "M0 0v3l1.5-1.5z" : "M0 0v3l2-1.5z"} />
  </svg>;
}

export default function UmmahCorner() {
  const [params, setParams] = useSearchParams();
  const community = findCommunity(params.get("community"));
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});

  function choose(id: CommunityId, focus = false) {
    setParams(id === communities[0].id ? {} : { community: id }, { replace: true, preventScrollReset: true });
    if (focus) tabs.current[id]?.focus();
  }

  // Tabs follow the WAI-ARIA pattern: arrow keys move between communities.
  function onTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    const index = communities.findIndex(item => item.id === community.id);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: communities.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(communities[(next + communities.length) % communities.length].id, true);
  }

  return <main className="ummah-corner">
    <header className="ummah-corner-hero">
      <Link className="ummah-corner-back underlined" to="/discover">← Discover</Link>
      <span className="eyebrow">DON’T FORGET THE UMMAH</span>
      <h1>The Ummah Corner</h1>
      <p>Choose a community to make du’a, learn what people are facing, and find ways to help.</p>
      <img
        src="/assets/ummah-moonlit-flags.jpg"
        alt="The flags of Palestine, Sudan, and the Democratic Republic of the Congo on a moonlit ridge."
        width={1672} height={941} decoding="async"
      />
    </header>

    <div className="ummah-corner-tabs" role="tablist" aria-label="Choose a community">
      {communities.map(item => (
        <button
          key={item.id}
          ref={element => { tabs.current[item.id] = element; }}
          id={`ummah-tab-${item.id}`}
          role="tab"
          type="button"
          aria-selected={item.id === community.id}
          aria-controls="ummah-panel"
          tabIndex={item.id === community.id ? 0 : -1}
          onClick={() => choose(item.id)}
          onKeyDown={onTabKey}
        ><CommunityFlag id={item.id} /><span>{item.name}</span></button>
      ))}
    </div>

    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={community.id}
        id="ummah-panel"
        role="tabpanel"
        aria-labelledby={`ummah-tab-${community.id}`}
        className="ummah-corner-panel"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
      >
        <CommunityPanel community={community} />
      </motion.div>
    </AnimatePresence>
  </main>;
}

function CommunityPanel({ community }: { community: Community }) {
  return <>
    <nav className="ummah-corner-steps" aria-label={`${community.name}: sections`}>
      <a href="#ummah-make-dua"><span aria-hidden="true">1</span> Make du’a</a>
      <a href="#ummah-understand"><span aria-hidden="true">2</span> Understand</a>
      <a href="#ummah-take-action"><span aria-hidden="true">3</span> Take action</a>
    </nav>
    <MakeDua community={community} />
    <Understand community={community} />
    <TakeAction community={community} />
  </>;
}

// ---------------------------------------------------------------------------------------
// 1. Make du'a — library entries, the organizer, and a private moment of reflection.

function MakeDua({ community }: { community: Community }) {
  const c = useCollection();
  const { session } = useAuth();
  const byId = useMemo(() => new Map(c.library.map(dua => [dua.id, dua])), [c.library]);
  const items = community.duaIds.map(id => byId.get(id)).filter((dua): dua is Dua => Boolean(dua));
  const group = c.data.collections.find(item => item.name === ummahCollectionName);
  const missing = items.filter(dua => !group || !c.data.memberships.some(m => m.collectionId === group.id && m.duaId === dua.id));
  const [reading, setReading] = useState(false);
  const [scheduling, setScheduling] = useState<ScheduleTarget | null>(null);
  const [notice, setNotice] = useState("");

  function gather() {
    // Reuses the organizer: one named collection, found again by name on later visits.
    const id = group?.id ?? c.createCollection(ummahCollectionName);
    if (!id) {
      setNotice("Your organizer is paused right now. Check your sync status and try again.");
      return;
    }
    for (const dua of missing) c.toggleMembership(id, dua.id);
    setNotice(`Added ${missing.length} du’a${missing.length === 1 ? "" : "s"} to “${ummahCollectionName}” in My Du’as.`);
  }

  return <section id="ummah-make-dua" className="ummah-corner-step" aria-labelledby="ummah-make-dua-heading">
    <span className="ummah-corner-number" aria-hidden="true">1</span>
    <h2 id="ummah-make-dua-heading">Make du’a for {community.fullName}</h2>
    <p className="ummah-corner-intention">{community.intention}</p>

    <div className="ummah-corner-actions">
      <button className="button" type="button" onClick={() => setReading(true)} disabled={!items.length}>
        <BookOpen size={17} aria-hidden="true" /> Read these du’as together
      </button>
      {missing.length > 0
        ? <button className="button outline" type="button" onClick={gather}>
            <FolderHeart size={17} aria-hidden="true" /> {group ? `Add to “${ummahCollectionName}”` : "Gather into a collection"}
          </button>
        : <Link className="button outline" to={`/my-duas?collection=${group!.id}`}>
            <FolderHeart size={17} aria-hidden="true" /> Open “{ummahCollectionName}”
          </Link>}
      {group && missing.length < items.length && <button className="button outline" type="button" onClick={() => setScheduling({ kind: "collection", id: group.id })}>
        <CalendarClock size={17} aria-hidden="true" /> Schedule a weekly reminder
      </button>}
    </div>
    {notice && <p className="ummah-corner-notice" role="status">{notice}</p>}

    <p className="small ummah-corner-note">The Qur’anic supplications below were first spoken by prophets and believers in their own hardship. Recite them with the people of {community.fullName} in your heart. The final du’a was composed for Ijabah and is not from the Qur’an or hadith.</p>
    <div className="ummah-corner-duas">
      {items.map(dua => <div className="ummah-corner-dua" key={dua.id}>
        <span className={`ummah-corner-source${dua.reference.startsWith("Qur’an") ? "" : " composed"}`}>{sourceLabel(dua.reference)}</span>
        <DuaCard dua={dua} headingLevel={4} />
      </div>)}
    </div>

    <Reflection community={community} owner={session?.user.id} />

    {reading && <DuaReader items={items} onClose={() => setReading(false)} />}
    {scheduling && <ScheduleDialog target={scheduling} initialFrequency="weekly" onClose={() => setScheduling(null)} />}
  </section>;
}

function Reflection({ community, owner }: { community: Community; owner?: string }) {
  const key = rememberedKey(owner);
  const [remembered, setRemembered] = useState<Remembered>(() => readRemembered(storage(), key));
  const [justNow, setJustNow] = useState(false);
  const last = remembered[community.id];

  return <div className="ummah-corner-reflection">
    {justNow
      ? <p role="status"><HandHeart size={18} aria-hidden="true" /> Ameen. May Allah accept your du’a and bring them relief.</p>
      : <button className="button light" type="button" onClick={() => {
          setRemembered(recordRemembered(storage(), key, community.id, dateKey(new Date())));
          setJustNow(true);
        }}><HandHeart size={17} aria-hidden="true" /> I made du’a for {community.name}</button>}
    {last && <p className="small">
      {justNow ? "Noted privately on this device." : `You last remembered ${community.name} here on ${formatDay(last)}.`}{" "}
      Only you can see this; nothing is counted or shared.{" "}
      <button className="underlined" type="button" onClick={() => { setRemembered(clearRemembered(storage(), key)); setJustNow(false); }}>Clear</button>
    </p>}
  </div>;
}

// ---------------------------------------------------------------------------------------
// 2. Understand — short quotations from organizations working there, with sources.

function Understand({ community }: { community: Community }) {
  return <section id="ummah-understand" className="ummah-corner-step" aria-labelledby="ummah-understand-heading">
    <span className="ummah-corner-number" aria-hidden="true">2</span>
    <h2 id="ummah-understand-heading">Understand</h2>
    <p>In the words of humanitarian organizations working in {community.fullName}:</p>
    <div className="ummah-corner-quotes">
      {community.understand.map(quote => <figure key={quote.url}>
        <blockquote cite={quote.url}><p>“{quote.text}”</p></blockquote>
        <figcaption>
          <a className="underlined" href={quote.url} target="_blank" rel="noopener noreferrer">{quote.organization} <ArrowUpRight size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>
        </figcaption>
      </figure>)}
    </div>
    <p className="small">Quoted from each organization’s page, checked on {formatDay(resourcesCheckedOn)}. Situations change quickly, so follow the links for their latest updates.</p>
  </section>;
}

// ---------------------------------------------------------------------------------------
// 3. Take action — information only; no partnerships, no payment pages on other domains.

function TakeAction({ community }: { community: Community }) {
  const [shareStatus, setShareStatus] = useState("");

  async function share() {
    const url = new URL(`/discover/ummah?community=${community.id}`, window.location.origin).href;
    setShareStatus("");
    try {
      if (navigator.share) {
        await navigator.share({ title: `The Ummah Corner · ${community.name}`, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setShareStatus("Link copied.");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setShareStatus(`Copy this link to share: ${url}`);
    }
  }

  return <section id="ummah-take-action" className="ummah-corner-step" aria-labelledby="ummah-take-action-heading">
    <span className="ummah-corner-number" aria-hidden="true">3</span>
    <h2 id="ummah-take-action-heading">Take action</h2>
    <p>Organizations providing aid in {community.fullName}. Read about their work before you give.</p>
    <ul className="ummah-corner-resources">
      {community.resources.map(resource => <li key={resource.learnUrl} className="ummah-corner-resource">
        <h3>{resource.organization}</h3>
        <p>{resource.description}</p>
        <div className="ummah-corner-links">
          <a className="underlined" href={resource.learnUrl} target="_blank" rel="noopener noreferrer">Learn about their work <ArrowUpRight size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>
          {resource.giveUrl && <a className="underlined" href={resource.giveUrl} target="_blank" rel="noopener noreferrer"
            onClick={event => trackDonationClick(community.id, event.currentTarget.href)}
            onAuxClick={event => {
              if (event.button === 1) trackDonationClick(community.id, event.currentTarget.href);
            }}>
            Give through their site <ArrowUpRight size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
          </a>}
        </div>
      </li>)}
    </ul>
    <div className="ummah-corner-care">
      <h3>Giving with care</h3>
      <ul>
        <li>Give through an organization’s own website, and check the address before paying.</li>
        <li>Be cautious with appeals that arrive through messages or social media.</li>
        <li>If you need a tax receipt, check that the charity is registered where you live.</li>
      </ul>
      <p className="small">Ijabah is not affiliated with these organizations and receives nothing from them. Links checked on {formatDay(resourcesCheckedOn)}.</p>
      <p className="small">Ijabah counts clicks on donation links using a random browser code for each destination.</p>
    </div>
    <div className="ummah-corner-actions">
      <button className="button outline" type="button" onClick={() => void share()}><Share2 size={17} aria-hidden="true" /> Share this page</button>
    </div>
    {shareStatus && <p className="ummah-corner-notice" role="status">{shareStatus}</p>}
  </section>;
}
