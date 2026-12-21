import assert from "node:assert/strict";
import { test } from "node:test";
import { createToolApproval } from "../src/web-tool-approval.js";

test("reads recipes and collections without asking for approval", async () => {
  const questions = [];
  const approval = createToolApproval(async (question) => {
    questions.push(question);
    return { approved: true };
  });
  assert.deepEqual(await Promise.all([
    approval.approve("anylist", "recipes", { action: "list" }),
    approval.approve("anylist", "recipes", { action: "get", name: "Pasta" }),
    approval.approve("anylist", "recipe_collections", { action: "list" }),
  ]), [true, true, true]);
  await approval.approve("anylist", "recipes", { action: "list" });
  assert.equal(questions.length, 0);
});

test("searches Kroger and Aldi and compares prices without asking for approval", async () => {
  const approval = createToolApproval(async () => { throw new Error("Price reads must not request approval"); });
  for (const [tool, args] of [
    ["search_nearby_kroger_stores", { zip: "12345" }],
    ["search_kroger_products", { query: "eggs", krogerLocationId: "01234567" }],
    ["search_aldi_products", { query: "eggs" }],
    ["compare_basket", { items: ["eggs", "milk"], zip: "12345", krogerLocationId: "01234567" }],
  ]) {
    assert.equal(await approval.approve("grocery", tool, args), true);
  }
});

test("read approval never approves mutations, other tools, or another server", async () => {
  let calls = 0;
  const approval = createToolApproval(async () => {
    calls++;
    return { approved: false };
  });
  await approval.approve("anylist", "recipes", { action: "list" });
  for (const [server, tool, args] of [
    ["anylist", "recipes", { action: "delete", name: "Pasta" }],
    ["anylist", "recipes", { action: "update", name: "Pasta" }],
    ["anylist", "recipe_collections", { action: "create", name: "Dinner" }],
    ["anylist", "recipes", { action: "normalize", save: true }],
    ["anylist", "shopping", { action: "list" }],
    ["other", "recipes", { action: "list" }],
    ["grocery", "select_kroger_store", { locationId: "01234567" }],
    ["grocery", "unknown_tool", {}],
    ["other", "search_kroger_products", { query: "eggs", krogerLocationId: "01234567" }],
  ]) {
    assert.equal(await approval.approve(server, tool, args), false);
  }
  assert.equal(calls, 9);
});

test("each modification requires its own approval with exact arguments", async () => {
  const questions = [];
  const approval = createToolApproval(async (question) => {
    questions.push(question);
    return { approved: questions.length === 1 };
  });
  const args = { action: "create", name: "Dinner" };
  assert.equal(await approval.approve("anylist", "recipe_collections", args), true);
  assert.equal(await approval.approve("anylist", "recipe_collections", args), false);
  assert.equal(questions.length, 2);
  assert.deepEqual(JSON.parse(questions[0].details), args);
});
