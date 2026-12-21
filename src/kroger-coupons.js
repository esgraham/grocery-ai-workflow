import { resolve } from "node:path";
import { chromium, errors } from "playwright";
import { readLocalJson } from "./local-json.js";

export const krogerCouponHome = "https://www.kroger.com/savings/cl/coupons/";
export const krogerCouponSessionPath = resolve(import.meta.dirname, "..", ".grocery", "kroger-coupons-session.json");
export class KrogerCouponError extends Error {}

export function krogerOnlyStorageState(state) {
  const allowed = host => host === "kroger.com" || host.endsWith(".kroger.com");
  return {
    cookies: state.cookies.filter(cookie => allowed(cookie.domain.replace(/^\./, ""))),
    origins: state.origins.filter(origin => allowed(new URL(origin.origin).hostname)),
  };
}

export function verifyKrogerCouponStore(label, storeName) {
  const normalize = value => value.replace(/\s+/g, " ").trim();
  const expected = normalize(storeName).replace(/^Kroger\s*-\s*/i, "");
  const actual = /^In-Store at (.+?)(?:, open modal to change how you are shopping)?$/.exec(normalize(label))?.[1];
  if (!expected || actual !== expected) {
    throw new KrogerCouponError(`Coupon store/mode mismatch: expected In-Store at "${expected}". Run npm run kroger:setup; no store was changed.`);
  }
}

async function verifyStore(page, storeName) {
  const button = page.getByRole("button", { name: /open modal to change how you are shopping/ });
  await button.waitFor({ state: "visible", timeout: 15000 });
  verifyKrogerCouponStore(await button.getAttribute("aria-label"), storeName);
}

export async function verifyKrogerCouponSession(page, storeName) {
  try {
    const response = await page.goto(krogerCouponHome, { waitUntil: "domcontentloaded", timeout: 45000 });
    if (!response?.ok()) throw new KrogerCouponError(`Kroger coupon sign-in page failed (${response?.status() ?? "no response"}).`);
    await page.getByRole("tab", { name: "Clipped Coupons", exact: true })
      .waitFor({ state: "visible", timeout: 30000 });
    await verifyStore(page, storeName);
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      throw new KrogerCouponError("Kroger coupon sign-in could not be verified. Run npm run kroger:setup. Access challenges are not bypassed.", { cause: error });
    }
    throw error;
  }
}

// Coupon details are already in each product's savings row, including expanded terms.
export function readKrogerCouponCards(container) {
  return [...container.querySelectorAll('[data-testid^="savings-center-row-"]')]
    .filter(row => row.querySelector('[data-testid="coupon-checkbox"]'))
    .map(row => {
      const checkbox = row.querySelector('[data-testid="coupon-checkbox"]');
      const details = row.querySelector('[data-testid="CouponDetails-new-content"]');
      const paragraph = details?.querySelector(".CouponDetails-description-new p")?.cloneNode(true);
      paragraph?.querySelectorAll('button, [aria-hidden="true"]').forEach(node => node.remove());
      const expiry = details?.querySelector('[data-testid^="CouponExpiryDate-"]');
      const link = details?.querySelector('button[data-qa*="/savings/c/"]')?.getAttribute("data-qa");
      return {
        id: expiry?.getAttribute("data-testid")?.replace("CouponExpiryDate-", ""),
        title: checkbox.getAttribute("aria-label")?.replace(/^Coupon:\s*/, ""),
        clipped: checkbox.checked,
        terms: paragraph?.textContent.replace(/\s+/g, " ").trim(),
        expiration: expiry?.textContent.trim(),
        url: link,
      };
    });
}

export async function readKrogerProductCoupons(page, productId, storeName) {
  const actualId = new URL(page.url()).pathname.match(/^\/p\/[^/]+\/(\d+)\/?$/)?.[1];
  if (actualId !== productId) throw new KrogerCouponError("Kroger returned a different product; its coupons were not used.");
  try {
    await verifyStore(page, storeName);
    await page.getByRole("button", { name: /^Account Menu,/ }).waitFor({ state: "visible", timeout: 15000 });
    await page.getByTestId("product-information-container").getByRole("heading", { level: 1 })
      .waitFor({ state: "visible", timeout: 15000 });
    await page.getByTestId("savings-center-pdp").getByRole("checkbox", { name: /^Coupon:/ }).first()
      .waitFor({ state: "visible", timeout: 10000 });
  } catch (error) {
    if (error instanceof errors.TimeoutError) {
      throw new KrogerCouponError("No readable signed-in product coupon rows appeared. Coupon coverage is unverified, not 'no coupons'; the page may have no listed offers, an expired sign-in, or an access challenge.", { cause: error });
    }
    throw error;
  }
  const offers = await page.getByTestId("savings-center-pdp").evaluate(readKrogerCouponCards);
  if (!offers.length || offers.some(offer => !offer.id || !offer.title || !offer.terms ||
      !offer.expiration || !/^https:\/\/www\.kroger\.com\/savings\/c\/\d+$/.test(offer.url || ""))) {
    throw new KrogerCouponError("Kroger coupon details are incomplete or changed; no coupon discount was inferred.");
  }
  const information = page.getByTestId("product-information-container");
  const priceText = await information.getByTestId("product-item-unit-price").innerText();
  const price = /^\s*\$([\d,]+\.\d{2})(?=\s|$)/.exec(priceText);
  const visibleText = await information.innerText();
  await verifyStore(page, storeName);
  return {
    status: "checked", checkedAt: new Date().toISOString(), productId,
    displayedPrice: price ? Number(price[1].replaceAll(",", "")) : null,
    specialPrice: /clearance|manager['’]s special/i.test(visibleText),
    coverage: "Offers displayed for this exact product on the signed-in Kroger website; not an exhaustive account or basket-offer search.",
    offers,
  };
}

export async function createKrogerCouponBrowser(locationId) {
  const session = await readLocalJson(krogerCouponSessionPath);
  if (!session) throw new KrogerCouponError("Kroger coupons are not connected. Run npm run kroger:setup to sign in locally.");
  if (session.storeId !== locationId || session.pricingMode !== "In-Store" ||
      typeof session.storeName !== "string" || !session.storageState) {
    throw new KrogerCouponError("The coupon session does not match the selected Kroger store/In-Store mode. Run npm run kroger:setup.");
  }
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ storageState: krogerOnlyStorageState(session.storageState) });
    const page = await context.newPage();
    await verifyKrogerCouponSession(page, session.storeName);
    return {
      async lookup(productId) {
        if (typeof productId !== "string" || !/^\d{1,20}$/.test(productId)) throw new Error("Invalid coupon product ID.");
        let response;
        try {
          response = await page.goto(`https://www.kroger.com/p/item/${productId}`,
            { waitUntil: "domcontentloaded", timeout: 45000 });
        } catch (error) {
          throw new KrogerCouponError("Kroger coupon product navigation failed; coupon coverage is unavailable.", { cause: error });
        }
        if (!response?.ok()) throw new KrogerCouponError(`Kroger coupon product page failed (${response?.status() ?? "no response"}).`);
        return readKrogerProductCoupons(page, productId, session.storeName);
      },
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

export async function includePreferredCoupons(result, locationId, createBrowser = createKrogerCouponBrowser) {
  const products = result.products.map(product => ({
    ...product,
    couponOffers: { status: "not_checked", reason: "Coupons are checked for your saved exact Kroger product, not every search candidate." },
  }));
  const product = products.find(product => product.productId === result.preferred?.identity);
  if (product) {
    let browser;
    try {
      browser = await createBrowser(locationId);
      product.couponOffers = await browser.lookup(product.productId);
    } catch (error) {
      if (!(error instanceof KrogerCouponError)) throw error;
      console.error(`Kroger coupon coverage unavailable: ${error.message}`);
      product.couponOffers = { status: "unavailable", reason: error.message };
    } finally {
      await browser?.close();
    }
  }
  return { ...result, products };
}
