import { useCallback, useState } from "react";

/**
 * State kept in `sessionStorage` under `key` (JSON): it outlives a reload of the tab (or of the Oxygen app's page)
 * but not the tab. A new key reads its own value. Unreadable storage acts as none.
 */
export function useSessionState<T>(key: string, initial: T): [T, (next: T) => void] {
  const read = (k: string): T => {
    try {
      const raw = typeof window !== "undefined" ? window.sessionStorage.getItem(k) : null;
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch { return initial; }
  };
  const [state, setState] = useState<{ key: string; value: T }>(() => ({ key, value: read(key) }));
  const value = state.key === key ? state.value : read(key);
  if (state.key !== key) setState({ key, value });
  const set = useCallback((next: T) => {
    setState({ key, value: next });
    try { window.sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* storage off */ }
  }, [key]);
  return [value, set];
}
