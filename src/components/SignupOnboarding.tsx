import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, BookOpen, Check, ChevronDown, Leaf, Mail, Sun, Wind } from "lucide-react";
import { Link } from "react-router-dom";
import { duas } from "../data/duas";
import "./signup-onboarding.css";

const steps = ["name", "moment", "account"] as const;
type Step = (typeof steps)[number];
type StepDirection = "forward" | "back";

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;

function AnimatedText({ text, stagger = true }: { text: string; stagger?: boolean }) {
  let letterIndex = 0;
  return <>
    <span className="sr-only">{text}</span>
    <span className="signup-onboarding-typed" aria-hidden="true">
      {text.split(/(\s+)/u).map((word, wordIndex) => {
        if (!word || /^\s+$/u.test(word)) return word;
        const letters = segmenter ? Array.from(segmenter.segment(word), ({ segment }) => segment) : Array.from(word);
        return <span className="signup-onboarding-word" key={wordIndex}>
          {letters.map((letter, index) => (
            <span key={`${index}:${letter}`} className="signup-onboarding-char"
              style={{ "--signup-letter-index": stagger ? letterIndex++ : 0 } as CSSProperties}>
              {letter}
            </span>
          ))}
        </span>;
      })}
    </span>
  </>;
}

const intentions = {
  ease: { label: "Ease", duaId: "quran-20-25-28", Icon: Wind },
  calm: { label: "Calm", duaId: "quran-21-87", Icon: Leaf },
  gratitude: { label: "Gratitude", duaId: "quran-27-19", Icon: Sun },
} as const;
type Intention = keyof typeof intentions;
const intentionOptions = Object.keys(intentions) as Intention[];

type SignupOnboardingProps = {
  credentials: ReactNode;
  onCreateAccount: (event: FormEvent<HTMLFormElement>, firstName: string) => void;
  available: boolean;
  signedIn: boolean;
  loading: boolean;
  busy: boolean;
  error: string;
  status: string;
};

export function SignupOnboarding({
  credentials, onCreateAccount, available, signedIn, loading, busy, error, status,
}: SignupOnboardingProps) {
  const [{ step, direction }, setStage] = useState<{ step: Step; direction: StepDirection }>({ step: "name", direction: "forward" });
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const [nameFocused, setNameFocused] = useState(false);
  const [intention, setIntention] = useState<Intention>("ease");
  const [showPronunciation, setShowPronunciation] = useState(false);
  const activeStep = signedIn ? "account" : step;
  const stepNumber = steps.indexOf(activeStep) + 1;
  const firstName = name.trim();
  const typing = activeStep === "name" && nameFocused;
  const nameProgress = Math.min(1, firstName.length / 9);
  const animateName = /^[\p{Script=Latin}\p{Mark}\s.'’ʼ-]+$/u.test(firstName) && (segmenter || !/\p{Mark}/u.test(firstName));
  const dua = duas.find(({ id }) => id === intentions[intention].duaId);
  const title = useRef<HTMLHeadingElement>(null);
  const previousView = useRef({ step: activeStep, status, signedIn });

  useEffect(() => {
    const previous = previousView.current;
    if (previous.step !== activeStep || previous.status !== status || previous.signedIn !== signedIn) {
      title.current?.focus();
      previousView.current = { step: activeStep, status, signedIn };
    }
  }, [activeStep, signedIn, status]);

  function goTo(next: Step) {
    setStage({ step: next, direction: steps.indexOf(next) < steps.indexOf(activeStep) ? "back" : "forward" });
  }

  function submitName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!firstName) {
      setNameError("Enter your first name to continue.");
      return;
    }
    setName(firstName);
    goTo("moment");
  }

  const finished = signedIn || Boolean(status);
  const SceneIcon = intentions[intention].Icon;

  return (
    <main className="signup-onboarding" data-step={activeStep} data-direction={direction} data-intention={intention}
      data-typing={typing} style={{ "--signup-greeting-progress": nameProgress } as CSSProperties}>
      <header className="signup-onboarding-header">
        <Link to="/discover" className="signup-onboarding-brand" aria-label="Ijabah, discover du’as">
          <img src="/assets/ijabah-logo-desert-sky.jpg" width={48} height={48} alt="" />
          <span>Ijabah</span>
        </Link>
        <Link to="/discover" className="signup-onboarding-exit">Browse du’as <ArrowRight size={16} aria-hidden="true" /></Link>
      </header>

      <div className="signup-onboarding-layout">
        <div className="signup-onboarding-content">
          <div className="signup-onboarding-top">
            {stepNumber > 1 && !finished && (
              <button
                className="signup-onboarding-back"
                type="button"
                disabled={busy}
                onClick={() => goTo(activeStep === "account" ? "moment" : "name")}
                aria-label="Previous step"
              >
                <ArrowLeft size={19} aria-hidden="true" />
              </button>
            )}
            <div className="signup-onboarding-progress" role="progressbar" aria-label="Signup progress" aria-valuemin={0} aria-valuemax={3} aria-valuenow={stepNumber}>
              {steps.map((item, index) => <span key={item} data-filled={index < stepNumber} />)}
            </div>
            <span className="signup-onboarding-count" aria-hidden="true">{stepNumber} / {steps.length}</span>
          </div>

          <section className="signup-onboarding-step" hidden={activeStep !== "name"} aria-labelledby="signup-name-title">
            <h1 ref={activeStep === "name" ? title : undefined} id="signup-name-title" className="signup-onboarding-title" tabIndex={-1}>
              <AnimatedText text="What should we call you?" />
            </h1>
            <p className="signup-onboarding-description">We’ll greet you by name when you return to Ijabah.</p>
            <form className="signup-onboarding-form" onSubmit={submitName}>
              <label className="signup-onboarding-field">
                First name
                <input
                  name="firstName"
                  autoComplete="given-name"
                  enterKeyHint="next"
                  maxLength={80}
                  required
                  dir="auto"
                  placeholder="Your first name"
                  value={name}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={nameError ? "signup-name-error" : undefined}
                  onFocus={() => setNameFocused(true)}
                  onBlur={() => setNameFocused(false)}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameError("");
                  }}
                />
              </label>
              {nameError && <p id="signup-name-error" className="signup-onboarding-notice" data-error="true" role="alert">{nameError}</p>}
              <div className="signup-onboarding-actions">
                <button className="signup-onboarding-primary" type="submit">Continue <ArrowRight size={19} aria-hidden="true" /></button>
              </div>
            </form>
          </section>

          <section className="signup-onboarding-step" hidden={activeStep !== "moment"} aria-labelledby="signup-moment-title">
            <h1 ref={activeStep === "moment" ? title : undefined} id="signup-moment-title" className="signup-onboarding-title" tabIndex={-1}>
              <AnimatedText text="What’s on your heart?" />
            </h1>
            <p className="signup-onboarding-description">Choose an intention to read a du’a for this moment.</p>
            <div className="signup-onboarding-choices" role="group" aria-label="Choose an intention">
              {intentionOptions.map((option) => {
                const { Icon, label } = intentions[option];
                return (
                  <button key={option} type="button" className="signup-onboarding-choice" aria-pressed={option === intention} onClick={() => setIntention(option)}>
                    <Icon className="signup-onboarding-choice-icon" size={21} aria-hidden="true" />
                    <strong>{label}</strong>
                  </button>
                );
              })}
            </div>
            <div className="signup-onboarding-verse">
              {dua && (
                <>
                  <div aria-live="polite" aria-atomic="true">
                    <figure key={dua.id}>
                      <blockquote>
                        {dua.arabic && <p lang="ar" dir="rtl">{dua.arabic}</p>}
                        <p>{dua.translation}</p>
                      </blockquote>
                      <figcaption>{dua.reference}</figcaption>
                    </figure>
                  </div>
                  {dua.transliteration && (
                    <>
                      <button className="signup-onboarding-transliteration" type="button"
                        aria-expanded={showPronunciation} aria-controls="signup-pronunciation"
                        onClick={() => setShowPronunciation(!showPronunciation)}>
                        {showPronunciation ? "Hide pronunciation guide" : "Show pronunciation guide"}
                        <ChevronDown size={16} aria-hidden="true" />
                      </button>
                      <p key={dua.id} className="signup-onboarding-pronunciation" id="signup-pronunciation"
                        hidden={!showPronunciation}>{dua.transliteration}</p>
                    </>
                  )}
                </>
              )}
            </div>
            <div className="signup-onboarding-actions">
              <button className="signup-onboarding-primary" type="button" onClick={() => goTo("account")}>
                Continue <ArrowRight size={19} aria-hidden="true" />
              </button>
            </div>
          </section>

          <section className="signup-onboarding-step" hidden={activeStep !== "account"} aria-labelledby="signup-account-title">
            <h1 ref={activeStep === "account" ? title : undefined} id="signup-account-title" className="signup-onboarding-title" tabIndex={-1}>
              <AnimatedText text={signedIn ? "Welcome back." : status ? "Check your inbox." : "Make it yours."} />
            </h1>
            {signedIn ? (
              <div className="signup-onboarding-actions">
                <Link className="signup-onboarding-primary" to="/">Continue to Ijabah <ArrowRight size={19} aria-hidden="true" /></Link>
              </div>
            ) : status ? (
              <>
                <p className="signup-onboarding-description" role="status">{status}</p>
                <div className="signup-onboarding-actions">
                  <Link className="signup-onboarding-primary" to="/login">Sign in <ArrowRight size={19} aria-hidden="true" /></Link>
                </div>
              </>
            ) : (
              <>
                <p className="signup-onboarding-description">Create an account to keep your du’as, collections, and schedules together.</p>
                {!available ? <p className="signup-onboarding-notice">Account sign-in is currently unavailable.</p> :
                  loading ? <p role="status">Checking your session…</p> :
                  <form className="account-form" onSubmit={(event) => onCreateAccount(event, firstName)}>
                    <fieldset disabled={busy}>
                      {credentials}
                      <div className="signup-onboarding-actions">
                        <button className="signup-onboarding-primary" type="submit">
                          {busy ? "Creating your account…" : "Create account"} <ArrowRight size={19} aria-hidden="true" />
                        </button>
                      </div>
                    </fieldset>
                  </form>}
                {error && <p className="signup-onboarding-notice" data-error="true" role="alert">{error}</p>}
              </>
            )}
          </section>

          {!finished && <p className="signup-onboarding-footer">Already have an account? <Link to="/login">Sign in</Link></p>}
        </div>

        <aside className="signup-onboarding-scene" aria-label="Your Ijabah space">
          <div className="signup-onboarding-scene-art" aria-hidden="true" />
          <div className="signup-onboarding-scene-light" aria-hidden="true">
            {typing && firstName && <span key={firstName.length} className="signup-onboarding-scene-spark" />}
          </div>
          <div className="signup-onboarding-scene-orbit" aria-hidden="true" />
          <div key={activeStep} className="signup-onboarding-scene-caption">
            {activeStep !== "name" && (
              <span className="signup-onboarding-scene-icon">
                {status ? <Mail size={24} aria-hidden="true" /> : signedIn ? <Check size={24} aria-hidden="true" /> :
                  activeStep === "account" ? <BookOpen size={24} aria-hidden="true" /> : <SceneIcon size={24} aria-hidden="true" />}
              </span>
            )}
            {activeStep === "name" ? (
              <h2 className="signup-onboarding-greeting">
                {firstName ? <>
                  Assalamu Alaikum,{" "}
                  <bdi className="signup-onboarding-name-slot">
                    {animateName ? <AnimatedText text={firstName} stagger={false} /> : firstName}
                  </bdi>.
                </> : <AnimatedText text="One du’a away." />}
              </h2>
            ) : activeStep === "moment" ? <h2>A moment for du’a</h2> : <h2>Your du’as, close at hand</h2>}
            <p>{activeStep === "moment" ? dua?.title : activeStep === "account" ? "Save the ones you want to return to." : "A space for the prayers you carry."}</p>
          </div>
        </aside>
      </div>
    </main>
  );
}

type SigninOnboardingProps = {
  credentials: ReactNode;
  onSignIn: (event: FormEvent<HTMLFormElement>) => void;
  available: boolean;
  signedIn: boolean;
  loading: boolean;
  busy: boolean;
  error: string;
  status: string;
};

export function SigninOnboarding({ credentials, onSignIn, available, signedIn, loading, busy, error, status }: SigninOnboardingProps) {
  return (
    <main className="signup-onboarding" data-step="account" data-direction="forward" data-intention="calm">
      <header className="signup-onboarding-header">
        <Link to="/discover" className="signup-onboarding-brand" aria-label="Ijabah, discover du’as">
          <img src="/assets/ijabah-logo-desert-sky.jpg" width={48} height={48} alt="" />
          <span>Ijabah</span>
        </Link>
        <Link to="/discover" className="signup-onboarding-exit">Browse du’as <ArrowRight size={16} aria-hidden="true" /></Link>
      </header>

      <div className="signup-onboarding-layout">
        <div className="signup-onboarding-content">
          <section className="signup-onboarding-step" aria-labelledby="signin-title">
            <h1 id="signin-title" className="signup-onboarding-title" tabIndex={-1}>
              <AnimatedText text="Welcome back." />
            </h1>
            {signedIn ? (
              <div className="signup-onboarding-actions">
                <Link className="signup-onboarding-primary" to="/">Continue to Ijabah <ArrowRight size={19} aria-hidden="true" /></Link>
              </div>
            ) : (
              <>
                <p className="signup-onboarding-description">Return to your du’as and the quiet moments you’ve set aside for them.</p>
                {!available ? <p className="signup-onboarding-notice">Account sign-in is currently unavailable.</p> :
                  loading ? <p role="status">Checking your session…</p> :
                  <form className="account-form" onSubmit={onSignIn}>
                    <fieldset disabled={busy}>
                      {credentials}
                      <div className="signup-onboarding-actions">
                        <button className="signup-onboarding-primary" type="submit">
                          {busy ? "Signing in…" : "Sign in"} <ArrowRight size={19} aria-hidden="true" />
                        </button>
                      </div>
                    </fieldset>
                  </form>}
                {status && <p className="signup-onboarding-notice" role="status">{status}</p>}
                {error && <p className="signup-onboarding-notice" data-error="true" role="alert">{error}</p>}
              </>
            )}
          </section>

          {!signedIn && (
            <p className="signup-onboarding-footer">
              <Link to="/forgot-password">Forgot password?</Link> · New to Ijabah? <Link to="/signup">Create an account</Link>
            </p>
          )}
        </div>

        <aside className="signup-onboarding-scene" aria-label="Your Ijabah space">
          <div className="signup-onboarding-scene-art" aria-hidden="true" />
          <div className="signup-onboarding-scene-light" aria-hidden="true" />
          <div className="signup-onboarding-scene-orbit" aria-hidden="true" />
          <div className="signup-onboarding-scene-caption">
            <span className="signup-onboarding-scene-icon">
              {signedIn ? <Check size={24} aria-hidden="true" /> : <BookOpen size={24} aria-hidden="true" />}
            </span>
            <h2>Your du’as, close at hand</h2>
            <p>Pick up where you left off.</p>
          </div>
        </aside>
      </div>
    </main>
  );
}
