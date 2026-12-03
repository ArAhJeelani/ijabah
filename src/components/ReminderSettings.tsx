import { useEffect, useMemo, useState, type FormEvent } from "react";
import { BellOff, BellRing } from "lucide-react";
import { Link } from "react-router-dom";
import { useAuth } from "../state/Auth";
import { supabase } from "../state/supabase";
import {
  availabilityMessages, browserPush, deviceState, disablePush, enablePush, pushAvailability, supabasePush,
  validQuietHours, type DeviceState, type PushEnvironment, type PushPreferences,
} from "../state/push";
import "./account.css";

const vapidKey = import.meta.env.VITE_VAPID_PUBLIC_KEY?.trim() || undefined;
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function readEnvironment(): PushEnvironment {
  const nav = navigator as Navigator & { standalone?: boolean };
  return {
    secure: window.isSecureContext,
    serviceWorker: "serviceWorker" in navigator,
    pushManager: "PushManager" in window,
    notifications: "Notification" in window,
    permission: "Notification" in window ? Notification.permission : "unsupported",
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints || 0,
    standalone: window.matchMedia?.("(display-mode: standalone)").matches || nav.standalone === true,
    vapidKey,
  };
}

/** Reminder notifications for the signed-in account. Shown on the calendar page. */
export function ReminderSettings() {
  const { session } = useAuth();
  if (!supabase) return null;
  return <section className="reminder-settings" aria-labelledby="reminder-settings-heading">
    <span className="eyebrow">REMINDERS</span>
    <h3 id="reminder-settings-heading">A gentle nudge, even when Ijabah is closed</h3>
    {session
      ? <AccountReminders key={session.user.id} />
      : <p>Notifications use the schedules saved to your account. <Link className="underlined" to="/login">Sign in</Link> to turn them on.</p>}
  </section>;
}

function AccountReminders() {
  const backend = useMemo(() => supabasePush(supabase!), []);
  const browser = useMemo(() => browserPush(), []);
  const [environment, setEnvironment] = useState(readEnvironment);
  const availability = pushAvailability(environment);
  const [device, setDevice] = useState<DeviceState | "loading">("loading");
  const [preferences, setPreferences] = useState<PushPreferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  async function refresh() {
    const env = readEnvironment();
    setEnvironment(env);
    const [loaded, state] = await Promise.all([
      backend.loadPreferences(),
      pushAvailability(env) === "ready" ? deviceState(browser, backend, env.permission) : Promise.resolve<DeviceState>("off"),
    ]);
    setPreferences(loaded);
    setDevice(state);
  }

  useEffect(() => {
    refresh().catch(() => {
      setDevice("off");
      setMessage({ text: "Your reminder settings could not be loaded. Check your connection and reload.", error: true });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(action: () => Promise<string | void>) {
    setBusy(true);
    setMessage(null);
    try {
      const text = await action();
      if (text) setMessage({ text });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Something went wrong. Try again.", error: true });
    } finally {
      setBusy(false);
    }
  }

  const enable = () => run(async () => {
    // Called directly from the button press, so the browser shows its permission prompt.
    const result = await enablePush(browser, backend, vapidKey!, deviceZone());
    await refresh();
    if (result === "enabled") return "Notifications are on for this device. Send a test to make sure they arrive.";
    if (result === "denied") return availabilityMessages.denied;
    if (result === "dismissed") return "Notifications stay off. You can turn them on whenever you like.";
    return import.meta.env.DEV
      ? "Notifications need the service worker, which only the production build registers. Run npm run build, then npx vite preview."
      : "Ijabah is still getting ready on this device. Reload the page and try again.";
  });

  const disable = () => run(async () => {
    await disablePush(browser, backend);
    await refresh();
    return "Notifications are off for this device.";
  });

  const sendTest = () => run(() => backend.sendTest());

  if (availability !== "ready" && device !== "on") {
    return <p className="small">{availabilityMessages[availability]}</p>;
  }

  return <>
    <p className="small">Reminders follow your saved schedules. Edit, pause or remove a schedule below and its reminders change too.
      Reminders are invitations, never obligations.</p>
    {device === "loading" && <p className="small" role="status">Checking this device…</p>}
    {device === "off" && <div className="organizer-actions">
      <button className="button" type="button" onClick={enable} disabled={busy}><BellRing size={17} aria-hidden="true" /> Enable notifications on this device</button>
    </div>}
    {device === "on" && <>
      <p role="status"><BellRing size={16} aria-hidden="true" /> Notifications are on for this device.</p>
      <div className="organizer-actions">
        <button className="button" type="button" onClick={sendTest} disabled={busy}>Send a test notification</button>
        <button className="underlined" type="button" onClick={disable} disabled={busy}><BellOff size={16} aria-hidden="true" /> Turn off on this device</button>
      </div>
    </>}
    {message && <p className={`account-notice${message.error ? " account-notice-error" : ""}`} role={message.error ? "alert" : "status"}>{message.text}</p>}
    {preferences && <PreferencesForm key={JSON.stringify(preferences)} preferences={preferences} busy={busy}
      onSave={next => run(async () => {
        await backend.savePreferences(next);
        setPreferences(next);
        return "Reminder settings saved.";
      })} />}
  </>;
}

function PreferencesForm({ preferences, busy, onSave }: {
  preferences: PushPreferences; busy: boolean; onSave: (next: PushPreferences) => void;
}) {
  const [timeZone, setTimeZone] = useState(preferences.timeZone);
  const [quiet, setQuiet] = useState(Boolean(preferences.quietStart));
  const [start, setStart] = useState(preferences.quietStart ?? "22:30");
  const [end, setEnd] = useState(preferences.quietEnd ?? "06:00");
  const [previews, setPreviews] = useState(preferences.showPreviews);
  const [error, setError] = useState("");
  const here = deviceZone();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (quiet && !validQuietHours(start, end)) {
      setError("Choose different start and end times for quiet hours.");
      return;
    }
    setError("");
    onSave({ timeZone, quietStart: quiet ? start : null, quietEnd: quiet ? end : null, showPreviews: previews });
  }

  return <form className="organizer-form reminder-preferences" onSubmit={submit}>
    <p className="small">Reminder times use <strong>{timeZone}</strong> on every device.
      {timeZone !== here && <> This device is in {here}. <button className="underlined" type="button" onClick={() => setTimeZone(here)}>Use {here}</button></>}</p>
    <label className="reminder-check"><input type="checkbox" checked={quiet} onChange={e => setQuiet(e.target.checked)} /> Quiet hours: skip reminders during these times</label>
    {quiet && <div className="organizer-two">
      <label>From<input type="time" required value={start} onInput={e => setStart(e.currentTarget.value)} /></label>
      <label>Until<input type="time" required value={end} onInput={e => setEnd(e.currentTarget.value)} /></label>
    </div>}
    <label className="reminder-check"><input type="checkbox" checked={previews} onChange={e => setPreviews(e.target.checked)} /> Show details on the lock screen</label>
    <p className="small">{previews
      ? "Notifications will show your personal du’a titles, collection names and schedule notes. Anyone who can see your screen can read them."
      : "Notifications say only “A moment set aside for your du’a.” Nothing personal appears on your lock screen."}</p>
    {error && <p className="account-notice account-notice-error" role="alert">{error}</p>}
    <div><button className="button" type="submit" disabled={busy}>Save reminder settings</button></div>
  </form>;
}
