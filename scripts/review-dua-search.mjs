import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { stdin, stdout } from "node:process";
import { checkEvaluation, grades, isReviewed } from "./dua-search-metrics.mjs";
import { finishReview, gradeCards } from "./dua-search-review-state.mjs";
import {
  defaultJudgments, openEvaluation, openEvaluationSearch, publishedDuas, publishedIds, searchModes, selectQueries,
} from "./dua-search-eval-support.mjs";

const { values: options } = parseArgs({ options: {
  judgments: { type: "string" },
  split: { type: "string", default: "development" },
  reviewer: { type: "string" },
  help: { type: "boolean" },
} });

const help = [
  "r/p/i 3, 12   Grade those catalog numbers relevant, partially relevant, or irrelevant",
  "clear 3       Clear a judgment; show refreshes the three top-five lists",
  "view 3        Read a card’s Arabic, English, context, and source",
  "catalog       List the full published catalog with sources and grades",
  "catalog outside | missing | ungraded   List outside the pooled top five, absent from all rankings, or ungraded",
  "find words    Find catalog text, regardless of the ranking",
  "finish        Confirm a query after grading the entire catalog",
  "finish rest-irrelevant   After inspecting the remainder, explicitly grade all unmarked cards irrelevant and finish",
  "next | prev | goto qNN | status | help | quit",
].join("\n");

if (options.help || !options.reviewer?.trim()) {
  console.log('npm.cmd run search:review -- --reviewer "Your initials" [--split development|holdout|all] [--judgments path]');
  process.exitCode = options.help ? 0 : 1;
} else {
  await review();
}

async function review() {
  const path = options.judgments ?? defaultJudgments;
  let { data, original } = await openEvaluation(path);
  const ids = selectQueries(data, options.split).map(query => query.id);
  const catalog = [...publishedDuas].sort((a, b) => a.id.localeCompare(b.id, "en"));
  const numberById = new Map(catalog.map((dua, index) => [dua.id, index + 1]));
  const { rank } = await openEvaluationSearch();
  const target = ids.findIndex(id => !isReviewed(lookup(id), catalog.length));
  let position = Math.max(0, target);
  let rankings;
  let topIds;

  function lookup(id) { return data.queries.find(query => query.id === id); }

  function updateQuery(display = true) {
    const { query } = lookup(ids[position]);
    rankings = Object.fromEntries(searchModes.map(mode => [mode, rank(query, mode).map(result => result.dua.id)]));
    topIds = [...new Set(searchModes.flatMap(mode => rankings[mode].slice(0, 5)))];
    if (display) show();
  }

  function cardLine(id) {
    const number = numberById.get(id);
    const dua = catalog[number - 1];
    const grade = lookup(ids[position]).grades[id];
    return `#${number} ${dua.title} [${grades[grade] ?? "ungraded"}] · ${dua.reference} · ${dua.url}`;
  }

  function show() {
    const { id, query, group, split, grades, review } = lookup(ids[position]);
    console.log(`\n${id} · ${position + 1}/${ids.length} · ${split} · ${group}\n${query}`);
    console.log(`${Object.keys(grades).length}/${catalog.length} graded${review ? ` · finished by ${review.by} on ${review.date}` : ""}`);
    for (const mode of searchModes) {
      const top = rankings[mode].slice(0, 5);
      console.log(`\n${mode}: ${top.length ? "" : "no results"}`);
      top.forEach((id, index) => console.log(`  ${index + 1}. ${cardLine(id)}`));
    }
  }

  async function save(query) {
    const next = { ...data, queries: data.queries.map(previous => previous.id === query.id ? query : previous) };
    checkEvaluation(next, publishedIds);
    const nextText = `{"schemaVersion":2,"queries":[\n${next.queries.map(record => "  " + JSON.stringify(record)).join(",\n")}\n]}\n`;
    original = await saveEvaluation(path, original, nextText);
    data = next;
  }

  function selectedCards(argument) {
    if (!/^\d+(?:[\s,]+\d+)*$/.test(argument)) throw new Error("Enter catalog numbers, for example r 3, 12.");
    const selected = argument.split(/[\s,]+/).map(number => catalog[Number(number) - 1]);
    if (selected.some(dua => !dua)) throw new Error(`Catalog numbers run from 1 to ${catalog.length}.`);
    return selected;
  }

  function listCatalog(command, argument) {
    const currentGrades = lookup(ids[position]).grades;
    const retrieved = new Set(Object.values(rankings).flat());
    if (command === "catalog" && !["", "outside", "missing", "ungraded"].includes(argument)) {
      throw new Error("Use catalog, catalog outside, catalog missing, catalog ungraded, or find words.");
    }
    const needle = argument.toLowerCase();
    const cards = catalog.filter(dua => {
      if (command === "find") return [dua.title, dua.reference, dua.translation, dua.context, dua.arabic].join(" ").toLowerCase().includes(needle);
      if (argument === "outside") return !topIds.includes(dua.id);
      if (argument === "missing") return !retrieved.has(dua.id);
      if (argument === "ungraded") return !Object.hasOwn(currentGrades, dua.id);
      return true;
    });
    for (const dua of cards) console.log(`${cardLine(dua.id)}${topIds.includes(dua.id) ? "" : " · outside top five"}`);
    console.log(`${cards.length} catalog entries shown.`);
  }

  console.log(`Judgments are saved to ${path}.\n${help}`);
  updateQuery();
  const terminal = createInterface({ input: stdin, output: stdout, terminal: Boolean(stdin.isTTY && stdout.isTTY), prompt: "review> " });
  try {
    if (terminal.terminal) terminal.prompt();
    for await (const line of terminal) {
      const [, command = "", argument = ""] = line.trim().match(/^(\S+)(?:\s+(.*))?$/) ?? [];
      const current = lookup(ids[position]);
      try {
        if (command === "quit") break;
        if (command === "help") console.log(help);
        else if (command === "show" || !command) show();
        else if (command === "catalog" || command === "find") listCatalog(command, argument);
        else if (command === "view") {
          for (const dua of selectedCards(argument)) {
            console.log(`\n${cardLine(dua.id)}\n${dua.arabic ?? ""}\n${dua.translation}\n${dua.context}`);
          }
        } else if (["r", "p", "i", "clear"].includes(command)) {
          const grade = { r: 2, p: 1, i: 0, clear: null }[command];
          await save(gradeCards(current, selectedCards(argument).map(dua => dua.id), grade));
          console.log(`Saved. ${Object.keys(lookup(current.id).grades).length}/${catalog.length} catalog entries graded for ${current.id}.`);
        } else if (command === "finish") {
          if (argument && argument !== "rest-irrelevant") throw new Error("Use finish or finish rest-irrelevant.");
          const reviewer = { by: options.reviewer.trim(), date: new Date().toISOString().slice(0, 10) };
          await save(finishReview(current, publishedIds, topIds, reviewer, argument === "rest-irrelevant"));
          console.log(`Finished ${current.id}.`);
          const remaining = ids.slice(position + 1).concat(ids.slice(0, position)).find(id => !isReviewed(lookup(id), catalog.length));
          if (remaining) { position = ids.indexOf(remaining); updateQuery(); }
          else console.log(`All ${ids.length} queries in this review are finished.`);
        } else if (command === "status") {
          const finished = ids.filter(id => isReviewed(lookup(id), catalog.length));
          console.log(`${finished.length}/${ids.length} finished: ${finished.join(", ") || "none"}.`);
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
