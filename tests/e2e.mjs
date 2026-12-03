/**
 * End-to-end test for SourceCheck Desk.
 *
 * Serves this repository locally, starts the scripted mock LLM, drives the
 * real page in headless Chromium over CDP, and runs a full Research Desk
 * question. The run must compose the whole system:
 *
 *   coordinator -> researcher (a REAL Wikipedia search through the site
 *   action) -> synthesizer -> consent card -> Citation Auditor peer network
 *   (a REAL read of the cited Wikipedia page) -> final brief.
 *
 * The peer binding is redirected to the local copy through the runtime's
 * caller-owned peer overrides (spec §3.2) — the published links.json is
 * not touched.
 *
 * Usage:
 *   CHROME_BIN=/path/to/chrome-headless-shell node tests/e2e.mjs
 * CHROME_BIN defaults to the Playwright cache location used in our lab.
 */

import http from "node:http";
import https from "node:https";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE_PORT = 8077;
const MOCK_PORT = 8078;
const SITE = `http://127.0.0.1:${SITE_PORT}/`;
const CHROME = process.env.CHROME_BIN
  || `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell`;

const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".md": "text/markdown" };

function serveStatic() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, SITE).pathname);
      const file = path.join(ROOT, urlPath === "/" ? "index.html" : urlPath);
      if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end("not found"); return;
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
        "Access-Control-Allow-Origin": "*",
      });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(SITE_PORT, "127.0.0.1", () => resolve(server));
  });
}

/**
 * Optional authenticating proxy relay. Some test networks (including our
 * lab sandbox) only allow egress through an authenticated HTTP proxy named
 * by the standard https_proxy environment variable, and headless Chromium
 * cannot answer a proxy auth prompt. When https_proxy is set, this relay
 * listens on loopback without auth and forwards to the real proxy with the
 * credentials from the environment. When it is not set, Chromium goes
 * direct and no relay runs. No credential is ever written to disk.
 */
function startProxyRelay() {
  const upstream = process.env.https_proxy || process.env.HTTPS_PROXY;
  if (!upstream) return Promise.resolve(null);
  const u = new URL(upstream);
  const auth = u.username ? `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString("base64")}` : null;
  const proxyHost = u.hostname;
  const proxyPort = Number(u.port || 3128);
  const server = http.createServer((req, res) => {
    const target = new URL(req.url);
    const headers = { ...req.headers, host: target.host };
    if (auth) headers["Proxy-Authorization"] = auth;
    const transport = target.protocol === "https:" ? https : http;
    const fwd = transport.request({
      host: proxyHost, port: proxyPort, method: req.method, path: req.url, headers,
    }, (up) => { res.writeHead(up.statusCode, up.headers); up.pipe(res); });
    fwd.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(fwd);
  });
  server.on("connect", (req, clientSocket, head) => {
    const upstreamSocket = net.connect(proxyPort, proxyHost, () => {
      let lines = `CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n`;
      if (auth) lines += `Proxy-Authorization: ${auth}\r\n`;
      lines += "\r\n";
      upstreamSocket.write(lines);
    });
    let buffer = Buffer.alloc(0);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const idx = buffer.indexOf("\r\n\r\n");
      if (idx === -1) return;
      upstreamSocket.off("data", onData);
      const statusLine = buffer.slice(0, buffer.indexOf("\r\n")).toString();
      if (!statusLine.includes("200")) { clientSocket.destroy(); upstreamSocket.destroy(); return; }
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const rest = buffer.slice(idx + 4);
      if (rest.length) clientSocket.write(rest);
      if (head && head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    };
    upstreamSocket.on("data", onData);
    upstreamSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstreamSocket.destroy());
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

/* ------------------------------- tiny CDP client ------------------------------ */

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
}

async function connectBrowser(port) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) {
        const { webSocketDebuggerUrl } = await res.json();
        const ws = new WebSocket(webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          ws.addEventListener("open", resolve, { once: true });
          ws.addEventListener("error", reject, { once: true });
        });
        return new Cdp(ws);
      }
    } catch { /* browser not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("headless Chromium did not start");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const failures = [];
  const check = (name, ok) => {
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
    if (!ok) failures.push(name);
  };

  const staticServer = await serveStatic();
  const relay = await startProxyRelay();
  const mock = spawn(process.execPath, [path.join(ROOT, "tests", "mock-llm.mjs"), String(MOCK_PORT)], { stdio: "inherit" });
  const chrome = spawn(CHROME, [
    // --ignore-certificate-errors: our lab sandbox routes egress through a
    // TLS-re-signing proxy whose local CA the headless shell's built-in
    // verifier does not know. Test-environment plumbing only; the shipped
    // site is plain static files and needs nothing of the sort in a real
    // browser.
    "--no-sandbox", "--disable-gpu", "--disable-quic", "--ignore-certificate-errors", "--remote-debugging-port=9222",
    ...(relay ? [`--proxy-server=http://127.0.0.1:${relay.port}`, "--proxy-bypass-list=127.0.0.1;localhost"] : []),
    `--user-data-dir=/tmp/scdesk-e2e-${Date.now()}`, "about:blank",
  ], { stdio: "ignore" });

  try {
    const cdp = await connectBrowser(9222);
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const evaluate = async (expression) => {
      const result = await cdp.send("Runtime.evaluate", {
        expression, returnByValue: true, awaitPromise: true,
      }, sessionId);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "page evaluation failed");
      return result.result.value;
    };
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Page.navigate", { url: SITE }, sessionId);
    await sleep(2500);

    check("page loads and the network selector is populated",
      await evaluate(`document.querySelectorAll('#network-select option').length === 2`));

    // Point the page at the mock LLM and rebind the auditor peer to the local copy.
    await evaluate(`(() => {
      localStorage.setItem('sourcecheck.llm.v1', JSON.stringify({
        provider: 'custom',
        baseUrl: 'http://127.0.0.1:${MOCK_PORT}/v1',
        model: 'mock-model',
        apiKey: 'test-key'
      }));
      localStorage.setItem('sourcecheck.peerOverrides.v1', JSON.stringify({
        research_desk: { citation_auditor: '${SITE}citation_auditor' }
      }));
      location.reload();
      return true;
    })()`);
    await sleep(2500);

    await evaluate(`(() => {
      document.getElementById('request-input').value = 'What is a solid-state battery?';
      document.getElementById('run-button').click();
      return true;
    })()`);

    let finished = false;
    let consentClicks = 0;
    for (let i = 0; i < 120 && !finished; i += 1) {
      await sleep(1000);
      const state = await evaluate(`(() => ({
        consentVisible: !document.getElementById('consent-modal').hidden,
        answer: document.getElementById('answer').innerText || '',
        status: document.getElementById('run-status').innerText || '',
        trace: document.getElementById('trace').innerText || ''
      }))()`);
      if (state.consentVisible) {
        consentClicks += 1;
        await evaluate(`document.getElementById('consent-approve').click()`);
      }
      if (state.answer.includes("FINAL BRIEF (mock)")) {
        finished = true;
        check("coordinator composed researcher + synthesizer + auditor and returned the final brief", true);
        check("consent card was shown before contacting the peer", consentClicks >= 1);
        check("trace shows the real Wikipedia site action", state.trace.includes("website_search_wikipedia"));
        check("the Wikipedia search actually succeeded (not just called)", state.trace.includes("website_search_wikipedia: ok"));
        check("trace shows the peer tool call", state.trace.includes("peer_citation_auditor"));
        check("the auditor's page read actually succeeded", state.trace.includes("website_fetch_page_text: ok"));
      }
      if (state.status.startsWith("Run failed")) {
        console.log("Run failed:", state.status);
        console.log("Trace so far:\n", state.trace);
        break;
      }
    }
    if (!finished) check("run completed within 120 seconds", false);

    // The source explorer must work with no LLM at all.
    const explorerOk = await evaluate(`(async () => {
      document.getElementById('explorer-tool').value = 'search_wikipedia';
      document.getElementById('explorer-input').value = 'solid-state battery';
      // Two attempts: this lab's direct egress is flaky, and a visitor on a
      // bad network would simply click again.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        document.getElementById('explorer-run').click();
        for (let i = 0; i < 30; i += 1) {
          await new Promise((r) => setTimeout(r, 1000));
          const text = document.getElementById('explorer-results').innerText || '';
          if (text.includes('Raw result')) return true;
          if (text.startsWith('The tool')) break;
        }
      }
      return document.getElementById('explorer-results').innerText || false;
    })()`);
    check("source explorer runs a live Wikipedia search without any key", explorerOk === true);
    if (explorerOk !== true) console.log("explorer result:", explorerOk);
  } finally {
    chrome.kill("SIGKILL");
    mock.kill("SIGKILL");
    staticServer.close();
    if (relay) relay.server.close();
  }

  if (failures.length) {
    console.error(`\nE2E FAILED: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("\nE2E PASSED");
}

main().catch((err) => { console.error(err); process.exit(1); });
