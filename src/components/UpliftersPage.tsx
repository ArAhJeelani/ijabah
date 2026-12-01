import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowLeft, ArrowRight, Sparkles } from "lucide-react";
import { Link } from "react-router-dom";
import { uplifters, type Uplifter } from "../data/uplifters";
import { OrganizerDialog } from "./OrganizerDialog";
import "./uplifters.css";

const tiktokId = "7467209957172120854";
const tiktokUrl = `https://www.tiktok.com/@by_manni/video/${tiktokId}`;
const tiktokEmbed = `https://www.tiktok.com/player/v1/${tiktokId}?controls=1&volume_control=1&force_muted=0&autoplay=0&description=0&music_info=0&rel=0`;

function FloatingImageGallery({ onSelect }: { onSelect: (index: number) => void }) {
  return (
    <ul className="uplifter-gallery" aria-label="Choose an uplifting reminder">
      {uplifters.map((reminder, index) => (
        <li key={reminder.id}>
          <button type="button" className="uplifter-tile" onClick={() => onSelect(index)}
            aria-label={reminder.scene + " reminder"} aria-haspopup="dialog" />
        </li>
      ))}
      {Array.from({ length: 12 }, (_, index) => (
        <li key={index} aria-hidden="true"><span className="uplifter-tile" /></li>
      ))}
    </ul>
  );
}

function FlippableReminderCard({ reminder, heading }: {
  reminder: Uplifter;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [heading, reminder.id]);

  return (
    <div className="uplifter-flip-stage">
      <div className="uplifter-flip" key={reminder.id}>
        <img className="uplifter-flip-front" src={reminder.artwork} alt="" aria-hidden="true" />
        <article className="uplifter-flip-back">
          <h3 tabIndex={-1} ref={heading}>{reminder.title}</h3>
          <p>{reminder.body.join("\n")}</p>
        </article>
      </div>
    </div>
  );
}

export default function UpliftersPage() {
  const [selected, setSelected] = useState<number | null>(null);
  const [showVideo, setShowVideo] = useState(false);
  const reminderHeading = useRef<HTMLHeadingElement>(null);
  const videoFrame = useRef<HTMLIFrameElement>(null);
  const close = () => setSelected(null);
  return (
    <main className="uplifters-page">
      <header className="uplifters-header">
        <Link to="/discover" className="uplifters-back"><ArrowLeft size={16} aria-hidden="true" /> Discover</Link>
        <h1>Uplifters</h1>
        <p>For the moments when your heart feels tired, and you need a gentle reminder to keep turning back to Allah.</p>
        <button type="button" className="uplifter-action" onClick={() => setShowVideo(true)} aria-haspopup="dialog">
          <Sparkles size={16} aria-hidden="true" /> Surprise Me
        </button>
      </header>
      <FloatingImageGallery onSelect={setSelected} />
      {showVideo && (
        <OrganizerDialog title="Your reminder" onClose={() => setShowVideo(false)}>
          <div className="uplifter-featured">
            <div className="uplifter-reel-preview">
              <iframe
                ref={videoFrame}
                title="Islamic video reminder from TikTok"
                src={tiktokEmbed}
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
              />
              <button type="button" className="uplifter-action" onClick={() => {
                videoFrame.current?.contentWindow?.postMessage(
                  { "x-tiktok-player": true, type: "unMute" },
                  "https://www.tiktok.com",
                );
              }}>Turn on sound</button>
              <a href={tiktokUrl} target="_blank" rel="noopener noreferrer">Open on TikTok</a>
            </div>
          </div>
        </OrganizerDialog>
      )}
      {selected !== null && (
        <OrganizerDialog title="Your reminder" onClose={close} initialFocus={reminderHeading}>
          <div className="uplifter-reading">
            <FlippableReminderCard reminder={uplifters[selected]} heading={reminderHeading} />
            <div className="uplifter-reading-actions">
              <button type="button" className="uplifter-action" onClick={close}>Back to gallery</button>
              <button type="button" className="uplifter-action" onClick={() => setSelected((selected + 1) % uplifters.length)}>
                Next reminder <ArrowRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        </OrganizerDialog>
      )}
    </main>
  );
}
