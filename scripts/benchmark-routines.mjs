import { readdir, readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { duas } from '../src/data/duas.ts';
import { emptyData } from '../src/state/organizerStorage.ts';
import { decodeCloudPayload } from '../src/state/cloudProtocol.ts';
import { persistCheckpoint, readCheckpoint } from '../src/state/cloudCheckpoint.ts';
import { beginRoutine, emptyRoutines, moveRoutineSession, saveRoutine } from '../src/state/routines.ts';

const now = '2026-12-08T12:00:00Z';
const draft = { name: 'Morning', description: '', duaIds: ['knowledge','goodness','guidance'], timeZone: 'America/Toronto', paused: false };
let routines = emptyRoutines();
for (let i = 0; i < 25; i++) routines = saveRoutine(routines, { ...draft, name: `Routine ${i}` }, `r${i}`, now);
routines = beginRoutine(routines, 'r0', 'session', now);
const organizer = { ...emptyData(), routineState: routines };
const payload = JSON.stringify(organizer);
const confirmed = { data: emptyData(), revision: 0, mutationId: null };
const recovery = { confirmed, desired: organizer, pending: { data: organizer, mutationId: 'test-mutation' } };

function measure(run) {
  const samples = [];
  for (let i = -100; i < 1000; i++) {
    const start = performance.now();
    run();
    if (i >= 0) samples.push(performance.now() - start);
  }
  samples.sort((a,b)=>a-b);
  const percentile = fraction => Number(samples[Math.ceil(samples.length*fraction)-1].toFixed(4));
  return { p50Ms: percentile(.5), p95Ms: percentile(.95), samples: samples.length };
}

const operations = {
  create: measure(()=>saveRoutine(routines, draft, 'new-id', now)),
  loadAndValidate: measure(()=>decodeCloudPayload(JSON.parse(payload), duas)),
  nextStep: measure(()=>moveRoutineSession(routines, 'session', 'next', now)),
  encodeAndRestorePending: measure(()=>{
    let raw = null;
    const access = () => ({getItem: ()=>raw, setItem: (_,value)=>{raw=value;}});
    persistCheckpoint(access,'fixture',null,recovery);
    readCheckpoint(access,'fixture',duas);
  }),
};

const directory = new URL('../dist/assets/', import.meta.url);
const names = (await readdir(directory)).filter(name=>name.endsWith('.js'));
const assets = await Promise.all(names.map(async name=>{
  const file = await readFile(new URL(name,directory));
  return { name, raw:file.length, gzip:gzipSync(file).length };
}));
const size = list => list.reduce((a,b)=>({raw:a.raw+b.raw,gzip:a.gzip+b.gzip}),{raw:0,gzip:0});
const baseline = process.argv[2] ? JSON.parse(await readFile(process.argv[2],'utf8')) : null;
const entry = size(assets.filter(asset=>asset.name.startsWith('index-'))), all = size(assets);
const delta = (after,before) => ({raw:after.raw-before.raw,gzip:after.gzip-before.gzip});
console.log(JSON.stringify({
  platform: `${process.platform}-${process.arch}`, node: process.version, fixtureRoutines: routines.routines.length,
  operations, entry, all, routineAssets: assets.filter(asset=>asset.name.startsWith('RoutinesPage-')),
  ...(baseline ? { entryDelta:delta(entry,baseline.entry), allDelta:delta(all,baseline.all) } : {}),
},null,2));
