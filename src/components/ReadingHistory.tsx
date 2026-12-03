import { useState } from "react";
import { BookOpen, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import type { Dua } from "../data/duas";
import { useCollection } from "../state/Collection";
import { DuaReader } from "./DuaReader";
import "./reading-history.css";

const recentLimit = 4;
const savedDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function ReadingHistory() {
  const collection = useCollection();
  const [openId, setOpenId] = useState<string | null>(null);
  const libraryById = new Map(collection.library.map(dua => [dua.id, dua]));
  const recentReading = collection.recentlyRead.flatMap(id => {
    const dua = libraryById.get(id);
    return dua ? [dua] : [];
  }).slice(0, recentLimit);
  const recentSaves = collection.items.flatMap(dua => {
    const date = collection.data.savedAt[dua.id];
    const timestamp = Date.parse(date ?? "");
    return Number.isFinite(timestamp) ? [{ dua, date, timestamp }] : [];
  }).sort((left, right) => right.timestamp - left.timestamp).slice(0, recentLimit);
  const openedDua = openId ? libraryById.get(openId) : undefined;

  function readButton(dua: Dua, date?: string) {
    return <button type="button" className="reading-history-entry" onClick={() => setOpenId(dua.id)}>
      <BookOpen size={18} aria-hidden="true" />
      <span>
        {dua.title}
        {date && <time dateTime={date}>{savedDate.format(new Date(date))}</time>}
      </span>
      <ChevronRight size={17} aria-hidden="true" />
    </button>;
  }

  if (!recentReading.length && !recentSaves.length && !openedDua) return null;

  return <div className="reading-history">
    {recentReading.length > 0 && (
      <section className="reading-history-panel" aria-labelledby="continue-reading-heading">
        <div className="reading-history-head">
          <h2 id="continue-reading-heading">Continue reading</h2>
          <button type="button" className="reading-history-link" onClick={() => {
            collection.clearReadingHistory();
            collection.announce("Reading history cleared.");
          }}>Clear history</button>
        </div>
        <ul className="reading-history-list reading-history-opened" aria-label="Recently opened du’as">
          {recentReading.map(dua => <li key={dua.id}>{readButton(dua)}</li>)}
        </ul>
      </section>
    )}

    {recentSaves.length > 0 && (
      <section className="reading-history-panel" aria-labelledby="recently-saved-heading">
        <div className="reading-history-head">
          <h2 id="recently-saved-heading">Recently saved</h2>
          <Link to="/my-duas" className="reading-history-link">View My Du’as</Link>
        </div>
        <ul className="reading-history-list">
          {recentSaves.map(({ dua, date }) => <li key={dua.id}>{readButton(dua, date)}</li>)}
        </ul>
      </section>
    )}

    {openedDua && <DuaReader items={[openedDua]} onClose={() => setOpenId(null)} />}
  </div>;
}
