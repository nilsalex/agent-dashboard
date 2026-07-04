import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, join, normalize } from "node:path";

const WIDGET_JS = process.argv[2] ?? "/workspace/dist/widget.js";
const MANIFEST_JSON = process.argv[3] ?? "/workspace/dist/manifest.json";
const HARNESS_HTML = process.argv[4] ?? "/workspace/fqc/harness.html";
const MOCK_SDK_JS = process.argv[5] ?? "/workspace/fqc/mock-sdk.js";

const MIME = {
  ".js": "text/javascript",
  ".html": "text/html",
  ".json": "application/json",
};

async function startServer(port) {
  const root = resolve(WIDGET_JS, ".."); // /workspace/dist
  const server = createServer(async (req, res) => {
    try {
      let filePath;
      const url = new URL(req.url, `http://localhost:${port}`);
      if (url.pathname === "/") filePath = HARNESS_HTML;
      else if (url.pathname === "/widget.js") filePath = WIDGET_JS;
      else if (url.pathname === "/manifest.json") filePath = MANIFEST_JSON;
      else if (url.pathname === "/mock-sdk.js") filePath = MOCK_SDK_JS;
      else {
        // Serve other files from the dist root (e.g. css)
        filePath = normalize(join(root, url.pathname));
        if (!filePath.startsWith(root)) {
          res.statusCode = 403;
          res.end("forbidden");
          return;
        }
      }
      const data = await readFile(filePath);
      res.setHeader("content-type", MIME[extname(filePath)] ?? "application/octet-stream");
      res.end(data);
    } catch (err) {
      res.statusCode = 404;
      res.end(String(err.message ?? err));
    }
  });
  await new Promise((r) => server.listen(port, r));
  return server;
}

const failures = [];
function check(name, ok, detail) {
  if (ok) console.log(`  ✓ ${name}`);
  else {
    console.error(`  ✗ ${name}: ${detail ?? "failed"}`);
    failures.push(name);
  }
}

const browser = await chromium.launch();
const page = await browser.newPage();

const consoleErrors = [];
page.on("console", (msg) => {
  if (msg.type() === "error") consoleErrors.push(msg.text());
});
page.on("pageerror", (err) => consoleErrors.push(err.message));

const port = 9876;
const server = await startServer(port);

console.log('PROGRESS {"step":"functional-qc","message":"Running browser tests…"}');
console.log("==> Loading harness");
await page.goto(`http://localhost:${port}/`);

try {
  const host = page.locator("ai-widget");
  await host.waitFor({ timeout: 15_000 });

  // 1. Renders non-empty DOM inside the shadow root
  const childCount = await host.evaluate((el) => {
    const root = el.shadowRoot;
    return root ? root.children.length : 0;
  });
  check("renders non-empty shadow root", childCount > 0, `childCount=${childCount}`);

  // 2. Tailwind styles applied (computed bg on a card element)
  const card = host.locator("[data-testid='card']");
  const cardVisible = await card.isVisible().catch(() => false);
  if (cardVisible) {
    const bg = await card.evaluate((el) => getComputedStyle(el).backgroundColor);
    check("tailwind styles applied (computed bg != transparent)", bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent", `bg=${bg}`);
  } else {
    check("card visible", false, "no [data-testid=card] element");
  }

  // 3. No console errors
  check("no console errors", consoleErrors.length === 0, consoleErrors.join("; "));

  // 4. Overlay leak checks (only if the widget has an open-dialog trigger)
  const openBtn = host.locator("[data-testid='open-dialog']");
  if (await openBtn.count().catch(() => 0) > 0) {
    await openBtn.click();
    const dialogVisible = await host.locator("[role='dialog']").isVisible().catch(() => false);
    check("dialog renders inside shadow root", dialogVisible, "no [role=dialog] in shadow");

    const bodyDialogCount = await page.locator("body > [role=dialog]").count();
    check("no dialog leaked to body", bodyDialogCount === 0, `count=${bodyDialogCount}`);

    const ariaHidden = await page.locator("body > [aria-hidden='true']").count();
    check("no aria-hidden on body siblings", ariaHidden === 0, `count=${ariaHidden}`);

    const scrollLockStyle = await page.locator('head > style:has-text("with-scroll-bars-hidden")').count();
    check("no scroll-lock style in head", scrollLockStyle === 0, `count=${scrollLockStyle}`);

    const bodyScrollLocked = await page.locator("body[data-scroll-locked]").count();
    check("no body[data-scroll-locked]", bodyScrollLocked === 0, `count=${bodyScrollLocked}`);

    const bodyPointerEvents = await page.evaluate(() => getComputedStyle(document.body).pointerEvents);
    check("body pointer-events not disabled", bodyPointerEvents !== "none", `pointerEvents=${bodyPointerEvents}`);

    const focusGuards = await page.locator("body > [data-radix-focus-guard]").count();
    check("no focus guards in body", focusGuards === 0, `count=${focusGuards}`);

    await page.keyboard.press("Escape");
    const dialogClosed = await host.locator("[role='dialog']").isHidden().catch(() => true);
    check("Escape closes dialog", dialogClosed, "dialog still visible after Escape");
  } else {
    console.log("  (skipping overlay checks — no [data-testid=open-dialog] trigger)");
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length > 0) {
  console.error(`\n==> ${failures.length} functional QC check(s) failed: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\n==> All functional QC checks passed");
process.exit(0);
