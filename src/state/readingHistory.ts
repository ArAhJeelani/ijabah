import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type ReadingEntry = { id: string; openedAt: number };

const storagePrefix = "ijabah.reading-history.v1";
const historyLimit = 20;

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length <= 128 && id.trim().length > 0;
}

function loadHistory(key: string): ReadingEntry[] | null {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(key);
  } catch {
    return null;
  }

  let stored: unknown;
  try {
    stored = raw === null ? [] : JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(stored)) return [];

  const history: ReadingEntry[] = [];
  const seen = new Set<string>();
  for (const entry of stored) {
    if (!entry || typeof entry !== "object") continue;
    const { id, openedAt } = entry as Partial<ReadingEntry>;
    if (!validId(id) || seen.has(id) || typeof openedAt !== "number" || !Number.isSafeInteger(openedAt) || openedAt < 0) continue;
    history.push({ id, openedAt });
    seen.add(id);
    if (history.length === historyLimit) break;
  }
  return history;
}

export function useReadingHistory(owner?: string, restoring = false) {
  const key = restoring ? null : `${storagePrefix}:${owner ? `account:${owner}` : "guest"}`;
  // CollectionScope remounts when the account or guest context changes.
  const [history, setHistory] = useState(() => key ? loadHistory(key) ?? [] : []);
  const current = useRef(history);
  const pending = useRef(false);

  const replaceHistory = useCallback((next: ReadingEntry[]) => {
    current.current = next;
    setHistory(next);
  }, []);

  useEffect(() => {
    if (!key) return;
    const sync = (event: StorageEvent) => {
      if (event.key !== key && event.key !== null) return;
      const stored = loadHistory(key);
      if (stored) {
        pending.current = false;
        replaceHistory(stored);
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key, replaceHistory]);

  const updateHistory = useCallback((update: (entries: ReadingEntry[]) => ReadingEntry[]) => {
    if (!key) return;
    const stored = pending.current ? null : loadHistory(key);
    const next = update(stored ?? current.current);
    try {
      if (next.length) window.localStorage.setItem(key, JSON.stringify(next));
      else window.localStorage.removeItem(key);
      pending.current = false;
    } catch {
      pending.current = true;
    }
    replaceHistory(next);
  }, [key, replaceHistory]);

  const recordReading = useCallback((id: string) => {
    if (!validId(id)) return;
    updateHistory(entries => [{ id, openedAt: Date.now() }, ...entries.filter(entry => entry.id !== id)].slice(0, historyLimit));
  }, [updateHistory]);

  const forgetReading = useCallback((id: string) => updateHistory(entries => entries.filter(entry => entry.id !== id)), [updateHistory]);
  const clearReadingHistory = useCallback(() => updateHistory(() => []), [updateHistory]);

  // Memoized so components can depend on it without recalculating on every render.
  const recentlyRead = useMemo(() => history.map(entry => entry.id), [history]);
  return { recentlyRead, recordReading, forgetReading, clearReadingHistory };
}
