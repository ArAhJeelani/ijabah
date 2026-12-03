// Regression tests for the du'a ID data-loss bug (audit item C5).
//
// The same organizer is read by different app builds: a phone on the newest release, a
// laptop running an older PWA bundle from its service-worker cache, a restored backup.
// Each build has its own bundled du'a catalog. These tests simulate two builds with
// different catalogs and check that no build ever drops, or saves over, a du'a ID it
// does not know about.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {duas,type Dua} from '../data/duas.ts';
import type {OrganizerData,ScheduledDua} from '../data/organizer.ts';
import {decodeCloudPayload} from './cloudProtocol.ts';
import {commitOrganizerStorage,exportOrganizerBackup,parseOrganizerBackup,readOrganizerStorage} from './organizerBackup.ts';
import {
  deleteCollection,deletePersonalDua,editPersonalDua,emptyData,isDuaReference,migrateOrganizer,
  moveSavedDua,resolveDuaIds,scheduleTargetAvailable,storageKey,upsertSchedule,
} from './organizerStorage.ts';

const knowledge=duas.find(dua=>dua.id==='knowledge')!;
// A du'a published after the old build was cached.
const released:Dua={...knowledge,id:'newly-published-dua',title:'A newly published du’a'};
const oldCatalog=duas;                 // the cached PWA bundle
const newCatalog=[...duas,released];   // the current release
const at='2026-12-02T20:00:00.000Z';

const schedule=(id:string,target:ScheduledDua['target']):ScheduledDua=>({
  id,target,date:'2026-12-03',time:'21:00',recurrence:{frequency:'daily',weekdays:[]},
  note:'',paused:false,createdAt:at,
});

/** The organizer as the NEW build saves it: the new du'a appears in every section. */
function savedByNewVersion():OrganizerData{
  return {
    ...emptyData(),
    ids:['knowledge',released.id,'personal-id'],
    personal:[{
      id:'personal-id',personal:true,title:'My own words',translation:'Private words',
      category:'Personal prayer',reference:'Personal prayer',context:'In my own words',
    }],
    days:{'2026-12-03':[released.id,'knowledge']},
    savedAt:{knowledge:at,[released.id]:at,'personal-id':at},
    collections:[{id:'night',name:'Night',createdAt:at},{id:'spare',name:'Spare',createdAt:at}],
    memberships:[
      {collectionId:'night',duaId:released.id},
      {collectionId:'night',duaId:'knowledge'},
      {collectionId:'spare',duaId:'personal-id'},
    ],
    schedules:[schedule('new-dua',{kind:'dua',id:released.id}),schedule('night',{kind:'collection',id:'night'})],
  };
}

/** Every place a du'a ID can be referenced. */
function references(data:OrganizerData,id:string){
  return {
    saved:data.ids.includes(id),
    savedAt:Object.hasOwn(data.savedAt,id),
    day:Object.values(data.days).some(ids=>ids.includes(id)),
    membership:data.memberships.some(m=>m.duaId===id),
    schedule:data.schedules.some(s=>s.target.kind==='dua'&&s.target.id===id),
  };
}
const everywhere={saved:true,savedAt:true,day:true,membership:true,schedule:true};

/** What a database write and read does to a payload: plain JSON, no shared objects. */
const throughStorage=(data:OrganizerData)=>JSON.parse(JSON.stringify(data));

test('an older build loads a newer cloud organizer without dropping or rejecting unknown du’as',()=>{
  const payload=throughStorage(savedByNewVersion());
  // Before the fix this threw "broken references in ids", so the account showed
  // "We couldn't load your saved du'as" on every device running the older bundle.
  const loaded=decodeCloudPayload(payload,oldCatalog);
  assert.deepEqual(loaded,savedByNewVersion());
  assert.deepEqual(references(loaded,released.id),everywhere);
});

test('an older build hides du’as it cannot show, without deleting their identifiers',()=>{
  const loaded=decodeCloudPayload(throughStorage(savedByNewVersion()),oldCatalog);
  const library=[...oldCatalog,...loaded.personal];
  assert.deepEqual(resolveDuaIds(loaded.ids,library).map(d=>d.id),['knowledge','personal-id']);
  assert.deepEqual(resolveDuaIds(loaded.days['2026-12-03'],library).map(d=>d.id),['knowledge']);
  const night=loaded.memberships.filter(m=>m.collectionId==='night').map(m=>m.duaId);
  assert.deepEqual(resolveDuaIds(night,library).map(d=>d.id),['knowledge']);
  const [direct,collection]=loaded.schedules;
  assert.equal(scheduleTargetAvailable(direct.target,library,oldCatalog),false);
  assert.equal(scheduleTargetAvailable(collection.target,library,oldCatalog),true);
  // The newer build shows the same data in full.
  const fullLibrary=[...newCatalog,...loaded.personal];
  assert.deepEqual(resolveDuaIds(loaded.ids,fullLibrary).map(d=>d.id),['knowledge',released.id,'personal-id']);
  assert.equal(scheduleTargetAvailable(direct.target,fullLibrary,newCatalog),true);
});

test('edits made in an older build and saved back keep every reference to newer du’as',()=>{
  // Old build: load, make ordinary edits, then write the whole document back (cloud writes
  // replace the full payload, which is how a stale client used to be able to erase data).
  let data=decodeCloudPayload(throughStorage(savedByNewVersion()),oldCatalog);
  const library=[...oldCatalog,...data.personal];
  const visible=(id:string)=>library.some(d=>d.id===id);
  const other=oldCatalog.find(d=>d.id!=='knowledge')!;
  data={...data,ids:[...data.ids,other.id],savedAt:{...data.savedAt,[other.id]:at}};      // save a du'a
  data={...data,ids:moveSavedDua(data.ids,'personal-id',-1,visible)};                     // reorder
  data={...data,days:{...data.days,'2026-12-03':data.days['2026-12-03'].filter(id=>id!=='knowledge')}};
  data={...data,memberships:[...data.memberships,{collectionId:'night',duaId:other.id}]}; // add to collection
  data=editPersonalDua(data,'personal-id','Renamed','Private words');
  data=deleteCollection(data,'spare');
  data={...data,schedules:upsertSchedule(data.schedules,{...data.schedules[1],time:'22:00'},oldCatalog)};
  const written=throughStorage(data);

  // New build reloads what the old build wrote.
  const reloaded=decodeCloudPayload(written,newCatalog);
  assert.deepEqual(references(reloaded,released.id),everywhere);
  // personal-id moved up past the hidden du'a, which kept its own position.
  assert.deepEqual(reloaded.ids,['personal-id',released.id,'knowledge',other.id]);
  assert.deepEqual(reloaded.days['2026-12-03'],[released.id]);
  assert.equal(reloaded.savedAt[released.id],at);
  assert.deepEqual(reloaded.memberships.filter(m=>m.collectionId==='night').map(m=>m.duaId),
    [released.id,'knowledge',other.id]);
  assert.deepEqual(reloaded.schedules.map(s=>[s.id,s.time]),[['new-dua','21:00'],['night','22:00']]);
  assert.equal(reloaded.personal[0].title,'Renamed');
  assert.deepEqual(reloaded.collections.map(c=>c.id),['night']);
});

test('reordering in an older build only moves visible du’as and leaves hidden ones in place',()=>{
  const visible=(id:string)=>id!=='hidden';
  const ids=['a','hidden','b','c'];
  assert.deepEqual(moveSavedDua(ids,'b',-1,visible),['b','hidden','a','c']);
  assert.deepEqual(moveSavedDua(ids,'a',1,visible),['b','hidden','a','c']);
  assert.deepEqual(moveSavedDua(ids,'c',1,visible),ids);
  assert.deepEqual(moveSavedDua(['hidden','a'],'a',-1,visible),['hidden','a']);
  assert.deepEqual(moveSavedDua(ids,'missing',1,visible),ids);
  assert.deepEqual([...moveSavedDua(ids,'b',-1,visible)].sort(),[...ids].sort());
});

test('guest browser storage written by a newer build is readable, not marked corrupt, by an older build',()=>{
  let raw:string|null=JSON.stringify(savedByNewVersion());
  const access=()=>({
    getItem(key:string){assert.equal(key,storageKey);return raw},
    setItem(key:string,next:string){assert.equal(key,storageKey);raw=next},
  });
  // Before the fix the older build reported "Stored Ijabah data could not be read".
  const old=readOrganizerStorage(access,oldCatalog);
  assert.equal(old.status,'ready');
  assert.deepEqual(old.data,savedByNewVersion());
  const edited={...old.data,ids:old.data.ids.filter(id=>id!=='knowledge')};
  assert.equal(commitOrganizerStorage(access,old.status==='ready'?old.raw:null,edited).status,'ready');
  const latest=readOrganizerStorage(access,newCatalog);
  assert.equal(latest.status,'ready');
  assert.deepEqual(references(latest.data,released.id),everywhere);
  assert.deepEqual(latest.data.ids,[released.id,'personal-id']);
});

test('a backup exported by a newer build restores in an older build and round-trips intact',()=>{
  const backup=exportOrganizerBackup(savedByNewVersion(),new Date(at));
  const restoredInOld=parseOrganizerBackup(backup,oldCatalog);
  assert.deepEqual(restoredInOld,savedByNewVersion());
  const reExported=exportOrganizerBackup(restoredInOld,new Date(at));
  assert.equal(reExported,backup);
  assert.deepEqual(parseOrganizerBackup(reExported,newCatalog),savedByNewVersion());
});

test('a du’a withdrawn from the catalog and later restored keeps its saved place',()=>{
  const withdrawn=duas.filter(d=>d.id!=='knowledge');
  const data=savedByNewVersion();
  const during=decodeCloudPayload(throughStorage(data),withdrawn);
  assert.deepEqual(references(during,'knowledge'),{saved:true,savedAt:true,day:true,membership:true,schedule:false});
  assert.deepEqual(resolveDuaIds(during.ids,[...withdrawn,...during.personal]).map(d=>d.id),['personal-id']);
  const after=decodeCloudPayload(throughStorage(during),newCatalog);
  assert.deepEqual(after,data);
});

test('deleting a personal du’a in an older build removes only that du’a’s references',()=>{
  const loaded=decodeCloudPayload(throughStorage(savedByNewVersion()),oldCatalog);
  const deleted=deletePersonalDua(loaded,'personal-id');
  assert.deepEqual(references(deleted,'personal-id'),{saved:false,savedAt:false,day:false,membership:false,schedule:false});
  assert.deepEqual(references(deleted,released.id),everywhere);
});

test('references that cannot be valid in any version are still rejected',()=>{
  for(const id of ['', '   ', '__proto__', 'constructor', 'toString', 7, null, undefined, {}]){
    assert.equal(isDuaReference(id),false, `accepted ${String(id)}`);
  }
  for(const id of ['knowledge', released.id, '0b9d3c1e-2f6a-4c55-9a1e-6d2c8b7f4e10']){
    assert.equal(isDuaReference(id),true);
  }
  const migrated=migrateOrganizer({
    ids:['knowledge','',7,'__proto__','future-id','future-id'],
    savedAt:JSON.parse('{"__proto__":"2026-12-02T00:00:00Z","future-id":"not a date","knowledge":"2026-12-02T00:00:00Z"}'),
  },oldCatalog);
  assert.deepEqual(migrated.ids,['knowledge','future-id']);
  assert.deepEqual(Object.keys(migrated.savedAt),['knowledge']);
  assert.equal(Object.getPrototypeOf(migrated.savedAt),Object.prototype);

  // Collections live in the same document, so dangling collection references stay errors.
  const broken=savedByNewVersion();
  broken.memberships=[...broken.memberships,{collectionId:'deleted',duaId:released.id}];
  assert.throws(()=>decodeCloudPayload(throughStorage(broken),newCatalog),/broken references in memberships/);
  const brokenSchedule=savedByNewVersion();
  brokenSchedule.schedules=[schedule('gone',{kind:'collection',id:'deleted'})];
  assert.throws(()=>decodeCloudPayload(throughStorage(brokenSchedule),newCatalog),/broken references in schedules/);
});
