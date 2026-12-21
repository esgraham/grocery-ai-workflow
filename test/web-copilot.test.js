import assert from "node:assert/strict";
import { test } from "node:test";
import { CopilotClient } from "@github/copilot-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { createCopilotChat } from "../src/web-copilot.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readKrogerStore } from "../src/kroger-store.js";
import { preferenceKey } from "../src/product-preferences.js";

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "grocery-chat-store-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previousPath = process.env.COPILOT_CLI_PATH;
  process.env.COPILOT_CLI_PATH = process.execPath;
  t.after(() => {
    if (previousPath === undefined) delete process.env.COPILOT_CLI_PATH;
    else process.env.COPILOT_CLI_PATH = previousPath;
  });
  const runtime = { connections: 0, config: null, krogerStoreFile: join(directory, "store.json") };
  t.mock.method(CopilotClient.prototype, "start", async () => {});
  t.mock.method(CopilotClient.prototype, "getAuthStatus", async () => ({ isAuthenticated: true }));
  t.mock.method(CopilotClient.prototype, "stop", async () => {});
  t.mock.method(CopilotClient.prototype, "createSession", async (options) => {
    runtime.config = options;
    return {
      on() { return () => {}; },
      async sendAndWait() { return { data: { content: "Test response" } }; },
      async disconnect() {},
    };
  });
  t.mock.method(Client.prototype, "connect", async () => { runtime.connections++; });
  t.mock.method(Client.prototype, "listTools", async () => ({
    tools: [{ name: "test_lookup", inputSchema: { type: "object", properties: {} } }],
  }));
  t.mock.method(Client.prototype, "close", async () => {});
  return runtime;
}

test("price testing excludes the AnyList connection and tools while normal mode preserves them", async (t) => {
  const runtime = await setup(t);
  for (const priceTestMode of [true, false]) {
    runtime.connections = 0;
    const stages = [];
    const chat = createCopilotChat(async () => { throw new Error("No approval expected"); },
      (update) => stages.push(update.stage), { priceTestMode, krogerStoreFile: runtime.krogerStoreFile });
    try {
      await chat.send("Compare test groceries");
      const config = runtime.config;
      assert.equal(runtime.connections, priceTestMode ? 1 : 2);
      assert.equal(stages.includes("Connecting to anylist tools"), !priceTestMode);
      assert.equal(config.tools.some((tool) => tool.name.startsWith("anylist_")), !priceTestMode);
      assert.equal(config.availableTools.some((name) => name.startsWith("custom:anylist_")), !priceTestMode);
      assert.equal(config.systemMessage.content.includes("PRICE TEST MODE:"), priceTestMode);
    } finally {
      await chat.close();
    }
  }
});

test("direct AnyList export requires exact approval, preserves tool errors, and never connects in price mode", async (t) => {
  const runtime = await setup(t);
  const items = [{ name: "Butter", quantity: 1, notes: "Buy at Kroger; $3.00" }];
  let approved = false;
  let writes = 0;
  let fail = false;
  t.mock.method(Client.prototype, "callTool", async request => {
    writes++;
    assert.deepEqual(request, { name: "shopping", arguments: {
      action: "add_items", list_name: "Groceries", items, skip_existing: true,
    } });
    return { isError: fail, content: [{ type: "text", text: fail ? "Added 0 of 1: unavailable" : "Added 1 of 1" }] };
  });
  const chat = createCopilotChat(async question => {
    assert.deepEqual(JSON.parse(question.details), { action: "add_items", list_name: "Groceries", items, skip_existing: true });
    return { approved };
  }, () => {}, { krogerStoreFile: runtime.krogerStoreFile });
  let attempted = 0;
  try {
    assert.match(await chat.exportShoppingList("Groceries", items, async () => attempted++), /cancelled/);
    assert.equal(runtime.connections, 0);
    approved = true;
    assert.equal(await chat.exportShoppingList("Groceries", items, async () => attempted++), "Added 1 of 1");
    fail = true;
    await assert.rejects(chat.exportShoppingList("Groceries", items, async () => attempted++), /Added 0 of 1/);
    assert.equal(writes, 2);
    assert.equal(attempted, 2);
    assert.equal(runtime.connections, 1);
  } finally { await chat.close(); }
  const prices = createCopilotChat(() => assert.fail("No approval or connection allowed"), () => {}, { priceTestMode: true });
  await assert.rejects(prices.exportShoppingList("Groceries", items, async () => {}), /disconnected/);
  assert.equal(runtime.connections, 1);
  await prices.close();
});

test("saves stores from search results without extra approval and reloads them in a new chat", async (t) => {
  const runtime = await setup(t);
  const store = { locationId: "01234567", name: "Synthetic Kroger" };
  t.mock.method(Client.prototype, "listTools", async () => ({
    tools: [{ name: "search_nearby_kroger_stores", inputSchema: { type: "object", properties: {} } }],
  }));
  t.mock.method(Client.prototype, "callTool", async () => ({
    content: [{ type: "text", text: JSON.stringify({ stores: [store] }) }],
  }));
  const options = { priceTestMode: true, krogerStoreFile: runtime.krogerStoreFile };
  const chat = createCopilotChat(async () => {
    throw new Error("Store selection and price reads must not request approval");
  }, () => {}, options);
  try {
    await chat.send("Select a store");
    const select = runtime.config.tools.find(tool => tool.name === "grocery_select_kroger_store");
    await assert.rejects(select.handler({ krogerLocationId: "99999999" }), /returned by/);
    assert.equal(await readKrogerStore(runtime.krogerStoreFile), null);
    await runtime.config.tools.find(tool => tool.name === "grocery_search_nearby_kroger_stores")
      .handler({ zip: "12345" });
    assert.equal((await select.handler({ krogerLocationId: store.locationId })).resultType, "success");
    assert.deepEqual(await readKrogerStore(runtime.krogerStoreFile), { ...store, zip: "12345" });
  } finally {
    await chat.close();
  }
  const restarted = createCopilotChat(async () => { throw new Error("No approval expected"); }, () => {}, options);
  try {
    await restarted.send("Compare eggs");
    assert.ok(runtime.config.systemMessage.content.includes(`"locationId":"${store.locationId}"`));
    assert.ok(runtime.config.systemMessage.content.includes('"zip":"12345"'));
    assert.ok(runtime.config.systemMessage.content.includes("without asking the user to select again"));
  } finally {
    await restarted.close();
  }
});

test("publishes actual retailer results for product selection without AnyList access", async (t) => {
  const runtime = await setup(t);
  t.mock.method(Client.prototype, "listTools", async () => ({
    tools: [{ name: "search_kroger_products", inputSchema: { type: "object", properties: {} } }],
  }));
  t.mock.method(Client.prototype, "callTool", async () => ({
    content: [{ type: "text", text: JSON.stringify({
      krogerLocationId: "01234567", collectedAt: "2026-12-04T20:00:00.000Z",
      products: [{ productId: "0001111000011", name: "Organic butter", size: "16 oz", price: 5.49 }],
    }) }],
  }));
  const updates = [];
  const chat = createCopilotChat(async () => { throw new Error("No approval expected"); },
    update => updates.push(update), { priceTestMode: true, krogerStoreFile: runtime.krogerStoreFile });
  try {
    await chat.send("Compare butter");
    await runtime.config.tools.find(tool => tool.name === "grocery_search_kroger_products")
      .handler({ query: "butter", krogerLocationId: "01234567" });
    const group = updates.find(update => update.productGroups).productGroups[0];
    assert.equal(group.item, "butter");
    assert.equal(group.storeId, "01234567");
    assert.equal(group.products[0].identity, "0001111000011");
    assert.equal(group.products[0].price, 5.49);
    assert.equal(runtime.connections, 1);
  } finally {
    await chat.close();
  }
});

test("refines products directly without Copilot, approvals or AnyList, even after connections close", async (t) => {
  const runtime = await setup(t);
  const group = { store: "kroger", storeId: "01234567", item: "butter" };
  group.id = preferenceKey(group);
  const calls = [];
  t.mock.method(Client.prototype, "callTool", async call => {
    calls.push(call);
    return { content: [{ type: "text", text: JSON.stringify({
      krogerLocationId: group.storeId, collectedAt: new Date().toISOString(),
      products: [{ productId: "123", name: "Organic salted butter", price: 4.99 }],
    }) }] };
  });
  const chat = createCopilotChat(async () => { throw new Error("No approvals expected"); },
    () => {}, { priceTestMode: false, krogerStoreFile: runtime.krogerStoreFile });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const refined = await chat.searchProducts(group, "organic salted butter");
      assert.equal(refined.id, group.id);
      assert.equal(refined.item, "butter");
      assert.equal(refined.products[0].identity, "123");
      assert.equal(refined.searchQuery, "organic salted butter");
      assert.deepEqual(calls.at(-1), { name: "search_kroger_products", arguments: {
        query: "organic salted butter", preferenceItem: "butter", krogerLocationId: group.storeId,
      } });
      assert.equal(runtime.config, null);
      assert.equal(runtime.connections, attempt + 1);
      await chat.close();
    }
  } finally { await chat.close(); }
});

test("rejects ALDI store changes and retailer tool errors instead of publishing replacement choices", async (t) => {
  const runtime = await setup(t);
  const group = { store: "aldi", storeId: "Original ALDI", item: "milk" };
  group.id = preferenceKey(group);
  let fails = false;
  t.mock.method(Client.prototype, "callTool", async call => {
    assert.deepEqual(call, { name: "search_aldi_products", arguments: { query: "organic milk", preferenceItem: "milk" } });
    return fails ? { isError: true, content: [{ type: "text", text: "Store search unavailable" }] }
      : { content: [{ type: "text", text: JSON.stringify({
        storeId: "Different ALDI", products: [], collectedAt: new Date().toISOString(),
      }) }] };
  });
  const updates = [];
  const chat = createCopilotChat(async () => { throw new Error("No approvals expected"); },
    update => updates.push(update), { priceTestMode: true, krogerStoreFile: runtime.krogerStoreFile });
  try {
    await assert.rejects(chat.searchProducts(group, "organic milk"), /different store or item/);
    fails = true;
    await assert.rejects(chat.searchProducts(group, "organic milk"), /Store search unavailable/);
    assert.equal(updates.some(update => update.productGroups), false);
    assert.equal(runtime.connections, 1);
  } finally { await chat.close(); }
});
