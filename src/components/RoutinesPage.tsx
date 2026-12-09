import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Plus } from 'lucide-react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { publishedDuas } from '../data/duas';
import type { DuaRoutine, ScheduledDua } from '../data/organizer';
import { useCollection } from '../state/Collection';
import { deviceTimeZone, localDay } from '../state/journey';
import { routineLimits, routineProgress, type RoutineDraft, type SessionAction } from '../state/routines';
import { canUseSemanticSearch, createDuaSearcher, maximumQueryLength } from '../utils/duaSearch';
import { loadDuaSemantics, type DuaSemanticModel } from '../utils/duaSemantics';
import { DuaReader } from './DuaReader';
import { OrganizerDialog } from './OrganizerDialog';
import { ScheduleDialog } from './ScheduleDialog';
import { ScheduleEntry } from './ScheduleEntry';
import './routines.css';

const searchPublished = createDuaSearcher(publishedDuas);
const timeZones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];

export default function RoutinesPage() {
  const { id } = useParams();
  const c = useCollection();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [editingReminder, setEditingReminder] = useState<ScheduledDua>();
  const [newReminder, setNewReminder] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const { routines, sessions, completions } = c.data.routineState;
  const routine = routines.find(r => r.id === id) ?? (!id ? routines[0] : undefined);
  const routineIndex = routines.findIndex(item=>item.id===routine?.id);
  const creating = id === 'new', editing = params.has('edit');
  const session = sessions.find(s => s.routineId === routine?.id);
  const route = routine ? `/routines/${routine.id}` : '/routines';
  const reminders = routine ? c.managedSchedules.filter(s => s.target.kind === 'routine' && s.target.id === routine.id) : [];
  const reading = !!session && session.phase !== 'paused' && !!routine && !routine.paused && params.has('read');
  const history = routine ? completions.filter(item => item.routineId === routine.id).sort((a,b)=>b.completedAt.localeCompare(a.completedAt)) : [];

  function start() {
    if (!routine || !c.startRoutine(routine.id)) { setError('The session could not be saved. Check your organizer sync status.'); return; }
    setError('');
    navigate(`${route}?read=1`);
  }
  function act(action: SessionAction) {
    if (!session) return;
    if (!c.advanceRoutine(session.id, action)) {
      if (action !== 'back' && action !== 'next') setError('The session could not be saved. Check your organizer sync status.');
      return;
    }
    setError('');
    if (action === 'complete') {
      c.announce('Routine completion recorded in My Journey.');
      navigate(route, { replace: true });
    }
  }
  function closeReader() {
    if (session?.phase === 'reading') act('pause');
    navigate(route, { replace: true });
  }
  function updateRoutine(draft: RoutineDraft, expected?: number, reminder = false) {
    const key = c.saveRoutine(draft, creating ? undefined : routine?.id, expected);
    if (!key) return false;
    setError('');
    navigate(`/routines/${key}${reminder?'?reminder=1':''}`, { replace: creating || editing });
    return true;
  }

  return <main className="section routine-page">
    <header className="routine-page-header">
      <div><h1>Du’a routines</h1><p>Choose the du’as you want to return to, in your own order and time.</p></div>
      <Link to="/routines/new" className="routine-primary"><Plus size={17} aria-hidden="true" /> New routine</Link>
    </header>
    <div className="routine-layout">
      <nav className="routine-list" aria-label="Your routines">
        {routines.map(r => <Link to={`/routines/${r.id}`} key={r.id} aria-current={r.id===routine?.id && !creating ? 'page' : undefined}>
          <strong>{r.name}</strong><span>{r.duaIds.length} {r.duaIds.length===1?'du’a':'du’as'}{r.paused?' · Paused':sessions.some(s=>s.routineId===r.id)?' · In progress':''}</span>
        </Link>)}
      </nav>
      <div className="routine-content">
        {(creating || (editing && routine)) ? <RoutineBuilder key={routine?.id ?? 'new'} initial={creating?undefined:routine} onSave={updateRoutine} cancel={creating?'/routines':route} />
          : routine ? <>
            <section className="routine-overview" aria-labelledby="routine-name">
              <div className="routine-overview-heading"><div><h2 id="routine-name">{routine.name}</h2>
                {routine.description && <p>{routine.description}</p>}
                <p className="routine-meta">{routine.timeZone}{routine.paused?' · Paused':''}{session?` · Step ${session.step+1} of ${session.duaIds.length}`:''}</p>
              </div><button type="button" className="routine-primary" onClick={start} disabled={routine.paused}>{session?'Resume session':'Start routine'}</button></div>
              <ol className="routine-sequence" aria-label="Du’a sequence">{routine.duaIds.map(duaId => {
                const dua=c.library.find(item=>item.id===duaId);
                return <li key={duaId}><span><strong>{dua?.title??'Unavailable du’a'}</strong>{dua && <small>{dua.personal?'Personal du’a':dua.reference}</small>}</span></li>;
              })}</ol>
              <div className="routine-actions">
                <Link to={`${route}?edit=1`}>Edit sequence</Link>
                <button type="button" onClick={()=>{
                  if (!c.saveRoutine({...routine,paused:!routine.paused},routine.id,routine.revision)) setError('This routine changed. Open it again to continue.');
                  else setError('');
                }}>{routine.paused?'Resume routine':'Pause routine'}</button>
                <button type="button" onClick={()=>{
                  const key=c.saveRoutine({...routine,name:`${routine.name.slice(0,routineLimits.name-7)} (copy)`});
                  if(key){setError('');navigate(`/routines/${key}`);}else setError('The copy could not be saved.');
                }}>Duplicate</button>
                {routines.length>1&&<><button type="button" disabled={routineIndex===0} onClick={()=>c.moveRoutine(routine.id,-1)}>Move routine up</button>
                  <button type="button" disabled={routineIndex===routines.length-1} onClick={()=>c.moveRoutine(routine.id,1)}>Move routine down</button></>}
                <button type="button" onClick={()=>setConfirmDelete(true)}>Delete routine</button>
              </div>
              {error && !reading && <p role="alert" className="routine-error">{error}</p>}
            </section>
            <section className="routine-section" aria-labelledby="routine-reminders-title">
              <div className="routine-section-header"><h2 id="routine-reminders-title">Reminders</h2><button type="button" className="routine-secondary" onClick={()=>setNewReminder(true)}>Add reminder</button></div>
              {reminders.length ? reminders.map(schedule=><ScheduleEntry key={schedule.id} schedule={schedule} onEdit={setEditingReminder}/>) : <p>{routine.paused?'This routine is paused.':'No reminders scheduled.'}</p>}
            </section>
            <section className="routine-section" aria-labelledby="routine-history-title">
              <div className="routine-section-header"><h2 id="routine-history-title">Completion history</h2><Link to="/journey">My Journey</Link></div>
              {history.length ? <ol className="routine-history">{history.map(item=><li key={item.id}><Check size={16} aria-hidden="true"/><time dateTime={item.day}>{new Date(`${item.day}T12:00:00`).toLocaleDateString(undefined,{dateStyle:'medium'})}</time><span>Recorded completion</span></li>)}</ol> : <p>No sessions recorded yet.</p>}
            </section>
          </> : <section className="routine-overview routine-empty">
            <h2>{id ? c.cloud?.state === 'loading' ? 'Loading routines…' : 'Routine unavailable' : 'Create your first routine'}</h2>
            <p>{id?'Open your routine list to choose another sequence.':'Start with one du’a or build a sequence from the library and your personal du’as.'}</p>
            <Link className="routine-secondary" to={id?'/routines':'/routines/new'}>{id?'All routines':'Build a routine'}</Link>
          </section>}
      </div>
    </div>
    {routine && (editingReminder || newReminder || params.has('reminder')) && <ScheduleDialog initial={editingReminder} target={{kind:'routine',id:routine.id}} onClose={()=>{
      setEditingReminder(undefined);setNewReminder(false);
      if(params.has('reminder'))navigate(route,{replace:true});
    }} />}
    {reading && routine && session && <DuaReader items={session.duaIds.map(key=>c.library.find(dua=>dua.id===key))} onClose={closeReader}
      routine={{ name:routine.name,session,act,error }} />}
    {confirmDelete && routine && <OrganizerDialog title="Delete routine?" onClose={()=>setConfirmDelete(false)}>
      <p>This removes {routine.name}, its reminders, and any unfinished session. Recorded completions stay in My Journey.</p>
      <div className="routine-actions"><button type="button" onClick={()=>setConfirmDelete(false)}>Cancel</button>
        <button type="button" className="routine-primary" onClick={()=>{
          if(c.deleteRoutine(routine.id)){setConfirmDelete(false);navigate('/routines');}
          else {setConfirmDelete(false);setError('The routine could not be deleted. Check your organizer sync status.');}
        }}>Delete routine</button></div>
    </OrganizerDialog>}
  </main>;
}

function RoutineBuilder({initial,onSave,cancel}:{initial?:DuaRoutine;onSave:(draft:RoutineDraft,expected?:number,reminder?:boolean)=>boolean;cancel:string}){
  const c=useCollection();
  const [draft,setDraft]=useState<RoutineDraft>(initial??{name:'',description:'',duaIds:[],timeZone:deviceTimeZone(),paused:false});
  const [expected]=useState(initial?.revision);
  const [query,setQuery]=useState(''),[source,setSource]=useState<'published'|'personal'>('published');
  const [shown,setShown]=useState(6),[model,setModel]=useState<DuaSemanticModel|null>(null),[preview,setPreview]=useState(false);
  const [error,setError]=useState(''),[announcement,setAnnouncement]=useState('');
  const previewTitle=useRef<HTMLHeadingElement>(null);
  const semantic=source==='published'&&canUseSemanticSearch(query);
  useEffect(()=>{
    if(!semantic||model)return;
    let active=true;
    loadDuaSemantics().then(result=>{if(active)setModel(result)},()=>{});
    return()=>{active=false};
  },[semantic,model]);
  const publishedMatches=useMemo(()=>query.trim()?searchPublished(query,{model}).map(({dua})=>dua):publishedDuas,[query,model]);
  const personalMatches=c.data.personal.filter(dua=>`${dua.title} ${dua.translation}`.toLowerCase().includes(query.trim().toLowerCase()));
  const available=source==='published'?publishedMatches:personalMatches;
  const lookup=new Map(c.library.map(dua=>[dua.id,dua]));
  function move(index:number,direction:number){
    const ids=[...draft.duaIds],target=index+direction;
    [ids[index],ids[target]]=[ids[target],ids[index]];
    setDraft({...draft,duaIds:ids});
    setAnnouncement(`${lookup.get(ids[target])?.title??'Du’a'} moved to position ${target+1}.`);
    requestAnimationFrame(()=>document.getElementById(`routine-step-${target}`)?.focus());
  }
  function submit(reminder:boolean){
    if(!onSave(draft,expected,reminder))setError('Check the title, timezone and sequence, or reopen the latest routine if it changed elsewhere.');
  }
  return <section className="routine-builder" aria-labelledby="routine-builder-title">
    <h2 id="routine-builder-title">{initial?'Edit routine':'Build a routine'}</h2>
    <form onSubmit={event=>{event.preventDefault();setError('');setPreview(true);requestAnimationFrame(()=>previewTitle.current?.focus());}}>
      <div className="routine-fields">
        <label>Routine name<input required maxLength={routineLimits.name} value={draft.name} placeholder="Morning du’as" onChange={event=>setDraft({...draft,name:event.target.value})}/></label>
        <label>Time zone<input required list="routine-timezones" value={draft.timeZone} onChange={event=>setDraft({...draft,timeZone:event.target.value})}/></label>
        <datalist id="routine-timezones">{['UTC',...timeZones].map(zone=><option key={zone} value={zone}/>)}</datalist>
        <label className="routine-description">Description (optional)<textarea rows={2} maxLength={routineLimits.description} value={draft.description} onChange={event=>setDraft({...draft,description:event.target.value})}/></label>
      </div>
      <div className="routine-builder-columns">
        <section aria-labelledby="routine-order-title"><h3 id="routine-order-title">Your sequence <small>{draft.duaIds.length}</small></h3>
          {draft.duaIds.length===0 && <p>Add a du’a from the picker to begin.</p>}
          <ol className="routine-sequence">{draft.duaIds.map((id,index)=>{
            const title=lookup.get(id)?.title??'Unavailable du’a';
            return <li key={id} id={`routine-step-${index}`} tabIndex={-1}><strong>{title}</strong>{!preview && <div className="routine-order-controls">
              <button type="button" aria-label={`Move ${title} up`} disabled={index===0} onClick={()=>move(index,-1)}><ArrowUp size={16} aria-hidden="true"/></button>
              <button type="button" aria-label={`Move ${title} down`} disabled={index===draft.duaIds.length-1} onClick={()=>move(index,1)}><ArrowDown size={16} aria-hidden="true"/></button>
              <button type="button" aria-label={`Remove ${title}`} onClick={()=>{setDraft({...draft,duaIds:draft.duaIds.filter(key=>key!==id)});setAnnouncement(`${title} removed.`);}}>Remove</button>
            </div>}</li>;
          })}</ol>
        </section>
        {!preview && <section className="routine-picker" aria-labelledby="routine-picker-title">
          <h3 id="routine-picker-title">Add du’as</h3>
          <div role="group" aria-label="Choose a du’a library" className="routine-library-toggle">
            {(['published','personal'] as const).map(tab=><button key={tab} type="button" aria-pressed={source===tab}
              onClick={()=>{setSource(tab);setShown(6);setQuery('');}}>{tab==='published'?'Published':'Personal'}</button>)}
          </div>
          <label>{source==='published'?'Search the published library':'Find a personal du’a'}<input type="search" maxLength={maximumQueryLength} value={query}
            onChange={event=>{setShown(6);setQuery(event.target.value);}} placeholder={source==='published'?'Try “I need patience”':'Search titles or wording'}/></label>
          {available.length ? <ul className="routine-results">{available.slice(0,shown).map(dua=>{
            const added=draft.duaIds.includes(dua.id);
            return <li key={dua.id}><span><strong>{dua.title}</strong><small>{dua.url?<a href={dua.url} target="_blank" rel="noreferrer">{dua.reference}</a>:'Personal du’a'}</small></span>
              <button type="button" aria-label={`${added?'Added':'Add'} ${dua.title}`} disabled={added||draft.duaIds.length>=routineLimits.steps} onClick={()=>{
                setDraft({...draft,duaIds:[...draft.duaIds,dua.id]});setAnnouncement(`${dua.title} added to the end of your sequence.`);
              }}>{added?<Check size={16} aria-hidden="true"/>:<Plus size={16} aria-hidden="true"/>}</button></li>;
          })}</ul> : <p>{source==='personal'&&!query?'Add personal du’as in My Du’as to include them here.':'No du’as match this search.'}</p>}
          {available.length>shown&&<button type="button" className="routine-secondary" onClick={()=>setShown(shown+6)}>Show more</button>}
        </section>}
        {preview && <section className="routine-preview"><h3 ref={previewTitle} tabIndex={-1}>Preview</h3><h4>{draft.name}</h4>
          <p>{draft.description}</p><p>{draft.duaIds.length} {draft.duaIds.length===1?'du’a':'du’as'} · {draft.timeZone}</p>
          <p>Reminders are optional. You can add more than one time after saving.</p></section>}
      </div>
      <p className="routine-announcement" role="status">{announcement}</p>
      {error&&<p role="alert" className="routine-error">{error}</p>}
      <div className="routine-actions">
        {preview ? <><button type="button" className="routine-primary" onClick={()=>submit(false)}>Save routine</button>
          <button type="button" className="routine-secondary" onClick={()=>submit(true)}>Save and add reminder</button>
          <button type="button" onClick={()=>{setPreview(false);setError('');}}>Back to editing</button></>
          : <button type="submit" className="routine-primary" disabled={!draft.name.trim()||!draft.duaIds.length}>Preview routine</button>}
        <Link to={cancel}>Cancel</Link>
      </div>
    </form>
  </section>;
}

export function RoutineJourney({today,hideStreaks}:{today:string;hideStreaks:boolean}){
  const {data:{routineState}}=useCollection();
  const progress=routineProgress(routineState,today);
  if(!routineState.routines.length&&!progress.total)return null;
  return <section className="journey-panel routine-journey" aria-labelledby="routine-journey-heading">
    <h2 id="routine-journey-heading">Routine completions</h2>
    <dl><div><dt>Sessions</dt><dd>{progress.total}</dd></div><div><dt>Days</dt><dd>{progress.days}</dd></div>
      <div><dt>Last 7 days</dt><dd>{progress.week}</dd></div><div><dt>This month</dt><dd>{progress.month}</dd></div>
      {!hideStreaks&&<><div><dt>Current streak</dt><dd>{progress.current} days</dd></div><div><dt>Longest streak</dt><dd>{progress.longest} days</dd></div></>}
    </dl>
    {progress.total>0&&<details><summary>Weekly and monthly totals</summary><div className="routine-trends">
      <div><h3>Weeks ending</h3><ul className="routine-history">{progress.weeks.map(week=><li key={week.start}>
        <time dateTime={week.end}>{new Date(`${week.end}T12:00:00`).toLocaleDateString(undefined,{month:'short',day:'numeric'})}</time> <strong>{week.total}</strong></li>)}</ul></div>
      <div><h3>Months</h3><ul className="routine-history">{progress.months.map(month=><li key={month.month}>
        <time dateTime={month.month}>{new Date(`${month.month}-01T12:00:00`).toLocaleDateString(undefined,{month:'long',year:'numeric'})}</time> <strong>{month.total}</strong></li>)}</ul></div>
    </div></details>}
    {progress.recent.length>0&&<ul className="routine-history" aria-label="Recorded routine sessions">{progress.recent.slice(0,8).map(item=><li key={item.id}><strong>{item.routineName}</strong><time dateTime={item.day}>{item.day}</time></li>)}</ul>}
    <Link className="underlined" to="/routines">Open routines</Link>
  </section>;
}
