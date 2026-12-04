// Developer diagnostics for the Today page, opened with /today?diagnostics.
// Everything here is measured in this browser and shown on screen only. It reads counts and
// timings, never du'a text, reflections, or anything personal, and sends nothing anywhere.
import { useEffect, useState } from "react";
import { duas } from "../data/duas";
import { approvedDuas } from "../data/approvedDuas";
import { featuredToday, isFeatureEligible } from "../state/personalization";
import type { TodayMetrics } from "./TodayPage";

interface Report {
  readyMs: number | null;
  renders: number;
  rankings: number;
  lastRankingMs: number;
  benchMedianMs: number;
  benchP95Ms: number;
  eligible: number;
  researchApproved: number;
  catalog: number;
  resources: { total: number; cached: number; network: number };
  a11y: string[];
}

function benchmark(runs = 300) {
  const ids = duas.map(dua => dua.id);
  const input = {
    catalog: duas,
    today: "2026-12-03",
    minuteOfDay: 21 * 60,
    savedIds: ids.slice(0, 10),
    interests: [{ label: "Students", categories: ["Knowledge", "Guidance"], duaIds: ids.slice(3, 8) }],
    recentlyRead: ids.slice(10, 20),
    featured: ids.slice(20, 40).map((id, i) => ({ id, day: `2026-11-${String(10 + i).padStart(2, "0")}` })),
    schedules: [{ duaIds: ids.slice(0, 3), time: "21:30", laterToday: true }],
  };
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    featuredToday(input);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { median: times[Math.floor(runs / 2)], p95: times[Math.floor(runs * 0.95)] };
}

/** Simple, automatic checks. They catch common mistakes; they are not a full accessibility audit. */
export function auditAccessibility(root: ParentNode): string[] {
  const problems: string[] = [];
  root.querySelectorAll("img:not([alt])").forEach(() => problems.push("An image has no alt attribute."));
  root.querySelectorAll("button, a[href]").forEach(element => {
    const name = (element.getAttribute("aria-label") ?? element.textContent ?? "").trim();
    if (!name) problems.push(`A ${element.tagName.toLowerCase()} has no accessible name.`);
  });
  root.querySelectorAll("input, select, textarea").forEach(element => {
    const labelled = element.closest("label") || element.getAttribute("aria-label") ||
      (element.id && root.querySelector(`label[for="${CSS.escape(element.id)}"]`));
    if (!labelled) problems.push(`A ${element.tagName.toLowerCase()} has no label.`);
  });
  let previous = 0;
  root.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach(heading => {
    const level = Number(heading.tagName[1]);
    if (previous && level > previous + 1) problems.push(`Heading level jumps from h${previous} to h${level}.`);
    previous = level;
  });
  const ids = new Set<string>();
  root.querySelectorAll("[id]").forEach(element => {
    if (ids.has(element.id)) problems.push(`Duplicate id "${element.id}".`);
    ids.add(element.id);
  });
  root.querySelectorAll("[tabindex]").forEach(element => {
    if (Number(element.getAttribute("tabindex")) > 0) problems.push("A positive tabindex changes the natural tab order.");
  });
  return problems;
}

function resourceCache() {
  const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
  // transferSize 0 with a body means the file came from a cache (the service worker or the HTTP cache).
  const local = entries.filter(entry => entry.name.startsWith(location.origin));
  const cached = local.filter(entry => entry.transferSize === 0 && entry.decodedBodySize > 0).length;
  return { total: local.length, cached, network: local.length - cached };
}

export default function TodayDiagnostics({ metrics }: { metrics: TodayMetrics }) {
  const [report, setReport] = useState<Report | null>(null);
  function measure() {
    const bench = benchmark();
    setReport({
      readyMs: metrics.readyAt === null ? null : metrics.readyAt - metrics.mountedAt,
      renders: metrics.renders,
      rankings: metrics.rankings,
      lastRankingMs: metrics.lastRankingMs,
      benchMedianMs: bench.median,
      benchP95Ms: bench.p95,
      eligible: duas.filter(isFeatureEligible).length,
      researchApproved: approvedDuas.length,
      catalog: duas.length,
      resources: resourceCache(),
      a11y: auditAccessibility(document.querySelector("main") ?? document),
    });
  }
  // Measure once shortly after opening (the panel only exists when asked for), then on demand.
  useEffect(() => {
    const timer = setTimeout(measure, 1500);
    return () => clearTimeout(timer);
    // Runs once, when the panel opens.
  }, []);
  const ms = (value: number) => `${value.toFixed(3)} ms`;
  return (
    <section className="today-card today-diagnostics" aria-labelledby="today-diagnostics-title">
      <h2 id="today-diagnostics-title">Diagnostics (developer only)</h2>
      <p className="small">{import.meta.env.DEV ? "Development build: timings are slower than production. Use npm run build and npx vite preview for real numbers." : "Production build."}</p>
      <button type="button" className="button outline" onClick={measure}>Measure now</button>
      {report && <dl className="today-diagnostics-list">
        <dt>Page ready after mount</dt><dd>{report.readyMs === null ? "not ready yet" : ms(report.readyMs)}</dd>
        <dt>Renders vs ranking calculations</dt><dd>{report.renders} renders, {report.rankings} calculations (useMemo skipped {report.renders - report.rankings})</dd>
        <dt>Last ranking on this page</dt><dd>{ms(report.lastRankingMs)}</dd>
        <dt>Ranking benchmark (300 runs)</dt><dd>median {ms(report.benchMedianMs)}, p95 {ms(report.benchP95Ms)}</dd>
        <dt>Du’as that can be featured</dt><dd>{report.eligible} of {report.catalog} in the catalog ({report.researchApproved} published through the research pipeline)</dd>
        <dt>Same-origin files this visit</dt><dd>{report.resources.total} total, {report.resources.cached} from cache, {report.resources.network} from network</dd>
        <dt>Automatic accessibility checks</dt><dd>{report.a11y.length ? <ul>{report.a11y.map((problem, i) => <li key={i}>{problem}</li>)}</ul> : "No problems found by these checks"}</dd>
      </dl>}
    </section>
  );
}
