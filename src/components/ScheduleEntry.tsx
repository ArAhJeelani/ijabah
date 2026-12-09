import {useState} from 'react';
import {Link} from 'react-router-dom';
import type {ScheduledDua} from '../data/organizer';
import {useCollection} from '../state/Collection';
import {routinePath} from '../utils/calendar';
import {repeatLabels} from '../utils/schedules';
import {DuaReader} from './DuaReader';
export function ScheduleEntry({schedule,date,onEdit,displayTime}:{schedule:ScheduledDua;date?:string;onEdit:(s:ScheduledDua)=>void;displayTime?:string}){
  const c=useCollection(),[reading,setReading]=useState(false),items=c.targetItems(schedule.target);
  const isProfile = schedule.target.kind === 'profile';
  const unavailable = isProfile && !items.length;
  const isRoutine = schedule.target.kind === 'routine';
  const targetUrl = isProfile && !unavailable ? `/discover/profiles/${schedule.target.id}` : isRoutine ? routinePath(schedule.target.id) : undefined;
  const routinePaused = isRoutine && c.data.routineState.routines.find(r=>r.id===schedule.target.id)?.paused;
  const title = c.targetName(schedule.target);
  return <article className="schedule-entry">
    <div className="schedule-entry-heading"><span className="schedule-clock">{displayTime??schedule.time}</span><div>
      <h3>{targetUrl ? <Link className="underlined" to={targetUrl}>{title}</Link> : title}</h3>
      <p className="small">{date&&`${new Date(date+'T12:00:00').toLocaleDateString()} · `}{repeatLabels[schedule.recurrence.frequency]}{schedule.paused?' · Paused':''}{routinePaused?' · Routine paused':''}{schedule.target.kind==='collection'?` · ${items.length} du’as`:''}{isRoutine&&schedule.timeZone?` · ${displayTime && displayTime!==schedule.time?`${schedule.time} `:''}${schedule.timeZone}`:''}</p>
    </div></div>
    {schedule.note&&<p className="schedule-note">{schedule.note}</p>}
    {!items.length && !isRoutine && <p className="small">{unavailable
      ? 'This profile is currently unavailable. The schedule is saved but won’t appear on the calendar while the profile is unavailable.'
      : 'This collection is empty. Add du’as in My Du’as.'}</p>}
    <div className="organizer-actions">
      {!unavailable && <>
        {targetUrl
          ? <Link className="underlined" to={targetUrl}>{isRoutine?'Open routine':'Open profile'} ↗</Link>
          : <button className="underlined" disabled={!items.length} onClick={()=>setReading(true)}>Read du’a{items.length>1?'s':''}</button>}
        <button className="underlined" onClick={()=>onEdit(schedule)}>Edit schedule</button>
        <button className="underlined" onClick={()=>c.pauseSchedule(schedule.id)}>{schedule.paused?'Resume':'Pause'}</button>
      </>}
      <button className="underlined" onClick={()=>c.deleteSchedule(schedule.id)}>Remove schedule</button>
    </div>
    {reading&&<DuaReader items={items} onClose={()=>setReading(false)}/>}
  </article>
}
