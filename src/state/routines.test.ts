import assert from 'node:assert/strict';
import test from 'node:test';
import { duas } from '../data/duas.ts';
import type { ScheduledDua } from '../data/organizer.ts';
import { decodeCloudPayload,hasOrganizerData } from './cloudProtocol.ts';
import { clearCheckpoint,persistCheckpoint,readCheckpoint } from './cloudCheckpoint.ts';
import { emptyData, resolveDuaIds } from './organizerStorage.ts';
import { exportOrganizerBackup,parseOrganizerBackup,readOrganizerStorage } from './organizerBackup.ts';
import { beginRoutine,emptyRoutines,moveRoutine,moveRoutineSession,readRoutineState,removeRoutine,routineProgress,saveRoutine,saveRoutineSchedule } from './routines.ts';
import { nextScheduleTime,timeOnCalendarDay } from '../utils/schedules.ts';
import { planFor } from '../../supabase/functions/_shared/dispatch.ts';
import { readSchedules,reminderMessage } from '../../supabase/functions/_shared/reminders.ts';

const now='2026-03-07T18:00:00Z';
const draft={name:'Morning',description:'',duaIds:['knowledge','future-dua','goodness'],timeZone:'America/Toronto',paused:false};
const routine=()=>saveRoutine(emptyRoutines(),draft,'morning',now);
const reminder:ScheduledDua={id:'alarm',target:{kind:'routine',id:'morning'},date:'2026-03-08',time:'02:30',
  recurrence:{frequency:'daily',weekdays:[]},note:'never show this on a lock screen',paused:false,createdAt:now};

test('routine names, stable IDs, revisions, order and unknown references survive organizer storage and backup',()=>{
  const initial=routine();
  assert.equal(saveRoutine(initial,draft,'morning',now),initial);
  const edited=saveRoutine(initial,{...draft,name:'School',duaIds:['goodness','future-dua','knowledge']},'morning','2026-03-09T18:00:00Z',1);
  const [saved]=edited.routines;
  assert.deepEqual([saved.id,saved.name,saved.createdAt,saved.revision],['morning','School',now,2]);
  assert.deepEqual(saved.duaIds,['goodness','future-dua','knowledge']);
  assert.deepEqual(resolveDuaIds(saved.duaIds,duas).map(dua=>dua.id),['goodness','knowledge']);
  const data={...emptyData(),routineState:edited};
  assert.deepEqual(parseOrganizerBackup(exportOrganizerBackup(data),duas),data);
  assert.deepEqual(decodeCloudPayload(data,duas),data);
  assert.deepEqual(readOrganizerStorage(()=>({getItem:()=>JSON.stringify(data),setItem:()=>{}}),duas).data,data);
  const two=saveRoutine(edited,draft,'second',now);
  assert.deepEqual(moveRoutine(two,'second',-1).routines.map(routine=>routine.id),['second','morning']);
  assert.equal(moveRoutine(two,'missing',1),two);
  assert.ok(hasOrganizerData(data));
  const {routineState:ignored,...old}=emptyData();
  assert.deepEqual(decodeCloudPayload(old,duas).routineState,emptyRoutines());
});

test('invalid routines, conflicting revisions and damaged stored sessions cannot replace valid data',()=>{
  const initial=routine();
  for(const invalid of [{name:'  '},{duaIds:['goodness','goodness']},{timeZone:'Nowhere/City'},{timeZone:'+01:00'},{description:'a'.repeat(501)}]){
    assert.equal(saveRoutine(initial,{...draft,...invalid},'morning',now,1),initial);
  }
  assert.equal(saveRoutine(initial,draft,'morning',now,99),initial);
  const session=beginRoutine(initial,'morning','session',now);
  assert.throws(()=>readRoutineState({...session,sessions:[{...session.sessions[0],step:100}]}));
  assert.throws(()=>readRoutineState({...session,sessions:[{...session.sessions[0],phase:['reading']}]}));
  assert.throws(()=>readRoutineState({...session,routines:[...session.routines,...session.routines]}));
});

test('reading position survives reload, routine edits keep the original sequence, and completion is idempotent',()=>{
  let state=beginRoutine(routine(),'morning','session-one',now);
  state=moveRoutineSession(state,'session-one','next',now);
  state=moveRoutineSession(state,'session-one','pause',now);
  state=readRoutineState(JSON.parse(JSON.stringify(state)));
  state=saveRoutine(state,{...draft,duaIds:['goodness','knowledge']},'morning',now,1);
  assert.deepEqual(state.sessions[0].duaIds,draft.duaIds);
  assert.equal(state.sessions[0].step,1);
  state=beginRoutine(state,'morning','discarded-new-id',now);
  assert.equal(state.sessions[0].id,'session-one');
  assert.equal(moveRoutineSession(state,'session-one','complete',now),state);
  state=moveRoutineSession(state,'session-one','finish',now);
  assert.equal(state.completions.length,0);
  state=moveRoutineSession(state,'session-one','complete','2026-03-08T01:00:00Z');
  assert.equal(moveRoutineSession(state,'session-one','complete',now),state);
  assert.equal(beginRoutine(state,'morning','session-one',now),state);
  assert.equal(state.sessions.length,0);
  assert.equal(state.completions[0].day,'2026-03-07');
  const history=removeRoutine(state,'morning');
  assert.equal(routineProgress(history,'2026-03-07').total,1);
  assert.equal(routineProgress(history,'2026-03-07').current,1);
  assert.deepEqual(routineProgress(history,'2026-03-08').weeks.map(week=>week.total),[1,0,0,0]);
  assert.deepEqual(routineProgress(history,'2026-04-01').months.map(month=>month.total),[0,1,0,0]);
  assert.equal(routineProgress(history,'2026-03-07','unrelated').total,0);
});

test('routine reminders share the chosen timezone, handle DST, and avoid duplicate deliveries',()=>{
  let state=saveRoutineSchedule(routine(),reminder);
  assert.equal(saveRoutineSchedule(state,{...reminder,id:'duplicate'}),state);
  state=saveRoutineSchedule(state,{...reminder,id:'weekly',recurrence:{frequency:'weekly',weekdays:[]}});
  assert.equal(state.schedules.length,2);
  const data={...emptyData(),routineState:state};
  const zone=draft.timeZone;
  const projected={...reminder,timeZone:zone};
  assert.equal(timeOnCalendarDay(projected,'2026-03-08',zone),'03:30');
  assert.equal(timeOnCalendarDay(projected,'2026-03-07','Pacific/Honolulu'),'21:30');
  assert.equal(nextScheduleTime(projected,Date.parse('2026-03-08T06:55:00Z'),'UTC')?.time,'07:30');
  assert.equal(nextScheduleTime({...projected,date:'2026-11-01',time:'01:30'},Date.parse('2026-11-01T04:00:00Z'),'UTC')?.time,'05:30');
  const recipient={ownerId:'account',timeZone:'UTC',quietStart:null,quietEnd:null,showPreviews:true,organizer:data};
  assert.deepEqual(planFor(recipient,Date.parse('2026-03-08T07:30:00Z')).map(row=>[row.scheduleId,row.occurrenceAt]),[['routine:morning','2026-03-08T07:30:00.000Z']]);
  assert.deepEqual(reminderMessage(readSchedules(data)[0],data,true),{title:'Ijabah',body:'A moment set aside for your du’a.'});
  state=saveRoutine(state,{...draft,paused:true},'morning',now,1);
  assert.deepEqual(planFor({...recipient,organizer:{...data,routineState:state}},Date.parse('2026-03-08T07:30:00Z')),[]);
  assert.equal(removeRoutine(state,'morning').schedules.length,0);
});

test('durable account checkpoints isolate owners and recover the exact pending mutation after refresh',()=>{
  const values=new Map<string,string>();
  const access=()=>({getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>void values.set(key,value),removeItem:(key:string)=>void values.delete(key)});
  const base={data:emptyData(),revision:0,mutationId:null};
  const draft={...base.data,routineState:routine()};
  const recovery={confirmed:base,desired:draft,pending:{data:draft,mutationId:'write-id'}};
  assert.equal(persistCheckpoint(access,'alice',null,recovery).status,'saved');
  const saved=readCheckpoint(access,'alice',duas);
  assert.deepEqual(saved.recovery,recovery);
  assert.equal(saved.recovery?.pending?.data,saved.recovery?.desired);
  assert.equal(readCheckpoint(access,'bob',duas).recovery,null);
  assert.equal(persistCheckpoint(access,'alice',null,recovery).status,'changed');
  clearCheckpoint(access,'alice',null);
  assert.deepEqual(readCheckpoint(access,'alice',duas).recovery,recovery);
  clearCheckpoint(access,'alice',saved.raw);
  assert.equal(readCheckpoint(access,'alice',duas).recovery,null);
});
