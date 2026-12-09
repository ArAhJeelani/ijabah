import type {Dua} from '../data/duas.ts';
import type {OrganizerData,ScheduledDua,ScheduleTarget} from '../data/organizer.ts';
import {personalDuaLimits} from '../data/organizer.ts';
import {validDay} from '../utils/schedules.ts';
import {resolveProfileItems} from '../data/duaProfiles.ts';
import {emptyRoutines,readRoutineState} from './routines.ts';
export const storageKey='ijabah.collection.v1'; // Extend the same store; preserve existing data.
export const emptyData=():OrganizerData=>({version:2,ids:[],personal:[],days:{},savedAt:{},collections:[],memberships:[],schedules:[],followedProfiles:[],routineState:emptyRoutines()});

/*
 * Du'a IDs that this build's catalog does not contain are KEPT, never dropped.
 * The same organizer is read by different app versions: a newer version (or another
 * device) may save a du'a that an older cached PWA bundle has never heard of, and a
 * du'a can be withdrawn from the catalog and restored later. Dropping unknown IDs on
 * load would make the next save erase them for every version. Instead they are
 * stored unchanged and hidden from the interface (see resolveDuaIds) until a build
 * that knows them shows them again.
 *
 * A reference is only rejected when it cannot be valid in any version: it is not a
 * non-empty string, or it names a built-in object property (which would corrupt the
 * plain objects days and savedAt are stored in). References between sections of the
 * same document, such as a membership's collection, are still checked strictly.
 */
export const isDuaReference=(id:unknown):id is string=>
  typeof id==='string' && id.trim()!=='' && !Object.hasOwn(Object.prototype,id);

/**
 * Adds a du'a to My Du'as, or removes it if it is already saved. Saving records when it
 * was saved; removing leaves every other ID (including ones this build cannot show) alone.
 */
export function toggleSavedDua(data:OrganizerData,id:string,now:string):OrganizerData{
  if(data.ids.includes(id))return {...data,ids:data.ids.filter(x=>x!==id)};
  if(!isDuaReference(id))return data;
  return {...data,ids:[...data.ids,id],savedAt:{...data.savedAt,[id]:now}};
}

/** Du'as for the given IDs, in order. IDs this build does not know are skipped (hidden), not removed. */
export function resolveDuaIds(ids:readonly string[],library:readonly Dua[]):Dua[]{
  const byId=new Map(library.map(dua=>[dua.id,dua]));
  return ids.flatMap(id=>{const dua=byId.get(id);return dua?[dua]:[]});
}

/**
 * Whether a schedule can be shown on the calendar in this build. A schedule for a du'a
 * this build does not know stays saved but hidden, like a schedule for an unavailable profile.
 */
export function scheduleTargetAvailable(target:ScheduleTarget,library:readonly Dua[],publicCatalog:readonly Dua[]=library){
  if(target.kind==='dua')return library.some(dua=>dua.id===target.id);
  if(target.kind==='profile')return resolveProfileItems(target.id,publicCatalog).length>0;
  return true;
}

/**
 * Move a saved du'a one place up (delta -1) or down (+1) among the du'as the reader can
 * see. Hidden IDs keep their positions, so reordering never pushes them out of the list.
 */
export function moveSavedDua(ids:readonly string[],id:string,delta:number,visible:(id:string)=>boolean):string[]{
  const from=ids.indexOf(id),step=Math.sign(delta);
  if(from<0||!step)return [...ids];
  let to=from+step;
  while(to>=0&&to<ids.length&&!visible(ids[to]))to+=step;
  if(to<0||to>=ids.length)return [...ids];
  const next=[...ids];
  [next[from],next[to]]=[next[to],next[from]];
  return next;
}
export function upsertSchedule(schedules: ScheduledDua[], schedule: ScheduledDua, library: readonly Dua[]): ScheduledDua[] {
  if (schedule.target.kind === 'profile' && !resolveProfileItems(schedule.target.id, library).length) {
    return schedules;
  }
  const match = schedules.find(existing => existing.id === schedule.id ||
    (schedule.target.kind === 'profile' && existing.target.kind === 'profile' &&
      existing.target.id === schedule.target.id));
  if (!match) return [...schedules, schedule];
  return schedules.map(existing => existing.id === match.id
    ? { ...schedule, id: match.id, createdAt: match.createdAt }
    : existing);
}
export function migrateOrganizer(raw:unknown,duas:Dua[]):OrganizerData{
  const data=emptyData();if(!raw||typeof raw!=='object')return data;
  const s=raw as Partial<OrganizerData>;
  data.routineState=readRoutineState(s.routineState);
  if(Array.isArray(s.followedProfiles))data.followedProfiles=[...new Set(s.followedProfiles.filter(id=>typeof id==='string'&&id.trim()))];
  data.personal=Array.isArray(s.personal)?s.personal.filter(d=>d&&typeof d.id==='string'&&typeof d.title==='string'&&typeof d.translation==='string'&&d.personal===true):[];
  // Known IDs (catalog and this document's personal du'as) are always accepted; any other
  // well-formed ID is kept as a reference to a du'a this build cannot show (see isDuaReference).
  const available=new Set([...duas,...data.personal].map(d=>d.id));
  const keep=(id:unknown):id is string=>typeof id==='string'&&(available.has(id)||isDuaReference(id));
  data.ids=Array.isArray(s.ids)?[...new Set(s.ids.filter(keep))]:[];
  if(s.days&&typeof s.days==='object')for(const [date,ids] of Object.entries(s.days))if(validDay(date)&&Array.isArray(ids))data.days[date]=[...new Set(ids.filter(keep))];
  if(s.savedAt&&typeof s.savedAt==='object')for(const [id,value] of Object.entries(s.savedAt))if(keep(id)&&typeof value==='string'&&Number.isFinite(Date.parse(value)))data.savedAt[id]=value;
  const groupIds=new Set<string>();
  if(Array.isArray(s.collections))data.collections=s.collections.filter(g=>{
    if(!g||typeof g.id!=='string'||typeof g.name!=='string'||!g.name.trim()||groupIds.has(g.id))return false;
    groupIds.add(g.id);return true;
  });
  const members=new Set<string>();
  if(Array.isArray(s.memberships))data.memberships=s.memberships.filter(m=>{
    if(!m||!groupIds.has(m.collectionId)||!keep(m.duaId))return false;
    const key=JSON.stringify([m.collectionId,m.duaId]);if(members.has(key))return false;members.add(key);return true;
  });
  const scheduleIds=new Set<string>(), scheduledProfiles=new Set<string>();
  if(Array.isArray(s.schedules))data.schedules=s.schedules.filter((r):r is ScheduledDua=>{
    if(!r||typeof r.id!=='string'||scheduleIds.has(r.id)||!r.target||!validDay(r.date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)||!r.recurrence||!['once','daily','weekdays','weekly','monthly'].includes(r.recurrence.frequency)||!Array.isArray(r.recurrence.weekdays)||!r.recurrence.weekdays.every(n=>Number.isInteger(n)&&n>=0&&n<=6)||r.recurrence.frequency==='weekdays'&&!r.recurrence.weekdays.length||typeof r.note!=='string'||typeof r.paused!=='boolean')return false;
    const { kind, id } = r.target;
    if (kind === 'profile') {
      if (typeof id !== 'string' || !id.trim() || scheduledProfiles.has(id)) return false;
      scheduledProfiles.add(id);
    } else if (!(kind === 'dua' ? keep(id) : kind === 'collection' && groupIds.has(id))) return false;
    scheduleIds.add(r.id);return true;
  });
  return data;
}
export function deleteCollection(data:OrganizerData,id:string):OrganizerData{
  return {...data,collections:data.collections.filter(g=>g.id!==id),memberships:data.memberships.filter(m=>m.collectionId!==id),schedules:data.schedules.filter(s=>s.target.kind!=='collection'||s.target.id!==id)};
}

export function editPersonalDua(data:OrganizerData,id:string,title:string,translation:string):OrganizerData{
  const existing=data.personal.find(dua=>dua.id===id && dua.personal===true);
  if(!existing)return data;
  title=title.trim();
  translation=translation.trim();
  if(!title || !translation || title.length>personalDuaLimits.title || translation.length>personalDuaLimits.prayer)return data;
  if(existing.title===title && existing.translation===translation)return data;
  return {...data,personal:data.personal.map(dua=>dua===existing?{...dua,title,translation}:dua)};
}

export function deletePersonalDua(data:OrganizerData,id:string):OrganizerData{
  if(!data.personal.some(dua=>dua.id===id && dua.personal===true))return data;
  const savedAt={...data.savedAt};
  delete savedAt[id];
  const days={...data.days};
  for(const [date,ids] of Object.entries(days)){
    if(ids.includes(id))days[date]=ids.filter(duaId=>duaId!==id);
  }
  return {
    ...data,
    personal:data.personal.filter(dua=>dua.id!==id),
    ids:data.ids.filter(duaId=>duaId!==id),
    days,
    savedAt,
    memberships:data.memberships.filter(membership=>membership.duaId!==id),
    schedules:data.schedules.filter(({target})=>target.kind!=='dua' || target.id!==id),
  };
}
