import { resolve } from "node:path";
import { chromium } from "playwright";
import { readKrogerStore } from "./kroger-store.js";
import { writeLocalJson } from "./local-json.js";
import {
  krogerCouponHome, krogerCouponSessionPath, krogerOnlyStorageState, verifyKrogerCouponSession,
} from "./kroger-coupons.js";

let browser;
try {
  const store = await readKrogerStore(resolve(import.meta.dirname, "..", ".grocery", "kroger-store.json"));
  if (!store) throw new Error("Select your Kroger store in the application first.");
  browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(krogerCouponHome, { waitUntil: "domcontentloaded", timeout: 45000 });
  console.log(`Sign in personally in the browser, then select In-Store at "${store.name}".`);
  console.log("Do not enter credentials in chat. No coupons will be clipped or unclipped. Waiting up to five minutes...");
  await page.getByRole("button", { name: /^Account Menu,/ })
    .waitFor({ state: "visible", timeout: 300000 });
  console.log("Signed-in account detected. Waiting for the matching In-Store selection...");
  const expected = store.name.replace(/^Kroger\s*-\s*/i, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  await page.getByRole("button", { name: new RegExp(`^In-Store at ${expected}, open modal to change how you are shopping$`) })
    .waitFor({ state: "visible", timeout: 300000 });
  await verifyKrogerCouponSession(page, store.name);
  console.log("Store and coupon access verified. Checking that the sign-in persists...");
  const storageState = krogerOnlyStorageState(await context.storageState());
  const check = await browser.newContext({ storageState });
  try {
    await verifyKrogerCouponSession(await check.newPage(), store.name);
  } finally { await check.close(); }
  await writeLocalJson(krogerCouponSessionPath, {
    storeId: store.locationId, storeName: store.name, pricingMode: "In-Store", storageState,
  });
  console.log("Saved the Kroger-only login session locally. Keep .grocery private; it contains authentication tokens.");
} catch (error) {
  console.error(`Kroger coupon setup failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
