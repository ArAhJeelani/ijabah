import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import type { Dua } from "../data/duas";
import { useCollection } from "../state/Collection";
import { OrganizerDialog } from "./OrganizerDialog";
import "./reading-session.css";

export function DuaReader({ items, onClose }: { items: Dua[]; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [transliteration, setTransliteration] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ x: number; y: number } | null>(null);
  const { read, mark, recordReading } = useCollection();
  const position = Math.min(index, items.length - 1);
  const dua = items[position];
  const duaId = dua?.id;

  useEffect(() => {
    if (duaId) recordReading(duaId);
  }, [duaId, recordReading]);
  useEffect(() => {
    body.current?.scrollTo(0, 0);
  }, [position]);

  if (!dua) return null;
  const isRead = read.includes(dua.id);
  const last = position === items.length - 1;
  const goBack = () => setIndex(Math.max(0, position - 1));
  const goForward = () => setIndex(Math.min(items.length - 1, position + 1));

  return (
    <OrganizerDialog title="Du’a reader" variant="reader" onClose={onClose} onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "ArrowRight") { event.preventDefault(); goForward(); }
      if (event.key === "ArrowLeft") { event.preventDefault(); goBack(); }
    }}>
      <div className="reader-body" ref={body}>
        <div className="reader-stage" key={dua.id}
          onPointerDown={event => {
            if (event.pointerType === "touch") gesture.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerCancel={() => { gesture.current = null; }}
          onPointerUp={event => {
            const start = gesture.current;
            gesture.current = null;
            if (!start || event.pointerType !== "touch") return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
            if (dx < 0) goForward();
            else goBack();
          }}>
          <p className="reader-position" role="status">
            Du’a {position + 1} of {items.length} <span aria-hidden="true">·</span> {dua.category}
            <span className="reader-announcement"> · {dua.title}</span>
          </p>
          <h3>{dua.title}</h3>
          {dua.arabic && <p className="reader-arabic" lang="ar" dir="rtl">{dua.arabic}</p>}
        </div>
        <div className="reader-translation">
          <p>{dua.translation}</p>
          {dua.url ? <a className="reader-source" href={dua.url} target="_blank" rel="noreferrer">
            {dua.reference}<span className="reader-announcement"> (opens the source in a new tab)</span>
          </a> : <p className="reader-source">{dua.reference}</p>}
          {dua.transliteration && <>
            <label><input type="checkbox" checked={transliteration} onChange={event => setTransliteration(event.target.checked)} /> Show transliteration</label>
            {transliteration && <p className="reader-transliteration">{dua.transliteration}</p>}
          </>}
          {dua.context && <details className="reader-context"><summary>About this du’a</summary><p>{dua.context}</p></details>}
        </div>
      </div>
      <div className="reader-controls">
        <button type="button" className="reader-control" aria-pressed={isRead} onClick={() => mark(dua.id)}>
          {isRead && <Check size={16} aria-hidden="true" />} Mark as read
        </button>
        <div className="reader-navigation">
          {items.length > 1 && <button type="button" className="reader-control" disabled={position === 0} onClick={goBack}>
            <ArrowLeft size={15} aria-hidden="true" /> Previous
          </button>}
          <button type="button" className="reader-control reader-primary" onClick={last ? onClose : goForward}>
            {last ? "Done" : <>Next <ArrowRight size={15} aria-hidden="true" /></>}
          </button>
        </div>
      </div>
    </OrganizerDialog>
  );
}
