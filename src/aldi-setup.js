import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { chromium } from "playwright";
import { aldiHome, aldiSessionPath, aldiStoreLabel, verifyAldiStore } from "./aldi-browser.js";

let browser;
try {
  const storeName = process.argv[2]?.trim();
  if (!storeName) throw new Error('Supply the exact store label, for example: npm run aldi:setup -- "ALDI - GRE 74 - Fishers"');
  browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(aldiHome, { waitUntil: "domcontentloaded", timeout: 45000 });
  console.log(`In the browser, choose "${storeName}" and In-Store mode, then confirm. No login is required.`);
  console.log("Waiting up to five minutes for the selected store/mode in the page header...");
  await page.getByRole("banner").getByRole("button")
    .filter({ hasText: "In-Store ·" }).filter({ hasText: storeName })
    .waitFor({ state: "visible", timeout: 300000 });
  verifyAldiStore(await aldiStoreLabel(page), storeName);
  const storageState = await context.storageState();
  // Verify persistence in a fresh context, not only the interactive tab.
  const checkContext = await browser.newContext({ storageState });
  try {
    const checkPage = await checkContext.newPage();
    await checkPage.goto(aldiHome, { waitUntil: "domcontentloaded", timeout: 45000 });
    verifyAldiStore(await aldiStoreLabel(checkPage), storeName);
  } finally {
    await checkContext.close();
  }
  await mkdir(dirname(aldiSessionPath), { recursive: true });
  await writeFile(aldiSessionPath, JSON.stringify({
    storeName: storeName.trim(),
    pricingMode: "In-Store",
    storageState,
  }), { mode: 0o600 });
  console.log("Saved local Aldi session. Website searches are now enabled unless ALDI_SOURCE overrides them.");
} catch (error) {
  console.error(`Aldi setup failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
