import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { krogerLocations, krogerProducts, krogerProduct } from "../src/kroger-api.js";

let originalFetch;
let originalId;
let originalSecret;
beforeEach(() => {
  originalFetch = globalThis.fetch;
  originalId = process.env.KROGER_CLIENT_ID;
  originalSecret = process.env.KROGER_CLIENT_SECRET;
  process.env.KROGER_CLIENT_ID = "test-client";
  process.env.KROGER_CLIENT_SECRET = "test-secret";
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalId === undefined) delete process.env.KROGER_CLIENT_ID;
  else process.env.KROGER_CLIENT_ID = originalId;
  if (originalSecret === undefined) delete process.env.KROGER_CLIENT_SECRET;
  else process.env.KROGER_CLIENT_SECRET = originalSecret;
});

function mockApi(body, status = 200) {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: new URL(url), options });
    return calls.length === 1
      ? Response.json({ access_token: "test-token" })
      : Response.json(body, { status });
  };
  return calls;
}

test("authenticates with client credentials and queries official locations by ZIP", async () => {
  const store = { locationId: "01400943", name: "Test store", chain: "KROGER", address: { city: "Test" } };
  const calls = mockApi({ data: [store] });
  assert.deepEqual(await krogerLocations("46037"), [store]);
  assert.equal(calls[0].url.href, "https://api.kroger.com/v1/connect/oauth2/token");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.Authorization,
    `Basic ${Buffer.from("test-client:test-secret").toString("base64")}`);
  assert.equal(calls[0].options.body, "grant_type=client_credentials&scope=product.compact");
  assert.equal(calls[1].url.origin, "https://api.kroger.com");
  assert.equal(calls[1].url.pathname, "/v1/locations");
  assert.equal(calls[1].url.searchParams.get("filter.zipCode.near"), "46037");
  assert.equal(calls[1].options.headers.Authorization, "Bearer test-token");
});

test("searches a selected store and preserves prices and missing-price behavior", async () => {
  const calls = mockApi({ data: [
    { productId: "0001111000011", description: "Goat cheese", brand: "Test", items: [{ size: "4 oz", price: { regular: 3.49, promo: 2.99 } }] },
    { description: "Unpriced cheese", items: [{ size: "6 oz" }] },
  ] });
  const products = await krogerProducts("goat cheese & herbs", "01400943");
  assert.equal(calls[1].url.pathname, "/v1/products");
  assert.equal(calls[1].url.searchParams.get("filter.term"), "goat cheese & herbs");
  assert.equal(calls[1].url.searchParams.get("filter.locationId"), "01400943");
  assert.deepEqual(products[0], { productId: "0001111000011", name: "Goat cheese", brand: "Test", size: "4 oz", price: 3.49, promoPrice: 2.99 });
  assert.equal(products[1].price, undefined);
  assert.equal(products[1].promoPrice, undefined);
});

test("refreshes the same product ID at the selected store without caching its old price", async () => {
  const first = mockApi({ data: {
    productId: "0001111000011", description: "Organic butter",
    items: [{ size: "16 oz", price: { regular: 5.49 } }],
  } });
  assert.equal((await krogerProduct("0001111000011", "01400943")).price, 5.49);
  assert.equal(first[1].url.pathname, "/v1/products/0001111000011");
  assert.equal(first[1].url.searchParams.get("filter.locationId"), "01400943");
  mockApi({ data: {
    productId: "0001111000011", description: "Organic butter",
    items: [{ size: "16 oz", price: { regular: 6.29 } }],
  } });
  assert.equal((await krogerProduct("0001111000011", "01400943")).price, 6.29);
  mockApi({}, 404);
  assert.equal(await krogerProduct("0001111000011", "01400943"), null);
  mockApi({}, 429);
  await assert.rejects(krogerProduct("0001111000011", "01400943"), /429/);
});

test("rejects invalid input and missing credentials before network access", async () => {
  globalThis.fetch = async () => { throw new Error("Unexpected network access"); };
  await assert.rejects(() => krogerLocations("invalid"), /five-digit/);
  await assert.rejects(() => krogerProducts(" ", "01400943"), /nonempty/);
  await assert.rejects(() => krogerProducts("milk", ""), /eight-digit/);
  await assert.rejects(() => krogerProduct("../other", "01400943"), /numeric productId/);
  delete process.env.KROGER_CLIENT_SECRET;
  await assert.rejects(() => krogerLocations("46037"), /KROGER_CLIENT_SECRET/);
});

test("surfaces authentication and API errors rather than returning an empty success", async () => {
  globalThis.fetch = async () => Response.json({}, { status: 401 });
  await assert.rejects(() => krogerLocations("46037"), /authentication failed \(401\)/);
  globalThis.fetch = async () => Response.json({});
  await assert.rejects(() => krogerLocations("46037"), /no access token/);
  mockApi({}, 429);
  await assert.rejects(() => krogerProducts("milk", "01400943"), /product search failed \(429\)/);
  mockApi({ error: "unexpected" });
  await assert.rejects(() => krogerLocations("46037"), /invalid data/);
  mockApi({ data: [] });
  assert.deepEqual(await krogerLocations("46037"), []);
});
