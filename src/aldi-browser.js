import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";

export const aldiHome = "https://www.aldi.us/store/aldi/storefront";
export const aldiSessionPath = resolve(process.env.ALDI_SESSION_PATH || ".aldi/session.json");

export function aldiSource() {
  const source = process.env.ALDI_SOURCE ||
    (process.env.ALDI_API_URL ? "provider" : existsSync(aldiSessionPath) ? "website" : "off");
  if (!["website", "provider", "off"].includes(source)) {
    throw new Error("ALDI_SOURCE must be website, provider, or off.");
  }
  if (source === "provider" && !process.env.ALDI_API_URL) {
    throw new Error("Set ALDI_API_URL to use the Aldi provider.");
  }
  return source;
}

export function verifyAldiStore(label, storeName) {
  const normalize = (value) => value.replace(/\s+/g, " ").trim();
  const actual = normalize(label);
  const expected = normalize(storeName);
  const selectedStore = /^In-Store ·.*?(ALDI\s+-.*)$/.exec(actual)?.[1];
  if (!expected || selectedStore !== expected) {
    throw new Error(`Aldi store/mode mismatch: expected In-Store at "${storeName}", got "${label}". Run npm run aldi:setup.`);
  }
}

export async function aldiStoreLabel(page) {
  const buttons = page.getByRole("banner").getByRole("button")
    .filter({ hasText: /(?:In-Store|Pickup|Delivery) ·/ });
  await buttons.first().waitFor({ state: "visible", timeout: 30000 });
  const labels = await buttons.allTextContents();
  if (labels.length !== 1) throw new Error("Cannot uniquely identify Aldi's selected shopping mode/store.");
  return labels[0];
}

// Runs inside the browser; use semantic content rather than generated CSS classes.
export function readAldiCards(region) {
  return [...region.querySelectorAll("[data-item-card]")].slice(0, 10).map((card) => {
    const heading = card.querySelector("h3, [role=heading][aria-level='3']");
    const link = card.querySelector("a[href*='/store/aldi/products/']");
    const price = [...card.querySelectorAll("span")]
      .find((span) => /^Current price:/.test(span.textContent.trim()))?.textContent.trim();
    const originalPrice = [...card.querySelectorAll("span")]
      .find((span) => /^Original Price:/i.test(span.textContent.trim()))?.textContent.trim();
    const details = heading?.nextElementSibling?.innerText.split("\n")
      .map((line) => line.trim()).filter(Boolean) || [];
    const unitPriceText = details.find((line) => line.startsWith("$"));
    const size = details.filter((line) => !line.startsWith("$")).join(" ");
    return {
      name: heading?.textContent.trim(),
      priceText: price,
      originalPriceText: originalPrice,
      size,
      unitPriceText,
      productUrl: link?.href,
    };
  });
}

export function normalizeAldiCards(cards, storeName, collectedAt) {
  if (!cards.length) throw new Error("Aldi returned no readable product cards; no prices were inferred.");
  return cards.map((card) => {
    const match = /^Current price:\s*\$([\d,]+\.\d{2})(?:\s*\/\s*(lb|oz|kg|each)| per package( \(estimated\))?)?$/i.exec(card.priceText || "");
    if (!card.name || !card.size || !match || !card.productUrl) {
      throw new Error("Aldi product layout changed or a product has no price/size/link; refusing incomplete results.");
    }
    const url = new URL(card.productUrl);
    if (url.origin !== "https://www.aldi.us" || !url.pathname.startsWith("/store/aldi/products/")) {
      throw new Error("Unexpected Aldi product URL.");
    }
    const price = Number(match[1].replaceAll(",", ""));
    if (!Number.isFinite(price)) throw new Error("Invalid Aldi price.");
    const original = card.originalPriceText && /^Original Price:\s*\$([\d,]+\.\d{2})$/i.exec(card.originalPriceText);
    if (card.originalPriceText && !original) throw new Error("Unrecognized Aldi original price; refusing to guess.");
    const unitMatch = card.unitPriceText
      ? /^\$([\d,]+\.\d{2})\s*\/\s*(lb|oz|kg|g|each|fl oz|ct)$/i.exec(card.unitPriceText)
      : null;
    if (card.unitPriceText && !unitMatch) throw new Error("Unrecognized Aldi unit price; refusing to guess its basis.");
    return {
      name: card.name,
      size: card.size,
      price,
      ...(original ? { originalPrice: Number(original[1].replaceAll(",", "")) } : {}),
      priceBasis: match[2]?.toLowerCase() || "package",
      priceIsEstimate: Boolean(match[3]),
      ...(unitMatch ? {
        unitPrice: Number(unitMatch[1].replaceAll(",", "")),
        unitPriceUnit: unitMatch[2].toLowerCase(),
      } : {}),
      currency: "USD",
      productUrl: url.href,
      storeName,
      pricingMode: "In-Store",
      source: "aldi.us website",
      collectedAt,
    };
  });
}

export async function readAldiSearch(page, query, storeName) {
  verifyAldiStore(await aldiStoreLabel(page), storeName);
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const region = page.getByRole("region", { name: new RegExp(`^Results for "${escapedQuery}"$`, "i") });
  const empty = page.getByRole("main").getByRole("heading", {
    name: new RegExp(`^Sorry, we don't see any items at ALDI that match "${escapedQuery}"$`, "i"),
  });
  try {
    await region.locator("[data-item-card]").first().or(empty).first()
      .waitFor({ state: "visible", timeout: 30000 });
  } catch (error) {
    throw new Error("Aldi search did not expose product cards or a recognized empty result. It may have an expired session, a changed layout, or an access challenge. Open npm run aldi:setup; no bypass is attempted.", { cause: error });
  }
  const cards = await empty.isVisible() ? [] : await region.evaluate(readAldiCards);
  verifyAldiStore(await aldiStoreLabel(page), storeName);
  return cards;
}

export async function createAldiBrowser() {
  if (!existsSync(aldiSessionPath)) {
    throw new Error("Aldi browser session is missing. Run npm run aldi:setup first.");
  }
  const session = JSON.parse(await readFile(aldiSessionPath, "utf8"));
  if (typeof session.storeName !== "string" || !session.storeName.trim() ||
      session.pricingMode !== "In-Store" || !session.storageState) {
    throw new Error("Invalid Aldi browser session. Run npm run aldi:setup again.");
  }
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ storageState: session.storageState });
    const page = await context.newPage();
    return {
      storeName: session.storeName,
      async search(query) {
        if (typeof query !== "string" || !query.trim()) throw new Error("Aldi search requires a nonempty query.");
        const url = new URL("https://www.aldi.us/store/aldi/s");
        url.searchParams.set("k", query.trim());
        const response = await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 45000 });
        if (!response?.ok()) throw new Error(`Aldi page failed (${response?.status() ?? "no response"}).`);
        const cards = await readAldiSearch(page, query.trim(), session.storeName);
        return cards.length ? normalizeAldiCards(cards, session.storeName, new Date().toISOString()) : [];
      },
      close: () => browser.close(),
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
