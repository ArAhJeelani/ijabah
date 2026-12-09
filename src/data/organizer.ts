import type {Dua} from './duas';
export type PersonalDua = Dua & {personal:true};
export const personalDuaLimits = {title: 120, prayer: 4000} as const;
export type Repeat = 'once'|'daily'|'weekdays'|'weekly'|'monthly';
export interface RecurrenceRule {frequency:Repeat; weekdays:number[]}
export type ScheduleTarget = {kind:'dua'|'collection'|'profile'|'routine';id:string};
export interface DuaCollection {id:string;name:string;createdAt:string}
export interface CollectionMembership {collectionId:string;duaId:string}
export interface ScheduledDua {
  id:string;target:ScheduleTarget;date:string;time:string;recurrence:RecurrenceRule;
  note:string;paused:boolean;createdAt:string;
  /** Resolved from a routine for display. Stored routine reminders share the routine's zone. */
  timeZone?: string;
}
export interface DuaRoutine {
  id: string;
  name: string;
  description: string;
  duaIds: string[];
  timeZone: string;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
  revision: number;
}
export interface RoutineSession {
  id: string;
  routineId: string;
  duaIds: string[];
  step: number;
  phase: 'reading'|'paused'|'ready';
  startedAt: string;
  updatedAt: string;
}
export interface RoutineCompletion {
  id: string;
  routineId: string;
  routineName: string;
  day: string;
  completedAt: string;
}
export interface RoutineState {
  routines: DuaRoutine[];
  sessions: RoutineSession[];
  completions: RoutineCompletion[];
  schedules: ScheduledDua[];
}
export interface OrganizerData {
  version:2;ids:string[];personal:Dua[];days:Record<string,string[]>;
  savedAt:Record<string,string>;collections:DuaCollection[];
  memberships:CollectionMembership[];schedules:ScheduledDua[];followedProfiles:string[];
  routineState: RoutineState;
}
