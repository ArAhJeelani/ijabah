import { useEffect, useRef, useState, type FormEvent } from "react";

function WelcomeContent({ title, heading }: { title: string; heading?: React.Ref<HTMLHeadingElement> }) {
  return (
    <div className="account-welcome-copy">
      <img className="account-welcome-logo" src="/assets/ijabah-logo-desert-sky.jpg" alt="Ijabah" width={76} height={76} />
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      <p className="account-welcome-subtitle">Whatever is on your heart, bring it to Allah.</p>
      <p className="account-welcome-tagline">one du’a away.</p>
    </div>
  );
}

function welcomeTitle(firstName: string) {
  return firstName ? `Welcome home, ${firstName}.` : "Welcome to Ijabah.";
}

export function AuthWelcome({ firstName, onDone }: { firstName: string; onDone: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    const timer = window.setTimeout(onDone, 3000);
    return () => window.clearTimeout(timer);
  }, [onDone]);

  return (
    <section className="account-welcome account-welcome-overlay" aria-label="Welcome to Ijabah">
      <WelcomeContent title={welcomeTitle(firstName)} heading={heading} />
    </section>
  );
}

export function WelcomePreview() {
  const [stage, setStage] = useState<"salam" | "name" | "welcome">("salam");
  const [name, setName] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setStage("name"), 1300);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (stage === "name") nameInput.current?.focus({ preventScroll: true });
  }, [stage]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStage("welcome");
  }

  return (
    <main className="account-welcome" aria-label="Welcome preview">
      {stage === "salam" && <WelcomeContent title="Assalamu Alaikum." />}
      {stage === "name" && <form className="account-welcome-copy account-preview-name" onSubmit={submit}>
        <h1>What is your name?</h1>
        <label htmlFor="welcome-preview-name">First name</label>
        <input id="welcome-preview-name" ref={nameInput} autoComplete="given-name" maxLength={80} required
          value={name} onChange={(event) => setName(event.target.value)} />
        <button type="submit" disabled={!name.trim()}>Continue</button>
      </form>}
      {stage === "welcome" && <WelcomeContent title={welcomeTitle(name.trim())} />}
    </main>
  );
}
