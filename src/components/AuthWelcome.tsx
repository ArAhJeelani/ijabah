import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { preload } from "react-dom";
import { useReducedMotion } from "motion/react";
import { useNavigate } from "react-router-dom";
import "./dawn-intro.css";

const painting = "/assets/dua-moments-dawn.jpg";
const logo = "/assets/ijabah-logo-desert-sky.jpg";
const motes = Array.from({ length: 9 }, (_, index) => index);

export function preloadDawnIntro() {
  preload(painting, { as: "image" });
  preload(logo, { as: "image" });
}

export function AuthWelcome({ firstName, onDone }: { firstName: string; onDone: () => void }) {
  const stage = useRef<HTMLElement>(null);
  const skip = useRef<HTMLButtonElement>(null);
  const landscape = useRef<HTMLImageElement>(null);
  const emblem = useRef<HTMLImageElement>(null);
  const reducedMotion = useReducedMotion();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    const images = [landscape.current, emblem.current,
      document.querySelector<HTMLImageElement>(".app-content .desert-hero-art")];
    const start = () => { if (active) setReady(true); };
    const timeout = window.setTimeout(start, 700);
    void Promise.allSettled(images.filter((image) => image !== null).map((image) => image.decode()))
      .then(() => { window.clearTimeout(timeout); start(); });
    return () => { active = false; window.clearTimeout(timeout); };
  }, []);

  useEffect(() => {
    skip.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(onDone, reducedMotion ? 1800 : 3750);
    return () => window.clearTimeout(timer);
  }, [onDone, ready, reducedMotion]);

  return (
    <section className="dawn-intro" data-playing={ready} aria-label="From Darkness to Dawn"
      onKeyDown={(event) => { if (event.key === "Escape") onDone(); }}>
      <div className="dawn-intro-landscape" aria-hidden="true">
        <img ref={landscape} className="dawn-intro-distance" src={painting} alt="" fetchPriority="high" />
        <img className="dawn-intro-dunes" src={painting} alt="" />
        <div className="dawn-intro-horizon" />
        <div className="dawn-intro-night" />
        <div className="dawn-intro-stars" />
        <div className="dawn-intro-motes">{motes.map((mote) => <i key={mote} />)}</div>
        <div className="dawn-intro-shade" />
      </div>
      <div className="dawn-intro-copy">
        <img ref={emblem} className="dawn-intro-logo" src={logo} alt="Ijabah" width={76} height={76} />
        <h1><span className="dawn-intro-salam">Assalamu Alaikum{firstName ? "," : "."}</span>{firstName && ` ${firstName}.`}</h1>
        <p>One du’a away.</p>
      </div>
      <button ref={skip} className="dawn-intro-skip" type="button" onClick={onDone}>Skip intro</button>
    </section>
  );
}

export function WelcomePreview() {
  const [name, setName] = useState("");
  const [playing, setPlaying] = useState(false);
  const navigate = useNavigate();
  const returnHome = useCallback(() => navigate("/", { replace: true }), [navigate]);

  function play(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (name.trim()) setPlaying(true);
  }

  if (playing) return <AuthWelcome firstName={name.trim()} onDone={returnHome} />;

  return (
    <main className="dawn-preview" aria-labelledby="dawn-preview-title"
      onKeyDown={(event) => { if (event.key === "Escape") returnHome(); }}>
      <form onSubmit={play}>
        <h1 id="dawn-preview-title"><label htmlFor="dawn-preview-name">What’s your name?</label></h1>
        <div className="dawn-preview-entry">
          <input id="dawn-preview-name" autoFocus autoComplete="given-name" enterKeyHint="go" maxLength={80} required
            value={name} onChange={(event) => setName(event.target.value)} />
          {!name && <span className="dawn-preview-caret" aria-hidden="true" />}
        </div>
      </form>
    </main>
  );
}
