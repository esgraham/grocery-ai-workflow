import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { chromium } from "playwright";
import {
  includePreferredCoupons, KrogerCouponError, krogerOnlyStorageState,
  readKrogerProductCoupons, verifyKrogerCouponStore,
} from "../src/kroger-coupons.js";
import { productPricing, pricingNotes } from "../src/product-pricing.js";
import { buildCheapestList, anylistItems } from "../src/cheapest-list.js";

const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function couponProduct(now = new Date()) {
  const start = new Date(now.getTime() - 3 * 86400000);
  const end = new Date(now.getTime() + 3 * 86400000);
  return {
    productId: "111", name: "Kroger butter", price: 5, promoPrice: 4, size: "16 oz",
    couponOffers: {
      status: "checked", checkedAt: now.toISOString(), productId: "111", displayedPrice: 4,
      specialPrice: false, coverage: "Exact-product offers, not an exhaustive basket search.",
      offers: [{
        id: "1", title: "Save $1.00 on butter", clipped: true,
        terms: `When You Buy ONE (1) Butter (16 oz). Download and redeem the coupon from ${months[start.getUTCMonth()]} ${start.getUTCDate()}-${months[end.getUTCMonth()]} ${end.getUTCDate()} only. Use up to 5 times per transaction in unlimited transactions, while supplies last. Limit of one coupon per household. Digital Coupons and paper coupons may not be combined on the purchase of a single item. Specially marked items, such as Clearance or Manager’s Specials may not be eligible for Digital Coupons.`,
        expiration: `Exp. ${months[end.getUTCMonth()].slice(0, 3)}. ${end.getUTCDate()}`,
        url: "https://www.kroger.com/savings/c/123",
      }],
    },
  };
}

test("includes sales and one verified clipped single-item coupon, never stacks", () => {
  const now = new Date("2026-12-12T18:00:00Z");
  const product = couponProduct(now);
  let pricing = productPricing(product, now);
  assert.equal(pricing.regularPrice, 5);
  assert.equal(pricing.priceBeforeCoupons, 4);
  assert.equal(pricing.saleSavings, 1);
  assert.equal(pricing.price, 3);
  assert.equal(pricing.appliedCoupon.id, "1");
  product.couponOffers.offers.push({ ...product.couponOffers.offers[0], id: "2", title: "Save $1.50 on butter" });
  pricing = productPricing(product, now);
  assert.equal(pricing.price, 2.5);
  assert.equal(pricing.appliedCoupon.id, "2");
  assert.match(pricingNotes(pricing).join("\n"), /Not stacked/);
  assert.equal(productPricing({ price: 1.99, originalPrice: 2.99 }).saleSavings, 1);
  assert.equal(productPricing({ price: 4, promoPrice: 0 }).price, 4);
});

test("keeps unclipped, conditional, stale, expired, different-product and non-dollar offers out of the price", () => {
  const now = new Date("2026-12-12T18:00:00Z");
  for (const change of [
    p => { p.couponOffers.offers[0].clipped = false; },
    p => { p.couponOffers.offers[0].terms = p.couponOffers.offers[0].terms.replace("ONE (1)", "TWO (2)"); },
    p => { p.couponOffers.offers[0].terms += " Pickup and delivery only."; },
    p => { p.couponOffers.offers[0].terms += " Requires a $50 basket."; },
    p => { p.couponOffers.offers[0].title = "Earn 4X Points"; },
    p => { p.couponOffers.offers[0].expiration = "Exp. Dec. 1"; },
    p => { p.couponOffers.status = "unavailable"; },
    p => { p.couponOffers.productId = "222"; },
    p => { p.couponOffers.checkedAt = "2026-12-01T18:00:00Z"; },
    p => { p.couponOffers.displayedPrice = 3.99; },
    p => { p.couponOffers.specialPrice = true; },
    p => { p.priceBasis = "lb"; },
    p => { p.couponOffers.offers[0].title = "Save $4.00 on butter"; },
  ]) {
    const product = couponProduct(now);
    change(product);
    const pricing = productPricing(product, now);
    assert.equal(pricing.price, 4, JSON.stringify(product.couponOffers));
    assert.equal(pricing.appliedCoupon, null);
    assert.ok(pricing.couponOffers[0].condition);
  }
  const product = couponProduct(now);
  assert.equal(productPricing(product, new Date("2026-12-16T18:00:00Z")).price, 4);
  const newYear = new Date("2026-12-31T18:00:00Z");
  assert.equal(productPricing(couponProduct(newYear), newYear).price, 3);
});

test("a coupon can change the best-value store and its terms survive preview and AnyList notes", () => {
  const product = couponProduct();
  const preferences = [
    { store: "kroger", storeId: "01234567", item: "butter", identity: "111" },
    { store: "aldi", storeId: "Test ALDI", item: "butter", identity: "https://www.aldi.us/store/aldi/products/222-butter" },
  ];
  const groups = preferences.map((preference, index) => ({
    ...preference, checkedAt: new Date().toISOString(),
    products: [index ? { name: "ALDI butter", size: "16 oz", price: 3.5, productUrl: preference.identity } : product],
  }));
  const list = buildCheapestList(preferences, groups);
  assert.equal(list.entries[0].store, "kroger");
  assert.equal(list.entries[0].price, 3);
  assert.equal(list.entries[0].comparedPrices.length, 2);
  const notes = anylistItems(list)[0].notes;
  assert.match(notes, /Sale: \$4.00 \(regular \$5.00/);
  assert.match(notes, /Applied clipped coupon: Save \$1.00/);
  assert.match(notes, /Terms: When You Buy ONE/);
  product.couponOffers.offers[0].clipped = false;
  const withoutClip = buildCheapestList(preferences, groups);
  assert.equal(withoutClip.entries[0].store, "aldi");
  assert.equal(withoutClip.entries[0].comparedPrices[1].pricing.couponOffers[0].clipped, false);
});

test("coupon collection checks only the saved exact product, exposes source errors and closes the browser", async t => {
  const result = {
    preferred: { identity: "111" },
    products: [{ productId: "111", price: 4 }, { productId: "222", price: 5 }],
  };
  let closes = 0;
  const enriched = await includePreferredCoupons(result, "01234567", async id => {
    assert.equal(id, "01234567");
    return {
      async lookup(id) { assert.equal(id, "111"); return couponProduct().couponOffers; },
      async close() { closes++; },
    };
  });
  assert.equal(enriched.products[0].couponOffers.status, "checked");
  assert.equal(enriched.products[1].couponOffers.status, "not_checked");
  assert.equal(closes, 1);
  const warnings = [];
  t.mock.method(console, "error", message => warnings.push(message));
  const unavailable = await includePreferredCoupons(result, "01234567", async () => ({
    async lookup() { throw new KrogerCouponError("Sign in again"); },
    async close() { closes++; },
  }));
  assert.equal(unavailable.products[0].couponOffers.status, "unavailable");
  assert.match(unavailable.products[0].couponOffers.reason, /Sign in again/);
  assert.match(warnings[0], /Sign in again/);
  assert.equal(closes, 2);
  await assert.rejects(includePreferredCoupons(result, "01234567", async () => { throw new Error("Programming error"); }), /Programming error/);
  await includePreferredCoupons({ ...result, preferred: null }, "01234567", () => assert.fail("No product was selected"));
});

test("filters session data to Kroger origins and verifies the exact saved store and mode", () => {
  const state = {
    cookies: [{ domain: ".kroger.com", name: "example" }, { domain: "notkroger.com", name: "other" }],
    origins: [{ origin: "https://www.kroger.com", localStorage: [] }, { origin: "https://unrelated.example", localStorage: [] }],
  };
  const filtered = krogerOnlyStorageState(state);
  assert.deepEqual(filtered.cookies, [state.cookies[0]]);
  assert.deepEqual(filtered.origins, [state.origins[0]]);
  verifyKrogerCouponStore("In-Store at 116th Cumberland Road, open modal to change how you are shopping", "Kroger - 116th Cumberland Road");
  for (const label of ["Pickup at 116th Cumberland Road", "In-Store at 116th Olio Road", "In-Store at 116th Cumberland Road Annex"]) {
    assert.throws(() => verifyKrogerCouponStore(label, "Kroger - 116th Cumberland Road"), /mismatch/);
  }
});

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

test("reads exact-product coupon terms, expiry and clipping state without clicking account controls", async () => {
  const page = await browser.newPage();
  const product = couponProduct();
  const offer = product.couponOffers.offers[0];
  try {
    await page.route("**/*", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: `
      <header><button aria-label="In-Store at 116th Cumberland Road, open modal to change how you are shopping">Store</button>
      <button aria-label="Account Menu, 0 Points">Account</button></header>
      <div data-testid="product-information-container">
        <h1>Butter</h1><div data-testid="product-item-unit-price">$4.00\n$5.00\nSale: $4.00 discounted from $5.00</div>
        <div data-testid="savings-center-pdp"><div data-testid="savings-center-row-five-x-coupon">
          <input type="checkbox" data-testid="coupon-checkbox" aria-label="Coupon: Save $1.00 on butter" checked>
          <dialog><section data-testid="CouponDetails-new-content">
            <div class="CouponDetails-description-new"><p>${offer.terms.slice(0, 100)}<span aria-hidden="true">...</span><span hidden>${offer.terms.slice(100)}</span><button>Show More</button></p></div>
            <span data-testid="CouponExpiryDate-1">${offer.expiration}</span>
            <button data-qa="${offer.url}" onclick="throw new Error('Must not click')">Copy Link</button>
            <button onclick="throw new Error('Must not unclip')">Unclip</button>
          </section></dialog>
        </div></div>
      </div>` }));
    await page.goto("https://www.kroger.com/p/item/111");
    const collected = await readKrogerProductCoupons(page, "111", "Kroger - 116th Cumberland Road");
    assert.equal(collected.status, "checked");
    assert.equal(collected.productId, "111");
    assert.equal(collected.displayedPrice, 4);
    assert.equal(collected.specialPrice, false);
    assert.deepEqual(collected.offers[0], offer);
    assert.equal(productPricing({ ...product, couponOffers: collected }).price, 3);
    assert.equal(await page.getByRole("checkbox").isChecked(), true);
    await assert.rejects(readKrogerProductCoupons(page, "222", "Kroger - 116th Cumberland Road"), /different product/);
    await assert.rejects(readKrogerProductCoupons(page, "111", "116th Olio Road"), /mismatch/);
  } finally { await page.close(); }
});
