import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { extname, resolve, join, normalize, dirname } from "node:path";

const STATIC_PORT = 9876;
const CONTROL_PORT = 9877;
const CONTROL_HOST = "127.0.0.1";

const WIDGET_JS = process.env.WIDGET_JS ?? "/workspace/dist/widget.js";
const MANIFEST_JSON = process.env.MANIFEST_JSON ?? "/workspace/dist/manifest.json";
const HARNESS_HTML = process.env.HARNESS_HTML ?? "/fqc/harness.html";
const MOCK_SDK_JS = process.env.MOCK_SDK_JS ?? "/fqc/mock-sdk.js";

const MIME = {
  ".js": "text/javascript",
  ".html": "text/html",
  ".json": "application/json",
};

// ── Static file server ─────────────────────────────────────────────────────
function createStaticServer() {
  const root = resolve(WIDGET_JS, ".."); // /workspace/dist
  return createServer(async (req, res) => {
    try {
      let filePath;
      const url = new URL(req.url, `http://localhost:${STATIC_PORT}`);
      if (url.pathname === "/") filePath = HARNESS_HTML;
      else if (url.pathname === "/widget.js") filePath = WIDGET_JS;
      else if (url.pathname === "/manifest.json") filePath = MANIFEST_JSON;
      else if (url.pathname === "/mock-sdk.js") filePath = MOCK_SDK_JS;
      else {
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
}

// ── Control API server ─────────────────────────────────────────────────────
async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res, status, obj) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(obj));
}

async function createControlServer(page, consoleErrors) {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://localhost:${CONTROL_PORT}`);
      const path = url.pathname;

      if (req.method === "POST" && path === "/screenshot") {
        const body = JSON.parse(await readBody(req) || "{}");
        const outPath = body.out;
        if (!outPath) return sendJson(res, 400, { error: "missing 'out'" });
        await mkdir(dirname(outPath), { recursive: true });
        await page.screenshot({ path: outPath, fullPage: false });
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "POST" && path === "/click") {
        const body = JSON.parse(await readBody(req) || "{}");
        const selector = body.selector;
        if (!selector) return sendJson(res, 400, { error: "missing 'selector'" });
        const host = page.locator("ai-widget");
        const el = host.locator(selector);
        await el.scrollIntoViewIfNeeded().catch(() => {});
        await el.click({ timeout: 5000 });
        await page.waitForTimeout(500);
        return sendJson(res, 200, { ok: true });
      }

      if (req.method === "GET" && path === "/dom") {
        const html = await page.locator("ai-widget").evaluate((el) => {
          const root = el.shadowRoot;
          return root ? root.innerHTML : "";
        });
        return sendJson(res, 200, { html });
      }

      if (req.method === "GET" && path === "/console-errors") {
        return sendJson(res, 200, { errors: [...consoleErrors] });
      }

      if (req.method === "GET" && path === "/interactive") {
        const elements = await page.locator("ai-widget").evaluate((el) => {
          const root = el.shadowRoot;
          if (!root) return [];
          const nodes = root.querySelectorAll('button, [role="button"], [data-testid^="open-"]');
          return Array.from(nodes).map((node, i) => {
            let selector;
            if (node.getAttribute("data-testid")) {
              selector = `[data-testid="${node.getAttribute("data-testid")}"]`;
            } else if (node.id) {
              selector = `#${node.id}`;
            } else {
              selector = `button:nth-of-type(${i + 1})`;
            }
            const label = node.getAttribute("aria-label") || node.textContent?.trim().slice(0, 40) || selector;
            return { selector, label };
          });
        });
        return sendJson(res, 200, { elements });
      }

      sendJson(res, 404, { error: `unknown route: ${req.method} ${path}` });
    } catch (err) {
      sendJson(res, 500, { error: String(err.message ?? err) });
    }
  });
  await new Promise((r) => server.listen(CONTROL_PORT, CONTROL_HOST, r));
  return server;
}

// ── Thin client ─────────────────────────────────────────────────────────────
async function clientRequest(method, path, body) {
  const { default: http } = await import("node:http");
  const res = await new Promise((resolve, reject) => {
    const req = http.request(
      { host: CONTROL_HOST, port: CONTROL_PORT, method, path, headers: body ? { "content-type": "application/json" } : {} },
      resolve,
    );
    req.on("error", reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
  const text = await new Promise((r) => {
    let data = "";
    res.on("data", (chunk) => (data += chunk));
    res.on("end", () => r(data));
  });
  if (res.statusCode && res.statusCode >= 400) {
    throw new Error(`control API ${method} ${path} -> ${res.statusCode}: ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function runClient(command, args) {
  switch (command) {
    case "screenshot": {
      const outIdx = args.indexOf("--out");
      const out = outIdx >= 0 ? args[outIdx + 1] : "/tmp/screenshot.png";
      await clientRequest("POST", "/screenshot", { out });
      console.log(out);
      return;
    }
    case "click": {
      const selIdx = args.indexOf("--selector");
      const selector = selIdx >= 0 ? args[selIdx + 1] : undefined;
      if (!selector) throw new Error("click requires --selector");
      await clientRequest("POST", "/click", { selector });
      console.log("clicked");
      return;
    }
    case "dom": {
      const result = await clientRequest("GET", "/dom");
      console.log(result.html);
      return;
    }
    case "console-errors": {
      const result = await clientRequest("GET", "/console-errors");
      console.log(JSON.stringify(result.errors));
      return;
    }
    case "interactive": {
      const result = await clientRequest("GET", "/interactive");
      console.log(JSON.stringify(result.elements));
      return;
    }
    default:
      throw new Error(`unknown command: ${command}\nUsage: render.mjs [serve|screenshot|click|dom|console-errors|interactive] ...`);
  }
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  const [command, ...args] = process.argv.slice(2);

  if (command === "serve" || command === undefined) {
    const staticServer = createStaticServer();
    await new Promise((r) => staticServer.listen(STATIC_PORT, r));
    console.log(`[render] static server on :${STATIC_PORT}`);

    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 480, height: 640 } });
    const consoleErrors = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(err.message));

    await page.goto(`http://localhost:${STATIC_PORT}/`);
    const widgetReady = await page.locator("ai-widget").waitFor({ timeout: 15_000 }).then(() => true).catch(() => false);
    if (widgetReady) {
      console.log("[render] widget ready");
    } else {
      console.warn("[render] widget did not appear within 15s — control API will serve an empty page");
    }

    const controlServer = await createControlServer(page, consoleErrors);
    console.log(`[render] control API on :${CONTROL_PORT}`);

    // Block until killed
    await new Promise(() => {});
  } else {
    await runClient(command, args);
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
