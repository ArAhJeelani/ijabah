// React state for My Journey.
//
// Guests: the journal lives in this browser's localStorage and nowhere else.
// Signed in: the server is the source of truth. Each change goes first into an "outbox"
// saved in localStorage (so nothing is lost if the tab closes or the network drops), is
// shown immediately, and is then sent to Supabase in order. The screen always shows
// "what the server last sent" + "changes still waiting in the outbox".
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyOp, applyOps, cleanReflection, deviceTimeZone, emptyJourney, exportJourney, guestJourneyKey,
  hasJourneyData, isValidDay, localDay, migrationOps, outboxKey, parseJourney, parseOutbox, planMoment,
  type JourneyOp, type JourneyPrefs, type JourneyState,
} from "./journey";
import { JourneyError, readJourney, sendJourneyOp } from "./journeyRepository";

type Status = "loading" | "ready" | "offline" | "error";

const storage = () => {
  try { return window.localStorage; } catch { return null; }
};
const readKey = (key: string) => {
  try { return storage()?.getItem(key) ?? null; } catch { return null; }
};
function writeKey(key: string, value: string | null) {
  try {
    if (value === null) storage()?.removeItem(key);
    else storage()?.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function useJourney(owner: string | undefined) {
  const [base, setBase] = useState<JourneyState>(() => owner ? emptyJourney() : parseJourney(readKey(guestJourneyKey)));
  const [outbox, setOutbox] = useState<JourneyOp[]>(() => owner ? parseOutbox(readKey(outboxKey(owner))) : []);
  const [status, setStatus] = useState<Status>(owner ? "loading" : "ready");
  const [notice, setNotice] = useState("");
  const [guestWaiting, setGuestWaiting] = useState(() => owner ? hasJourneyData(parseJourney(readKey(guestJourneyKey))) : false);

  const outboxRef = useRef(outbox);
  const sending = useRef(false);
  const sentSinceRead = useRef(0);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const saveOutbox = useCallback((next: JourneyOp[]) => {
    outboxRef.current = next;
    if (owner) writeKey(outboxKey(owner), next.length ? JSON.stringify(next) : null);
    setOutbox(next);
  }, [owner]);

  const load = useCallback(async () => {
    if (!owner) return;
    for (;;) {
      const marker = sentSinceRead.current;
      try {
        const snapshot = await readJourney();
        if (!alive.current) return;
        // A change was confirmed while this read was in flight, so the snapshot may be
        // older than that change. Read again rather than show it briefly disappearing.
        if (marker !== sentSinceRead.current) continue;
        setBase(snapshot);
        setStatus(outboxRef.current.length ? "offline" : "ready");
      } catch (error) {
        if (alive.current) setStatus(error instanceof JourneyError && error.permanent ? "error" : "offline");
      }
      return;
    }
  }, [owner]);

  const flush = useCallback(async () => {
    if (!owner || sending.current) return;
    sending.current = true;
    try {
      while (alive.current && outboxRef.current.length) {
        const [op, ...rest] = outboxRef.current;
        let accepted = true;
        try {
          await sendJourneyOp(owner, op);
        } catch (error) {
          accepted = false;
          if (error instanceof JourneyError && error.permanent) {
            // The server refused this change (for example a day that is not allowed).
            // Drop it so it cannot block the changes queued behind it.
            setNotice(error.message);
          } else {
            setStatus("offline");
            return;
          }
        }
        sentSinceRead.current++;
        if (accepted) setBase(current => applyOp(current, op));
        saveOutbox(rest);
      }
      if (alive.current) await load();
    } finally {
      sending.current = false;
    }
  }, [owner, load, saveOutbox]);

  // First load, then keep in step with other devices and tabs.
  useEffect(() => {
    if (!owner) {
      const sync = (event: StorageEvent) => {
        if (event.key === guestJourneyKey || event.key === null) setBase(parseJourney(readKey(guestJourneyKey)));
      };
      window.addEventListener("storage", sync);
      return () => window.removeEventListener("storage", sync);
    }
    void (outboxRef.current.length ? flush() : load());
    const refresh = () => {
      if (document.visibilityState === "visible") void (outboxRef.current.length ? flush() : load());
    };
    const sync = (event: StorageEvent) => {
      if (event.key === outboxKey(owner)) {
        outboxRef.current = parseOutbox(event.newValue);
        setOutbox(outboxRef.current);
      }
      if (event.key === guestJourneyKey) setGuestWaiting(hasJourneyData(parseJourney(event.newValue)));
    };
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("storage", sync);
    };
  }, [owner, flush, load]);

  const journey = useMemo(() => applyOps(base, outbox), [base, outbox]);

  const dispatch = useCallback((ops: JourneyOp[]) => {
    if (!ops.length) return true;
    if (!owner) {
      const next = applyOps(parseJourney(readKey(guestJourneyKey)), ops);
      if (!writeKey(guestJourneyKey, JSON.stringify(next))) {
        setNotice("This browser could not save your journey. Storage may be full or turned off.");
        return false;
      }
      setBase(next);
      return true;
    }
    saveOutbox([...outboxRef.current, ...ops]);
    void flush();
    return true;
  }, [owner, flush, saveOutbox]);

  const today = () => localDay(new Date(), deviceTimeZone());

  return {
    journey,
    status,
    pending: outbox.length,
    notice,
    clearNotice: () => setNotice(""),
    signedIn: Boolean(owner),

    /** Records one du'a moment for today, or for an earlier day the owner chooses. */
    record(day?: string) {
      const result = planMoment(journey, { id: crypto.randomUUID(), now: new Date(), timeZone: deviceTimeZone(), day });
      if (result.status === "recorded") return dispatch([result.op]) ? "recorded" as const : "failed" as const;
      if (result.status === "invalid") setNotice(result.reason);
      return result.status;
    },
    moveMoment(id: string, day: string) {
      if (!isValidDay(day) || day > today()) {
        setNotice("A moment can only be moved to today or an earlier day.");
        return false;
      }
      return dispatch([{ kind: "move-moment", id, day }]);
    },
    deleteMoment: (id: string) => dispatch([{ kind: "delete-moment", id }]),

    addReflection(body: string, day: string | null) {
      const text = cleanReflection(body);
      if (!text) return false;
      const now = new Date().toISOString();
      return dispatch([{ kind: "add-reflection", reflection: { id: crypto.randomUUID(), body: text, day, createdAt: now, updatedAt: now } }]);
    },
    editReflection(id: string, body: string) {
      const text = cleanReflection(body);
      return text ? dispatch([{ kind: "edit-reflection", id, body: text, updatedAt: new Date().toISOString() }]) : false;
    },
    deleteReflection: (id: string) => dispatch([{ kind: "delete-reflection", id }]),

    setPrefs: (prefs: Partial<JourneyPrefs>) => dispatch([{ kind: "prefs", prefs: { ...journey.prefs, ...prefs } }]),
    deleteAll: () => dispatch([{ kind: "delete-all" }]),

    download() {
      const blob = new Blob([exportJourney(journey, new Date())], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `ijabah-my-journey-${today()}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    },

    /** Guest moments saved in this browser before signing in, waiting to be moved. */
    guestWaiting: owner && status !== "loading" ? guestWaiting : false,
    guestSummary: () => parseJourney(readKey(guestJourneyKey)),
    importGuest() {
      const guest = parseJourney(readKey(guestJourneyKey));
      // The outbox is written to this device first, so removing the guest copy afterwards
      // cannot lose anything even if the connection drops before the upload finishes.
      if (!dispatch(migrationOps(journey, guest))) return false;
      writeKey(guestJourneyKey, null);
      setGuestWaiting(false);
      return true;
    },
    keepGuestSeparate() {
      setGuestWaiting(false);
    },
    reload: () => void load(),
  };
}
