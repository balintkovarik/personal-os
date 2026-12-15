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
      restOver();
    }, Math.max(0, ms));
    return () => clearTimeout(t);
  }, [state.endsAt]);

  const start = useCallback((seconds: number) => {
    requestTimerNotifications();
    setState({ endsAt: Date.now() + seconds * 1000, duration: seconds });
  }, []);
  const add = useCallback((seconds: number) => setState((s) => (s.endsAt ? { ...s, endsAt: s.endsAt + seconds * 1000 } : s)), []);
  const stop = useCallback(() => setState((s) => ({ ...s, endsAt: null })), []);
  const value = useMemo(() => ({ ...state, start, add, stop }), [state, start, add, stop]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Signal the end of a rest: vibration, a short tone, and a notification when the app is in the background. */
function restOver() {
  navigator.vibrate?.([200, 100, 200]);
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.6);
    osc.onended = () => ctx.close();
  } catch { /* no audio */ }
  if (document.visibilityState === "hidden" && "Notification" in window && Notification.permission === "granted") {
    new Notification("Rest is over", { body: "Time for the next set.", tag: "rest-timer" });
  }
}

/** Ask once for permission to notify when a rest ends while the app is in the background. */
export function requestTimerNotifications() {
  if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
}

export function useRestTimer(): Timer {
  const t = useContext(Ctx);
  if (!t) throw new Error("useRestTimer outside RestTimerProvider");
  return t;
}
