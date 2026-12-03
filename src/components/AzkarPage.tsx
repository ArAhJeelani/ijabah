import { useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import { azkarSets, type Dhikr } from "../data/azkar";
import { DiscoverSections } from "./DiscoverSections";
import "./azkar.css";

function DhikrCounter({ title, count }: { title: string; count: number }) {
  const [done, setDone] = useState(0);
  const complete = done >= count;
  return (
    <button
      type="button"
      className={"azkar-counter" + (complete ? " complete" : "")}
      aria-label={complete ? `${title} complete. Tap to start again` : `Count ${title}: ${done} of ${count}`}
      onClick={() => setDone(complete ? 0 : done + 1)}
    >
      {complete ? <><Check size={16} aria-hidden="true" /> Done · <RotateCcw size={14} aria-hidden="true" /></> : <>Tap · {done} / {count}</>}
    </button>
  );
}

function DhikrCard({ dhikr, transliteration }: { dhikr: Dhikr; transliteration: boolean }) {
  return (
    <article className="dua-card azkar-card">
      <div className="eyebrow">{dhikr.count && dhikr.count > 1 ? `Repeat ${dhikr.count}×` : "Once"}</div>
      <h4>{dhikr.title}</h4>
      <p className="arabic" lang="ar" dir="rtl">{dhikr.arabic}</p>
      {transliteration && dhikr.transliteration && <p className="transliteration">{dhikr.transliteration}</p>}
      <p className="translation">{dhikr.translation}</p>
      {dhikr.note && <p className="context">{dhikr.note}</p>}
      {dhikr.traditional && (
        <p className="azkar-traditional">
          <strong>Traditional practice:</strong> {dhikr.traditional} This is not from the Qur’an or an authentic hadith; remembering Allah by His names is good at any time.
        </p>
      )}
      <div className="card-bottom">
        {dhikr.url ? <a href={dhikr.url} target="_blank" rel="noreferrer">{dhikr.reference} ↗</a> : <span>{dhikr.reference}</span>}
        {dhikr.count && dhikr.count > 1 && <DhikrCounter title={dhikr.title} count={dhikr.count} />}
      </div>
    </article>
  );
}

export default function AzkarPage() {
  const [transliteration, setTransliteration] = useState(false);
  return (
    <main className="section page">
      <div className="section-heading">
        <span className="eyebrow">THE DU’A LIBRARY</span>
        <h2>Azkar</h2>
        <p>Words of remembrance to keep your tongue moist with the mention of Allah.</p>
      </div>
      <DiscoverSections />
      <div className="library-controls">
        <label className="checkbox">
          <input type="checkbox" checked={transliteration} onChange={(e) => setTransliteration(e.target.checked)} /> Show transliteration
        </label>
      </div>
      <div className="dua-library-groups">
        {azkarSets.map((set) => (
          <section className="dua-library-group" key={set.id} aria-labelledby={`azkar-${set.id}`}>
            <h3 id={`azkar-${set.id}`}>{set.title}</h3>
            <p className="azkar-intro">{set.intro}</p>
            <div className="dua-grid">
              {set.items.map((dhikr) => <DhikrCard key={dhikr.id} dhikr={dhikr} transliteration={transliteration} />)}
            </div>
          </section>
        ))}
      </div>
      <p className="source-note">Each entry links to its source. English meanings and transliteration are reading aids.</p>
    </main>
  );
}
