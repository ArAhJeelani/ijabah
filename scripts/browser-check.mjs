// Real-browser checks of the production build: screenshots, layout, accessibility and user flows.
//
//   npm run build
//   npm run browser-check
//
// It starts `vite preview` itself, drives your installed Chrome through playwright-core, and writes
// screenshots and a report to test-results/browser/. Supabase is replaced by an in-memory mock
// (scripts/browser/mockSupabase.mjs), so no real account or data is touched.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { createMockSupabase } from "./browser/mockSupabase.mjs";

const out = "test-results/browser";
const port = Number(process.env.PORT ?? 4319);
const base = `http://127.0.0.1:${port}`;
const chromePaths = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
const executablePath = chromePaths.find(path => existsSync(path));
if (!executablePath) throw new Error("No Chrome or Edge found. Set CHROME_PATH.");
if (!existsSync("dist/index.html")) throw new Error("Run npm run build first.");

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const results = [];
async function check(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail ?? "", ms: Date.now() - started });
    console.log(`✔ ${name}${detail ? ` (${detail})` : ""}`);
  } catch (error) {
    results.push({ name, ok: false, detail: String(error?.message ?? error).split("\n")[0], ms: Date.now() - started });
    console.log(`✖ ${name}: ${String(error?.message ?? error).split("\n")[0]}`);
  }
}
const expect = (condition, message) => { if (!condition) throw new Error(message); };

// ---------------------------------------------------------------------------------------
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--port", String(port), "--strictPort", "--host", "127.0.0.1"], { stdio: "ignore" });
const stop = () => { try { server.kill(); } catch { /* already stopped */ } };
process.on("exit", stop);
for (let i = 0; ; i++) {
  try { if ((await fetch(`${base}/today`)).ok) break; } catch { /* not up yet */ }
  if (i > 120) throw new Error("vite preview did not start");
  await new Promise(resolve => setTimeout(resolve, 500));
}

const browser = await chromium.launch({ executablePath, headless: true });
const desktop = { viewport: { width: 1366, height: 900 }, timezoneId: "America/Toronto", locale: "en-CA" };
const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, timezoneId: "America/Toronto", locale: "en-CA" };

/** Layout and accessibility problems that can be found automatically on the current page. */
async function inspect(page) {
  return page.evaluate(() => {
    const problems = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width + 1) problems.push(`page scrolls sideways (${document.documentElement.scrollWidth}px > ${width}px)`);
    for (const element of document.querySelectorAll("main *")) {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      if (box.width && box.right > width + 1 && style.position !== "fixed" && !element.closest("[aria-hidden=true]") && !element.closest(".visually-hidden")) {
        problems.push(`overflows the screen: <${element.tagName.toLowerCase()} class="${element.className}">`);
        break;
      }
    }
    document.querySelectorAll("img:not([alt])").forEach(() => problems.push("image without alt"));
    document.querySelectorAll("button, a[href]").forEach(element => {
      if (!(element.getAttribute("aria-label") ?? element.textContent ?? "").trim()) problems.push(`${element.tagName.toLowerCase()} without a name`);
    });
    document.querySelectorAll("main input, main select, main textarea").forEach(element => {
      if (!element.labels?.length && !element.getAttribute("aria-label") && !element.getAttribute("aria-labelledby")) problems.push(`${element.tagName.toLowerCase()} without a label`);
    });
    for (const button of document.querySelectorAll("main button, main a[href]")) {
      const box = button.getBoundingClientRect();
      if (box.width && box.height && (box.height < 24 || box.width < 24)) problems.push(`small touch target: "${button.textContent.trim().slice(0, 30)}" ${Math.round(box.width)}×${Math.round(box.height)}`);
    }
    let previous = 0;
    document.querySelectorAll("h1, h2, h3, h4").forEach(heading => {
      const level = Number(heading.tagName[1]);
      if (previous && level > previous + 1) problems.push(`heading jumps h${previous}→h${level}`);
      previous = level;
    });
    if (document.querySelectorAll("h1").length !== 1) problems.push(`${document.querySelectorAll("h1").length} h1 elements`);
    return problems;
  });
}

async function newPage(options, mock) {
  const context = await browser.newContext({ ...options, serviceWorkers: "block" });
  if (mock) await mock.attach(context);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  return { context, page, errors };
}

const featured = page => page.locator(".today-featured h2");
const todayText = page => page.locator("main").innerText();

// 1. Visual -----------------------------------------------------------------------------
const mock = createMockSupabase();
await check("a first visit opens Home with Today and Discover in view", async () => {
  const { context, page } = await newPage({ ...phone, reducedMotion: "reduce" }, mock);
  try {
    await page.goto(base, { waitUntil: "domcontentloaded" });
    const hero = page.locator(".desert-hero");
    await hero.getByRole("heading", { name: "One Dua Away" }).waitFor();
    expect(new URL(page.url()).pathname === "/", "Home redirected on the first visit");
    for (const label of ["Today’s du’a", "Explore du’as"]) {
      const box = await hero.getByRole("link", { name: label }).boundingBox();
      expect(box && box.y + box.height <= phone.viewport.height, `${label} is outside the initial viewport`);
    }
    await hero.getByRole("link", { name: "Today’s du’a" }).click();
    await featured(page).waitFor();
  } finally {
    await context.close();
  }
});

for (const [label, options] of [["desktop", desktop], ["mobile", phone]]) {
  await check(`Today renders on ${label} without layout or accessibility problems`, async () => {
    const { context, page, errors } = await newPage(options, mock);
    await page.goto(`${base}/today`);
    await featured(page).waitFor();
    await page.waitForTimeout(800); // entrance animations
    await page.screenshot({ path: `${out}/today-${label}.png`, fullPage: true });
    const problems = await inspect(page);
    await context.close();
    expect(!errors.length, `console errors: ${errors.join(" | ")}`);
    expect(!problems.length, problems.join("; "));
    return `${out}/today-${label}.png`;
  });
}

await check("mobile menu closes after navigating to Discover, which links to Today", async () => {
  const { context, page } = await newPage(phone, mock);
  await page.goto(`${base}/about`);
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.screenshot({ path: `${out}/mobile-menu-open.png` });
  const nav = page.locator("#main-nav");
  expect(await nav.getByRole("link", { name: "Today", exact: true }).count() === 0, "Today is still in the main menu");
  expect(await nav.getByRole("link", { name: "My Journey", exact: true }).count() === 0, "My Journey is still in the main menu");
  await nav.getByRole("link", { name: "Discover", exact: true }).click();
  expect(await page.getByRole("button", { name: "Open menu" }).isVisible(), "menu did not close after navigating");
  await page.getByRole("navigation", { name: "Du’a library sections" }).getByRole("link", { name: "Today", exact: true }).click();
  await featured(page).waitFor();
  await context.close();
});

await check("keyboard: Tab reaches the main actions with a visible focus ring", async () => {
  const { context, page } = await newPage(desktop, mock);
  await page.goto(`${base}/today`);
  await featured(page).waitFor();
  const reached = new Set();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const element = document.activeElement;
      const style = getComputedStyle(element);
      if (!["BUTTON", "A"].includes(element.tagName)) return { text: "", outline: true };
      return { text: element.textContent.trim(), outline: style.outlineStyle !== "none" || style.boxShadow !== "none" };
    });
    if (/Read du’a|Save du’a|^Schedule$|I made du’a today/.test(info.text)) {
      expect(info.outline, `no visible focus on "${info.text}"`);
      reached.add(info.text.replace(/\s+/g, " "));
    }
  }
  await context.close();
  expect(reached.size >= 4, `only reached: ${[...reached].join(", ")}`);
  return `${reached.size} actions`;
});

await check("Today switches suggestions, creates a collection and tracks saved reading", async () => {
  const { context, page } = await newPage({ ...phone, reducedMotion: "reduce" }, mock);
  try {
    await page.goto(`${base}/today`);
    await featured(page).waitFor();
    const original = await featured(page).innerText();
    await page.locator(".today-featured").getByRole("button", { name: /Save du’a/ }).click();
    await page.getByRole("button", { name: "Show another" }).click();
    await page.getByText(/^2 of \d+$/).waitFor();
    expect(await featured(page).innerText() !== original, "the suggestion did not change");
    await page.locator(".today-featured").getByRole("button", { name: "Collections" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("New collection name").fill("Evening reading");
    await dialog.getByRole("button", { name: "Create & add du’a" }).click();
    await dialog.getByRole("button", { name: "Done" }).click();
    await page.getByRole("link", { name: /Evening reading/ }).waitFor();
    await page.getByRole("button", { name: "Read saved du’as" }).click();
    await dialog.getByText(/^Du’a 1 of 2/).waitFor();
    await dialog.getByRole("button", { name: "Mark as read" }).click();
    await dialog.getByRole("button", { name: "Next", exact: true }).click();
    await dialog.getByText(/^Du’a 2 of 2/).waitFor();
    const readingStage = dialog.locator(".reader-stage");
    await readingStage.dispatchEvent("pointerdown", { pointerType: "touch", clientX: 60, clientY: 200 });
    await readingStage.dispatchEvent("pointerup", { pointerType: "touch", clientX: 180, clientY: 205 });
    await dialog.getByText(/^Du’a 1 of 2/).waitFor();
    expect(await dialog.getByRole("button", { name: "Mark as read" }).getAttribute("aria-pressed") === "true", "read mark did not persist between du’as");
    await page.keyboard.press("Escape");
    await page.getByText("1 of 2 marked as read").waitFor();
    const problems = await inspect(page);
    expect(!problems.length, problems.join("; "));
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `${out}/today-saved-reading-mobile.png`, fullPage: true });
    await page.goto(`${base}/my-duas`);
    const search = page.getByRole("searchbox", { name: "Search saved du’as" });
    await search.fill(original);
    await page.locator(".saved-list .saved-row").filter({ hasText: original }).waitFor();
    expect(await page.locator(".saved-list .saved-row").count() === 1, "search did not filter the library");
    await search.fill("no saved match");
    await page.getByText("No saved du’as match that search.").waitFor();
  } finally {
    await context.close();
  }
});

// 2. Guest flows --------------------------------------------------------------------------
const guestState = `${out}/guest-state.json`;
await check("guest: save the featured du’a, schedule it, record a moment, see it in My Journey", async () => {
  const { context, page } = await newPage(desktop, mock);
  await page.goto(`${base}/today`);
  await featured(page).waitFor();
  const title = await featured(page).innerText();
  await page.locator(".today-featured").getByRole("button", { name: /Save du’a/ }).click();
  await page.locator("#saved-dua-count").filter({ hasText: "1" }).waitFor();

  await page.locator(".today-featured").getByRole("button", { name: /Schedule a reminder/ }).click();
  const dialog = page.getByRole("dialog");
  const nightly = dialog.getByRole("button", { name: /Every night/ });
  await nightly.click();
  expect(await nightly.getAttribute("aria-pressed") === "true", "selected schedule preset is not indicated");
  await dialog.getByRole("button", { name: /Tomorrow/ }).click();
  const today = await page.locator(".today-date time").getAttribute("datetime");
  await dialog.locator('input[type="date"]').fill(today);
  await dialog.locator('input[type="time"]').fill("23:59");
  await dialog.getByRole("button", { name: /Save schedule/ }).click();
  await page.locator(".today-reminders li").filter({ hasText: title }).waitFor();

  await page.getByRole("button", { name: /I made du’a today/ }).click();
  await page.getByText(/Recorded for today\./).waitFor();
  await page.screenshot({ path: `${out}/guest-after-actions.png`, fullPage: true });

  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Account" }).click();
  await page.getByRole("main").getByRole("link", { name: "My Journey" }).click();
  await page.getByText("You recorded du’a today.").waitFor();
  await context.storageState({ path: guestState });
  await context.close();
  return title;
});

await check("guest: closing and reopening keeps the saved du’a, reminder, moment and the same featured du’a", async () => {
  const context = await browser.newContext({ ...desktop, serviceWorkers: "block", storageState: guestState });
  await mock.attach(context);
  const page = await context.newPage();
  await page.goto(`${base}/today`);
  await featured(page).waitFor();
  const text = await todayText(page);
  expect(text.includes("You recorded du’a today."), "moment missing after reopening");
  expect((await page.locator("#saved-dua-count").innerText()).startsWith("1"), "saved count missing");
  expect(await page.locator(".today-reminders li").count() === 1, "reminder missing");
  const saved = await page.locator(".today-featured").getByRole("button", { name: /Saved · remove/ }).count();
  expect(saved === 1, "today’s featured du’a changed after reopening");
  await context.close();
});

await check("guest offline: the installed PWA opens without a network and records a moment", async () => {
  const context = await browser.newContext({ ...desktop, serviceWorkers: "allow" });
  await mock.attach(context);
  const page = await context.newPage();
  await page.goto(`${base}/today`);
  await featured(page).waitFor();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload(); // now controlled by the service worker
  await featured(page).waitFor();
  await context.setOffline(true);
  await page.reload();
  await featured(page).waitFor({ timeout: 15000 });
  await page.getByText(/You’re offline/).first().waitFor();
  await page.getByRole("button", { name: /I made du’a today/ }).click();
  await page.getByText(/Recorded for today\./).waitFor();
  await page.screenshot({ path: `${out}/guest-offline.png`, fullPage: true });
  await page.goto(`${base}/journey`);
  await page.getByText("You recorded du’a today.").waitFor();
  await context.close();
});

const librarySearch = page => page.getByRole("searchbox", { name: "Search du’as by topic, verse, or situation" });
const resultCards = page => page.locator(".discover-page .dua-card");

await check("Discover search: inline bar, source, save, schedule, and filtering", async () => {
  const { context, page } = await newPage({ ...desktop, reducedMotion: "reduce" }, mock);
  try {
    await page.goto(`${base}/today`);
    const navigation = page.getByRole("navigation", { name: "Main navigation" });
    expect(await navigation.getByRole("link", { name: "Search du’as" }).count() === 0, "search still has a separate navigation item");
    const link = navigation.getByRole("link", { name: "Discover", exact: true });
    await link.focus();
    await page.keyboard.press("Enter");
    await librarySearch(page).focus();
    await page.keyboard.type("20:114");
    await resultCards(page).getByRole("heading", { name: "A heart open to learning" }).waitFor();
    expect(await resultCards(page).count() === 1, "the precise verse returned extra cards");
    expect(await page.getByRole("heading", { name: "Search results", exact: true }).count() === 0, "search still adds a separate results heading");
    const card = resultCards(page).first();
    expect(await card.getByRole("link", { name: /20:114/ }).getAttribute("href") === "https://quran.com/20/114", "the source changed");
    await card.getByRole("button", { name: "Add to My Du’as" }).click();
    await card.getByRole("button", { name: "Saved · remove" }).waitFor();
    await card.getByRole("button", { name: "Schedule du’a" }).click();
    await page.getByRole("dialog").getByRole("button", { name: /Save schedule/ }).click();
    await card.getByText("Scheduled", { exact: true }).waitFor();

    await page.getByLabel("Category", { exact: true }).selectOption("Family");
    await page.getByRole("heading", { name: "No matching du’as" }).waitFor();
    await page.getByRole("button", { name: "Search all categories" }).click();
    await card.getByRole("heading", { name: "A heart open to learning" }).waitFor();
    expect(await librarySearch(page).inputValue() === "20:114", "changing filters lost the search");
  } finally {
    await context.close();
  }
});

await check("Discover search: mobile suggestions and keyword fallback during a failed model load", async () => {
  const { context, page } = await newPage({ ...phone, reducedMotion: "reduce" }, mock);
  try {
    let failModel;
    const modelResponse = new Promise(resolve => { failModel = resolve; });
    await page.route("**/assets/dua-search-potion-v1.bin", async route => { await modelResponse; await route.abort(); });
    await page.goto(`${base}/discover`);
    await page.getByRole("button", { name: "I’m worried about my exams" }).click();
    await resultCards(page).first().getByRole("heading", { name: "A heart open to learning" }).waitFor();
    await page.getByText(/Checking related meanings/).waitFor();
    expect((await inspect(page)).every(problem => !problem.includes("overflows") && !problem.includes("sideways")), "search laid out wider than the phone");
    await page.screenshot({ path: `${out}/discover-search-mobile.png` });
    failModel();
    await page.getByText(/Showing word and topic matches/).waitFor();
    await librarySearch(page).press("Escape");
    expect(await librarySearch(page).inputValue() === "", "Escape did not clear the search");
    await librarySearch(page).fill("chocolate cake recipe");
    await page.getByRole("heading", { name: "No matching du’as" }).waitFor();
  } finally {
    await context.close();
  }
});

await check("Discover search: installed PWA retrieves related meanings offline on first search", async () => {
  const context = await browser.newContext({ ...desktop, serviceWorkers: "allow", reducedMotion: "reduce" });
  try {
    await mock.attach(context);
    const page = await context.newPage();
    await page.goto(`${base}/discover`);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await page.reload();
    await librarySearch(page).fill("unburdened by guilt and remorse");
    await resultCards(page).first().getByText("Similar meaning in the catalog").waitFor({ timeout: 15000 });
    expect(await resultCards(page).first().getByRole("link").count() > 0, "the offline hit lost its source");
    await page.screenshot({ path: `${out}/discover-search-offline.png` });
    await librarySearch(page).fill("Qur’an ٢٠:٢٦");
    await resultCards(page).first().getByText("Matches the source reference").waitFor();
    expect(/20:25[–-]28/u.test(await resultCards(page).first().textContent()), "the offline citation lost its verse range");
    await librarySearch(page).fill("25:28");
    await page.getByRole("heading", { name: "No matching du’as" }).waitFor();
  } finally {
    await context.close();
  }
});

async function buildRoutine(page, name) {
  await page.goto(`${base}/calendar`);
  await page.getByRole("navigation", { name: "Calendar sections" }).getByRole("link", { name: "Routines" }).click();
  await page.getByRole("link", { name: "New routine" }).click();
  await page.getByLabel("Routine name").fill(name);
  const search = page.getByRole("searchbox", { name: "Search the published library" });
  await search.fill("20:114");
  await page.getByRole("button", { name: "Add A heart open to learning" }).click();
}

await check("Calendar routines: mobile builder, date scheduling, offline resume, and completion", async () => {
  const context = await browser.newContext({ ...phone, serviceWorkers: "allow", reducedMotion: "reduce" });
  try {
    await mock.attach(context);
    const page = await context.newPage();
    await page.goto(`${base}/my-duas`);
    await page.getByRole("button", { name: "A prayer in your own words" }).click();
    await page.getByLabel("Title", { exact: true }).fill("Family time");
    await page.getByLabel("Your prayer", { exact: true }).fill("Personal test wording.");
    await page.getByRole("button", { name: "Add personal prayer" }).click();
    await buildRoutine(page, "Morning study");
    await page.getByRole("button", { name: "Personal", exact: true }).click();
    await page.getByRole("button", { name: "Add Family time" }).click();
    await page.getByRole("button", { name: "Move Family time up" }).focus();
    await page.keyboard.press("Enter");
    await page.getByText("Family time moved to position 1.").waitFor();
    const layout = await inspect(page);
    expect(layout.every(problem => !problem.includes("sideways") && !problem.includes("overflows")), layout.join("; "));
    await page.screenshot({ path: `${out}/routines-mobile-builder.png`, fullPage: true });
    await page.getByRole("button", { name: "Preview routine" }).click();
    const save = performance.now();
    await page.getByRole("button", { name: "Save and add reminder" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("heading", { name: "Schedule a reminder" }).waitFor();
    const creationMs = Math.round(performance.now() - save);
    await dialog.getByRole("button", { name: "Every night · 10 PM" }).click();
    await dialog.getByRole("button", { name: /Save schedule/ }).click();
    await dialog.waitFor({ state: "hidden" });
    const savedRoutine = page.url();
    expect(new URL(savedRoutine).pathname.startsWith("/calendar/routines/"), "routine was saved outside Calendar");
    await page.getByRole("navigation", { name: "Calendar sections" }).getByRole("link", { name: "Dates" }).click();
    const selected = page.getByRole("region", { name: "Selected day’s schedule" });
    await selected.getByRole("link", { name: "Morning study", exact: true }).waitFor();
    await selected.getByRole("button", { name: /Add to date/ }).click();
    await dialog.getByLabel("Du’a, collection, or routine").selectOption({ label: "Morning study" });
    await dialog.getByLabel("Time", { exact: true }).fill("21:15");
    await dialog.getByRole("button", { name: /Save schedule/ }).click();
    await selected.getByText("21:15", { exact: true }).waitFor();
    await selected.getByRole("link", { name: "Morning study", exact: true }).first().click();
    await page.waitForURL(savedRoutine);
    await page.getByRole("button", { name: "Start routine" }).click();
    await dialog.getByRole("heading", { name: "Family time" }).waitFor();
    const next = performance.now();
    await page.keyboard.press("ArrowRight");
    await dialog.getByRole("heading", { name: "A heart open to learning" }).waitFor();
    const transitionMs = Math.round(performance.now() - next);
    expect(await dialog.locator('[lang="ar"][dir="rtl"]').count() === 1, "Arabic directions are missing");
    await page.screenshot({ path: `${out}/routines-mobile-reader.png` });
    await dialog.getByRole("button", { name: "Pause session" }).click();
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await context.setOffline(true);
    await page.reload();
    await page.getByRole("button", { name: "Resume session" }).waitFor();
    await page.goto(savedRoutine.replace("/calendar/routines/", "/routines/"));
    await page.waitForURL(savedRoutine);
    await page.getByRole("button", { name: "Resume session" }).click();
    await dialog.getByRole("heading", { name: "A heart open to learning" }).waitFor();
    await dialog.getByRole("button", { name: "Finish reading" }).click();
    await dialog.getByRole("button", { name: "Leave unfinished" }).click();
    await page.getByText("No sessions recorded yet.").waitFor();
    await page.getByRole("button", { name: "Resume session" }).click();
    await dialog.getByRole("button", { name: "Record completion" }).click();
    await page.getByText("Recorded completion", { exact: true }).waitFor();
    await page.goto(`${base}/today`);
    await page.getByText(/Recorded today/).waitFor();
    await page.goto(`${base}/journey`);
    await page.getByRole("heading", { name: "Routine completions" }).waitFor();
    expect(await page.getByRole("list", { name: "Recorded routine sessions" }).getByRole("listitem").count() === 1, "Journey did not show the exact voluntary completion");
    await page.goto(savedRoutine);
    await page.getByRole("button", { name: "Duplicate", exact: true }).click();
    await page.getByRole("heading", { name: "Morning study (copy)" }).waitFor();
    await page.getByRole("button", { name: "Move routine up" }).click();
    expect((await page.getByRole("navigation", { name: "Your routines" }).getByRole("link").first().textContent()).includes("Morning study (copy)"), "routine order did not update");
    await page.getByRole("button", { name: "Delete routine", exact: true }).click();
    await page.getByRole("dialog", { name: "Delete routine?" }).getByRole("button", { name: "Delete routine" }).click();
    await page.getByText("Recorded completion", { exact: true }).waitFor();
    return `guest save ${creationMs} ms; keyboard step ${transitionMs} ms (browser automation included)`;
  } finally { await context.close(); }
});

// 3. Signed-in flows (mocked Supabase) -----------------------------------------------------
const supabaseConfigured = await (async () => {
  const { context, page } = await newPage(desktop, mock);
  await page.goto(`${base}/account`);
  const account = page.getByRole("main");
  await account.getByRole("link", { name: "My Journey" }).waitFor();
  await account.getByText("Settings", { exact: true }).click();
  const signIn = await account.getByRole("link", { name: "Sign in" }).count();
  await context.close();
  return signIn > 0;
})();

async function signIn(page, email, password) {
  await page.goto(`${base}/login`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.locator("form.account-form button[type=submit]").click();
  await page.waitForURL(url => !url.pathname.startsWith("/login"), { timeout: 15000 });
}

if (!supabaseConfigured) {
  results.push({ name: "signed-in flows", ok: false, detail: "skipped: this build has no Supabase configuration (.env.local)" });
} else {
  mock.addUser("amina@example.test", "correct horse battery", "Amina");
  mock.addUser("bilal@example.test", "another long password", "Bilal");
  let firstRecordedAt = 0;
  const accountState = `${out}/account-state.json`;

  await check("routines: guest consent, durable signed-in outbox, cross-device sync and conflict detection", async () => {
    const isolated = createMockSupabase();
    const email = "routines@example.test", password = "routine test password";
    isolated.addUser(email, password, "Routine Tester");
    const context = await browser.newContext({ ...desktop, serviceWorkers: "allow", reducedMotion: "reduce" });
    let second;
    try {
      await isolated.attach(context);
      const page = await context.newPage();
      await buildRoutine(page, "Account routine");
      await page.getByRole("button", { name: "Preview routine" }).click();
      await page.getByRole("button", { name: "Save routine", exact: true }).click();
      await page.getByRole("heading", { name: "Account routine" }).waitFor();
      const routineUrl = page.url();
      await signIn(page, email, password);
      const consent = page.getByRole("dialog", { name: "Bring your du’as with you." });
      await consent.waitFor();
      expect(isolated.rows("organizers").length === 0, "guest routines synced before consent");
      await consent.getByRole("button", { name: "Save my du’as" }).click();
      await page.getByText("Your du’as are saved to your account.").waitFor();
      await page.goto(routineUrl);
      await page.getByRole("heading", { name: "Account routine" }).waitFor();
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await page.reload();
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));

      second = await browser.newContext({ ...desktop, serviceWorkers: "block", storageState: await context.storageState(), reducedMotion: "reduce" });
      await isolated.attach(second);
      const other = await second.newPage();
      await other.goto(routineUrl);
      await other.getByRole("heading", { name: "Account routine" }).waitFor();
      await other.getByRole("link", { name: "Edit sequence" }).click();
      await other.getByLabel("Routine name").fill("Stale device edit");
      await other.getByRole("button", { name: "Preview routine" }).click();

      await context.setOffline(true);
      isolated.offline = true;
      await page.getByRole("link", { name: "Edit sequence" }).click();
      await page.getByLabel("Routine name").fill("Edited offline");
      await page.getByRole("button", { name: "Preview routine" }).click();
      await page.getByRole("button", { name: "Save routine", exact: true }).click();
      await page.getByRole("heading", { name: "Edited offline" }).waitFor();
      await page.reload();
      await page.getByRole("heading", { name: "Edited offline" }).waitFor();
      expect(isolated.rows("organizers")[0].payload.routineState.routines[0].name === "Account routine", "offline edit reached the server");
      const requests = isolated.log.length, sync = performance.now();
      isolated.offline = false;
      await context.setOffline(false);
      await page.getByText("Changes are saved on this device and will sync when the connection returns.").waitFor({ state: "hidden" });
      await page.getByText("Saving your du’as to your account…").waitFor({ state: "hidden" });
      const syncMs = Math.round(performance.now() - sync);
      expect(isolated.rows("organizers")[0].payload.routineState.routines[0].name === "Edited offline", "reconnect did not sync the draft");
      const writes = isolated.log.slice(requests).filter(entry => entry === "PATCH organizers").length;
      await other.getByRole("button", { name: "Save routine", exact: true }).click();
      await other.getByText(/Another device changed your organizer/).waitFor();
      expect(isolated.rows("organizers")[0].payload.routineState.routines[0].name === "Edited offline", "the stale edit overwrote the saved routine");
      await page.screenshot({ path: `${out}/routines-desktop.png`, fullPage: true });
      return `mock reconnect ${syncMs} ms; ${writes} organizer PATCH for the draft`;
    } finally { await second?.close(); await context.close(); }
  });

  await check("signed in: saving and recording sync to the (mock) database", async () => {
    const { context, page, errors } = await newPage(desktop, mock);
    await signIn(page, "amina@example.test", "correct horse battery");
    await page.goto(`${base}/today`);
    await featured(page).waitFor();
    expect((await page.locator(".today-hero h1").innerText()).includes("Amina"), "greeting does not use the account name");
    await page.locator(".today-featured").getByRole("button", { name: /Save du’a/ }).click();
    await page.locator(".today-featured").getByRole("button", { name: /Saved · remove/ }).waitFor();
    await page.getByRole("button", { name: /I made du’a today/ }).click();
    firstRecordedAt = Date.now();
    await page.getByText(/Recorded for today\./).waitFor();
    await page.waitForFunction(() => !document.body.innerText.includes("waiting to sync"));
    await page.waitForTimeout(1500); // the organizer writes after a short delay
    await page.screenshot({ path: `${out}/signed-in-today.png`, fullPage: true });
    await context.storageState({ path: accountState });
    await context.close();
    const organizer = mock.rows("organizers")[0];
    expect(organizer?.payload?.ids?.length === 1, "organizer was not saved to the database");
    expect(mock.rows("journey_moments").length === 1, "moment was not saved to the database");
    expect(!errors.length, `console errors: ${errors.join(" | ")}`);
  });

  await check("signed in: a second device sees the same saved du’a and moment", async () => {
    const { context, page } = await newPage(phone, mock);
    await signIn(page, "amina@example.test", "correct horse battery");
    await page.goto(`${base}/today`);
    await featured(page).waitFor();
    await page.getByText("You recorded du’a today.").waitFor();
    expect((await page.locator("#saved-dua-count").innerText()).startsWith("1"), "saved du’a not loaded on the second device");
    await page.screenshot({ path: `${out}/signed-in-second-device.png`, fullPage: true });
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Account" }).click();
    await page.getByRole("main").getByRole("link", { name: "My Journey" }).click();
    await page.getByText("You recorded du’a today.").waitFor();
    await context.close();
  });

  await check("signed in offline: a moment waits in the outbox and syncs when the connection returns", async () => {
    const context = await browser.newContext({ ...desktop, serviceWorkers: "block", storageState: accountState });
    await mock.attach(context);
    const page = await context.newPage();
    await page.goto(`${base}/journey`);
    await page.getByText("You recorded du’a today.").waitFor();
    // A second tap within 30 seconds counts as a double tap (by design), so wait that out.
    await page.waitForTimeout(Math.max(0, firstRecordedAt + 31_000 - Date.now()));
    await context.setOffline(true);
    mock.offline = true;
    const before = mock.rows("journey_moments").length;
    await page.getByRole("button", { name: /I made du’a again/ }).click();
    try {
      await page.getByText(/1 change is saved on this device and will sync/).waitFor({ timeout: 10000 });
    } catch (error) {
      await page.screenshot({ path: `${out}/FAILED-signed-in-offline.png`, fullPage: true });
      throw new Error(`${error.message.split("\n")[0]} | page says: ${(await page.locator(".journey-today, .journey-sync, .journey-notice").allInnerTexts()).join(" / ").slice(0, 300)}`);
    }
    expect(mock.rows("journey_moments").length === before, "a request got through while offline");
    await context.setOffline(false);
    mock.offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForFunction(() => !document.body.innerText.match(/will sync when you’re back/), null, { timeout: 15000 });
    await page.waitForTimeout(500);
    await context.close();
    expect(mock.rows("journey_moments").length === before + 1, "the queued moment never reached the database");
  });

  await check("sign out, then another account and guest mode see none of the first account’s data", async () => {
    const context = await browser.newContext({ ...desktop, serviceWorkers: "block", storageState: accountState });
    await mock.attach(context);
    const page = await context.newPage();
    await page.goto(`${base}/account`);
    const settings = page.locator(".account-settings");
    await settings.locator("summary").waitFor();
    expect(await settings.getAttribute("open") === null, "account settings opened by default");
    await settings.locator("summary").click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/\/login/);
    await page.goto(`${base}/today`);
    await featured(page).waitFor();
    const guest = await todayText(page);
    expect(!guest.includes("Amina") && !guest.includes("You recorded du’a today."), "guest view shows the account’s data");
    await signIn(page, "bilal@example.test", "another long password");
    await page.goto(`${base}/today`);
    await featured(page).waitFor();
    const other = await todayText(page);
    expect(other.includes("Bilal") && !other.includes("You recorded du’a today."), "second account sees the first account’s journey");
    expect((await page.locator("#saved-dua-count").innerText()).startsWith("0"), "second account sees the first account’s saved du’as");
    await context.close();
  });

  await check("signing back in restores the first account’s data", async () => {
    const { context, page } = await newPage(desktop, mock);
    await signIn(page, "amina@example.test", "correct horse battery");
    await page.goto(`${base}/today`);
    await page.getByText("You recorded du’a today.").waitFor();
    await context.close();
  });

  await check("without the Journey migration, Today explains the problem and everything else still works", async () => {
    const missing = createMockSupabase({ journeyMigrated: false });
    missing.addUser("amina@example.test", "correct horse battery", "Amina");
    const { context, page } = await newPage(desktop, missing);
    await signIn(page, "amina@example.test", "correct horse battery");
    await page.goto(`${base}/today`);
    await featured(page).waitFor();
    await page.getByText("Your journey couldn’t be loaded.").waitFor();
    await page.locator(".today-featured").getByRole("button", { name: /Save du’a/ }).click();
    await page.locator(".today-featured").getByRole("button", { name: /Saved · remove/ }).waitFor();
    await page.screenshot({ path: `${out}/signed-in-migration-missing.png`, fullPage: true });
    await context.close();
  });
}

// ---------------------------------------------------------------------------------------
await browser.close();
stop();
rmSync(guestState, { force: true });
rmSync(`${out}/account-state.json`, { force: true });
const passed = results.filter(result => result.ok).length;
const report = [
  `# Browser check, ${new Date().toISOString()}`, "",
  `Chrome: ${executablePath}`, `Supabase: mocked in memory (no real requests)`, "",
  `${passed}/${results.length} passed`, "",
  ...results.map(result => `- ${result.ok ? "PASS" : "FAIL"} ${result.name}${result.detail ? ` (${result.detail})` : ""}`),
].join("\n");
writeFileSync(`${out}/report.md`, report + "\n");
console.log(`\n${passed}/${results.length} passed. Screenshots and report: ${out}/`);
process.exit(passed === results.length ? 0 : 1);
