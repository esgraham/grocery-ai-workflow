import { z } from "zod";
import { textResponse, errorResponse } from "./helpers.js";
import { createElicitationHelpers } from "./elicitation.js";

// Default categories recognized by anylist.
const valid_categories = ["baby","bakery","beverages","breakfast-and-cereal","condiments-oils-and-salad-dressings",
  "cooking-and-baking","dairy","frozen-foods","grains-pasta-and-side-dishes",
  "health-and-personal-care","household-and-cleaning","meat","pet-supplies",
  "produce","seafood","snacks-cookies-and-candy","soups-and-canned-goods",
  "wine-beer-spirits","other"];

  // TODO: What does this do?
function buildDescription(stores) {
  const base = `Manage AnyList shopping lists and items. Actions:
- list_lists: Show all lists with item counts
- list_items: Show items with all assigned stores and native per-store prices (text and structured data)
- add_item: Add an item to a list
- add_items: Add several items to a list in one call (use this instead of repeating add_item)
- set_item_price: Set a native item price (optionally for store_name); price=null clears only that price
- set_item_store: Replace store assignments with store_name, or clear if omitted
- set_item_stores: Replace all store assignments with store_names; [] clears them
- check_item: Check off (complete) an item
- uncheck_item: Uncheck a previously checked-off item (make it active again)
- delete_item: Permanently remove an item from a list
- get_favorites: Get favorite items for a list
- get_recents: Get recently added items for a list
- list_stores: list stores available for the list (if any)`;
  if (!stores || stores.length === 0) return base;
  const storeList = stores.map(s => s.name).join(', ');
  return `${base}\n\nAvailable stores: ${storeList}`;
}

async function validateStoreName(client, storeName) {
  if (!storeName) return { valid: true, message: null };
  const stores = client.getStores();
  const storeNames = stores.map(s => s.name.toLowerCase());
  if (!storeNames.includes(storeName.toLowerCase())) {
    return { valid: false, message: `Store "${storeName}" not found in list "${client.targetList.name}". Available stores: ${storeNames.join(", ")}.
    Create a new store from the web application or mobile app, then try again.` };
  }
  return { valid: true, message: null };
}

export function register(server, getClient) {
  const { elicitListName, elicitItemChoice, elicitRequiredField } = createElicitationHelpers(server);

  function findPartialMatches(client, itemName, wantChecked = false) {
    const items = client.targetList.items || [];
    const lower = itemName.toLowerCase();
    return items
      .filter(i => Boolean(i.checked) === wantChecked && i.name.toLowerCase().includes(lower))
      .map(i => i.name);
  }

  async function resolveItemName(client, itemName) {
    const exact = client.targetList.getItemByName(itemName);
    if (exact) return itemName;
    const matches = findPartialMatches(client, itemName);
    if (matches.length === 0) throw new Error(`Item "${itemName}" not found in list`);
    if (matches.length === 1) return matches[0];
    return await elicitItemChoice(itemName, matches);
  }

  // Symmetric to resolveItemName, but resolves against checked-off items —
  // used by uncheck_item, which only makes sense on an already-checked item.
  async function resolveCheckedItemName(client, itemName) {
    const exact = client.targetList.getItemByName(itemName);
    if (exact && exact.checked) return itemName;
    const matches = findPartialMatches(client, itemName, true);
    if (matches.length === 0) throw new Error(`No checked-off item matching "${itemName}" found in list`);
    if (matches.length === 1) return matches[0];
    return await elicitItemChoice(itemName, matches);
  }

  let lastStoreSignature = '';

  const registeredTool = server.registerTool("shopping", {
    title: "Shopping Lists & Items",
    description: buildDescription([]),
    inputSchema: {
      action: z.enum(["list_lists", "list_items", "add_item", "add_items",
        "set_item_price", "set_item_store", "set_item_stores", "check_item", "uncheck_item", "delete_item", "get_favorites", "get_recents", "list_stores"]).describe("The shopping action to perform"),
      list_name: z.string().optional().describe("Name of the list (defaults to configured default list)"),
      name: z.string().optional().describe("Item name for add, price/store updates, check, uncheck, or delete"),
      items: z.array(z.union([
        z.string(),
        z.object({
          name: z.string(),
          quantity: z.union([z.number().min(1), z.string().min(1)]).optional(),
          notes: z.string().optional(),
          category: z.enum(valid_categories).optional(),
          store_name: z.string().optional(),
        })
      ])).optional().describe("Items to add (add_items only). Each entry is either a plain item name or an object with name/quantity/notes/category/store_name"),
      quantity: z.union([z.number().min(1), z.string().min(1)]).optional().describe("Item quantity, e.g. 2 or \"500 g\" (add_item only, defaults to 1)"),
      notes: z.string().optional().describe("Notes for the item (add_item only)"),
      include_checked: z.boolean().optional().describe("Include checked-off items (list_items only, default false)"),
      include_notes: z.boolean().optional().describe("Include notes for each item (list_items only, default false)"),
      skip_existing: z.boolean().optional().describe("Leave existing items unchanged, including checked items (add_items only)"),
      category: z.enum(valid_categories).optional().describe("Category for the item (add_item only, defaults to 'other')"),
      store_name: z.string().optional().describe("Assigned store for add_item/set_item_store; price's store for set_item_price (omitted means a price with no store)"),
      store_names: z.array(z.string().trim().min(1)).optional().describe("Complete replacement of assigned stores (set_item_stores only); [] clears all"),
      price: z.number().finite().min(0).nullable().optional().describe("Native price in your AnyList currency, not cents (set_item_price only); 0 is free, null clears the price"),
      price_details: z.string().optional().describe("Price details (set_item_price only); omitted preserves existing details"),
      price_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Price date as YYYY-MM-DD (set_item_price only); omitted preserves existing date"),
    }
  }, async (params) => {
    const { action, list_name, name, quantity, notes, include_checked, include_notes, category } = params;
    if (category && !valid_categories.includes(category)) {
      throw new Error(`Invalid input for field "category": "${category}". Valid categories are: ${valid_categories.join(", ")}`);
    }
    try {
      const client = await getClient();
      switch (action) {
        case "list_lists": {
          await client.connect(list_name || null);
          const stores = client.getStores();
          const sig = stores.map(s => s.name).join(',');
          if (sig !== lastStoreSignature) {
            lastStoreSignature = sig;
            registeredTool.update({ description: buildDescription(stores) });
          }
          const lists = client.getLists();
          if (lists.length === 0) return textResponse("No lists found in the account.");
          const output = lists.map(l => `- ${l.name} (${l.uncheckedCount} unchecked items)`).join("\n");
          return textResponse(`Available lists (${lists.length}):\n${output}`);
        }
        case "list_items": {
          let resolvedListName = list_name;
          if (!resolvedListName && !client.defaultListName) {
            await client.connect(null);
            const lists = client.getLists();
            if (lists.length > 1) {
              resolvedListName = await elicitListName(lists);
            }
          }
          await client.connect(resolvedListName, { refresh: true });
          const stores = client.getStores();
          const sig = stores.map(s => s.name).join(',');
          if (sig !== lastStoreSignature) {
            lastStoreSignature = sig;
            registeredTool.update({ description: buildDescription(stores) });
          }
          const items = await client.getItems(include_checked || false, include_notes || false);
          if (items.length === 0) {
            return { ...textResponse(include_checked
              ? `List "${client.targetList.name}" is empty.`
              : `No unchecked items on list "${client.targetList.name}".`),
              structuredContent: { list_name: client.targetList.name, items } };
          }
          const itemsByCategory = {};
          items.forEach(item => {
            const cat = item.category || 'other';
            if (!itemsByCategory[cat]) itemsByCategory[cat] = [];
            itemsByCategory[cat].push(item);
          });
          const itemList = Object.keys(itemsByCategory).sort().map(category => {
            const categoryItems = itemsByCategory[category].map(item => {
              const qRaw = item.quantity == null ? "" : String(item.quantity).trim();
              const qty = (qRaw && qRaw !== "1") ? ` (${qRaw})` : "";
              const status = item.checked ? " ✓" : "";
              const note = item.note ? ` [${item.note}]` : "";
              const store = item.stores?.length
                ? ` @${item.stores.map(store => store.name || `Unknown store (${store.identifier})`).join(", ")}`
                : item.store ? ` @${item.store}` : "";
              const prices = item.prices?.length ? item.prices.map(price =>
                `${price.amount === null ? "unknown" : price.amount.toFixed(2)}${price.storeId ? ` @${price.storeName || `Unknown store (${price.storeId})`}` : " (no store)"}${price.details ? `; ${price.details}` : ""}${price.date ? `; ${price.date}` : ""}`
              ).join(" | ") : "not set";
              return `  - ${item.name}${qty}${status}${note}${store} [Price: ${prices}]`;
            }).join("\n");
            return `**${category}**\n${categoryItems}`;
          }).join("\n\n");
          return {
            ...textResponse(`Shopping list "${client.targetList.name}" (${items.length} items):\n${itemList}`),
            structuredContent: { list_name: client.targetList.name, items },
          };
        }
        case "set_item_price":
        case "set_item_store":
        case "set_item_stores": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "Which item would you like to update?");
          if (action === "set_item_price" && params.price === undefined) {
            throw new Error('set_item_price requires price (a non-negative number, or null to clear).');
          }
          if (action === "set_item_stores" && !Array.isArray(params.store_names)) {
            throw new Error('set_item_stores requires store_names (use [] to clear).');
          }
          await client.connect(list_name, { refresh: true });
          const resolved = await resolveItemName(client, itemName);
          if (action === "set_item_price") {
            await client.setItemPrice(resolved, params.price, {
              storeName: params.store_name, details: params.price_details, date: params.price_date,
            });
          } else if (action === "set_item_stores") {
            await client.setItemStores(resolved, params.store_names);
          } else {
            await client.setItemStore(resolved, params.store_name);
          }
          return textResponse(`Successfully updated ${action === "set_item_price" ? "price" : "stores"} for "${resolved}" in list "${client.targetList.name}".`);
        }
        case "add_item": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "What item would you like to add?");
          await client.connect(list_name);
          
          const {valid, message} = await validateStoreName(client, params.store_name);
          if (!valid)
            return errorResponse(message); 

          await client.addItem(itemName, quantity || 1, notes || null, params.category || "other", params.store_name || null);
          return textResponse(`Successfully added "${itemName}" to list "${client.targetList.name}"`);
        }
        case "add_items": {
          const entries = params.items;
          if (!entries || entries.length === 0) throw new Error(`Action "add_items" requires a non-empty "items" array`);
          await client.connect(list_name);
          const added = [];
          const skipped = [];
          const failed = [];
          for (const entry of entries) {
            const item = typeof entry === "string" ? { name: entry } : entry;
            try {
              if (params.skip_existing && client.targetList.getItemByName(item.name)) {
                skipped.push(item.name);
                continue;
              }
              if (item.category && !valid_categories.includes(item.category)) {
                throw new Error(`invalid category "${item.category}"`);
              }
              const { valid, message } = await validateStoreName(client, item.store_name);
              if (!valid) throw new Error(message);
              await client.addItem(item.name, item.quantity || 1, item.notes || null, item.category || "other", item.store_name || null);
              added.push(item.name);
            } catch (error) {
              failed.push(`${item.name}: ${error.message}`);
            }
          }
          const summary = [`Added ${added.length} of ${entries.length} items to list "${client.targetList.name}":`];
          added.forEach(n => summary.push(`  ✓ ${n}`));
          skipped.forEach(n => summary.push(`  Skipped existing item (unchanged): ${n}`));
          failed.forEach(f => summary.push(`  ✗ ${f}`));
          return failed.length > 0 ? errorResponse(summary.join("\n")) : textResponse(summary.join("\n"));
        }
        case "check_item": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "What item would you like to check off?");
          await client.connect(list_name);
          const resolvedCheck = await resolveItemName(client, itemName);
          await client.removeItem(resolvedCheck);
          return textResponse(`Successfully checked off "${resolvedCheck}" from list "${client.targetList.name}"`);
        }
        case "uncheck_item": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "What item would you like to uncheck?");
          await client.connect(list_name);
          const resolvedUncheck = await resolveCheckedItemName(client, itemName);
          await client.uncheckItem(resolvedUncheck);
          return textResponse(`Successfully unchecked "${resolvedUncheck}" on list "${client.targetList.name}"`);
        }
        case "delete_item": {
          let itemName = name;
          if (!itemName) itemName = await elicitRequiredField("name", "What item would you like to delete?");
          await client.connect(list_name);
          const resolvedDelete = await resolveItemName(client, itemName);
          await client.deleteItem(resolvedDelete);
          return textResponse(`Successfully deleted "${resolvedDelete}" from list "${client.targetList.name}"`);
        }
        case "get_favorites": {
          await client.connect(list_name || null);
          const items = await client.getFavoriteItems(list_name);
          if (items.length === 0) return textResponse(`No favorite items for list "${client.targetList.name}".`);
          const list = items.map(i => `- ${i.name}${i.details ? ` [${i.details}]` : ''}`).join('\n');
          return textResponse(`Favorite items for "${client.targetList.name}" (${items.length}):\n${list}`);
        }
        case "get_recents": {
          await client.connect(list_name || null);
          const items = await client.getRecentItems(list_name);
          if (items.length === 0) return textResponse(`No recent items for list "${client.targetList.name}".`);
          const list = items.map(i => `- ${i.name}${i.details ? ` [${i.details}]` : ''}`).join('\n');
          return textResponse(`Recent items for "${client.targetList.name}" (${items.length}):\n${list}`);
        }
        case "list_stores": {
          await client.connect(list_name || null, { refresh: true });
          const stores = client.getStores();
          if (stores.length === 0) return {
            ...textResponse(`No stores found for list "${client.targetList.name}".`),
            structuredContent: { list_name: client.targetList.name, stores: [] },
          };
          const list = stores.map(s => `- ${s.name}`).join('\n');
          return {
            ...textResponse(`Stores for "${client.targetList.name}" (${stores.length}):\n${list}`),
            structuredContent: {
              list_name: client.targetList.name,
              stores: stores.map(store => ({ identifier: store.identifier, name: store.name })),
            },
          };
        }
      }
    } catch (error) {
      return errorResponse(`Shopping ${action} failed: ${error.message}`);
    }
  });
}
