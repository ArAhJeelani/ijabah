import type { Dua } from '../data/duas.ts';
import type { OrganizerData } from '../data/organizer.ts';
import type { CloudSnapshot } from './cloudRepository';
import { decodeCloudPayload } from './cloudProtocol.ts';

export type Pending = { data: OrganizerData; mutationId: string };
export type Recovery = { confirmed: CloudSnapshot; desired: OrganizerData; pending: Pending | null };
type Access = () => Pick<Storage, 'getItem'|'setItem'|'removeItem'>;
export const checkpointKey = (owner: string) => `ijabah.organizer.account.${owner}`;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function readCheckpoint(access: Access, owner: string, catalog: Dua[]): { raw: string | null; recovery: Recovery | null } {
  let raw: string | null = null;
  try {
    raw = access().getItem(checkpointKey(owner));
    if (!raw) return { raw, recovery: null };
    const saved: unknown = JSON.parse(raw);
    if (!object(saved) || saved.owner !== owner || saved.version !== 1 || !object(saved.confirmed)) return { raw, recovery: null };
    const { revision, mutationId, data } = saved.confirmed;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || (revision === 0 ? mutationId !== null : typeof mutationId !== 'string')) return { raw, recovery: null };
    const confirmed = { revision, mutationId: mutationId as string | null, data: decodeCloudPayload(data, catalog) };
    const desired = saved.desired === null ? confirmed.data : decodeCloudPayload(saved.desired, catalog);
    let pending = null;
    if (saved.pending !== null) {
      if (!object(saved.pending) || typeof saved.pending.mutationId !== 'string' || desired === confirmed.data) return { raw, recovery: null };
      pending = { mutationId: saved.pending.mutationId, data: saved.pending.data === null ? desired : decodeCloudPayload(saved.pending.data, catalog) };
    }
    return { raw, recovery: { confirmed, desired, pending } };
  } catch { return { raw, recovery: null }; }
}

export function persistCheckpoint(access: Access, owner: string, previous: string | null, recovery: Recovery) {
  try {
    const key = checkpointKey(owner), storage = access();
    if (storage.getItem(key) !== previous) return { status: 'changed' } as const;
    const { confirmed, desired, pending } = recovery;
    const raw = JSON.stringify({ version: 1, owner, confirmed, desired: desired === confirmed.data ? null : desired,
      pending: pending && { mutationId: pending.mutationId, data: pending.data === desired ? null : pending.data } });
    if (raw !== previous) storage.setItem(key, raw);
    return { status: 'saved', raw } as const;
  } catch { return { status: 'unavailable' } as const; }
}

export function clearCheckpoint(access: Access, owner: string, expected?: string | null) {
  try {
    const storage = access(), key = checkpointKey(owner);
    if (expected === undefined || storage.getItem(key) === expected) storage.removeItem(key);
  } catch { /* Private storage may be denied by the browser. */ }
}
