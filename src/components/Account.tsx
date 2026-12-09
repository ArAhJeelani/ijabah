import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { supabase } from "../state/supabase";
import { exchangeAuthCallback, profileFirstName, submitAuth, type AuthMode } from "../state/authProtocol";
import { useAuth } from "../state/Auth";
import { useCollection } from "../state/Collection";
import { browserPush, disablePush, supabasePush } from "../state/push";
import { preloadDawnIntro } from "./AuthWelcome";
import { SigninOnboarding, SignupOnboarding } from "./SignupOnboarding";
import "./account.css";

const copy = {
  forgot: ["Reset your password", "We’ll send a link to the email on your account.", "Send reset link"],
  password: ["Choose a new password", "Use at least 12 characters.", "Update password"],
};

function AccountLayout({ title, text, children, overview = false }: { title: string; text?: string; children: ReactNode; overview?: boolean }) {
  return <main className={overview ? "account-page account-overview" : "account-page"}>
    <div className="account-landscape" aria-hidden="true" />
    <div className="account-content">
      <h1>{title}</h1>
      {text && <p>{text}</p>}
      {children}
    </div>
  </main>;
}

function AccountFields({ mode }: { mode: AuthMode }) {
  const [show, setShow] = useState(false);
  const passwordType = show ? "text" : "password";

  return <>
    {mode !== "password" && <label>Email<input name="email" type="email" autoComplete="email" required /></label>}
    {mode !== "forgot" && <>
      <label>
        Password
        <input name="password" type={passwordType} minLength={mode === "login" ? undefined : 12}
          autoComplete={mode === "login" ? "current-password" : "new-password"} required />
      </label>
      <button className="account-visibility" type="button" aria-pressed={show} onClick={() => setShow(!show)}>
        {show ? <EyeOff aria-hidden="true" size={18} /> : <Eye aria-hidden="true" size={18} />} {show ? "Hide password" : "Show password"}
      </button>
    </>}
    {(mode === "signup" || mode === "password") && (
      <label>Confirm password<input name="confirmation" type={passwordType} autoComplete="new-password" minLength={12} required /></label>
    )}
  </>;
}

export function AuthForm({ mode }: { mode: AuthMode }) {
  if (mode === "login" || mode === "signup") preloadDawnIntro();
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const submit = async (event: FormEvent<HTMLFormElement>, firstName = "") => {
    event.preventDefault();
    if (!supabase || busy) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    const confirmation = String(form.get("confirmation") ?? "");
    if ((mode === "signup" || mode === "password") && password !== confirmation) {
      setError("The passwords must match.");
      return;
    }
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const result = await submitAuth(supabase.auth, mode, window.location.origin, email, password, firstName);
      if (result.path) navigate(result.path, { replace: true, state: result.path === "/" ? { authWelcome: true } : { passwordSaved: true } });
      setError(result.error ?? "");
      setStatus(result.status ?? "");
    } catch {
      setError("Could not connect to the account service. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (mode === "signup") {
    return <SignupOnboarding
      credentials={<AccountFields mode="signup" />}
      onCreateAccount={submit}
      available={Boolean(supabase)}
      signedIn={Boolean(session)}
      loading={loading}
      busy={busy}
      error={error}
      status={status}
    />;
  }

  if (mode === "login") {
    return <SigninOnboarding
      credentials={<AccountFields mode="login" />}
      onSignIn={submit}
      available={Boolean(supabase)}
      signedIn={Boolean(session)}
      loading={loading}
      busy={busy}
      error={error}
      status={status}
    />;
  }

  const [title, text, label] = copy[mode];
  return <AccountLayout title={title} text={text}>
    {!supabase ? <p>Account sign-in is currently unavailable.</p> :
      loading ? <p role="status">Checking your session…</p> :
      mode === "password" && !session ? <p><Link to="/forgot-password">Request a password reset link</Link></p> :
      <form onSubmit={submit} className="account-form">
        <fieldset disabled={busy}>
          <AccountFields mode={mode} />
          <button className="account-action" type="submit">{busy ? "Please wait…" : label}</button>
        </fieldset>
      </form>}
    {status && <p className="account-notice" role="status">{status}</p>}
    {error && <p className="account-notice account-notice-error" role="alert">{error}</p>}
    <nav className="account-links" aria-label="Account options">
      <Link to="/login">Sign in</Link>
      <Link to="/discover">Browse du’as</Link>
    </nav>
  </AccountLayout>;
}

let activeCallback: { search: string; result: Promise<string> } | undefined;

export function AuthCallback() {
  const { search, state } = useLocation();
  const navigate = useNavigate();
  const failed = state?.failed === true;
  useEffect(() => {
    if (failed) return;
    if (activeCallback?.search !== search) activeCallback = { search, result: supabase ? exchangeAuthCallback(supabase.auth, search) : Promise.reject(new Error("Account services are unavailable.")) };
    const callback = activeCallback;
    let active = true;
    callback.result.then(path => {
      if (active) {
        activeCallback = undefined;
        navigate(path, { replace: true, state: path === "/" ? { authWelcome: true } : undefined });
      }
    }, () => {
      if (active) {
        activeCallback = undefined;
        navigate("/auth/callback", { replace: true, state: { failed: true } });
      }
    });
    return () => { active = false; };
  }, [failed, search, navigate]);
  return <AccountLayout title="Opening your account">
    {failed ? <p role="alert">This link could not be verified. Open the newest email link, or <Link to="/login">return to sign in</Link>.</p>
      : <p role="status">Verifying your link…</p>}
  </AccountLayout>;
}

export function AccountPage() {
  const { session, loading } = useAuth();
  const { cloud } = useCollection();
  const [error, setError] = useState("");
  const location = useLocation();
  const [status, setStatus] = useState(() => location.state?.passwordSaved ? "Your password has been updated." : "");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const user = session?.user;
  const firstName = profileFirstName(user?.user_metadata.display_name);

  async function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const displayName = String(new FormData(event.currentTarget).get("name") ?? "").trim();
    setError("");
    setStatus("");
    if (!displayName || displayName.length > 80) {
      setError("Enter a first name of up to 80 characters.");
      return;
    }
    setBusy(true);
    try {
      const { error } = await supabase!.auth.updateUser({ data: { display_name: displayName } });
      if (error) throw error;
      setStatus("Your first name has been saved.");
    } catch {
      setError("We couldn’t save your name. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (cloud?.state === "syncing") return;
    if (cloud?.hasPending && !window.confirm(cloud.durable
      ? "Sign out with unsynced changes? They will be available when you sign back into this account on this device."
      : "Sign out with unsynced changes? Export your organizer from My Du’as first to keep a copy.")) return;
    setBusy(true);
    setError("");
    try {
      // Stop this device's reminders while the session can still remove its record, so
      // the next person to use this browser does not receive this account's reminders.
      // Bounded, so a slow network cannot block signing out.
      await Promise.race([
        disablePush(browserPush(), supabasePush(supabase!)).catch(() => undefined),
        new Promise(resolve => setTimeout(resolve, 5000)),
      ]);
      const { error } = await supabase!.auth.signOut({ scope: "local" });
      if (error) throw error;
      cloud?.releaseAccount();
      navigate("/login", { replace: true });
    } catch {
      setError("Sign-out could not finish. Try again before leaving this device.");
    } finally {
      setBusy(false);
    }
  }

  return <AccountLayout title="Your account" overview>
    <Link className="account-action account-journey" to="/journey">My Journey</Link>
    {loading ? <p role="status">Checking your session…</p> : <details className="account-settings">
      <summary>Settings</summary>
      {!user && (supabase
        ? <p><Link to="/login">Sign in</Link> to sync your du’as and activity.</p>
        : <p>You’re using Ijabah as a guest.</p>)}
      {user && <>
          {status && <p className="account-notice" role="status">{status}</p>}
          {error && <p className="account-notice account-notice-error" role="alert">{error}</p>}
          <section className="account-section" aria-labelledby="personal-info">
            <h2 id="personal-info">Personal information</h2>
            <p><strong>Email</strong><br />{user.email}</p>
            {!firstName && <p>Add your first name to personalize your welcome.</p>}
            <form key={user.id} className="account-form" onSubmit={update}>
              <label>First name<input name="name" autoComplete="given-name" maxLength={80} defaultValue={firstName} required /></label>
              <button type="submit" className="account-action" disabled={busy}>Save name</button>
            </form>
          </section>
          <section className="account-section" aria-labelledby="account-settings">
            <h2 id="account-settings">Backup</h2>
            <p>Keep a copy of your saved du’as, collections, and schedules.</p>
            <Link className="account-action account-action-secondary" to="/my-duas#organizer-backup-heading">Back up my du’as</Link>
          </section>
          <section className="account-section" aria-labelledby="account-security">
            <h2 id="account-security">Security</h2>
            <div className="account-actions">
              <Link className="account-action account-action-secondary" to="/account/password">Change password</Link>
              <button type="button" className="account-action account-action-secondary" onClick={signOut} disabled={busy || cloud?.state === "syncing"}>Sign out</button>
            </div>
          </section>
      </>}
    </details>}
  </AccountLayout>;
}
