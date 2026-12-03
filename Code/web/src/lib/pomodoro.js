import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.js";

const SETTINGS_KEY = "om-hub-pomodoro-settings";
const DEFAULT_SETTINGS = { focusMin: 25, breakMin: 5, goal: 4 };

function loadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return {
      focusMin: Math.min(90, Math.max(5, Number(raw.focusMin) || DEFAULT_SETTINGS.focusMin)),
      breakMin: Math.min(30, Math.max(1, Number(raw.breakMin) || DEFAULT_SETTINGS.breakMin)),
      goal: Math.min(12, Math.max(1, Number(raw.goal) || DEFAULT_SETTINGS.goal)),
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function usePomodoro() {
  const [settings, setSettingsState] = useState(loadSettings);
  const [mode, setMode] = useState("focus");
  const [running, setRunning] = useState(false);
  const [remaining, setRemaining] = useState(loadSettings().focusMin * 60);
  const [total, setTotal] = useState(loadSettings().focusMin * 60);
  const [activity, setActivity] = useState("Reading");
  const [docName, setDocName] = useState("");
  const [sessions, setSessions] = useState([]);
  const [error, setError] = useState("");
  const endAt = useRef(0);
  const logRef = useRef(false);

  useEffect(() => {
    api.pomodoroState().then((data) => setSessions(data.sessions || [])).catch(() => {});
  }, []);

  const setSettings = useCallback((patch) => {
    setSettingsState((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const resetTo = useCallback((nextMode, seconds) => {
    setMode(nextMode);
    setRunning(false);
    setRemaining(seconds);
    setTotal(seconds);
    endAt.current = 0;
  }, []);

  useEffect(() => {
    if (settings.focusMin * 60 !== total && !running) {
      resetTo(mode, (mode === "focus" ? settings.focusMin : settings.breakMin) * 60);
    }
  }, [settings, mode, running, total, resetTo]);

  const start = useCallback(
    (label) => {
      if (label) setActivity(label);
      const seconds = mode === "focus" ? settings.focusMin * 60 : settings.breakMin * 60;
      const left = remaining > 0 && remaining <= seconds ? remaining : seconds;
      setTotal(seconds);
      setRemaining(left);
      endAt.current = Date.now() + left * 1000;
      logRef.current = false;
      setRunning(true);
      setError("");
    },
    [mode, settings, remaining],
  );

  const pause = useCallback(() => {
    setRunning(false);
    endAt.current = 0;
  }, []);

  const reset = useCallback(() => {
    resetTo(mode, (mode === "focus" ? settings.focusMin : settings.breakMin) * 60);
  }, [mode, settings, resetTo]);

  const skip = useCallback(() => {
    if (mode === "focus") resetTo("break", settings.breakMin * 60);
    else resetTo("focus", settings.focusMin * 60);
  }, [mode, settings, resetTo]);

  const finish = useCallback(async () => {
    if (logRef.current) return;
    logRef.current = true;
    if (mode !== "focus") {
      resetTo("focus", settings.focusMin * 60);
      return;
    }
    const durationSec = settings.focusMin * 60;
    const payload = {
      typeName: activity || "Focus",
      durationSec,
      plannedSec: durationSec,
      status: "completed",
      docName: docName || "",
      note: docName ? `Session on ${docName}` : `${activity || "Focus"} session`,
    };
    try {
      const data = await api.logPomodoro(payload);
      setSessions((prev) => [data.session, ...prev]);
    } catch (err) {
      setError(err.message);
    }
    resetTo("break", settings.breakMin * 60);
  }, [mode, activity, docName, settings, resetTo]);

  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => {
      const left = Math.max(0, Math.round((endAt.current - Date.now()) / 1000));
      setRemaining(left);
      if (left <= 0) {
        clearInterval(id);
        finish();
      }
    }, 500);
    return () => clearInterval(id);
  }, [running, finish]);

  const today = new Date().toISOString().slice(0, 10);
  const todaySessions = sessions.filter((s) => s.date === today);
  const todayMinutes = Math.round(todaySessions.reduce((sum, s) => sum + (s.durationSec || 0), 0) / 60);

  return {
    settings, setSettings,
    mode, running, remaining, total, activity, setActivity, docName, setDocName,
    sessions, todaySessions, todayMinutes, error, setError,
    start, pause, reset, skip,
    phase: running ? mode : "paused",
  };
}
