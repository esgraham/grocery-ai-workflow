const krogerTokenUrl = "https://api.kroger.com/v1/connect/oauth2/token";
const krogerApiUrl = "https://api.kroger.com/v1";

async function krogerToken() {
  const clientId = process.env.KROGER_CLIENT_ID;
  const clientSecret = process.env.KROGER_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Set KROGER_CLIENT_ID and KROGER_CLIENT_SECRET.");
  }
  const response = await fetch(krogerTokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
    },
    body: "grant_type=client_credentials&scope=product.compact",
  });
  if (!response.ok) {
    throw new Error(`Kroger authentication failed (${response.status}).`);
  }
  const body = await response.json();
  if (typeof body.access_token !== "string" || !body.access_token) {
    throw new Error("Kroger authentication returned no access token.");
  }
  return body.access_token;
}

async function krogerGet(path, params, operation, single = false) {
  const token = await krogerToken();
  const response = await fetch(`${krogerApiUrl}/${path}?${params}`, {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
  });
  if (single && response.status === 404) return null;
  if (!response.ok) throw new Error(`Kroger ${operation} failed (${response.status}).`);
  const body = await response.json();
  if (single ? !body.data || typeof body.data !== "object" || Array.isArray(body.data) : !Array.isArray(body.data)) {
    throw new Error(`Kroger ${operation} returned invalid data.`);
  }
  return body.data;
}

export async function krogerLocations(zip) {
  if (typeof zip !== "string" || !/^\d{5}$/.test(zip)) {
    throw new Error("Kroger store search requires a five-digit ZIP code.");
  }
  const params = new URLSearchParams({
    "filter.zipCode.near": zip,
    "filter.radiusInMiles": "25",
    "filter.limit": "20",
  });
  const stores = await krogerGet("locations", params, "store search");
  return stores.map((store) => ({
    locationId: store.locationId,
    name: store.name,
    chain: store.chain,
    address: store.address,
  }));
}

function normalizeProduct(product) {
  return {
    productId: product.productId,
    name: product.description,
    brand: product.brand,
    size: product.items?.[0]?.size,
    price: product.items?.[0]?.price?.regular,
    promoPrice: product.items?.[0]?.price?.promo,
  };
}

export async function krogerProduct(productId, locationId) {
  if (typeof productId !== "string" || !/^\d{1,20}$/.test(productId)) {
    throw new Error("Kroger product lookup requires a numeric productId.");
  }
  if (typeof locationId !== "string" || !/^\d{8}$/.test(locationId)) {
    throw new Error("Kroger product lookup requires an eight-digit locationId.");
  }
  const product = await krogerGet(`products/${productId}`,
    new URLSearchParams({ "filter.locationId": locationId }), "product lookup", true);
  return product === null ? null : normalizeProduct(product);
}

export async function krogerProducts(item, locationId) {
  if (typeof item !== "string" || !item.trim()) {
    throw new Error("Kroger product search requires a nonempty query.");
  }
  if (typeof locationId !== "string" || !/^\d{8}$/.test(locationId)) {
    throw new Error("Select an eight-digit Kroger locationId from search_nearby_kroger_stores.");
  }
  const params = new URLSearchParams({
    "filter.term": item.trim(),
    "filter.locationId": locationId,
    "filter.limit": "10",
  });
  const products = await krogerGet("products", params, "product search");
  return products.map(normalizeProduct);
}
