import { createWebApp } from "./web-app.js";

const port = Number(process.env.GROCERY_WEB_PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("GROCERY_WEB_PORT must be a port from 1 to 65535.");
const priceTestMode = process.argv.includes("--price-test");
const app = createWebApp(undefined, { priceTestMode });
app.server.on("error", (error) => {
  console.error(`Website startup failed: ${error.message}`);
  process.exitCode = 1;
});
app.server.listen(port, "127.0.0.1", () => {
  console.log(`Grocery chat: http://127.0.0.1:${port}`);
  if (priceTestMode) console.log("Price testing only: AnyList is disconnected. Use the Compare test groceries example.");
  console.log("Uses your Copilot account. Review each tool call in the website. Press Ctrl+C to stop.");
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    try { await app.close(); } catch (error) { console.error("Website shutdown failed:", error.message); process.exitCode = 1; }
  });
}
