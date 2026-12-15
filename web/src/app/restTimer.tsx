import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

type Timer = { endsAt: number | null; duration: number; start: (seconds: number) => void; add: (seconds: number) => void; stop: () => void };
const KEY = "pos.restTimer";
const Ctx = createContext<Timer | null>(null);

/** Rest timer shared by all screens; survives reloads. */
export function RestTimerProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ endsAt: number | null; duration: number }>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
      if (saved && saved.endsAt > Date.now()) return saved;
    } catch { /* ignore */ }
    return { endsAt: null, duration: 120 };
  });

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(state)), [state]);

  useEffect(() => {
    if (!state.endsAt) return;
    const ms = state.endsAt - Date.now();
    const t = setTimeout(() => {
      setState((s) => ({ ...s, endsAt: null }));
      navigator.vibrate?.(300);
    }, Math.max(0, ms));
    return () => clearTimeout(t);
  }, [state.endsAt]);

  const start = useCallback((seconds: number) => setState({ endsAt: Date.now() + seconds * 1000, duration: seconds }), []);
  const add = useCallback((seconds: number) => setState((s) => (s.endsAt ? { ...s, endsAt: s.endsAt + seconds * 1000 } : s)), []);
  const stop = useCallback(() => setState((s) => ({ ...s, endsAt: null })), []);
  const value = useMemo(() => ({ ...state, start, add, stop }), [state, start, add, stop]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useRestTimer(): Timer {
  const t = useContext(Ctx);
  if (!t) throw new Error("useRestTimer outside RestTimerProvider");
  return t;
}
