import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import {
  aldiSource, aldiStoreLabel, normalizeAldiCards, readAldiCards, readAldiSearch, verifyAldiStore,
} from "../src/aldi-browser.js";

const store = "ALDI - GRE 74 - Fishers";
const timestamp = "2026-11-23T22:00:00.000Z";
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

test("requires the exact store and In-Store mode, including when closed", () => {
  verifyAldiStore(`In-Store · open 8:30am - 8pm\n${store}`, store);
  verifyAldiStore(`In-Store · open 8:30am - 8pm${store}`, store);
  verifyAldiStore(`In-Store · closed\n${store}`, store);
  for (const label of [
    `Delivery · 5pm ${store}`,
    `Pickup · 5pm ${store}`,
    "In-Store · open 8:30am - 8pm ALDI - GRE 9 - Noblesville",
    "In-Store · open 8:30am - 8pm ALDI - GRE 174 - Fishers",
  ]) {
    assert.throws(() => verifyAldiStore(label, store), /mismatch/);
  }
});

test("extracts current and original sale prices separately and labels provenance", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <header><button>In-Store · open 8:30am - 8pm ${store}</button></header>
      <section role="region" aria-label='Results for "goat cheese"'>
        <div data-item-card="true">
          <a href="https://www.aldi.us/store/aldi/products/18648528-goat-cheese">
            <span>Original Price: $2.99</span>
            <span>Current price: $1.99</span><span aria-hidden="true">$199</span>
            <h3>Emporium Selection Plain Goat Cheese Log</h3>
            <div><div>4 oz</div></div>
          </a>
        </div>
      </section>`);
    verifyAldiStore(await aldiStoreLabel(page), store);
    const cards = await readAldiSearch(page, "goat cheese", store);
    const products = normalizeAldiCards(cards, store, timestamp);
    assert.deepEqual(products, [{
      name: "Emporium Selection Plain Goat Cheese Log",
      size: "4 oz",
      price: 1.99,
      originalPrice: 2.99,
      priceBasis: "package",
      priceIsEstimate: false,
      currency: "USD",
      productUrl: "https://www.aldi.us/store/aldi/products/18648528-goat-cheese",
      storeName: store,
      pricingMode: "In-Store",
      source: "aldi.us website",
      collectedAt: timestamp,
    }]);
  } finally {
    await page.close();
  }
});

test("matches lowercased search headings while keeping special characters and query boundaries literal", async () => {
  const page = await browser.newPage();
  try {
    for (const query of ["Simply Nature Organic 2% Reduced Fat Milk", "Organic Milk (2% + DHA)."]) {
      await page.setContent(`
        <header><button>In-Store · open 8:30am - 8pm${store}</button></header>
        <section role="region" aria-label='Results for "${query.toLowerCase()} extras"'>
          <div data-item-card="true"><h3>Wrong query</h3></div>
        </section>
        <section role="region" aria-label='Results for "${query.toLowerCase()}"'>
          <div data-item-card="true">
            <a href="https://www.aldi.us/store/aldi/products/123-milk">
              <span>Current price: $3.25</span>
              <h3>Selected organic milk</h3>
              <div><div>64 fl oz</div></div>
            </a>
          </div>
        </section>`);
      const cards = await readAldiSearch(page, query, store);
      assert.equal(cards.length, 1);
      assert.equal(cards[0].name, "Selected organic milk");
      assert.equal(normalizeAldiCards(cards, store, timestamp)[0].price, 3.25);
    }
  } finally { await page.close(); }
});

test("accepts only the site's explicit empty state at the verified store", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <header><button>In-Store · open 8:30am - 8pm${store}</button></header>
      <main><h1>Sorry, we don't see any items at ALDI that match "unmatched"</h1></main>`);
    assert.deepEqual(await readAldiSearch(page, "unmatched", store), []);
    assert.deepEqual(await readAldiSearch(page, "UNMATCHED", store), []);
    await page.getByRole("banner").getByRole("button").evaluate((button) => {
      button.textContent = button.textContent.replace("In-Store", "Delivery");
    });
    await assert.rejects(() => readAldiSearch(page, "unmatched", store), /mismatch/);
  } finally {
    await page.close();
  }
});

test("keeps website-estimated package prices distinct from per-pound prices", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`
      <section role="region">
        <div data-item-card="true">
          <a href="https://www.aldi.us/store/aldi/products/123-chicken">
            <span>Current price: $9.95 per package (estimated)</span>
            <h3>Boneless Skinless Chicken Breasts Family Pack, per lb</h3>
            <div><div><div>$1.99 / lb</div><div>About 5.0 lb / package</div></div></div>
          </a>
        </div>
      </section>`);
    const cards = await page.getByRole("region").evaluate(readAldiCards);
    const [product] = normalizeAldiCards(cards, store, timestamp);
    assert.equal(product.price, 9.95);
    assert.equal(product.priceBasis, "package");
    assert.equal(product.priceIsEstimate, true);
    assert.equal(product.unitPrice, 1.99);
    assert.equal(product.unitPriceUnit, "lb");
    assert.equal(product.size, "About 5.0 lb / package");
  } finally {
    await page.close();
  }
});

test("preserves per-weight prices and refuses missing or malformed data", () => {
  const card = {
    name: "Chicken", size: "approx. 2 lb", priceText: "Current price: $2.49 / lb",
    productUrl: "https://www.aldi.us/store/aldi/products/123-chicken",
  };
  assert.equal(normalizeAldiCards([card], store, timestamp)[0].priceBasis, "lb");
  assert.throws(() => normalizeAldiCards([], store, timestamp), /no readable/);
  for (const invalid of [
    { ...card, priceText: undefined },
    { ...card, priceText: "Current price: $249" },
    { ...card, size: "" },
    { ...card, unitPriceText: "$1.99 / unknown" },
    { ...card, productUrl: "https://example.com/product" },
  ]) {
    assert.throws(() => normalizeAldiCards([invalid], store, timestamp));
  }
});

test("keeps off/provider configuration explicit and rejects invalid settings", () => {
  const original = { source: process.env.ALDI_SOURCE, url: process.env.ALDI_API_URL };
  try {
    process.env.ALDI_SOURCE = "off";
    assert.equal(aldiSource(), "off");
    process.env.ALDI_SOURCE = "provider";
    delete process.env.ALDI_API_URL;
    assert.throws(() => aldiSource(), /ALDI_API_URL/);
    process.env.ALDI_API_URL = "https://example.com";
    assert.equal(aldiSource(), "provider");
    delete process.env.ALDI_SOURCE;
    assert.equal(aldiSource(), "provider");
    process.env.ALDI_SOURCE = "typo";
    assert.throws(() => aldiSource(), /must be/);
  } finally {
    if (original.source === undefined) delete process.env.ALDI_SOURCE;
    else process.env.ALDI_SOURCE = original.source;
    if (original.url === undefined) delete process.env.ALDI_API_URL;
    else process.env.ALDI_API_URL = original.url;
  }
});
