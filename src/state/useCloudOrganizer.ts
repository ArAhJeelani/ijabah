import { useEffect, useRef, useState } from "react";
import type { OrganizerData } from "../data/organizer";
import { emptyData } from "./organizerStorage";
import { duas } from "../data/duas";
import { readCloud, writeCloud, type CloudSnapshot } from "./cloudRepository";
import { hasOrganizerData } from "./cloudProtocol";
import { clearCheckpoint, persistCheckpoint, readCheckpoint, type Pending, type Recovery } from "./cloudCheckpoint";

type Status = "loading" | "saved" | "offline" | "syncing" | "load-error" | "write-error" | "conflict";
const recoveryByOwner = new Map<string, Recovery>();
const access = () => window.localStorage;

export function useCloudOrganizer(owner: string | undefined) {
  const [data, setData] = useState(emptyData);
  const [state, setState] = useState<Status>("loading");
  const [attempt, setAttempt] = useState(0);
  const confirmed = useRef<CloudSnapshot | null>(null);
  const desired = useRef(data);
  const pending = useRef<Pending | null>(null);
  const running = useRef(false);
  const active = useRef(false);
  const blocked = useRef(false);
  const checkpoint = useRef<string | null>(null);
  const [durable, setDurable] = useState(true);

  function persist(recovery: Recovery) {
    if (!owner) return 'unavailable';
    const result = persistCheckpoint(access, owner, checkpoint.current, recovery);
    if (result.status === 'saved') checkpoint.current = result.raw;
    setDurable(result.status === 'saved');
    return result.status;
  }

  useEffect(() => {
    if (!owner) return;
    let current = true;
    active.current = true;
    confirmed.current = null;
    pending.current = null;
    blocked.current = false;
    setState("loading");
    const cached = readCheckpoint(access, owner, duas);
    checkpoint.current = cached.raw;
    const recovery = cached.recovery ?? recoveryByOwner.get(owner);
    if (recovery) {
      confirmed.current = recovery.confirmed;
      desired.current = recovery.desired;
      pending.current = recovery.pending;
      setData(recovery.desired);
      setDurable(cached.recovery !== null);
    }
    let retry: ReturnType<typeof setTimeout> | undefined;
    if (recovery && recovery.desired !== recovery.confirmed.data) {
      setState("write-error");
      if (navigator.onLine) retry = setTimeout(() => { if (current) void flush(); }, 0);
    } else if (recovery && !navigator.onLine) setState("offline");
    else readCloud(owner).then(snapshot => {
      if (!current || !active.current || (recovery && desired.current !== recovery.desired)) return;
      confirmed.current = snapshot;
      desired.current = snapshot.data;
      persist({ confirmed: snapshot, desired: snapshot.data, pending: null });
      setData(snapshot.data);
      setState("saved");
    }, () => {
      if (current) setState(recovery ? "offline" : "load-error");
    });
    return () => {
      current = false;
      active.current = false;
      clearTimeout(retry);
    };
  }, [owner, attempt]);

  useEffect(() => {
    if (!owner) return;
    const reconnect = () => {
      if (blocked.current || running.current) return;
      if (confirmed.current && desired.current !== confirmed.current.data) void flush();
      else if (state === 'offline' || state === 'load-error') setAttempt(value => value + 1);
    };
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, [owner, state]);

  const hasPending = desired.current !== confirmed.current?.data && confirmed.current !== null;
  useEffect(() => {
    if (!hasPending || durable) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasPending, durable]);

  async function flush() {
    if (!owner || !confirmed.current || running.current || blocked.current) return;
    if (!navigator.onLine) { setState('write-error'); return; }
    running.current = true;
    setState("syncing");
    try {
      while (active.current && desired.current !== confirmed.current.data) {
        const previous = confirmed.current;
        const write: Pending = pending.current ?? { data: desired.current, mutationId: crypto.randomUUID() };
        pending.current = write;
        const outgoing = { confirmed: previous, desired: desired.current, pending: write };
        recoveryByOwner.set(owner, outgoing);
        if (persist(outgoing) === 'changed') {
          blocked.current = true;
          setState('conflict');
          return;
        }
        const result = await writeCloud(owner, previous, write.data, write.mutationId);
        if (!active.current) return;
        if (result.status === "conflict") {
          blocked.current = true;
          setState("conflict");
          return;
        }
        confirmed.current = { data: write.data, revision: result.revision, mutationId: write.mutationId };
        pending.current = null;
        persist({ confirmed: confirmed.current, desired: desired.current, pending: null });
        if (write.data === desired.current) recoveryByOwner.delete(owner);
        else recoveryByOwner.set(owner, { confirmed: confirmed.current, desired: desired.current, pending: null });
      }
      if (active.current) setState("saved");
    } catch {
      if (active.current) setState("write-error");
    } finally {
      running.current = false;
    }
  }

  function update(change: (current: OrganizerData) => OrganizerData) {
    if (!owner || !confirmed.current || blocked.current) return false;
    const next = change(desired.current);
    if (next === desired.current) return true;
    const recovery = { confirmed: confirmed.current, desired: next, pending: pending.current };
    const persisted = persist(recovery);
    if (persisted === 'changed') {
      blocked.current = true;
      setState('conflict');
      return false;
    }
    if (persisted === 'unavailable' && !navigator.onLine) return false;
    desired.current = next;
    recoveryByOwner.set(owner, recovery);
    setData(next);
    void flush();
    return true;
  }

  function importGuest(guest: OrganizerData) {
    if (running.current || confirmed.current?.revision !== 0 || hasOrganizerData(desired.current)) return false;
    return update(() => guest);
  }

  return {
    owner, data, state, update, durable, ready: confirmed.current !== null && !blocked.current,
    hasPending,
    canImport: state === "saved" && confirmed.current?.revision === 0 && !hasOrganizerData(data),
    importGuest,
    retry: () => void flush(),
    releaseAccount: () => {
      if (!owner) return;
      active.current = false;
      recoveryByOwner.delete(owner);
      if (desired.current === confirmed.current?.data) clearCheckpoint(access, owner, checkpoint.current);
    },
    reload: () => {
      if (!running.current) {
        if (owner) {
          recoveryByOwner.delete(owner);
          clearCheckpoint(access, owner, checkpoint.current);
        }
        const empty = emptyData();
        desired.current = empty;
        setData(empty);
        setAttempt(value => value + 1);
      }
    },
  };
}
