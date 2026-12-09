import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { stdin, stdout } from "node:process";
import { checkEvaluation, grades, isReviewed } from "./dua-search-metrics.mjs";
import { buildReviewQueue, finishReview, gradeCards } from "./dua-search-review-state.mjs";
import {
  defaultJudgments, localJudgments, openEvaluation, openFrozenBaseline, publishedDuas, publishedIds, searchModes, selectQueries,
} from "./dua-search-eval-support.mjs";

const { values: options } = parseArgs({ options: {
  judgments: { type: "string" },
  split: { type: "string", default: "development" },
  reviewer: { type: "string" },
  help: { type: "boolean" },
} });

const help = [
  "r / p / i        Grade the displayed card relevant, partially relevant, or irrelevant",
  "r 3, 12          Grade specific catalog numbers together. The same works with p or i.",
  "clear [3]        Remove a grade to reconsider it",
  "view 3           Open any card by number. show repeats the query and displayed card.",
  "card next | prev Browse the next or previous card without grading",
  "find words       Search the whole catalog independently of the rankings",
  "catalog          List all cards and their current grades",
  "catalog ungraded List the cards you still need to review",
  "catalog outside | missing   Show cards outside the pool or absent from all baseline results (development)",
  "rankings         Reveal the three frozen top-five baseline lists (development)",
  "finish           Finish a query with all cards graded",
  "finish rest-irrelevant      After reviewing catalog ungraded, explicitly grade all remaining cards irrelevant and finish",
  "next | prev | goto qNN | status | help | quit",
].join("\n");

if (options.help || !options.reviewer?.trim()) {
  console.log('npm.cmd run search:review -- --reviewer "Your initials" [--split development|holdout] [--judgments path]');
  if (options.help) console.log(help);
  process.exitCode = options.help ? 0 : 1;
} else {
  try {
    await review();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

async function review() {
  if (!["development", "holdout"].includes(options.split)) throw new Error("Use --split development or holdout.");
  const path = await openReviewPath(options.judgments ?? localJudgments);
  let { data, original } = await openEvaluation(path);
  const queries = selectQueries(data, options.split);
  const ids = queries.map(query => query.id);
  const catalog = [...publishedDuas].sort((a, b) => a.id.localeCompare(b.id, "en"));
  const numberById = new Map(catalog.map((dua, index) => [dua.id, index + 1]));
  const baseline = options.split === "development" ? await openFrozenBaseline(queries) : null;
  let position = Math.max(0, queries.findIndex(query => !isReviewed(query, catalog.length)));
  let rankings;
  let topIds = new Set();
  let queue = [];
  let focus = null;
  let listedRemainder = false;

  function lookup(id = ids[position]) { return data.queries.find(query => query.id === id); }

  function updateQuery() {
    const id = ids[position];
    rankings = baseline?.rankings
      ? Object.fromEntries(searchModes.map(mode => [mode, baseline.rankings[mode].get(id)]))
      : null;
    const reviewQueue = buildReviewQueue(catalog, rankings);
    topIds = reviewQueue.pool;
    queue = reviewQueue.queue;
    listedRemainder = false;
    focus = nextUngraded();
    show();
  }

  function nextUngraded(after = null) {
    const index = after ? queue.findIndex(dua => dua.id === after.id) : -1;
    const labels = lookup().grades;
    return queue.slice(index + 1).concat(queue.slice(0, index + 1)).find(dua => !Object.hasOwn(labels, dua.id)) ?? null;
  }

  function cardLine(id) {
    const number = numberById.get(id);
    const dua = catalog[number - 1];
    const grade = lookup().grades[id];
    return `#${number} ${dua.title} [${grades[grade] ?? "ungraded"}] · ${dua.reference}`;
  }

  function displayCard(dua) {
    console.log(`\n${cardLine(dua.id)}\n${dua.arabic ?? "Arabic text unavailable."}\n${dua.translation || "English meaning unavailable."}`);
    if (dua.translationAttribution) console.log(dua.translationAttribution);
    if (dua.context) console.log(dua.context);
    if (dua.url) console.log(dua.url);
  }

  function showFocus() {
    if (focus) displayCard(focus);
    else if (!isReviewed(lookup(), catalog.length)) console.log("All cards are graded. Enter finish to confirm this query.");
  }

  function show() {
    const { id, query, split, grades, review } = lookup();
    console.log(`\n${id} · ${position + 1}/${ids.length} · ${split}\n${query}`);
    console.log(`${Object.keys(grades).length}/${catalog.length} graded${review ? ` · finished by ${review.by} on ${review.date}` : ""}`);
    if (rankings) console.log(`${topIds.size} unique candidates from the three baseline top fives, followed by the remaining catalog.`);
    else if (baseline) console.log(`${baseline.status} Reviewing the full catalog.`);
    else console.log("Blind review of the full catalog.");
    showFocus();
  }

  function showRankings() {
    if (!rankings) throw new Error("Rankings are available only for development queries that match the frozen baseline.");
    console.log(`\nFrozen Phase 8 baseline · ${lookup().id} · ${lookup().query}`);
    for (const mode of searchModes) {
      const top = rankings[mode].slice(0, 5);
      console.log(`\n${mode}: ${top.length ? "" : "no results"}`);
      top.forEach((id, index) => console.log(`  ${index + 1}. ${cardLine(id)}`));
    }
  }

  async function save(query) {
    if (query === lookup()) return false;
    const next = { ...data, queries: data.queries.map(previous => previous.id === query.id ? query : previous) };
    checkEvaluation(next, publishedIds);
    const nextText = JSON.stringify(next, null, 2) + "\n";
    original = await saveEvaluation(path, original, nextText);
    data = next;
    listedRemainder = false;
    return true;
  }

  function selectedCards(argument, useFocus = false) {
    if (!argument && useFocus && focus) return [focus];
    if (!/^\d+(?:[\s,]+\d+)*$/.test(argument)) throw new Error("Enter catalog numbers, for example r 3, 12.");
    const selected = [...new Set(argument.split(/[\s,]+/).map(Number))].map(number => catalog[number - 1]);
    if (selected.some(dua => !dua)) throw new Error(`Catalog numbers run from 1 to ${catalog.length}.`);
    return selected;
  }

  function listCatalog(command, argument) {
    const currentGrades = lookup().grades;
    if (command === "catalog" && !["", "outside", "missing", "ungraded"].includes(argument)) {
      throw new Error("Use catalog, catalog outside, catalog missing, catalog ungraded, or find words.");
    }
    if (command === "find" && !argument) throw new Error("Enter words to find in the catalog.");
    if (command === "catalog" && ["outside", "missing"].includes(argument) && !rankings) {
      throw new Error("Use catalog or find to review the full catalog in this split.");
    }
    const retrieved = new Set(rankings ? Object.values(rankings).flat() : []);
    const needle = argument.toLowerCase();
    const cards = catalog.filter(dua => {
      if (command === "find") return [dua.title, dua.reference, dua.translation, dua.context, dua.arabic, dua.transliteration]
        .join(" ").toLowerCase().includes(needle);
      if (argument === "outside") return !topIds.has(dua.id);
      if (argument === "missing") return !retrieved.has(dua.id);
      if (argument === "ungraded") return !Object.hasOwn(currentGrades, dua.id);
      return true;
    });
    for (const dua of cards) console.log(cardLine(dua.id));
    console.log(`${cards.length} catalog entries shown.`);
    if (command === "catalog" && argument === "ungraded") {
      listedRemainder = true;
      console.log("Use view with any catalog number to read the full card before grading.");
    }
  }

  function showStatus() {
    const finished = [];
    const drafts = [];
    const unstarted = [];
    for (const id of ids) {
      const query = lookup(id);
      const count = Object.keys(query.grades).length;
      if (isReviewed(query, catalog.length)) finished.push(id);
      else if (count) drafts.push(`${id} (${count}/${catalog.length})`);
      else unstarted.push(id);
    }
    console.log(`Finished ${finished.length}/${ids.length}: ${finished.join(", ") || "none"}.\nIn progress: ${drafts.join(", ") || "none"}.\nUnstarted: ${unstarted.join(", ") || "none"}.`);
  }

  console.log(`Judgments are saved to ${path}.\n${help}\n\nGrade usefulness based on the query and the sourced card. Use relevant for a direct match, partially relevant for related support, and irrelevant for a weak or misleading match.`);
  updateQuery();
  const terminal = createInterface({ input: stdin, output: stdout, terminal: Boolean(stdin.isTTY && stdout.isTTY), prompt: "review> " });
  try {
    if (terminal.terminal) terminal.prompt();
    for await (const line of terminal) {
      const [, command = "", argument = ""] = line.trim().match(/^(\S+)(?:\s+(.*))?$/) ?? [];
      const current = lookup();
      try {
        if (command === "quit") break;
        if (command === "help") console.log(help);
        else if (command === "show" || !command) show();
        else if (command === "rankings") showRankings();
        else if (command === "catalog" || command === "find") listCatalog(command, argument);
        else if (command === "view") {
          const selected = selectedCards(argument);
          focus = selected[0];
          for (const dua of selected) displayCard(dua);
          if (selected.length > 1) console.log(`The displayed card for a grade with no number is #${numberById.get(focus.id)}.`);
        } else if (command === "card") {
          if (!["next", "prev"].includes(argument)) throw new Error("Use card next or card prev.");
          const index = focus ? queue.findIndex(dua => dua.id === focus.id) : (argument === "next" ? -1 : queue.length);
          const next = queue[index + (argument === "next" ? 1 : -1)];
          if (!next) throw new Error("No more cards in that direction.");
          focus = next;
          showFocus();
        } else if (["r", "p", "i", "clear"].includes(command)) {
          const grade = { r: 2, p: 1, i: 0, clear: null }[command];
          const selected = selectedCards(argument, true);
          const saved = await save(gradeCards(current, selected.map(dua => dua.id), grade));
          console.log(`${saved ? "Saved" : "Already recorded"}. ${Object.keys(lookup().grades).length}/${catalog.length} catalog entries graded for ${current.id}.`);
          focus = grade === null ? selected[0] : nextUngraded(focus);
          showFocus();
        } else if (command === "finish") {
          if (argument && argument !== "rest-irrelevant") throw new Error("Use finish or finish rest-irrelevant.");
          if (isReviewed(current, catalog.length)) {
            console.log(`${current.id} is already finished by ${current.review.by}.`);
          } else {
            if (argument && Object.keys(current.grades).length < catalog.length && !listedRemainder) {
              throw new Error("Use catalog ungraded, inspect the remaining cards with view, then explicitly confirm your grades.");
            }
            const reviewer = { by: options.reviewer.trim(), date: new Date().toISOString().slice(0, 10) };
            await save(finishReview(current, publishedIds, topIds, reviewer, Boolean(argument)));
            console.log(`Finished ${current.id}.`);
          }
          const remaining = ids.slice(position + 1).concat(ids.slice(0, position)).find(id => !isReviewed(lookup(id), catalog.length));
          if (remaining) { position = ids.indexOf(remaining); updateQuery(); }
          else {
            focus = null;
            console.log(`All ${ids.length} queries in this review are finished.`);
          }
        } else if (command === "status") {
          showStatus();
        } else if (["next", "prev", "goto"].includes(command)) {
          const next = command === "goto" ? ids.indexOf(argument) : position + (command === "next" ? 1 : -1);
          if (next < 0 || next >= ids.length) throw new Error("That query is outside the selected review split.");
          position = next;
          updateQuery();
        } else throw new Error("Unknown command. Enter help for the command list.");
      } catch (error) { console.error(error.message); }
      if (terminal.terminal) terminal.prompt();
    }
  } finally { terminal.close(); }
}

async function openReviewPath(requested) {
  const path = resolve(requested);
  const canonical = await realpath(defaultJudgments);
  try {
    await copyFile(canonical, path, constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const actual = await realpath(path);
  if (process.platform === "win32" ? actual.toLowerCase() === canonical.toLowerCase() : actual === canonical) {
    throw new Error("The tracked evaluation fixture is read-only. Use a separate --judgments path or the default local review file.");
  }
  return actual;
}

async function saveEvaluation(path, expected, content) {
  const lockPath = `${path}.review.lock`;
  const staged = `${path}.${randomUUID()}.tmp`;
  const lock = await open(lockPath, "wx").catch(error => {
    if (error.code === "EEXIST") throw new Error("Another review save is in progress. Try again in a moment.");
    throw error;
  });
  try {
    if (await readFile(path, "utf8") !== expected) throw new Error("The dataset changed elsewhere. Reopen the review to see the latest judgments.");
    await writeFile(staged, content, { flag: "wx" });
    await rename(staged, path);
    return content;
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
    await rm(staged, { force: true });
  }
}
