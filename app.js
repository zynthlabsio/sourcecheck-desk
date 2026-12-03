/**
 * SourceCheck Desk page logic.
 *
 * Boots the browser runtime (runtime/runtime.js), registers the site's
 * actions with it, and provides: the ask-the-desk chat, the live trace,
 * the no-key source explorer (the same actions the agents call), the BYOK
 * model settings, and the consent/confirmation dialogs the runtime asks
 * for before contacting a peer site or running a non-read action.
 */

import { AgenticRuntime } from "./runtime/runtime.js";
import { SITE_ACTIONS } from "./site-actions.js";

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = "sourcecheck.llm.v1";

const PROVIDERS = {
  otari: { baseUrl: "https://api.otari.ai/api/v1", model: "alibaba/qwen3.8-flash" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
  openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  groq: { baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
  custom: { baseUrl: "", model: "" },
};

/* ---------------------------------- modals ---------------------------------- */

function modalPromise(modalId, setup) {
  return new Promise((resolve) => {
    const modal = $(modalId);
    setup(modal);
    modal.hidden = false;
    const approve = modal.querySelector("[id$='-approve']");
    const deny = modal.querySelector("[id$='-deny']");
    const done = (value) => {
      modal.hidden = true;
      approve.onclick = deny.onclick = null;
      resolve(value);
    };
    approve.onclick = () => done(true);
    deny.onclick = () => done(false);
  });
}

const requestConsent = ({ origin, networkName, request }) => modalPromise("consent-modal", () => {
  $("consent-text").textContent =
    `The Research Desk wants to run the "${networkName}" agent network published at ${origin}.`;
  $("consent-request").textContent = request || "(no request text)";
});

const confirmAction = ({ name, effect, args }) => modalPromise("confirm-modal", () => {
  $("confirm-text").textContent =
    `The agent wants to run the ${effect} action "${name}". This can change things outside this page.`;
  $("confirm-args").textContent = JSON.stringify(args, null, 2);
});

/* ---------------------------------- trace ---------------------------------- */

function traceEvent(event) {
  const list = $("trace");
  const li = document.createElement("li");
  const label = (text) => { const b = document.createElement("b"); b.textContent = text; return b; };
  switch (event.type) {
    case "run_started":
      li.append(label("Run started"), ` — network ${event.network}`);
      break;
    case "agent_started":
      li.append(label("Agent"), ` ${event.agent} started (depth ${event.depth})`);
      break;
    case "llm_request":
      li.append(label("Model call"), ` — ${event.model}, ${event.toolCount} tools offered`);
      break;
    case "tool_call":
      li.append(label("Tool call"), ` — ${event.tool}`);
      break;
    case "tool_result":
      li.append(label("Tool result"), ` — ${event.tool}: ${event.ok ? "ok" : `failed${event.message ? ` (${event.message})` : ""}`}`);
      if (!event.ok) li.className = "t-error";
      break;
    case "consent_requested":
      li.append(label("Consent"), ` — contact with ${event.origin} requested`);
      li.className = "t-consent";
      break;
    case "action_confirmation_requested":
      li.append(label("Confirmation"), ` — ${event.tool} (${event.effect}) needs your approval`);
      li.className = "t-consent";
      break;
    case "agent_finished":
      li.append(label("Agent"), ` ${event.agent} finished`);
      break;
    case "run_finished":
      li.append(label("Run finished"));
      break;
    case "run_failed":
      li.append(label("Run failed"), ` — ${event.message}`);
      li.className = "t-error";
      break;
    default:
      li.textContent = event.type;
  }
  list.append(li);
  li.scrollIntoView({ block: "nearest" });
}

/* ------------------------------ markdown (tiny) ----------------------------- */

function renderMarkdown(md) {
  const escaped = String(md)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (text) => text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  let list = null;
  const flushList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const lines = escaped.split("\n");
  const splitRow = (row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const isSepRow = (row) => row.includes("-") && /^\s*\|?[\s:|-]+\|?\s*$/.test(row);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trimEnd();
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && isSepRow(lines[i + 1])) {
      flushList();
      const head = splitRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i += 1; }
      i -= 1;
      const th = head.map((c) => `<th>${inline(c)}</th>`).join("");
      const trs = rows.map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] || "")}</td>`).join("")}</tr>`).join("");
      out.push(`<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`);
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (heading) {
      flushList();
      const level = Math.min(heading[1].length + 1, 5);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) { flushList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline((bullet || numbered)[1])}</li>`);
    } else if (line.trim() === "") {
      flushList();
    } else {
      flushList();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  flushList();
  return out.join("\n");
}

/* --------------------------------- settings --------------------------------- */

function loadSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
}

function currentSettings() {
  return {
    baseUrl: $("base-url").value.trim(),
    model: $("model").value.trim(),
    apiKey: $("api-key").value.trim(),
  };
}

function initSettings(runtime) {
  const saved = loadSettings();
  const provider = saved.provider || "otari";
  $("provider-select").value = PROVIDERS[provider] ? provider : "custom";
  $("base-url").value = saved.baseUrl || PROVIDERS.otari.baseUrl;
  $("model").value = saved.model || PROVIDERS.otari.model;
  $("api-key").value = saved.apiKey || "";
  runtime.setSettings(currentSettings());

  $("provider-select").addEventListener("change", () => {
    const preset = PROVIDERS[$("provider-select").value];
    if (preset) { $("base-url").value = preset.baseUrl; $("model").value = preset.model; }
  });
  $("settings-save").addEventListener("click", () => {
    const settings = currentSettings();
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ provider: $("provider-select").value, ...settings }));
    runtime.setSettings(settings);
    $("settings-status").textContent = settings.apiKey
      ? "Saved. Your key stays in this browser and is sent only to the router above."
      : "Saved without a key — routers that require one will refuse the model call.";
  });
  $("settings-clear").addEventListener("click", () => {
    localStorage.removeItem(SETTINGS_KEY);
    $("api-key").value = "";
    runtime.setSettings(currentSettings());
    $("settings-status").textContent = "Key forgotten on this browser.";
  });
  for (const id of ["base-url", "model", "api-key"]) {
    $(id).addEventListener("change", () => runtime.setSettings(currentSettings()));
  }
}

/* ---------------------------------- explorer -------------------------------- */

function initExplorer() {
  const select = $("explorer-tool");
  for (const action of SITE_ACTIONS) {
    const opt = document.createElement("option");
    opt.value = action.name;
    opt.textContent = action.name;
    select.append(opt);
  }
  const syncLabel = () => {
    $("explorer-input-label").textContent =
      select.value === "fetch_page_text" ? "Page URL" : "Search terms";
    $("explorer-input").placeholder =
      select.value === "fetch_page_text" ? "https://example.org/article" : "e.g. solid-state battery";
  };
  select.addEventListener("change", syncLabel);
  syncLabel();

  $("explorer-run").addEventListener("click", async () => {
    const action = SITE_ACTIONS.find((a) => a.name === select.value);
    const value = $("explorer-input").value.trim();
    const box = $("explorer-results");
    if (!value) { box.textContent = "Type a query first."; return; }
    box.textContent = "Working…";
    try {
      const args = action.name === "fetch_page_text" ? { url: value } : { query: value, limit: 5 };
      const result = await action.execute(args);
      box.innerHTML = "";
      if (result && result.ok === false) {
        box.textContent = `The tool could not complete: ${result.reason || "unknown error"}`;
      } else if (Array.isArray(result?.results)) {
        for (const r of result.results) {
          const div = document.createElement("div");
          div.className = "result";
          const a = document.createElement("a");
          a.href = r.url; a.target = "_blank"; a.rel = "noopener";
          a.textContent = r.title || r.repo || r.url;
          const meta = document.createElement("div");
          meta.className = "meta";
          meta.textContent = [r.venue, r.year, r.language, r.stars != null ? `${r.stars} stars` : null,
            r.points != null ? `${r.points} points` : null, r.cited_by != null ? `cited by ${r.cited_by}` : null]
            .filter(Boolean).join(" · ");
          const snippet = document.createElement("div");
          snippet.textContent = r.abstract || r.snippet || r.description || "";
          div.append(a, meta, snippet);
          box.append(div);
        }
        if (!result.results.length) box.textContent = "No results came back for that query.";
      } else if (result?.text) {
        const pre = document.createElement("pre");
        pre.textContent = result.text;
        box.append(pre);
      }
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Raw result (JSON)";
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(result, null, 2);
      details.append(summary, pre);
      box.append(details);
    } catch (err) {
      box.textContent = `The tool failed: ${err.message}`;
    }
  });
}

/* ------------------------------------ main ---------------------------------- */

async function init() {
  const runtime = new AgenticRuntime({ onEvent: traceEvent, requestConsent, confirmAction });
  for (const action of SITE_ACTIONS) runtime.registerAction(action);
  // Caller-owned peer bindings (spec §3.2): a visitor may rebind a named
  // peer for their own browser via localStorage, without touching the
  // published links.json. Used by our end-to-end test to run the whole
  // composition against a local copy of this site.
  try {
    const overrides = JSON.parse(localStorage.getItem("sourcecheck.peerOverrides.v1") || "{}");
    runtime.setPeerOverrides(overrides);
  } catch { /* malformed overrides are ignored */ }
  window.SourceCheckDesk = { runtime };
  initSettings(runtime);
  initExplorer();

  const siteBase = new URL(".", window.location.href).href;
  let site;
  try {
    site = await runtime.loadSite(siteBase);
  } catch (err) {
    $("run-status").textContent = `Could not load this site's agent manifest: ${err.message}`;
    return;
  }

  const select = $("network-select");
  for (const network of site.manifest.networks || []) {
    const opt = document.createElement("option");
    opt.value = network.name;
    opt.textContent = network.name === "research_desk" ? "Research Desk (research + audit)" : "Citation Auditor (standalone)";
    select.append(opt);
  }

  const fillSamples = () => {
    const entry = (site.manifest.networks || []).find((n) => n.name === select.value);
    const chips = $("sample-queries");
    chips.innerHTML = "";
    for (const query of entry?.sample_queries || []) {
      const chip = document.createElement("button");
      chip.className = "chip";
      chip.textContent = query.length > 72 ? `${query.slice(0, 72)}…` : query;
      chip.title = query;
      chip.addEventListener("click", () => { $("request-input").value = query; });
      chips.append(chip);
    }
    $("request-label").textContent = select.value === "research_desk" ? "Your question" : "Brief to audit (with its Sources list)";
  };
  select.addEventListener("change", fillSamples);
  fillSamples();

  $("run-button").addEventListener("click", async () => {
    const request = $("request-input").value.trim();
    if (!request) { $("run-status").textContent = "Type a question first."; return; }
    runtime.setSettings(currentSettings());
    $("run-button").disabled = true;
    $("run-status").textContent = "Agents are working — watch the trace.";
    $("answer").hidden = true;
    try {
      const answer = await runtime.run(select.value, request);
      const box = $("answer");
      box.innerHTML = renderMarkdown(answer);
      box.hidden = false;
      $("run-status").textContent = "Done.";
    } catch (err) {
      $("run-status").textContent = `Run failed: ${err.message}`;
    } finally {
      $("run-button").disabled = false;
    }
  });
}

init();
