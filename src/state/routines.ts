import type { DuaRoutine, RecurrenceRule, RoutineState, ScheduledDua } from '../data/organizer.ts';
import { addDays, calculateStreaks } from './journey.ts';
import { isValidTimeZone, validDay, validTime, wallClock } from '../../supabase/functions/_shared/reminders.ts';

export const emptyRoutines = (): RoutineState => ({ routines: [], sessions: [], completions: [], schedules: [] });
export const routineLimits = { name: 80, description: 500, steps: 100 };
export const routineId = /^[a-zA-Z0-9_-]{1,100}$/;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const stamp = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const id = (value: unknown): value is string => typeof value === 'string' && routineId.test(value);
const name = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= routineLimits.name;
const validZone = (value: unknown): value is string => isValidTimeZone(value) && !/^[+-]/.test(value);
const hasUniqueIds = (items: { id: string }[]) => new Set(items.map(item => item.id)).size === items.length;
const validSteps = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.length <= routineLimits.steps &&
  value.every(item => typeof item === 'string' && !!item.trim() && !Object.hasOwn(Object.prototype, item)) && new Set(value).size === value.length;

export function validRecurrence(value: unknown): value is RecurrenceRule {
  return record(value) && typeof value.frequency === 'string' && ['once', 'daily', 'weekly', 'weekdays', 'monthly'].includes(value.frequency) &&
    Array.isArray(value.weekdays) && value.weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6) &&
    (value.frequency !== 'weekdays' || value.weekdays.length > 0);
}

/** Reject a corrupt extension instead of quietly loading and re-saving an empty routine library. */
export function readRoutineState(value: unknown): RoutineState {
  if (value === undefined) return emptyRoutines();
  if (!record(value) || !Array.isArray(value.routines) || !Array.isArray(value.sessions) ||
    !Array.isArray(value.completions) || !Array.isArray(value.schedules)) throw new Error('Invalid routine organizer data.');
  const { routines, sessions, completions, schedules } = value;
  const routinesValid = routines.every(r => record(r) && id(r.id) && name(r.name) && typeof r.description === 'string' &&
    r.description.length <= routineLimits.description && validSteps(r.duaIds) && validZone(r.timeZone) &&
    typeof r.paused === 'boolean' && stamp(r.createdAt) && stamp(r.updatedAt) && typeof r.revision === 'number' &&
    Number.isSafeInteger(r.revision) && r.revision > 0);
  if (!routinesValid || !hasUniqueIds(routines)) throw new Error('Invalid or repeated routine.');
  const routineIds = new Set(routines.map(r => r.id));
  if (!sessions.every(s => record(s) && id(s.id) && routineIds.has(s.routineId) && validSteps(s.duaIds) &&
    typeof s.step === 'number' && Number.isInteger(s.step) && s.step >= 0 && s.step < s.duaIds.length &&
    typeof s.phase === 'string' && ['reading', 'paused', 'ready'].includes(s.phase) && stamp(s.startedAt) && stamp(s.updatedAt)) ||
    !hasUniqueIds(sessions) || new Set(sessions.map(s => s.routineId)).size !== sessions.length) throw new Error('Invalid routine session.');
  const openIds = new Set(sessions.map(s => s.id));
  if (!completions.every(c => record(c) && id(c.id) && !openIds.has(c.id) && id(c.routineId) && name(c.routineName) &&
    validDay(c.day) && stamp(c.completedAt)) || !hasUniqueIds(completions)) throw new Error('Invalid routine completion.');
  if (!schedules.every(s => record(s) && id(s.id) && record(s.target) && s.target.kind === 'routine' &&
    routineIds.has(s.target.id) && validDay(s.date) && validTime(s.time) && validRecurrence(s.recurrence) &&
    typeof s.paused === 'boolean' && typeof s.note === 'string' && stamp(s.createdAt)) || !hasUniqueIds(schedules)) throw new Error('Invalid routine reminder.');
  return { routines, sessions, completions, schedules } as RoutineState;
}

export type RoutineDraft = Pick<DuaRoutine, 'name'|'description'|'duaIds'|'timeZone'|'paused'>;
export function saveRoutine(state: RoutineState, draft: RoutineDraft, key: string, now: string, expected?: number): RoutineState {
  const existing = state.routines.find(r => r.id === key);
  if (existing?.revision !== expected || !id(key)) return state;
  const trimmed = { ...draft, name: draft.name.trim(), description: draft.description.trim() };
  if (!name(trimmed.name) || trimmed.description.length > routineLimits.description || !validSteps(trimmed.duaIds) || !validZone(trimmed.timeZone)) return state;
  const routine = { ...trimmed, id: key, createdAt: existing?.createdAt ?? now, updatedAt: now, revision: (expected ?? 0) + 1 };
  return { ...state, routines: existing ? state.routines.map(r => r.id === key ? routine : r) : [...state.routines, routine] };
}

export function removeRoutine(state: RoutineState, key: string): RoutineState {
  return {
    ...state, routines: state.routines.filter(r => r.id !== key),
    sessions: state.sessions.filter(s => s.routineId !== key), schedules: state.schedules.filter(s => s.target.id !== key),
  };
}

export function moveRoutine(state: RoutineState, key: string, direction: -1|1): RoutineState {
  const from=state.routines.findIndex(routine=>routine.id===key),to=from+direction;
  if(from<0||to<0||to>=state.routines.length)return state;
  const routines=[...state.routines];
  [routines[from],routines[to]]=[routines[to],routines[from]];
  return {...state,routines};
}

export function saveRoutineSchedule(state: RoutineState, reminder: ScheduledDua): RoutineState {
  const { target, recurrence } = reminder;
  if (target.kind !== 'routine' || !state.routines.some(r => r.id === target.id) ||
    !validDay(reminder.date) || !validTime(reminder.time) || !validRecurrence(recurrence)) return state;
  const weekdays = (rule: RecurrenceRule) => rule.frequency === 'weekdays' ? [...new Set(rule.weekdays)].sort().join() : '';
  if (state.schedules.some(s => s.id !== reminder.id && s.target.id === target.id && s.date === reminder.date &&
    s.time === reminder.time && s.recurrence.frequency === recurrence.frequency && weekdays(s.recurrence) === weekdays(recurrence))) return state;
  const previous = state.schedules.find(s => s.id === reminder.id);
  return { ...state, schedules: previous ? state.schedules.map(s => s.id === reminder.id ? reminder : s) : [...state.schedules, reminder] };
}

export function beginRoutine(state: RoutineState, key: string, sessionId: string, now: string): RoutineState {
  const routine = state.routines.find(r => r.id === key);
  if (!routine || routine.paused) return state;
  const session = state.sessions.find(s => s.routineId === key);
  if (session) return session.phase === 'paused' ? moveRoutineSession(state, session.id, 'resume', now) : state;
  if (state.completions.some(c => c.id === sessionId) || state.sessions.some(s => s.id === sessionId)) return state;
  return { ...state, sessions: [...state.sessions, { id: sessionId, routineId: key, duaIds: [...routine.duaIds], step: 0, phase: 'reading', startedAt: now, updatedAt: now }] };
}

export type SessionAction = 'back'|'next'|'pause'|'resume'|'finish'|'complete';
export function moveRoutineSession(state: RoutineState, key: string, action: SessionAction, now: string): RoutineState {
  const session = state.sessions.find(s => s.id === key);
  const routine = state.routines.find(r => r.id === session?.routineId);
  if (!session || !routine || (routine.paused && action !== 'pause')) return state;
  const replace = (changes: Partial<typeof session>) => ({ ...state, sessions: state.sessions.map(s => s.id === key ? { ...s, ...changes, updatedAt: now } : s) });
  switch (action) {
    case 'pause': return session.phase === 'reading' ? replace({ phase: 'paused' }) : state;
    case 'resume': return session.phase === 'paused' ? replace({ phase: 'reading' }) : state;
    case 'next': return session.phase === 'reading' && session.step < session.duaIds.length - 1 ? replace({ step: session.step + 1 }) : state;
    case 'back': return session.phase === 'ready' ? replace({ phase: 'reading' }) :
      session.phase === 'reading' && session.step > 0 ? replace({ step: session.step - 1 }) : state;
    case 'finish': return session.phase === 'reading' ? replace({ phase: 'ready' }) : state;
    case 'complete': return session.phase !== 'ready' || state.completions.some(c => c.id === key) ? state : {
      ...state, sessions: state.sessions.filter(s => s.id !== key),
      completions: [...state.completions, { id: key, routineId: routine.id, routineName: routine.name,
        day: wallClock(Date.parse(now), routine.timeZone).day, completedAt: now }],
    };
  }
}

export function routineProgress(state: RoutineState, today: string, key?: string) {
  const completions = state.completions.filter(c => !key || c.routineId === key);
  const days = new Set(completions.map(c => c.day));
  const weeks = Array.from({length:4},(_,index)=>{
    const end = addDays(today,-index*7), start=addDays(end,-6);
    return {start,end,total:completions.filter(c=>c.day>=start&&c.day<=end).length};
  });
  const months = Array.from({length:4},(_,index)=>{
    const [year,month]=today.split('-').map(Number);
    const monthKey=new Date(Date.UTC(year,month-1-index,1)).toISOString().slice(0,7);
    return {month:monthKey,total:completions.filter(c=>c.day.startsWith(monthKey)&&c.day<=today).length};
  });
  return { total: completions.length, days: days.size, ...calculateStreaks(days, today),
    week: weeks[0].total, month: months[0].total, weeks, months,
    recent: [...completions].sort((a, b) => b.completedAt.localeCompare(a.completedAt)) };
}
