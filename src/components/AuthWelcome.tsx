import { useEffect, useRef, useState, type FormEvent } from "react";
import { useReducedMotion } from "motion/react";

const salam = "Assalamu Alaikum.";
const letterDelay = 170;
const salamHold = 3200;

function WelcomeContent({ title, heading, typedText }: {
  title: string;
  heading?: React.Ref<HTMLHeadingElement>;
  typedText?: string;
}) {
  return (
    <div className="account-welcome-copy">
      <img className="account-welcome-logo" src="/assets/ijabah-logo-desert-sky.jpg" alt="Ijabah" width={76} height={76} />
      {typedText === undefined ? <h1 ref={heading} tabIndex={-1}>{title}</h1> : (
        <h1 className="account-welcome-typing" aria-label={title}>
          <span aria-hidden="true">{title}</span>
          <span aria-hidden="true">{typedText}</span>
        </h1>
      )}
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
    const timer = window.setTimeout(onDone, 7000);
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
  const [letters, setLetters] = useState(0);
  const reducedMotion = useReducedMotion();
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (stage !== "salam") return;
    const typing = !reducedMotion && letters < salam.length;
    const timer = window.setTimeout(() => {
      if (typing) setLetters((count) => count + 1);
      else setStage("name");
    }, typing ? letterDelay : salamHold);
    return () => window.clearTimeout(timer);
  }, [stage, letters, reducedMotion]);
  useEffect(() => {
    if (stage === "name") nameInput.current?.focus({ preventScroll: true });
  }, [stage]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStage("welcome");
  }

  return (
    <main className="account-welcome" aria-label="Welcome preview">
      {stage === "salam" && <WelcomeContent title={salam} typedText={reducedMotion ? undefined : salam.slice(0, letters)} />}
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
