const byId = (id) => document.getElementById(id);
let lastMessages = "";
let lastRequests = "";
let lastActivity = "";
let lastProducts = "";
let submitting = false;
let refreshing = false;
let disconnected = false;
let searchingProducts = false;
let hasSavedProducts = false;
let savingProducts = 0;
let lastGroceryList = "";
let canExportList = false;

function disableWorkControls(disabled) {
  byId("send").disabled = disabled;
  byId("reset").disabled = disabled;
  byId("compare-selected").disabled = disabled || !hasSavedProducts;
  byId("build-cheapest").disabled = disabled || !hasSavedProducts;
  byId("export-cheapest").disabled = disabled || !canExportList;
  for (const control of document.querySelectorAll("[data-product-control]")) control.disabled = disabled;
}

function showError(error) {
  byId("error").hidden = false;
  byId("error").textContent = error.message;
}
async function api(path, input) {
  const response = await fetch(path, input === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Grocery-Request": "1" },
    body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}
function button(text, handler, className) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  if (className) element.className = className;
  element.addEventListener("click", async () => {
    element.disabled = true;
    try { await handler(); await refresh(); } catch (error) { showError(error); }
    finally { element.disabled = false; }
  });
  return element;
}
function renderRequests(requests) {
  byId("requests").replaceChildren();
  for (const request of requests) {
    const card = document.createElement("section");
    card.className = "request";
    const title = document.createElement("h2");
    title.textContent = request.title;
    card.append(title);
    const actions = document.createElement("div");
    actions.className = "actions";
    if (request.kind === "question") {
      const form = document.createElement("form");
      const label = document.createElement("label");
      label.textContent = "Your answer";
      label.htmlFor = `answer-${request.id}`;
      const input = document.createElement("input");
      input.id = label.htmlFor;
      input.required = true;
      input.maxLength = 8000;
      for (const choice of request.choices || []) {
        actions.append(button(choice, () => api("/api/answer", { id: request.id, text: choice })));
      }
      const submit = document.createElement("button");
      submit.type = "submit";
      submit.textContent = "Answer";
      form.append(label, input, actions, submit);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        submit.disabled = true;
        try { await api("/api/answer", { id: request.id, text: input.value }); await refresh(); }
        catch (error) { showError(error); } finally { submit.disabled = false; }
      });
      card.append(form);
    } else {
      const details = document.createElement("pre");
      details.textContent = request.details;
      actions.append(
        button("Allow once", () => api("/api/answer", { id: request.id, approved: true }), "allow"),
        button("Deny", () => api("/api/answer", { id: request.id, approved: false })),
      );
      card.append(details, actions);
    }
    byId("requests").append(card);
  }
}
function productPrice(product) {
  const money = value => typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(2)}` : "unknown";
  let text = `Price: ${money(product.price)}`;
  if (typeof product.promoPrice === "number" && product.promoPrice > 0) text += `; promotional: ${money(product.promoPrice)}`;
  if (typeof product.originalPrice === "number") text += `; original: ${money(product.originalPrice)}`;
  if (product.pricing?.appliedCoupon) text += `; after clipped coupon: ${money(product.pricing.price)}`;
  if (product.priceIsEstimate) text += " (estimated package)";
  else if (product.priceBasis && product.priceBasis !== "package") text += ` / ${product.priceBasis}`;
  if (typeof product.unitPrice === "number") text += `; ${money(product.unitPrice)} / ${product.unitPriceUnit || "unit"}`;
  return text;
}
function discountDetails(pricing, store) {
  const details = [];
  if (pricing?.saleSavings) details.push(`Sale $${pricing.priceBeforeCoupons.toFixed(2)} (regular $${pricing.regularPrice.toFixed(2)}).`);
  if (pricing?.appliedCoupon) details.push(`Included clipped coupon: ${pricing.appliedCoupon.title}; price after coupon $${pricing.price.toFixed(2)}. Verify at checkout.`);
  details.push(`Coupons: ${pricing?.couponStatus || "not_checked"}. ${pricing?.couponCoverage || (store === "aldi" ? "ALDI personalized/basket coupons are not verified." : "Select your exact product and compare again to check its offers.")}`);
  for (const offer of pricing?.couponOffers || []) {
    details.push(`${offer.clipped ? "Clipped" : "Not clipped"}: ${offer.title}; ${offer.expiration}. ${offer.condition || (offer.id === pricing.appliedCoupon?.id ? "Included in price." : "Not stacked.")} Terms: ${offer.terms}`);
  }
  return details.join("\n");
}
function renderProducts(groups, preferences) {
  byId("product-choices").hidden = !groups.length;
  const searchDrafts = new Map([...document.querySelectorAll(".product-search input")]
    .map(input => [input.dataset.groupId, input.value]));
  byId("product-results").replaceChildren();
  for (const [index, group] of groups.entries()) {
    const card = document.createElement("section");
    card.className = "product-group";
    const label = document.createElement("label");
    label.htmlFor = `product-${index}`;
    label.textContent = `${group.item} — ${group.store === "kroger" ? "Kroger" : "ALDI"} (${group.storeId})`;
    const select = document.createElement("select");
    select.id = label.htmlFor;
    select.dataset.productControl = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.disabled = true;
    placeholder.textContent = "Choose a preferred product";
    select.append(placeholder);
    for (const product of group.products) {
      const option = document.createElement("option");
      option.value = product.identity || "";
      option.disabled = !option.value;
      option.textContent = `${product.name} | ${product.size || "Size unknown"} | ${productPrice(product)}${!option.value ? " (cannot save: no product ID)" : ""}`;
      select.append(option);
    }
    const saved = preferences.find(preference => preference.store === group.store &&
      preference.storeId === group.storeId &&
      preference.item.trim().toLowerCase().replace(/\s+/g, " ") === group.item.trim().toLowerCase().replace(/\s+/g, " "));
    const found = saved && group.products.some(product => product.identity === saved.identity);
    select.value = found ? saved.identity : "";
    const status = document.createElement("p");
    status.textContent = saved && !found
      ? `Saved product "${saved.name}" was not found in these results. Its current price is unknown; no substitute was selected.`
      : saved ? "Preferred product saved. The displayed price is from this search." : "No preferred product selected.";
    const checked = document.createElement("p");
    checked.textContent = `Prices checked: ${new Date(group.checkedAt).toLocaleString()}. Website prices are not guaranteed checkout prices or stock.`;
    const form = document.createElement("form");
    form.className = "product-search";
    const searchLabel = document.createElement("label");
    searchLabel.htmlFor = `product-search-${index}`;
    searchLabel.textContent = `Can't find your ${group.item}? Search this store`;
    const input = document.createElement("input");
    input.id = searchLabel.htmlFor;
    input.type = "search";
    input.required = true;
    input.maxLength = 200;
    input.placeholder = "Brand, variety, size (e.g. organic salted butter)";
    input.value = searchDrafts.get(group.id) ?? group.searchQuery ?? "";
    input.dataset.groupId = group.id;
    input.dataset.productControl = "";
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = "Find my product";
    submit.dataset.productControl = "";
    const searchStatus = document.createElement("p");
    searchStatus.setAttribute("role", "status");
    searchStatus.textContent = group.searchQuery
      ? group.products.length ? `Results for "${group.searchQuery}". Choose a product above to save it.`
        : `No products found for "${group.searchQuery}". Try a different brand or fewer details.`
      : "Search by brand or product details without rerunning the comparison.";
    form.append(searchLabel, input, submit, searchStatus);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (searchingProducts) return;
      searchingProducts = true;
      disableWorkControls(true);
      byId("error").hidden = true;
      searchStatus.textContent = "Searching this store for fresh prices...";
      try {
        await api("/api/product-search", { groupId: group.id, query: input.value });
      } catch (error) {
        searchStatus.textContent = `Search failed: ${error.message}. Your previous choices were kept.`;
        showError(error);
      } finally {
        searchingProducts = false;
        await refresh();
      }
    });
    select.addEventListener("change", async () => {
      if (!select.value) return;
      savingProducts++;
      disableWorkControls(true);
      const previous = saved?.identity || "";
      try {
        await api("/api/product-preference", { groupId: group.id, identity: select.value });
        await refresh();
      } catch (error) {
        select.value = previous;
        showError(error);
      } finally {
        savingProducts--;
        await refresh();
      }
    });
    const discounts = document.createElement("p");
    const selected = found && group.products.find(product => product.identity === saved.identity);
    discounts.textContent = discountDetails(selected?.pricing, group.store);
    discounts.style.whiteSpace = "pre-line";
    card.append(label, select, status, discounts, checked, form);
    byId("product-results").append(card);
  }
}
function renderGroceryList(list) {
  byId("grocery-list").hidden = !list;
  byId("grocery-list-items").replaceChildren();
  byId("grocery-list-unresolved").replaceChildren();
  if (!list) return;
  for (const entry of list.entries) {
    const item = document.createElement("li");
    item.textContent = `${entry.item}: ${entry.name} | ${entry.size || "Size unknown"} | Buy at ${entry.store === "kroger" ? "Kroger" : "ALDI"} (${entry.storeId}) | $${entry.price.toFixed(2)} ${entry.priceBasis === "package" ? "per package" : `/ ${entry.priceBasis}`} | $${entry.unitPrice.toFixed(4)} / ${entry.unit}${entry.priceIsEstimate ? " (estimated)" : ""}${entry.tied ? " (tied unit price)" : ""} | Checked ${new Date(entry.checkedAt).toLocaleString()}`;
    for (const candidate of entry.comparedPrices || []) {
      const discounts = document.createElement("p");
      discounts.style.whiteSpace = "pre-line";
      discounts.textContent = `${candidate.store === "kroger" ? "Kroger" : "ALDI"}: ${discountDetails(candidate.pricing, candidate.store)}`;
      item.append(discounts);
    }
    byId("grocery-list-items").append(item);
  }
  for (const issue of list.unresolved) {
    const item = document.createElement("li");
    item.textContent = `${issue.item}: ${issue.reason}`;
    byId("grocery-list-unresolved").append(item);
  }
  if (!list.unresolved.length) {
    const item = document.createElement("li");
    item.textContent = "All selected items resolved.";
    byId("grocery-list-unresolved").append(item);
  }
  byId("grocery-list-export-status").textContent = list.exportResult ||
    (list.exportAttempted ? "Export attempted. Check AnyList before building and exporting again; do not assume a failed request added nothing." : "");
}
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const state = await api("/api/state");
    hasSavedProducts = Boolean(state.productPreferences?.length);
    canExportList = !state.priceTestMode && Boolean(state.groceryList?.entries.length) && !state.groceryList.exportAttempted;
    const groceryList = JSON.stringify(state.groceryList);
    if (groceryList !== lastGroceryList) {
      lastGroceryList = groceryList;
      renderGroceryList(state.groceryList);
    }
    byId("price-test-notice").hidden = !state.priceTestMode;
    for (const example of document.querySelectorAll("[data-anylist]")) {
      example.disabled = Boolean(state.priceTestMode);
    }
    const products = JSON.stringify([state.productGroups || [], state.productPreferences || []]);
    if (products !== lastProducts) {
      lastProducts = products;
      renderProducts(state.productGroups || [], state.productPreferences || []);
    }
    if (disconnected) byId("error").hidden = true;
    disconnected = false;
    byId("status").textContent = state.requests.length
      ? "Your response is needed below. Requests expire after two minutes."
      : state.stage || (state.busy ? "Copilot is working..." : "Ready. Enter a prompt below.");
    const elapsed = state.startedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(state.startedAt)) / 1000)) : 0;
    const quietFor = state.updatedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(state.updatedAt)) / 1000)) : 0;
    byId("timing").textContent = state.busy
      ? `Elapsed: ${elapsed}s. Last activity: ${quietFor}s ago.${quietFor >= 30 && !state.requests.length ? " No new activity reported; this does not confirm that tools are running." : ""}`
      : "";
    byId("live-response").hidden = !state.liveText;
    byId("live-text").textContent = state.liveText || "";
    const activity = JSON.stringify(state.activity || []);
    if (activity !== lastActivity) {
      lastActivity = activity;
      byId("activity").replaceChildren();
      for (const event of state.activity || []) {
        const item = document.createElement("li");
        item.textContent = `${new Date(event.time).toLocaleTimeString()} - ${event.text}`;
        byId("activity").append(item);
      }
    }
    disableWorkControls(submitting || searchingProducts || savingProducts > 0 || state.busy);
    const messages = JSON.stringify(state.messages);
    if (messages !== lastMessages) {
      lastMessages = messages;
      byId("messages").replaceChildren();
      for (const message of state.messages) {
        const card = document.createElement("article");
        card.className = `message ${message.role}`;
        const heading = document.createElement("strong");
        heading.textContent = message.role === "user" ? "You" : message.role === "error" ? "Error" : "Copilot";
        const text = document.createElement("p");
        text.textContent = message.text;
        card.append(heading, text);
        byId("messages").append(card);
      }
    }
    const requests = JSON.stringify(state.requests);
    if (requests !== lastRequests) {
      lastRequests = requests;
      renderRequests(state.requests);
      if (state.requests.length) byId("requests").scrollIntoView({ behavior: "smooth", block: "center" });
    }
  } catch (error) {
    disconnected = true;
    showError(error);
    byId("status").textContent = "Disconnected or unable to refresh status. Check the error above.";
    disableWorkControls(true);
  }
  finally { refreshing = false; }
}
byId("chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  submitting = true;
  byId("send").disabled = true;
  byId("error").hidden = true;
  try {
    await api("/api/chat", { prompt: byId("prompt").value });
    byId("prompt").value = "";
  } catch (error) { showError(error); }
  finally { submitting = false; await refresh(); }
});
byId("reset").addEventListener("click", async () => {
  try { await api("/api/reset", {}); await refresh(); } catch (error) { showError(error); }
});
byId("compare-selected").addEventListener("click", async () => {
  submitting = true;
  disableWorkControls(true);
  byId("error").hidden = true;
  try { await api("/api/compare-selected", {}); }
  catch (error) { showError(error); }
  finally { submitting = false; await refresh(); }
});
async function submitListAction(path, input) {
  submitting = true;
  disableWorkControls(true);
  byId("error").hidden = true;
  try { await api(path, input); }
  catch (error) { showError(error); }
  finally { submitting = false; await refresh(); }
}
byId("build-cheapest").addEventListener("click", () => submitListAction("/api/build-cheapest", {}));
byId("export-list-form").addEventListener("submit", (event) => {
  event.preventDefault();
  submitListAction("/api/export-cheapest", { listName: byId("anylist-list-name").value });
});
for (const example of document.querySelectorAll("[data-example]")) {
  example.addEventListener("click", () => {
    byId("prompt").value = example.dataset.example;
    byId("prompt").focus();
  });
}
refresh();
setInterval(refresh, 1000);
