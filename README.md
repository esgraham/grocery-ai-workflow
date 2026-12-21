# Grocery AI Workflow

This workspace connects VS Code Copilot Chat to:

- **AnyList** through `bobby060/anylist-mcp`
- **Kroger** directly through its official API, exposed by the local comparator
- **Grocery comparison** through a small local MCP server

Kroger provides official product and location APIs. Aldi collection uses a local Playwright browser session on the public Aldi US shopping site, or an optional external data provider.

## Run the local chat website

After configuring the grocery credentials and Aldi session below, run these
commands in **Terminal > New Terminal** (PowerShell), from this workspace:

They use npm's configured registry; configure npm locally if your environment
requires a custom package source.

```powershell
npm install
npm install --global @github/copilot@1.0.112
copilot --no-auto-update
```

Sign in through the Copilot CLI's login flow with your company-approved account,
then exit the CLI and start the website:

```powershell
npm run web
```

Open **http://127.0.0.1:3000** in your browser. Enter an example prompt or your own
message into **Your prompt**, then click **Send prompt**. AnyList recipe lists,
recipe details, and collection lists are read automatically without approval prompts.
Kroger store searches, Kroger/ALDI product searches, and basket price comparisons
also run without approval prompts, and your chosen Kroger store is saved
automatically. Other calls, including AnyList modifications, require individual approval; inspect
the tool name and exact arguments before choosing **Allow once**. Choose **Deny**
to prevent that call. There is no second SDK permission card for the same call. Answer
follow-up questions (such as selecting a Kroger store) in the cards shown below
the conversation. Requests expire after two minutes.

When you select a Kroger store, the assistant uses **select_kroger_store** to save
the store name, eight-digit ID, and search ZIP without another approval prompt.
The selection is saved locally in `.grocery/kroger-store.json`. Future chats and website
restarts reuse that store, including in price-testing mode. Ask to change your
Kroger store to replace it. **New chat** does not clear the saved selection.
The website focuses on comparing prices and building a grocery list; there are
no standalone **Search Aldi** or **Find Kroger stores** buttons. Request store
changes in the prompt instead.
This local preference is excluded from Git and Docker builds and does not
access AnyList. Other MCP clients do not automatically inherit this preference.

### Remember preferred products

After Kroger/ALDI searches finish, **Preferred products** shows a dropdown for
each item at each store, with package sizes and the prices just retrieved.
Choose your usual product (for example organic butter); it saves automatically
without another approval. This remembers a product at **each** store, not which
store you will buy it from, and does not place orders or modify AnyList.

Press **Compare my selected items** to compare your saved choices with fresh
prices, without typing a prompt or entering preferences again. This also works
after **New chat** or a website restart. Only saved selections are compared;
missing products/prices and incomplete basket totals must be identified, not
replaced with alternatives. Saved preferences are no longer listed separately
above the product dropdowns.

### Build a cheapest grocery list and export it

After selecting a product for an item at both Kroger and ALDI, click **Build
cheapest grocery list**. This checks fresh prices for those exact selections
without an AI prompt and chooses the lowest comparable unit price for each item.
It normalizes recognized weight, volume, and count sizes (including `2 x 8 oz`);
weight and fluid ounces are never mixed. The lower positive promotional price is
used when supplied; retailer eligibility conditions may apply. Displayed ALDI
original prices are retained separately from its current sale price. Connected
Kroger coupon offers are included as described below. Ties prefer ALDI.
The list shows the chosen store, package size, price basis, normalized unit price,
estimates, and check time. This is best value among your choices, not a search for
the cheapest product anywhere, and a larger package can cost more at checkout.

Missing selections, missing exact products/prices, ambiguous sizes, and incompatible
units appear under **Needs your attention** and are excluded from export, not
silently replaced. Select equivalent varieties yourself; matching units does not
prove that brands or quality are equivalent. No complete-basket savings are claimed.

Enter an existing AnyList list name and click **Review and add to AnyList**.
Review the exact item names and notes in the approval card, then choose **Allow
once**. New items have quantity one, with their chosen store/location, size,
price, unit price, and price-check time in their notes. Existing items with the
same product name, including checked items, are skipped without changing notes,
quantities, or checked status. Generic names that differ from the product name
remain separate. No items are removed and no orders are placed.

An export is not retried automatically: check AnyList after an error because
some items may have been added. Build again before another export. The preview
is kept only in the current website session and is cleared by new prompts,
changed selections, **New chat**, or restart. Prices are snapshots from building,
not checkout guarantees. Building works in price-testing mode, but export is
disabled and blocked by the server while AnyList is disconnected.

If your usual product is missing, use **Find my product** under that item's
dropdown. Enter its brand, variety or size (for example "organic salted butter").
This searches only that item's store for fresh prices, without another AI prompt,
tool approval or AnyList access. Choose the matching result to save it under the
original item (for example "butter"), not the more detailed search phrase.
Other items and stores are unchanged. Search errors keep previous choices;
an empty search explicitly shows no products found. Results are still limited
retailer matches, not a complete inventory.

Choices survive **New chat** and website restarts. They are stored in the ignored
local `.grocery/product-preferences.json` file by item name and store. Prices are
never saved as preferences: every new comparison searches the retailers again.
Use the same item name on the next run (capitalization and extra spaces do not
matter). If the preferred Kroger product is absent from search results, its
product ID is looked up directly for that store. ALDI uses the saved product URL,
with an additional search by product name if necessary.

If a preferred product is not found in fresh results, its current price is
**unknown**; another product is not silently selected. ALDI searches cover only
rendered results, so "not found" does not prove a product is out of stock. Products
without stable IDs or ALDI product URLs cannot be saved. Search results show when
prices were checked; they are not guaranteed checkout prices or stock.

### Include sales and Kroger account coupons

Comparisons must show regular versus promotional prices and disclose coupon
coverage. To connect your Kroger digital coupons, first save your Kroger store
in the application, then run locally:

```powershell
npm run kroger:setup
```

In the separate Chromium window, sign in personally and select **In-Store** at
the same store saved in the application. Setup does not enter credentials,
change the app's store, clip/unclip coupons, or place orders. It verifies the
login and store in a fresh browser context before saving Kroger-only cookies and
local storage to `.grocery/kroger-coupons-session.json`. This file contains
authentication tokens: keep it private and out of backups/shares. The entire
`.grocery` directory is excluded from Git and Docker builds. Session data is not
passed to Copilot; returned coupon descriptions and clipping status are tool
results and, like other comparison results, may be processed by Copilot.

After saving product choices, compare or build again. Each saved exact Kroger
product is checked on its authenticated product page for displayed public and
account coupon offers, clipped status, expiration, and complete terms. Other
search candidates are explicitly **not checked**. Product-page offers are not an
exhaustive search of account-wide or basket offers. Store/mode mismatches,
expired sign-ins, challenges, missing readable offers, and layout changes are
reported as **unverified/unavailable**, never as proof there are no coupons.
Repeat setup when sign-in expires or you request a different store.

Only the observed repeatable **5X-event, buy ONE (1), dollar-off** coupon template
is automatically deducted, and only when already clipped, within its verified
redemption window, matched to the exact product, and the website price matches
the fresh API price. Boundary dates, clearance/manager specials, per-weight
prices, incomplete or different terms are not automatically discounted.
At most one eligible coupon is used (the largest discount); coupons never stack.
Unclipped offers, single-use/unknown redemption rules, multi-buy requirements,
basket thresholds, pickup/delivery restrictions, percentages, and fuel points
are shown separately with their terms, not guessed into a one-package total.
You must clip any desired offers yourself. Verify eligibility and price at checkout.

The list preview shows sales, applied coupons, and conditional/unverified offers
for both stores. New AnyList items retain the chosen product's sale/coupon details
in their notes. ALDI personalized/basket coupon coverage is not verified.
Unverified offers may change which store is cheapest; no lowest checkout-basket
guarantee is made. Restart the website after code updates; changing session data
alone does not require restarting it. Docker users must explicitly mount the
private Kroger session read-only; the image never includes it.

In website prompts, **recipes** means all recipes in your connected AnyList
account by default, including recipes outside collections. You can explicitly
narrow the scope, for example "recipes in my Breakfast collection", or specify
another source. For account-wide tasks, the assistant is instructed to list
recipes without a search filter and report how many it found and reviewed.
Recipe lists are paged (20 summaries by default, maximum 50 per call), with a total
count and next offset. "Recipes 1-20" selects the first page in AnyList's returned
order, not recipe IDs 1 through 20. The assistant reads details by recipe name
when needed. Changes still require a preview and confirmation.

The status line shows the current stage (connecting, waiting for Copilot, running
a tool, or waiting for your approval). While a prompt runs, the page shows elapsed
time and when activity was last reported. Expand **Activity for this prompt** for
timestamped tool/startup events. Copilot's response appears as it is generated.
An absence of activity is not proof that work is progressing. Completion says
**Finished**; failures appear as errors, and a lost website connection is labeled
explicitly instead of continuing to display a working status.

The website runs locally on Windows and starts the existing Node grocery MCP
servers itself: Docker and VS Code Chat are not needed for this website. AnyList's
local dependencies and Aldi's Chromium browser still need to be installed.
The root `.env` is loaded on startup, but credentials are never sent to the browser.
Keep this terminal running; **Ctrl+C** stops the site. Use **New chat** when the
current request has finished to start a separate conversation.

This is a single-user, localhost-only app. Tabs share the current conversation;
it is separate from VS Code's chat. Prompts and tool results are processed
by your Copilot account and may count against its usage limits. Copilot may retain
session history according to its normal settings; the website does not save a
separate transcript. Do not enter credentials into the prompt box.

If Copilot is not authenticated, run its login flow again. The standalone SDK
does not automatically inherit VS Code's sign-in. If your organization requires
a particular CLI installation, set `COPILOT_CLI_PATH` to its approved executable
path in `.env`. Otherwise the website locates `copilot` on PATH. SDK 1.0.34 and
CLI 1.0.112 use protocol 3; CLI 1.0.117 uses protocol 4 and is incompatible with
this SDK. Keep the CLI pinned and use `copilot --no-auto-update` when signing in
so the login command does not select an incompatible auto-updated runtime.
Protocol compatibility has been checked; authenticated responses, tool approvals,
and cleanup must also be verified after signing in or upgrading either component.
Optional `COPILOT_MODEL` selects an account-supported model;
otherwise Copilot's default is used. Set `GROCERY_WEB_PORT` to change the local
port. Use the printed `127.0.0.1` URL, not a network address or remote tunnel.

### Test prices without connecting to AnyList

Stop the existing website with **Ctrl+C**, then run:

```powershell
npm run web:prices
```

Refresh the page and check for **Price testing only: AnyList is disconnected**.
Click **Compare test groceries**, then **Send prompt** to use eggs, milk, butter,
bread, peanut butter, and lean ground beef. Kroger may need your ZIP and store;
Aldi uses your saved In-Store session. These are live price searches, not mock prices.

This mode does not start the AnyList MCP server or expose any AnyList tools,
even if a prompt asks for them. **New chat** keeps AnyList disconnected.
It does not stop separate AnyList servers running in VS Code or other apps;
keep those stopped while testing. To restore the regular website, stop this
process and run `npm run web` only when you intend to reconnect to AnyList.

## 1. Configure secrets

```powershell
Copy-Item .env.example .env
```

Fill in:

- AnyList email/password and default list
- Kroger developer Client ID/secret
- Kroger ZIP
- Optional Aldi provider URL/key/store ID

Never commit `.env` or the `.aldi` browser session directory.

### Install AnyList dependencies

AnyList runs locally, separately from the comparator's Docker image. From the
workspace root, install its dependencies using npm's configured registry:

```powershell
npm ci --omit=dev --prefix .\vendor\anylist-mcp
```

If your environment requires a custom package source, configure it outside this
repository. Use your organization's approved authentication process if needed,
and never put registry tokens in this repository. A missing `dotenv` package
when starting AnyList usually means this installation step has not completed.
Rebuilding the comparator does not install AnyList's local dependencies.

### Set up Aldi In-Store collection

Run locally on Windows (not inside Docker):

```powershell
npm install
npx playwright install chromium
npm run aldi:setup -- "ALDI - GRE 74 - Fishers"
```

In the browser that opens, select the exact store and **In-Store**, then confirm.
Setup waits up to five minutes for your selection; no Aldi login is required. It verifies
that the store/mode survive a fresh browser context before saving the session to
`.aldi/session.json`. Treat that file as sensitive: it contains browser cookies
and local storage. Do not share it. Docker mounts the directory read-only.

With `ALDI_SOURCE` empty, an existing `ALDI_API_URL` takes precedence; otherwise a
saved browser session enables website collection. With neither, comparisons
remain Kroger-only. Set `ALDI_SOURCE=website`, `provider`, or `off` to override.
The website uses the saved store, **not** the ZIP supplied to `compare_basket`.

The `search_aldi_products` tool works independently of Kroger credentials.
It reads up to 10 currently rendered search results and returns name, size,
price, price basis (package or displayed weight unit), USD currency, product URL,
store, In-Store mode, and collection timestamp. Website-estimated package prices
are explicitly flagged with `priceIsEstimate`; displayed unit prices include
`unitPrice` and `unitPriceUnit`. These are **website-listed
In-Store prices**, not guaranteed checkout prices or stock. Search candidates
are not automatically matched by size/brand or used to declare a cheapest basket;
compare equivalent products and units before drawing conclusions.

Every search checks the page header before and after collection. A different
store/mode, missing price, unknown layout, expired session, or
access challenge produces an error, never invented prices or an automatic
switch to delivery. A recognized "no items match" page returns an empty list.
Search-result and empty-state headings allow capitalization changes made by
ALDI, but must still match the exact search phrase; store/mode checks remain strict.
There is no CAPTCHA/bot-protection bypass. If collection
fails, rerun setup and inspect the site normally. Use only as permitted by the
site's terms; keep baskets small. This is a private, unofficial integration and
may break when the site changes.

## 2. Register Kroger credentials

Create an application at https://developer.kroger.com/manage/apps/register and enable product/location access.

Set `KROGER_CLIENT_ID` and `KROGER_CLIENT_SECRET` in `.env`. Docker Compose passes
these to the comparator; no Python, `uvx`, or Kroger SDK package is needed.
The comparator requests an OAuth client-credentials token with the
`product.compact` scope and calls `https://api.kroger.com/v1/locations` and
`https://api.kroger.com/v1/products` directly.

Use `search_nearby_kroger_stores` with a ZIP, select a returned eight-digit
`locationId`, then call `search_kroger_products` with `query` and
`krogerLocationId`, or `compare_basket`. Product responses preserve regular and
promotional prices when supplied by Kroger; absent prices mean unknown, not free.
The ZIP is an explicit tool argument rather than an automatically selected store.
See the [official API documentation](https://developer.kroger.com/documentation).

This replaces the separate Python Kroger MCP entry in `.mcp.json`. It covers
store/product search and comparisons, not customer login, carts, or order history.
If VS Code retains the old `kroger` server, stop it and reload the window.

## 3. Start supporting containers

Run this setup command in VS Code's **Terminal > New Terminal**, using
PowerShell with the grocery-ai-workflow folder as the working directory:

```powershell
docker compose build comparator
```

AnyList runs locally from its checked-out source. The comparison server, including
direct Kroger API access and Aldi browser collection, runs through Docker.
Rebuild the comparator after updating its dependencies or source. Its image
includes Chromium and the browser's system dependencies.

## 4. Reload VS Code MCP servers

Open the Command Palette and choose **MCP: List Servers**, then start:

- `grocery-comparator`
- `anylist`

## 5. Run prompts in Copilot Chat (alternative to the website)

The AnyList `shopping` tool can read and update native **Price** and **Stores**
fields. `list_items` returns every assigned store and each native per-store price
in both text and structured data; `list_stores` returns available store names and
IDs. Use `set_item_price` to set/clear a price and `set_item_stores` to replace
assignments. These calls preserve notes, quantity, checked status, and unrelated
prices. They do not create stores. See the [shopping tool reference](vendor/anylist-mcp/docs/tools.md#shopping)
for arguments and examples. Restart the AnyList MCP server and website after
updating so their tool schemas reload. Write calls still require approval.
The website's cheapest-list export described above continues to add notes and
skip existing items; native-field updates are separate shopping-tool actions.

The prompts below are **chat messages, not terminal commands**.

1. Keep the grocery-ai-workflow folder open in VS Code and Docker running.
2. Open **Copilot Chat** using the chat icon. You can use the same Copilot chat
   where you configured this project.
3. For standard VS Code Copilot Chat, select **Agent** mode and use
   **Configure Tools** to enable the `grocery-comparator` and `anylist` tools
   if they are not already enabled.
4. Paste one example prompt into the chat message box and send it.
5. Approve MCP tool calls when prompted. Review proposed recipe/list changes
   before allowing them.

Only setup commands in `powershell` code blocks belong in the terminal.
Messages in `text` code blocks belong in the website's prompt box or Copilot Chat. You do not enter them
on the Aldi website or in the AnyList app.

If Copilot cannot find the grocery tools, use **MCP: List Servers** to check
that both servers started successfully, then check the chat's tool selection.
For Kroger searches, include your five-digit ZIP in the prompt; the comparator
does not automatically use the ZIP from `.env` as a tool argument.

### Example prompts

```text
Search Aldi for goat cheese using my saved Fishers In-Store session.
Show package sizes, website-listed prices, and source links.
```

```text
Organize all recipes in AnyList into useful collections by cuisine and meal type.
Do not delete recipes or move one off a collection without first showing the proposed changes.
```

```text
Read my Groceries list from AnyList. Search nearby Kroger stores near [five-digit ZIP],
ask me to select one, then compare each item's cost at that Kroger and Aldi.
```
