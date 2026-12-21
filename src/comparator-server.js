import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { aldiSource, createAldiBrowser } from "./aldi-browser.js";
import { krogerLocations, krogerProducts, krogerProduct } from "./kroger-api.js";
import { preferenceKey, readProductPreferences, refreshPreferredProduct } from "./product-preferences.js";
import { includePreferredCoupons } from "./kroger-coupons.js";
import { productPricing } from "./product-pricing.js";

async function krogerChoices(item, locationId, preferences, query = item) {
  const key = preferenceKey({ store: "kroger", storeId: locationId, item });
  const preference = preferences.find(entry => preferenceKey(entry) === key);
  const result = await refreshPreferredProduct("kroger", await krogerProducts(query, locationId), preference,
    async preferred => {
      const product = await krogerProduct(preferred.identity, locationId);
      return product ? [product] : [];
    });
  const withCoupons = await includePreferredCoupons(result, locationId);
  return {
    ...withCoupons,
    products: withCoupons.products.map(product => ({ ...product, pricing: productPricing(product) })),
    collectedAt: new Date().toISOString(),
  };
}

async function aldiChoices(item, zip, browser, preferences, query = item) {
  const products = await aldiProducts(query, zip, browser);
  if (products === null) return null;
  const storeId = browser?.storeName || process.env.ALDI_STORE_ID || `ZIP ${zip}`;
  const key = preferenceKey({ store: "aldi", storeId, item });
  const preference = preferences.find(entry => preferenceKey(entry) === key);
  const result = await refreshPreferredProduct("aldi", products, preference,
    preferred => aldiProducts(preferred.name, zip, browser));
  return { ...result, storeId, collectedAt: new Date().toISOString() };
}

async function aldiProducts(item, zip, browser) {
  if (browser) return browser.search(item);
  if (aldiSource() === "off") return null;
  const baseUrl = process.env.ALDI_API_URL;
  if (!baseUrl) return null;
  const key = process.env.ALDI_API_KEY;
  const header = process.env.ALDI_API_KEY_HEADER ?? "Authorization";
  const prefix = process.env.ALDI_API_KEY_PREFIX ?? "Bearer ";
  const headers = { "Content-Type": "application/json" };
  if (key) headers[header] = `${prefix}${key}`;

  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/v1/aldi/search`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      query: item,
      zip,
      store_id: process.env.ALDI_STORE_ID || undefined,
    }),
  });
  if (!response.ok) throw new Error(`Aldi provider search failed (${response.status}).`);
  const body = await response.json();
  const products = body.results ?? body.data ?? body.products ?? [];
  return products.map((product) => ({
    name: product.name ?? product.description,
    brand: product.brand,
    size: product.size,
    price: product.price,
    unitPrice: product.unit_price ?? product.unitPrice,
  }));
}

const server = new Server(
  { name: "grocery-comparator", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "search_nearby_kroger_stores",
      description: "Find Kroger-family stores near a ZIP code.",
      inputSchema: {
        type: "object",
        properties: { zip: { type: "string", pattern: "^\\d{5}$" } },
        required: ["zip"],
      },
    },
    {
      name: "search_kroger_products",
      description: "Search Kroger's official Products API at a selected locationId. Returns current regular/promotional prices, stable IDs, and fresh signed-in website coupons for the saved exact preferred product when connected. pricing identifies the sale, applied coupon and conditional offers. Always disclose coupon coverage/unavailability; other search candidates' coupons are not checked. Never clip coupons or invent discounts. Missing prices are unknown, not zero.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 1 },
          preferenceItem: { type: "string", minLength: 1, description: "Original grocery item when refining a search, e.g. butter for organic salted butter." },
          krogerLocationId: { type: "string", pattern: "^\\d{8}$" },
        },
        required: ["query", "krogerLocationId"],
      },
    },
    {
      name: "search_aldi_products",
      description: "Search the first 10 rendered Aldi website results using the saved, verified In-Store session. Returns package sizes, price basis, source URLs and collection timestamps; does not guarantee checkout prices or stock.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", minLength: 1 },
          preferenceItem: { type: "string", minLength: 1, description: "Original grocery item when refining a search." },
        },
        required: ["query"],
      },
    },
    {
      name: "compare_basket",
      description: "Compare a shopping basket at a selected Kroger store and, when configured, Aldi.",
      inputSchema: {
        type: "object",
        properties: {
          items: { type: "array", items: { type: "string" }, minItems: 1 },
          zip: { type: "string", pattern: "^\\d{5}$" },
          krogerLocationId: { type: "string", pattern: "^\\d{8}$" },
        },
        required: ["items", "zip", "krogerLocationId"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name === "search_kroger_products") {
    const { query, krogerLocationId, preferenceItem = query } = request.params.arguments;
    const result = await krogerChoices(preferenceItem, krogerLocationId, await readProductPreferences(), query);
    return { content: [{ type: "text", text: JSON.stringify({ query, krogerLocationId, ...result }, null, 2) }] };
  }
  if (request.params.name === "search_aldi_products") {
    if (aldiSource() !== "website") throw new Error("Aldi website collection is not enabled. Run npm run aldi:setup and select ALDI_SOURCE=website if a provider is configured.");
    const browser = await createAldiBrowser();
    try {
      const { query, preferenceItem = query } = request.params.arguments;
      const result = await aldiChoices(preferenceItem, undefined, browser, await readProductPreferences(), query);
      return { content: [{ type: "text", text: JSON.stringify({ query, ...result }, null, 2) }] };
    } finally {
      await browser.close();
    }
  }
  if (request.params.name === "search_nearby_kroger_stores") {
    const stores = await krogerLocations(request.params.arguments.zip);
    return { content: [{ type: "text", text: JSON.stringify({ stores }, null, 2) }] };
  }
  if (request.params.name === "compare_basket") {
    const { items, zip, krogerLocationId } = request.params.arguments;
    const preferences = await readProductPreferences();
    const source = aldiSource();
    const browser = source === "website" ? await createAldiBrowser() : null;
    try {
      const comparisons = [];
      for (const item of items) {
        const [kroger, aldi] = await Promise.all([
          krogerChoices(item, krogerLocationId, preferences),
          aldiChoices(item, zip, browser, preferences),
        ]);
        comparisons.push({
          item, kroger: kroger.products, aldi: aldi?.products ?? null,
          krogerPreferred: kroger.preferred, aldiPreferred: aldi?.preferred ?? null,
          krogerPreferredStatus: kroger.preferredStatus, aldiPreferredStatus: aldi?.preferredStatus ?? null,
          aldiStoreId: aldi?.storeId, collectedAt: new Date().toISOString(),
        });
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                stores: {
                  krogerLocationId,
                  aldiStoreId: source === "website" ? null : process.env.ALDI_STORE_ID ?? "nearest by ZIP",
                  ...(browser ? { aldiStoreName: browser.storeName, aldiPricingMode: "In-Store" } : {}),
                },
                comparisons,
                aldiStatus: source === "off" ? "not configured" : "configured",
                aldiSource: source,
              },
              null,
              2,
            ),
          },
        ],
      };
    } finally {
      await browser?.close();
    }
  }
  throw new Error(`Unknown tool: ${request.params.name}`);
});

await server.connect(new StdioServerTransport());
