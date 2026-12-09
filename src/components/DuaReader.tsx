import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import type { Dua } from "../data/duas";
import type { SessionAction } from "../state/routines";
import type { RoutineSession } from "../data/organizer";
import { useCollection } from "../state/Collection";
import { OrganizerDialog } from "./OrganizerDialog";
import "./reading-session.css";

export function DuaReader({ items, onClose, routine }: {
  items: (Dua|undefined)[]; onClose: () => void;
  routine?: { name: string; session: RoutineSession; act: (action:SessionAction) => void; error?: string };
}) {
  const [index, setIndex] = useState(0);
  const [transliteration, setTransliteration] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const completionHeading = useRef<HTMLHeadingElement>(null);
  const gesture = useRef<{ x: number; y: number } | null>(null);
  const { read, mark, recordReading } = useCollection();
  const position = Math.min(routine?.session.step ?? index, items.length - 1);
  const dua = items[position];
  const duaId = dua?.id;

  useEffect(() => {
    if (duaId && !routine) recordReading(duaId);
  }, [duaId, recordReading, routine]);
  useEffect(() => {
    body.current?.scrollTo(0, 0);
  }, [position]);

  if (!dua && !routine) return null;
  const isRead = dua ? read.includes(dua.id) : false;
  const last = position === items.length - 1;
  const goBack = () => routine ? routine.act('back') : setIndex(Math.max(0, position - 1));
  const goForward = () => routine ? routine.act('next') : setIndex(Math.min(items.length - 1, position + 1));
  const title = routine?.name ?? 'Du’a reader';

  if (routine?.session.phase === 'ready') return <OrganizerDialog title={title} variant="reader" onClose={onClose} initialFocus={completionHeading}>
    <div className="reader-body routine-end">
      <p className="reader-position">Record this session</p>
      <h3 ref={completionHeading} tabIndex={-1}>Did you complete this routine?</h3>
      <p>Choose Record completion to add your own report to My Journey.</p>
      {routine.error && <p role="alert">{routine.error}</p>}
    </div>
    <div className="reader-controls"><button type="button" className="reader-control" onClick={goBack}>Back to reading</button>
      <button type="button" className="reader-control" onClick={onClose}>Leave unfinished</button>
      <button type="button" className="reader-control reader-primary" onClick={()=>routine.act('complete')}>Record completion</button></div>
  </OrganizerDialog>;

  return (
    <OrganizerDialog title={title} variant="reader" onClose={onClose} onKeyDown={event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "ArrowRight") { event.preventDefault(); goForward(); }
      if (event.key === "ArrowLeft") { event.preventDefault(); goBack(); }
    }}>
      <div className="reader-body" ref={body}>
        {routine && <progress className="routine-reader-progress" max={items.length} value={position+1} aria-label="Routine reading position" />}
        <div className="reader-stage" key={dua?.id ?? position}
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
            Du’a {position + 1} of {items.length} {dua && <><span aria-hidden="true">·</span> {dua.category}
            <span className="reader-announcement"> · {dua.title}</span></>}
          </p>
          <h3>{dua?.title ?? 'Du’a unavailable'}</h3>
          {dua?.arabic && <p className="reader-arabic" lang="ar" dir="rtl">{dua.arabic}</p>}
        </div>
        {dua ? <div className="reader-translation">
          <p>{dua.translation || 'English meaning is unavailable for this entry.'}</p>
          {dua.url ? <a className="reader-source" href={dua.url} target="_blank" rel="noreferrer">
            {dua.reference}<span className="reader-announcement"> (opens the source in a new tab)</span>
          </a> : <p className="reader-source">{dua.reference}</p>}
          {dua.transliteration && <>
            <label><input type="checkbox" checked={transliteration} onChange={event => setTransliteration(event.target.checked)} /> Show transliteration</label>
            {transliteration && <p className="reader-transliteration">{dua.transliteration}</p>}
          </>}
          {dua.context && <details className="reader-context"><summary>About this du’a</summary><p>{dua.context}</p></details>}
        </div> : <div className="reader-translation"><p>This entry is saved in your sequence. You can continue to the next step.</p></div>}
        {routine?.error && <p role="alert">{routine.error}</p>}
      </div>
      <div className="reader-controls">
        {!routine && dua && <button type="button" className="reader-control" aria-pressed={isRead} onClick={() => mark(dua.id)}>
          {isRead && <Check size={16} aria-hidden="true" />} Mark as read
        </button>}
        {routine && <><button type="button" className="reader-control" onClick={onClose}>Pause session</button>
          {!last && <button type="button" className="reader-control" onClick={()=>routine.act('finish')}>Finish reading</button>}</>}
        <div className="reader-navigation">
          {items.length > 1 && <button type="button" className="reader-control" disabled={position === 0} onClick={goBack}>
            <ArrowLeft size={15} aria-hidden="true" /> Previous
          </button>}
          <button type="button" className="reader-control reader-primary" onClick={last ? () => routine ? routine.act('finish') : onClose() : goForward}>
            {last ? routine ? 'Finish reading' : 'Done' : <>Next <ArrowRight size={15} aria-hidden="true" /></>}
          </button>
        </div>
      </div>
    </OrganizerDialog>
  );
}
