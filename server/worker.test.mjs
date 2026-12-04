// Runs the real service worker source (pwa/worker.js) in a sandbox with a fake
// ServiceWorkerGlobalScope, and fires push and notification-click events at it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

async function worker({ windows = [] } = {}) {
  const listeners = {};
  const shown = [];
  const opened = [];
  const self = {
    location: { origin: "https://ijabah.example" },
    addEventListener: (type, listener) => { listeners[type] = listener; },
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
    clients: { matchAll: async () => windows, openWindow: async (url) => { opened.push(url); }, claim: async () => {} },
  };
  const source = `const CACHE_NAME = "test"; const PRECACHE = [];\n${await readFile(new URL("../pwa/worker.js", import.meta.url), "utf8")}`;
  vm.runInNewContext(source, { self, URL, caches: {}, fetch, Response, Request });
  const fire = async (type, event) => {
    let work;
    listeners[type]({ ...event, waitUntil: (promise) => { work = promise; } });
    await work;
  };
  return { fire, shown, opened };
}

const push = (payload) => ({ data: { json: () => (typeof payload === "string" ? JSON.parse(payload) : payload) } });

test("a reminder push shows the notification with a same-origin link and a collapsing tag", async () => {
  const sw = await worker();
  await sw.fire("push", push({ title: "Ijabah", body: "A moment set aside for your du’a.", url: "/calendar?date=2026-12-03", tag: "ijabah-1" }));
  // Objects made inside the sandbox have its own Object prototype, so compare as JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(sw.shown)), [{ title: "Ijabah", options: {
    body: "A moment set aside for your du’a.", icon: "/icons/icon-192.png", badge: "/icons/icon-192.png",
    data: { url: "/calendar?date=2026-12-03" }, tag: "ijabah-1",
  } }]);
});

test("malformed or hostile pushes still show a generic reminder and never link off-site", async () => {
  const sw = await worker();
  await sw.fire("push", push("{not json"));
  await sw.fire("push", { data: null });
  await sw.fire("push", push({ title: 5, body: "", url: "https://evil.example/login" }));
  await sw.fire("push", push({ url: "//evil.example/x" }));
  for (const { title, options } of sw.shown) {
    assert.equal(title, "Ijabah");
    assert.equal(options.body, "A moment set aside for your du’a.");
    assert.equal(options.data.url, "/calendar");
    assert.equal("tag" in options, false);
  }
  assert.equal(sw.shown.length, 4);
});

test("clicking a notification focuses an open Ijabah tab, or opens one", async () => {
  const navigated = [];
  const tab = { url: "https://ijabah.example/my-duas", focus: async () => tab, navigate: async (url) => { navigated.push(url); } };
  const other = { url: "https://elsewhere.example/", focus: async () => { throw new Error("must not focus"); } };
  const sw = await worker({ windows: [other, tab] });
  let closed = false;
  await sw.fire("notificationclick", { notification: { close: () => { closed = true; }, data: { url: "/calendar?date=2026-12-03" } } });
  assert.equal(closed, true);
  assert.deepEqual(navigated, ["https://ijabah.example/calendar?date=2026-12-03"]);
  assert.deepEqual(sw.opened, []);

  const empty = await worker();
  await empty.fire("notificationclick", { notification: { close() {}, data: { url: "https://evil.example" } } });
  assert.deepEqual(empty.opened, ["https://ijabah.example/calendar"]);
});

test("precached files are served offline even when the request carries an Origin header (Vary: Origin)", async () => {
  const listeners = {};
  const calls = [];
  const cache = {
    // Mimics the Cache API: with Vary: Origin, a request with an Origin header only matches when Vary is ignored.
    match: async (request, options = {}) => {
      calls.push(options);
      return options.ignoreVary || !request.headers?.get?.("Origin") ? new Response("cached") : undefined;
    },
  };
  const self = { location: { origin: "https://ijabah.example" }, addEventListener: (type, listener) => { listeners[type] = listener; } };
  const source = `const CACHE_NAME = "test"; const PRECACHE = ["/assets/index-abc.js"];\n${await readFile(new URL("../pwa/worker.js", import.meta.url), "utf8")}`;
  const offlineFetch = async () => { throw new TypeError("Failed to fetch"); };
  vm.runInNewContext(source, { self, URL, caches: { open: async () => cache }, fetch: offlineFetch, Response, Request });
  let responded;
  const request = new Request("https://ijabah.example/assets/index-abc.js", { headers: { Origin: "https://ijabah.example" } });
  listeners.fetch({ request, respondWith: (promise) => { responded = promise; } });
  assert.equal(await (await responded).text(), "cached");
  assert.equal(calls[0].ignoreVary, true);
});
