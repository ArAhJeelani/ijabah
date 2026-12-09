import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const artwork = [
  "assets/brush-paper.svg",
  "assets/calendar-painted-courtyard.jpg",
  "assets/desert-dua-hero-prayer-mat-1000.jpg",
  "assets/desert-dua-hero-prayer-mat-1672.jpg",
  "assets/desert-dua-hero-textured.jpg",
  "assets/discover-painted-library.jpg",
  "assets/discover-painted-uplifters.jpg",
  "assets/dua-moments-dawn.jpg",
  "assets/dua-moments-rain.jpg",
  "assets/dua-moments-sunset.jpg",
  "assets/ijabah-logo-desert-sky.jpg",
  "assets/journey-lantern-shelf.jpg",
  "assets/journey-prayer-room.jpg",
  "assets/night.webp",
  "assets/painted-canvas-v1.webp",
  "assets/routines-painted-prayer-room.jpg",
  "assets/sujood.webp",
  "assets/ummah-moonlit-flags.jpg",
  "assets/uplifters-allahs-plan.jpg",
  "assets/uplifters-featured.jpg",
];

export function offlineBuild() {
  let outputDirectory;
  return {
    name: "ijabah-offline",
    apply: "build",
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
    },
    async writeBundle(_output, bundle) {
      const worker = await readFile(new URL("./worker.js", import.meta.url), "utf8");
      const profiles = await readdir(resolve(outputDirectory, "assets/dua-profiles"));
      const icons = await readdir(resolve(outputDirectory, "icons"));
      const paths = [...new Set([
        "index.html", "offline.html", "manifest.webmanifest",
        "assets/dua-search-potion-v1.bin",
        ...Object.keys(bundle).filter((file) => /\.(js|css)$/.test(file)),
        ...artwork,
        ...profiles.filter((name) => name.endsWith(".jpg")).map((name) => `assets/dua-profiles/${name}`),
        ...icons.filter((name) => name.endsWith(".png")).map((name) => `icons/${name}`),
      ])].sort();
      const hash = createHash("sha256").update(worker);
      const files = await Promise.all(paths.map((path) => readFile(resolve(outputDirectory, path))));
      paths.forEach((path, index) => hash.update(path).update("\0").update(files[index]));
      const version = hash.digest("hex").slice(0, 20);
      const source = `const CACHE_NAME = "ijabah-static-${version}";\nconst PRECACHE = ${JSON.stringify(paths.map((path) => `/${path}`))};\n${worker}`;
      await writeFile(resolve(outputDirectory, "sw.js"), source);
    },
  };
}
