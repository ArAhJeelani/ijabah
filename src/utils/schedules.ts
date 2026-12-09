import type {ScheduledDua} from '../data/organizer.ts';
import {dateKey} from './calendar.ts';
import {localTimeToInstant,occurrencesBetween,wallClock, type ReminderSchedule} from '../../supabase/functions/_shared/reminders.ts';

export const deviceScheduleZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
export function timeOnCalendarDay(schedule:ScheduledDua,day:string,zone:string){
  if(!schedule.timeZone || schedule.timeZone===zone)return occursOn(schedule,day)
    ? schedule.timeZone ? wallClock(localTimeToInstant(day,schedule.time,zone),zone).time : schedule.time : null;
  if(schedule.paused || !validDay(day))return null;
  const start=localTimeToInstant(day,'00:00',zone),end=localTimeToInstant(addDays(day,1),'00:00',zone);
  if(end<=start)return null;
  const zoned:ReminderSchedule={...schedule,frequency:schedule.recurrence.frequency,weekdays:schedule.recurrence.weekdays};
  const [event]=occurrencesBetween(zoned,schedule.timeZone,start-1,end-1);
  return event?wallClock(event.at,zone).time:null;
}

export function nextScheduleTime(schedule:ScheduledDua,now:number,zone:string){
  if(schedule.paused)return null;
  const scheduleZone=schedule.timeZone??zone;
  const wall=wallClock(now,scheduleZone);
  let day=nextOccurrence(schedule,wall.day);
  if(!day)return null;
  let at=localTimeToInstant(day,schedule.time,scheduleZone);
  if(at<Math.floor(now/60000)*60000){
    day=nextOccurrence(schedule,addDays(day,1));
    if(!day)return null;
    at=localTimeToInstant(day,schedule.time,scheduleZone);
  }
  return {...wallClock(at,zone),at};
}
export function validDay(value:string){
  return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(new Date(value+'T12:00:00').getTime())&&dateKey(new Date(value+'T12:00:00'))===value;
}
export function addDays(day:string,amount:number){const date=new Date(day+'T12:00:00');date.setDate(date.getDate()+amount);return dateKey(date)}
export function occursOn(schedule:ScheduledDua,day:string){
  if(schedule.paused||!validDay(day)||day<schedule.date)return false;
  const date=new Date(day+'T12:00:00'),start=new Date(schedule.date+'T12:00:00');
  switch(schedule.recurrence.frequency){
    case 'once':return day===schedule.date;
    case 'daily':return true;
    case 'weekdays':return schedule.recurrence.weekdays.includes(date.getDay());
    case 'weekly':return date.getDay()===start.getDay();
    case 'monthly':return date.getDate()===start.getDate(); // Skip months without that date.
  }
}
export function nextOccurrence(schedule:ScheduledDua,from:string,afterTime=''){
  const first=schedule.date>from?schedule.date:from;
  for(let i=0;i<=370;i++){const day=addDays(first,i);if(occursOn(schedule,day)&&(day>from||!afterTime||schedule.time>=afterTime))return day}
  // One-off schedules can be further away than the bounded recurring search.
  if(!schedule.paused&&schedule.recurrence.frequency==='once'&&schedule.date>from)return schedule.date;
  return null;
}
export const repeatLabels={once:'Once',daily:'Every day',weekdays:'Selected weekdays',weekly:'Every week',monthly:'Every month'};
