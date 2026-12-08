import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { duas, type Dua } from "../src/data/duas.ts";
import { discoverMetadata, duaTopics, duaTopicPath, propheticMetadata, topicDuas } from "../src/data/duaTopics.ts";

function escapeMarkup(value: string) {
  return value.replace(/[&<>"']/g, char =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char,
  );
}

function renderDua(dua: Dua) {
  return `<article class="dua-card">
    <h2>${escapeMarkup(dua.title)}</h2>
    ${dua.arabic ? `<p class="arabic" lang="ar" dir="rtl">${escapeMarkup(dua.arabic)}</p>` : ""}
    <p class="translation">${escapeMarkup(dua.translation)}</p>
    <p class="context">${escapeMarkup(dua.context)}</p>
    ${dua.url?.startsWith("https://") ? `<a href="${escapeMarkup(dua.url)}">${escapeMarkup(dua.reference)}</a>` : `<p>${escapeMarkup(dua.reference)}</p>`}
  </article>`;
}

export function librarySeo(siteUrl: string): Plugin {
  const configured = siteUrl.trim();
  const url = configured ? new URL(configured) : null;
  if (url && (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash)) {
    throw new Error("VITE_SITE_URL must be the public HTTPS origin of Ijabah, with no path or query.");
  }
  const origin = url?.origin;
  let outputDirectory: string;

  return {
    name: "ijabah-library-seo",
    apply: "build",
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
    },
    async writeBundle() {
      const shell = await readFile(resolve(outputDirectory, "index.html"), "utf8");
      const pages = [
        { path: "/discover", ...discoverMetadata, entries: duas },
        { path: "/discover/prophetic", ...propheticMetadata, entries: duas.filter(dua => dua.prophet) },
        ...duaTopics.map(topic => ({ path: duaTopicPath(topic), ...topic, entries: topicDuas(duas, topic) })),
      ].filter(page => page.entries.length);
      const links = pages.map(page => `<a href="${page.path}">${escapeMarkup(page.title)}</a>`).join(" ");
      await Promise.all(pages.map(async ({ path, title, description, entries }) => {
        const directory = resolve(outputDirectory, path.slice(1));
        const canonical = origin ? `<link rel="canonical" href="${escapeMarkup(origin + path)}" />` : "";
        const page = shell
          .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeMarkup(title)} · Ijabah</title>`)
          .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?>/, () =>
            `<meta name="description" content="${escapeMarkup(description)}" />${canonical}`)
          .replace('<div id="root"></div>', () => `<div id="root"><main class="section page discover-page">
            <h1>${escapeMarkup(title)}</h1>
            <p>${escapeMarkup(description)}</p>
            <nav class="discover-topic-links" aria-label="Browse du’a topics">${links}</nav>
            <div class="dua-grid">${entries.map(renderDua).join("")}</div>
          </main></div>`);
        await mkdir(directory, { recursive: true });
        // Hosts differ in how they resolve clean URLs and directory indexes.
        await Promise.all([
          writeFile(resolve(directory, "index.html"), page),
          writeFile(directory + ".html", page),
        ]);
      }));

      if (origin) {
        const locations = ["/", ...pages.map(page => page.path)]
          .map(path => `<url><loc>${escapeMarkup(origin + path)}</loc></url>`).join("\n");
        await Promise.all([
          writeFile(resolve(outputDirectory, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${locations}\n</urlset>\n`),
          writeFile(resolve(outputDirectory, "robots.txt"), `User-agent: *\nSitemap: ${origin}/sitemap.xml\n`),
        ]);
      }
    },
  };
}
