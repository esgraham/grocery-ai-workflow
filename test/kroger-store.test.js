import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readKrogerStore, saveKrogerStore } from "../src/kroger-store.js";

async function temporaryFile(t) {
  const directory = await mkdtemp(join(tmpdir(), "grocery-store-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, "store.json");
}

test("persists a selected store and replaces it when a different store is chosen", async (t) => {
  const file = await temporaryFile(t);
  assert.equal(await readKrogerStore(file), null);
  const first = { locationId: "01234567", name: "Test Store", zip: "12345" };
  await saveKrogerStore(file, first);
  assert.deepEqual(await readKrogerStore(file), first);
  const replacement = { ...first, locationId: "07654321", name: "Other Store" };
  await saveKrogerStore(file, replacement);
  assert.deepEqual(await readKrogerStore(file), replacement);
  await assert.rejects(saveKrogerStore(file, { ...first, locationId: 1234567 }), /eight-digit/);
  assert.deepEqual(await readKrogerStore(file), replacement);
});

test("surfaces corrupt saved preferences instead of silently choosing another store", async (t) => {
  const file = await temporaryFile(t);
  await writeFile(file, "broken JSON");
  await assert.rejects(readKrogerStore(file), SyntaxError);
  await writeFile(file, JSON.stringify({ locationId: "12345678" }));
  await assert.rejects(readKrogerStore(file), /five-digit ZIP/);
});
