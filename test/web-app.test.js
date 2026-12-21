import assert from "node:assert/strict";
import { test } from "node:test";
import { createWebApp } from "../src/web-app.js";
import { request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { productResultGroups } from "../src/product-results.js";
import { saveProductPreference } from "../src/product-preferences.js";
import { chromium } from "playwright";

async function start(t, factory, options) {
  const app = createWebApp(factory, options);
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const url = `http://127.0.0.1:${app.server.address().port}`;
  const home = await fetch(url);
  const cookie = home.headers.get("set-cookie").split(";")[0];
  const headers = { Cookie: cookie, Origin: url, "Content-Type": "application/json", "X-Grocery-Request": "1" };
  return {
    app, url, headers,
    state: () => fetch(`${url}/api/state`, { headers }).then((response) => response.json()),
    post: (path, body) => fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
  };
}

async function waitFor(read, predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const state = await read();
    if (predicate(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Website state did not settle.");
}

test("one-click comparison loads exact saved selections without user-entered preferences, including after reset", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "grocery-compare-selected-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "preferences.json");
  const kroger = { store: "kroger", storeId: "01234567", item: "butter" };
  const aldi = { store: "aldi", storeId: "Test ALDI", item: "milk" };
  await saveProductPreference(file, kroger, { productId: "111", name: "Organic butter", size: "16 oz", price: 99 });
  await saveProductPreference(file, aldi, {
    productUrl: "https://www.aldi.us/store/aldi/products/222-milk", name: "Whole milk", size: "1 gallon", price: 99,
  });
  const prompts = [];
  const app = await start(t, () => ({
    async send(prompt) { prompts.push(prompt); return "Compared exact selections with fresh prices"; },
    async close() {},
  }), { priceTestMode: true, productPreferencesFile: file });
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await app.post("/api/compare-selected", { preferences: [{ name: "Untrusted replacement" }] })).status, 202);
    const state = await waitFor(app.state, state => !state.busy);
    const prompt = prompts.at(-1);
    const selections = JSON.parse(prompt.split("Saved selections: ")[1]);
    assert.deepEqual(selections, state.productPreferences);
    assert.equal(selections.length, 2);
    assert.equal(selections.find(p => p.store === "kroger").identity, attempt ? "333" : "111");
    assert.equal(selections.find(p => p.store === "aldi").item, "milk");
    assert.ok(!prompt.includes("Untrusted replacement"));
    assert.ok(!prompt.includes('"price"'));
    assert.match(prompt, /fresh retailer tool results/);
    assert.match(prompt, /Do not access AnyList/);
    assert.match(prompt, /Never silently substitute/);
    assert.match(prompt, /incomplete subtotals/);
    assert.deepEqual(state.messages, [
      { role: "user", text: "Compare my selected items" },
      { role: "assistant", text: "Compared exact selections with fresh prices" },
    ]);
    assert.deepEqual(state.requests, []);
    await app.post("/api/reset", {});
    await saveProductPreference(file, kroger, { productId: "333", name: "New selected butter", size: "8 oz" });
  }
});

test("one-click comparison rejects an empty selection and does not start a conversation", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "grocery-compare-empty-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const app = await start(t, () => ({
    async send() { assert.fail("No saved products must not start a comparison"); },
    async close() {},
  }), { priceTestMode: true, productPreferencesFile: join(directory, "preferences.json") });
  const response = await app.post("/api/compare-selected", {});
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Choose and save a product first/);
  const state = await app.state();
  assert.equal(state.busy, false);
  assert.deepEqual(state.messages, []);
});

test("builds from fresh exact selections and exports only the server preview, blocking repeat exports", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "grocery-list-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "preferences.json");
  await saveProductPreference(file, { store: "kroger", storeId: "01234567", item: "butter" },
    { productId: "111", name: "Kroger butter", size: "16 oz" });
  await saveProductPreference(file, { store: "aldi", storeId: "Test ALDI", item: "butter" },
    { productUrl: "https://www.aldi.us/store/aldi/products/222-butter", name: "ALDI butter", size: "8 oz" });
  const searches = [];
  let exports = 0;
  const app = await start(t, (ask) => ({
    async searchProducts(group, query) {
      searches.push(query);
      return { ...group, checkedAt: new Date().toISOString(), products: [{
        productId: group.store === "kroger" ? group.identity : undefined,
        productUrl: group.store === "aldi" ? group.identity : undefined,
        name: group.name, size: group.size, price: group.store === "kroger" ? 3 : 2,
      }] };
    },
    async exportShoppingList(name, items, beforeWrite) {
      assert.equal(name, "Groceries");
      assert.equal(items[0].name, "Kroger butter");
      assert.match(items[0].notes, /Kroger.*01234567/);
      const decision = await ask({ kind: "tool", title: "Export?", details: JSON.stringify(items) });
      if (!decision.approved) return "Cancelled";
      await beforeWrite();
      exports++;
      return "Added 1 item";
    },
    async send() { assert.fail("Building the list does not need an AI prompt"); },
    async close() {},
  }), { productPreferencesFile: file });
  assert.equal((await app.post("/api/export-cheapest", { listName: "Groceries" })).status, 409);
  assert.equal((await app.post("/api/build-cheapest", {})).status, 202);
  let state = await waitFor(app.state, state => !state.busy);
  assert.deepEqual(searches, ["Kroger butter", "ALDI butter"]);
  assert.equal(state.groceryList.entries[0].store, "kroger");
  assert.equal((await app.post("/api/export-cheapest", { listName: "" })).status, 400);
  for (const approved of [false, true]) {
    assert.equal((await app.post("/api/export-cheapest", { listName: " Groceries ", items: ["injected"] })).status, 202);
    state = await waitFor(app.state, state => state.requests.length);
    assert.equal(exports, 0);
    assert.equal((await app.post("/api/build-cheapest", {})).status, 409);
    assert.equal((await app.post("/api/product-preference", {})).status, 409);
    await app.post("/api/answer", { id: state.requests[0].id, approved });
    state = await waitFor(app.state, state => !state.busy);
    assert.equal(Boolean(state.groceryList.exportAttempted), approved);
  }
  assert.equal(exports, 1);
  assert.equal((await app.post("/api/export-cheapest", { listName: "Groceries" })).status, 409);
  await app.post("/api/reset", {});
  assert.equal((await app.state()).groceryList, null);
});

test("list building requires selections and price testing blocks AnyList exports", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "grocery-list-empty-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const app = await start(t, () => ({
    async exportShoppingList() { assert.fail("Must not access AnyList"); },
    async close() {},
  }), { priceTestMode: true, productPreferencesFile: join(directory, "preferences.json") });
  assert.equal((await app.post("/api/build-cheapest", {})).status, 409);
  const response = await app.post("/api/export-cheapest", { listName: "Groceries" });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /disconnected/);
  assert.equal((await app.state()).busy, false);
});

test("website builds a unit-price list and shows an explicit approval before export", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "grocery-list-browser-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "preferences.json");
  await saveProductPreference(file, { store: "kroger", storeId: "01234567", item: "butter" },
    { productId: "111", name: "Kroger butter", size: "1 lb" });
  await saveProductPreference(file, { store: "aldi", storeId: "Test ALDI", item: "butter" },
    { productUrl: "https://www.aldi.us/store/aldi/products/222-butter", name: "ALDI butter", size: "8 oz" });
  let writes = 0;
  const app = await start(t, (ask) => ({
    async searchProducts(group) {
      return { ...group, checkedAt: new Date().toISOString(), products: [{
        productId: group.store === "kroger" ? group.identity : undefined,
        productUrl: group.store === "aldi" ? group.identity : undefined,
        identity: group.identity, name: group.name, size: group.size, price: group.store === "kroger" ? 4 : 2,
        ...(group.store === "kroger" ? {
          promoPrice: 3,
          couponOffers: {
            status: "checked", checkedAt: new Date().toISOString(), productId: group.identity,
            displayedPrice: 3, specialPrice: false, coverage: "Product-page offers only.",
            offers: [{
              id: "1", title: "Save $1.00 on two butters", clipped: true,
              terms: "When You Buy TWO (2) butters. In-store only.",
              expiration: "Exp. Dec. 15", url: "https://www.kroger.com/savings/c/123",
            }],
          },
        } : {}),
      }] };
    },
    async exportShoppingList(name, items, beforeWrite) {
      const decision = await ask({ kind: "tool", title: "Run anylist: shopping?", details: JSON.stringify({ list_name: name, items }) });
      if (!decision.approved) return "Cancelled";
      await beforeWrite();
      writes++;
      return "Added 1 of 1 items";
    },
    async close() {},
  }), { productPreferencesFile: file });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(app.url);
  assert.equal(await page.getByRole("button", { name: "Search Aldi", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Find Kroger stores", exact: true }).count(), 0);
  assert.equal(await page.getByRole("button", { name: "Compare my selected items", exact: true }).isVisible(), true);
  await page.getByRole("button", { name: "Build cheapest grocery list", exact: true }).click();
  const preview = page.getByRole("region", { name: "Cheapest grocery list", exact: true });
  await preview.waitFor();
  assert.match(await preview.locator("#grocery-list-items").innerText(), /Kroger butter.*\$3.00 per package.*0.1875 \/ oz/);
  assert.match(await preview.locator("#grocery-list-items").innerText(), /Sale \$3.00 \(regular \$4.00\)/);
  assert.match(await preview.locator("#grocery-list-items").innerText(), /Clipped: Save \$1.00 on two butters.*not deducted/);
  assert.match(await preview.locator("#grocery-list-items").innerText(), /ALDI: Coupons: not_checked/);
  await page.getByLabel("Existing AnyList list name").fill("Groceries");
  await page.getByRole("button", { name: "Review and add to AnyList" }).click();
  const allow = page.getByRole("button", { name: "Allow once" });
  await allow.waitFor();
  assert.equal(writes, 0);
  assert.match(await page.locator("#requests").innerText(), /Kroger butter/);
  assert.match(await page.locator("#requests").innerText(), /Terms: When You Buy TWO/);
  await allow.click();
  await page.getByText("Added 1 of 1 items", { exact: true }).first().waitFor();
  assert.equal(writes, 1);
  assert.equal(await page.getByRole("button", { name: "Review and add to AnyList" }).isDisabled(), true);
  assert.deepEqual(errors, []);
});

test("price testing stays enabled after resetting the conversation", async (t) => {
  const configurations = [];
  const app = await start(t, (_ask, _report, options) => {
    configurations.push(options);
    return { async send() { return "Test prices"; }, async close() {} };
  }, { priceTestMode: true });
  assert.equal((await app.state()).priceTestMode, true);
  assert.equal((await app.post("/api/reset", {})).status, 200);
  assert.equal((await app.state()).priceTestMode, true);
  assert.deepEqual(configurations, [{ priceTestMode: true }, { priceTestMode: true }]);
});

test("saves only actual product choices, retaining preferences but not old prices across new chats", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "grocery-product-api-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const options = { priceTestMode: true, productPreferencesFile: join(directory, "preferences.json") };
  const groups = productResultGroups("search_kroger_products", { query: "butter" }, {
    krogerLocationId: "01234567", collectedAt: "2026-12-04T20:00:00.000Z",
    products: [{ productId: "0001111000011", name: "Organic butter", size: "16 oz", price: 5.49 }],
  });

  const app = await start(t, (_ask, report) => ({
    async send() { report({ productGroups: groups }); return "Fresh test results"; },
    async close() {},
  }), options);
  assert.equal((await app.post("/api/product-preference", { groupId: groups[0].id, identity: "0001111000011" })).status, 409);
  await app.post("/api/chat", { prompt: "Compare butter" });
  await waitFor(app.state, state => !state.busy);
  assert.equal((await app.post("/api/product-preference", { groupId: groups[0].id, identity: "99999999" })).status, 400);
  assert.equal((await app.post("/api/product-preference", { groupId: groups[0].id, identity: "0001111000011" })).status, 200);
  const chosen = await app.state();
  assert.equal(chosen.productPreferences[0].name, "Organic butter");
  assert.equal(chosen.productPreferences[0].price, undefined);
  assert.equal(chosen.productGroups[0].products[0].price, 5.49);
  await app.post("/api/reset", {});
  const reset = await app.state();
  assert.equal(reset.productPreferences.length, 1);
  assert.deepEqual(reset.productGroups, []);
  const restarted = await start(t, () => ({ async send() { return "No search"; }, async close() {} }), options);
  const restored = await restarted.state();
  assert.equal(restored.productPreferences[0].identity, "0001111000011");
  assert.deepEqual(restored.productGroups, []);
});

test("refines only the chosen group, saves under its original item, and preserves choices on failures", async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "grocery-refinement-test-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const groups = productResultGroups("compare_basket", {}, {
      stores: { krogerLocationId: "01234567" },
      comparisons: [{
        item: "butter", collectedAt: new Date().toISOString(), aldiStoreId: "Test ALDI",
        kroger: [{ productId: "111", name: "Regular butter", price: 3 }],
        aldi: [{ productUrl: "https://www.aldi.us/store/aldi/products/111-butter", name: "ALDI butter", price: 2 }],
      }],
    });
    let release;
    let calls = 0;
    const app = await start(t, (_ask, report) => ({
      async send() { report({ productGroups: groups }); return "Initial choices"; },
      async searchProducts(group, query) {
        calls++;
        assert.equal(group.id, groups[0].id);
        if (query === "fail") throw new Error("Retailer unavailable");
        if (query === "wrong store") return { ...group, storeId: "99999999" };
        if (query === "hold") await new Promise(resolve => { release = resolve; });
        return { ...group, searchQuery: query, checkedAt: new Date().toISOString(),
          products: query === "empty" ? [] : [{ productId: "222", identity: "222", name: "Organic butter", price: 5 }] };
      },
      async close() {},
    }), { priceTestMode: true, productPreferencesFile: join(directory, "preferences.json") });
    const search = query => app.post("/api/product-search", { groupId: groups[0].id, query });
    assert.equal((await search("organic")).status, 409);
    await app.post("/api/chat", { prompt: "Compare butter" });
    await waitFor(app.state, state => !state.busy);
    assert.equal((await app.post("/api/product-search", { groupId: "unknown", query: "organic" })).status, 409);
    for (const query of [" ", "x".repeat(201), null]) assert.equal((await search(query)).status, 400);
    assert.equal(calls, 0);
    assert.equal((await search(" organic butter ")).status, 200);
    let state = await app.state();
    assert.equal(state.productGroups[0].searchQuery, "organic butter");
    assert.deepEqual(state.productGroups[1], groups[1]);
    assert.equal((await app.post("/api/product-preference", { groupId: groups[0].id, identity: "222" })).status, 200);
    state = await app.state();
    assert.equal(state.productPreferences[0].item, "butter");
    assert.equal(state.productPreferences[0].price, undefined);
    const before = state;
    for (const query of ["fail", "wrong store"]) {
      assert.equal((await search(query)).status, 502);
      state = await app.state();
      assert.equal(state.busy, false);
      assert.deepEqual(state.productGroups, before.productGroups);
      assert.deepEqual(state.productPreferences, before.productPreferences);
    }
    const pendingSearch = search("hold");
    await waitFor(app.state, state => state.busy);
    assert.equal((await search("other")).status, 409);
    assert.equal((await app.post("/api/chat", { prompt: "another" })).status, 409);
    assert.equal((await app.post("/api/compare-selected", {})).status, 409);
    assert.equal((await app.post("/api/reset", {})).status, 409);
    release();
    assert.equal((await pendingSearch).status, 200);
    assert.equal((await search("empty")).status, 200);
    state = await app.state();
    assert.deepEqual(state.productGroups[0].products, []);
    assert.match(state.stage, /No products found/);
    assert.deepEqual(state.productPreferences, before.productPreferences);
    assert.equal(state.messages.length, 2);
});

test("chat waits for approval, blocks overlapping prompts and preserves conversation", async (t) => {
  let approved = false;
  const app = await start(t, (ask) => ({
    async send(prompt) {
      const answer = await ask({ kind: "tool", title: "Change list?", details: '{"action":"add","item":"milk"}' });
      approved = answer.approved;
      return `Result for ${prompt}: ${approved ? "allowed" : "denied"}`;
    },
    async close() {},
  }));
  assert.equal((await app.post("/api/chat", { prompt: "add milk" })).status, 202);
  const waiting = await waitFor(app.state, (state) => state.requests.length === 1);
  assert.equal(approved, false);
  assert.equal((await app.post("/api/chat", { prompt: "another" })).status, 409);
  assert.equal((await app.post("/api/reset", {})).status, 409);
  assert.equal((await app.post("/api/answer", { id: waiting.requests[0].id, approved: true })).status, 200);
  const done = await waitFor(app.state, (state) => !state.busy);
  assert.equal(approved, true);
  assert.deepEqual(done.messages, [
    { role: "user", text: "add milk" }, { role: "assistant", text: "Result for add milk: allowed" },
  ]);
  assert.equal((await app.post("/api/answer", { id: waiting.requests[0].id, approved: true })).status, 409);
  await app.post("/api/reset", {});
  assert.deepEqual((await app.state()).messages, []);
});

test("denials and follow-up questions reach the runner without implicit approval", async (t) => {
  const app = await start(t, (ask) => ({
    async send() {
      const decision = await ask({ kind: "tool", title: "Write?", details: "changes" });
      assert.equal(decision.approved, false);
      const answer = await ask({ kind: "question", title: "Which ZIP?", choices: ["46037"] });
      return answer.text;
    },
    async close() {},
  }));
  await app.post("/api/chat", { prompt: "search" });
  let state = await waitFor(app.state, (state) => state.requests[0]?.kind === "tool");
  assert.equal((await app.post("/api/answer", { id: state.requests[0].id, approved: "yes" })).status, 400);
  await app.post("/api/answer", { id: state.requests[0].id, approved: false });
  state = await waitFor(app.state, (state) => state.requests[0]?.kind === "question");
  assert.equal((await app.post("/api/answer", { id: state.requests[0].id, text: "" })).status, 400);
  await app.post("/api/answer", { id: state.requests[0].id, text: "46037" });
  const done = await waitFor(app.state, (state) => !state.busy);
  assert.equal(done.messages.at(-1).text, "46037");
});

test("rejects cross-origin, missing-cookie, invalid prompts and arbitrary file paths", async (t) => {
  const app = await start(t, () => ({ async send() { throw new Error("Should not run"); }, async close() {} }));
  assert.equal((await fetch(`${app.url}/api/state`)).status, 403);
  const attack = await fetch(`${app.url}/api/chat`, {
    method: "POST", headers: { ...app.headers, Origin: "https://example.com" }, body: '{"prompt":"write"}',
  });
  assert.equal(attack.status, 403);
  assert.equal((await app.post("/api/chat", { prompt: "" })).status, 400);
  assert.equal((await app.post("/api/chat", { prompt: "x".repeat(8001) })).status, 400);
  assert.equal((await fetch(`${app.url}/.env`, { headers: app.headers })).status, 404);
  const wrongHost = await new Promise((resolve, reject) => {
    const req = request(`${app.url}/api/state`, { headers: { ...app.headers, Host: "evil.example" } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(wrongHost, 403);
  assert.equal((await fetch(app.url)).headers.get("content-security-policy").includes("frame-ancestors 'none'"), true);
});

test("surfaces runner failures without leaving the chat busy", async (t) => {
  const app = await start(t, () => ({
    async send() { throw new Error("Copilot is not signed in."); }, async close() {},
  }));
  await app.post("/api/chat", { prompt: "hello" });
  const state = await waitFor(app.state, (state) => !state.busy);
  assert.deepEqual(state.messages.at(-1), { role: "error", text: "Request failed: Copilot is not signed in." });
  assert.equal(state.stage, "Request failed; see the error in the conversation");
});

test("exposes startup stages, streamed response and tool activity before completion", async (t) => {
  const app = await start(t, (ask, report) => ({
    async send() {
      report({ stage: "Connecting to Copilot CLI" });
      report({ stage: "Waiting for Copilot's response" });
      report({ liveText: "I will review your recipes first." });
      const decision = await ask({ kind: "tool", title: "Read recipes?", details: '{"action":"list"}' });
      report({ stage: decision.approved ? "Running anylist / recipes" : "Denied: anylist / recipes" });
      return "No recipes changed.";
    },
    async close() {},
  }));
  await app.post("/api/chat", { prompt: "review recipes" });
  const waiting = await waitFor(app.state, (state) => state.requests.length === 1);
  assert.equal(waiting.stage, "Waiting for your approval");
  assert.equal(waiting.liveText, "I will review your recipes first.");
  assert(Number.isFinite(Date.parse(waiting.startedAt)));
  assert(Number.isFinite(Date.parse(waiting.updatedAt)));
  assert(waiting.activity.some((event) => event.text === "Connecting to Copilot CLI"));
  await app.post("/api/answer", { id: waiting.requests[0].id, approved: false });
  const done = await waitFor(app.state, (state) => !state.busy);
  assert.equal(done.stage, "Finished");
  assert.equal(done.liveText, "");
  assert(done.activity.some((event) => event.text === "Denied: anylist / recipes"));
  await app.post("/api/reset", {});
  const reset = await app.state();
  assert.equal(reset.stage, "Ready");
  assert.equal(reset.startedAt, null);
  assert.deepEqual(reset.activity, []);
});
