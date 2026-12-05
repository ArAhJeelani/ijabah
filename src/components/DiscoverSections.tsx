import { Link, useLocation } from "react-router-dom";
import { ArrowUpRight, HeartHandshake, Sparkles } from "lucide-react";
import "./dua-profiles.css";
import "./discover-sections.css";

const libraryLinks = [
  ["/today", "Today"],
  ["/discover", "All du’as"],
  ["/discover/prophetic", "Prophetic Du’as"],
  ["/discover/profiles", "Du’a Profiles"],
  ["/discover/when-to-make-dua", "When to Make Du’a"],
  ["/discover/azkar", "Azkar"],
];

export function DiscoverSections() {
  const { pathname, search } = useLocation();
  const date = new URLSearchParams(search).get("date");
  return <nav className="discover-nav" aria-label="Du’a library sections">
    {libraryLinks.map(([path, label]) => (
      <Link key={path} to={path === pathname ? path + search :
        date && (path === "/discover" || path === "/discover/prophetic") ? path + "?" + new URLSearchParams({ date }) : path}
        aria-current={pathname === path || (path === "/discover/profiles" && pathname.startsWith(path + "/")) ? "page" : undefined}>
        {label}
      </Link>
    ))}
  </nav>;
}

export function DiscoverReflections() {
  return (
    <section className="discover-reflections" aria-labelledby="discover-reflections-heading">
      <h3 id="discover-reflections-heading">Reflections</h3>
      <div className="discover-reflection-grid">
        <Link className="discover-reflection-card" to="/discover/uplifters">
          <Sparkles size={20} aria-hidden="true" />
          <span><strong>Uplifters</strong><small>Gentle reminders for when your heart feels tired.</small></span>
          <ArrowUpRight size={17} aria-hidden="true" />
        </Link>
        <Link className="discover-reflection-card" to="/discover/ummah">
          <HeartHandshake size={20} aria-hidden="true" />
          <span><strong>The Ummah Corner</strong><small>Don’t forget the Ummah: make du’a, understand, and help Palestine, Sudan and Congo.</small></span>
          <ArrowUpRight size={17} aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
}
