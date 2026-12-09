import {useState,type FormEvent} from 'react';
import type {Repeat,ScheduledDua,ScheduleTarget} from '../data/organizer';
import {useCollection} from '../state/Collection';
import {addDays,repeatLabels,validDay} from '../utils/schedules';
import {deviceTimeZone,localDay} from '../state/journey';
import {OrganizerDialog} from './OrganizerDialog';
const weekdays=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
export function ScheduleDialog({onClose,target,initial,date:initialDate,initialFrequency='once'}:{onClose:()=>void;target?:ScheduleTarget;initial?:ScheduledDua;date?:string;initialFrequency?:Repeat}){
  const c=useCollection();
  const {routines}=c.data.routineState;
  const [choice,setChoice]=useState<ScheduleTarget|undefined>(initial?.target||target);
  const isRoutine = choice?.kind === 'routine';
  const zone=(isRoutine ? routines.find(r=>r.id===choice.id)?.timeZone : undefined) ?? deviceTimeZone();
  const today=localDay(Date.now(),zone);
  const [date,setDate]=useState(initial?.date||initialDate||addDays(today,1)),[time,setTime]=useState(initial?.time||'21:00');
  const [frequency,setFrequency]=useState<Repeat>(initial?.recurrence.frequency||initialFrequency),[days,setDays]=useState<number[]>(initial?.recurrence.weekdays||[5]);
  const [note,setNote]=useState(initial?.note||''),[error,setError]=useState('');
  const isProfile = choice?.kind === 'profile';
  const canSchedule = !!(choice && (isRoutine ? routines.some(r=>r.id===choice.id) : c.targetItems(choice).length));
  const optionalStart = isProfile && frequency !== 'once';
  const friday = addDays(today, (5 - new Date(today + 'T12:00:00').getDay() + 7) % 7);
  const presets = [
    { label: 'Tomorrow · 9 PM', date: addDays(today, 1), time: '21:00', repeat: 'once' },
    { label: 'Every Friday', date: friday, time: '21:00', repeat: 'weekly' },
    { label: 'Every night · 10 PM', date: today, time: '22:00', repeat: 'daily' },
  ] as const;
  const unavailable = isProfile
    ? 'This profile is unavailable for scheduling until it has du’as.'
    : isRoutine ? 'This reminder duplicates an existing one, or the routine is unavailable.' : 'This collection is empty. Add a du’a to it before scheduling.';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!choice || !canSchedule) {
      setError(choice ? unavailable : 'Choose a du’a, collection, or routine.');
      return;
    }
    const start = optionalStart && !date ? today : date;
    if (!validDay(start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      setError('Choose a valid date and time.');
      return;
    }
    if (frequency === 'weekdays' && !days.length) {
      setError('Select at least one weekday.');
      return;
    }
    const saved = c.saveSchedule({
      id: initial?.id ?? crypto.randomUUID(), target: choice, date: start, time,
      recurrence: { frequency, weekdays: days }, note: note.trim(),
      paused: initial?.paused ?? false, createdAt: initial?.createdAt ?? new Date().toISOString(),
    });
    if (!saved) {
      setError(c.cloud && !c.cloud.ready ? 'Account editing is paused. Check your sync status.' : unavailable);
      return;
    }
    onClose();
  }
  return <OrganizerDialog title={initial ? 'Edit schedule' : isProfile ? 'Schedule a du’a profile' : 'Schedule a reminder'} onClose={onClose}><form className="organizer-form" onSubmit={submit}>
    {target||initial?<p className="schedule-subject">{choice&&c.targetName(choice)}</p>:<label>
      Du’a, collection, or routine
      <select required value={choice?`${choice.kind}:${choice.id}`:''} onChange={event=>{
        const [kind,...id]=event.target.value.split(':');
        setChoice(kind==='dua'||kind==='collection'||kind==='routine'?{kind,id:id.join(':')}:undefined);
      }}>
        <option value="">Choose what to schedule…</option>
        {c.items.length>0&&<optgroup label="Saved du’as">{c.items.map(d=><option value={`dua:${d.id}`} key={d.id}>{d.title}</option>)}</optgroup>}
        {c.data.collections.length>0&&<optgroup label="Collections">{c.data.collections.map(g=><option value={`collection:${g.id}`} key={g.id}>{g.name}</option>)}</optgroup>}
        {routines.length>0&&<optgroup label="Routines">{routines.map(routine=><option value={`routine:${routine.id}`} key={routine.id}>{routine.name}{routine.paused?' (paused)':''}</option>)}</optgroup>}
      </select>
    </label>}
    <div className="schedule-presets" role="group" aria-label="Quick schedule choices">
      {presets.map(preset=><button key={preset.repeat} type="button"
        aria-pressed={preset.date===date && preset.time===time && preset.repeat===frequency}
        onClick={()=>{setDate(preset.date);setTime(preset.time);setFrequency(preset.repeat)}}>{preset.label}</button>)}
    </div>
    <div className="organizer-two"><label>{optionalStart ? 'Start date (optional)' : frequency==='once' ? 'Date' : 'First date'}<input required={!optionalStart} type="date" value={date} onInput={e=>setDate(e.currentTarget.value)}/></label><label>Time<input required type="time" value={time} onInput={e=>setTime(e.currentTarget.value)}/></label></div>
    {optionalStart && <p className="small">Leave the start date blank to start today.</p>}
    <label>Repeat<select value={frequency} onChange={e=>setFrequency(e.target.value as Repeat)}>{Object.entries(repeatLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    {frequency==='weekdays'&&<fieldset className="weekday-options"><legend>Choose weekdays</legend>{weekdays.map((name,i)=><label key={name}><input type="checkbox" checked={days.includes(i)} onChange={()=>setDays(s=>s.includes(i)?s.filter(n=>n!==i):[...s,i])}/>{name}</label>)}</fieldset>}
    {frequency==='monthly'&&<p className="small">Repeats on day {new Date(date+'T12:00:00').getDate()||'…'} of the month. Months without that date are skipped.</p>}
    {!isRoutine && <label>Personal note (optional)<textarea maxLength={1000} rows={3} value={note} onChange={e=>setNote(e.target.value)} placeholder="What would you like to bring to this moment?"/></label>}
    <p className="small">Times follow your {isRoutine ? 'routine’s' : 'device’s'} timezone ({zone}). Push reminders require an account and notifications enabled in Calendar.</p>
    {initial&&<p className="small">Editing updates this entire repeating schedule.{initial.paused?' This schedule will remain paused.':''}</p>}
    {choice&&!canSchedule&&<p role="status">{unavailable}</p>}
    {error&&<p role="alert">{error}</p>}<button className="button" type="submit" disabled={!canSchedule}>Save schedule ↗</button>
  </form></OrganizerDialog>
}


