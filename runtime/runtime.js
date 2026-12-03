/**
 * SourceCheck Desk browser runtime.
 *
 * An independent implementation of the Open Agentic Web MVP Profile (0.3):
 * it loads a site's agent-manifest.json, fetches and validates the resolved
 * network definitions it declares, and runs the agent network entirely in
 * the visitor's browser. Agents talk to an OpenAI-compatible LLM router
 * chosen by the visitor (BYOK) or defaulted by the site manifest. Agents
 * can call:
 *
 *   - other agents in the same network (delegation),
 *   - peer agent networks by URL or by a symbolic name resolved through
 *     links.json (loaded and run locally, after visitor consent, on the
 *     visitor's own router — a peer never receives the visitor's key),
 *   - site actions registered by the hosting page, offered to the model as
 *     website_* tools. Arguments are validated; write/irreversible actions
 *     require explicit visitor confirmation before they run.
 *
 * Execution is bounded (steps per invocation, delegation depth, total tool
 * calls) and fails closed with visible errors. Every step is reported to
 * the host page through onEvent so the visitor can watch the run.
 *
 * No third-party code. MIT licensed (see repository LICENSE).
 */

const HARD_MAX_STEPS = 25;
const HARD_MAX_DEPTH = 4;
const HARD_MAX_CALLS = 80;

function sanitizeName(name) {
  return String(name).replace(/[^a-zA-Z0-9_-]/g, "_");
}

function isHttpUrl(value) {
  return typeof value === "string" && /^https?:\/\//i.test(value);
}

/** Expand {placeholders} in instructions from commondefs replacement strings. */
function expandInstructions(text, replacements) {
  if (!text) return "";
  let out = String(text);
  for (let i = 0; i < 3; i += 1) {
    const next = out.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key) =>
      Object.prototype.hasOwnProperty.call(replacements, key) ? replacements[key] : match);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Minimal JSON-Schema check for tool arguments (type/required/enum/items). */
function validateArgs(schema, args, label) {
  if (!schema || typeof schema !== "object") return null;
  const value = args && typeof args === "object" ? args : {};
  if (schema.type === "object") {
    for (const key of schema.required || []) {
      if (!(key in value) || value[key] === undefined || value[key] === "") {
        return `${label}: missing required argument "${key}"`;
      }
    }
    for (const [key, sub] of Object.entries(schema.properties || {})) {
      if (!(key in value)) continue;
      const err = validateValue(sub, value[key], `${label}.${key}`);
      if (err) return err;
    }
  }
  return null;
}

function validateValue(schema, value, label) {
  if (!schema || typeof schema !== "object") return null;
  const t = schema.type;
  if (t === "string" && typeof value !== "string") return `${label} must be a string`;
  if (t === "integer" && (!Number.isInteger(value))) return `${label} must be an integer`;
  if (t === "number" && (typeof value !== "number" || Number.isNaN(value))) return `${label} must be a number`;
  if (t === "boolean" && typeof value !== "boolean") return `${label} must be a boolean`;
  if (t === "array") {
    if (!Array.isArray(value)) return `${label} must be an array`;
    if (schema.items) {
      for (const item of value) {
        const err = validateValue(schema.items, item, label);
        if (err) return err;
      }
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    return `${label} must be one of: ${schema.enum.join(", ")}`;
  }
  return null;
}

/**
 * Validate a resolved network definition. Returns a list of problems;
 * an empty list means the network may run.
 */
export function validateNetwork(def, frontMan) {
  const problems = [];
  if (!def || typeof def !== "object") return ["network definition is not an object"];
  if (!Array.isArray(def.tools) || def.tools.length === 0) {
    problems.push("network has no agents (\"tools\" must be a non-empty array)");
    return problems;
  }
  const names = new Set();
  for (const agent of def.tools) {
    if (!agent || typeof agent.name !== "string" || !agent.name) {
      problems.push("an agent is missing its name");
      continue;
    }
    if (names.has(agent.name)) problems.push(`duplicate agent name "${agent.name}"`);
    names.add(agent.name);
    if (!agent.function || typeof agent.function.description !== "string") {
      problems.push(`agent "${agent.name}" is missing function.description`);
    }
  }
  if (frontMan && !names.has(frontMan)) {
    problems.push(`front agent "${frontMan}" is not defined in the network`);
  }
  for (const agent of def.tools) {
    for (const tool of agent.tools || []) {
      if (typeof tool === "string") {
        if (!names.has(tool) && !isHttpUrl(tool)) {
          // Symbolic peer reference: must be resolvable through links.json
          // at runtime; record it as a soft reference, checked when called.
          continue;
        }
      } else if (tool && typeof tool === "object" && !tool.url) {
        problems.push(`agent "${agent.name}" has a tool entry that is neither a name, a URL, nor an MCP descriptor with a url`);
      }
    }
  }
  return problems;
}

export class AgenticRuntime {
  /**
   * @param {object} hooks
   *   onEvent(event)                 - trace events for the host page
   *   requestConsent(info) -> bool   - before contacting a peer origin
   *   confirmAction(info) -> bool    - before a write/irreversible site action
   */
  constructor(hooks = {}) {
    this.onEvent = hooks.onEvent || (() => {});
    this.requestConsent = hooks.requestConsent || (async () => false);
    this.confirmAction = hooks.confirmAction || (async () => false);
    this.actions = new Map(); // name -> {name, description, effect, inputSchema, execute}
    this.site = null;         // {base, manifest, links}
    this.settings = null;     // {baseUrl, apiKey, model}
    this.peerOverrides = {};  // caller-owned peer bindings: {network: {symbolic: url}}
  }

  /**
   * Set caller-owned peer bindings. Per the spec, a binding supplied at
   * runtime by the caller is caller-owned: it takes precedence over the
   * publisher's links.json for this browser only and never modifies the
   * published file.
   */
  setPeerOverrides(overrides) {
    this.peerOverrides = overrides || {};
  }

  emit(type, detail = {}) {
    try { this.onEvent({ type, ...detail }); } catch { /* host page errors must not break runs */ }
  }

  /** Register a site action (see the spec's site-action contract). */
  registerAction(definition) {
    if (!definition || !definition.name || typeof definition.execute !== "function") {
      throw new Error("site action needs a name and an execute function");
    }
    this.actions.set(definition.name, {
      effect: "read",
      inputSchema: { type: "object", properties: {} },
      ...definition,
    });
  }

  setSettings(settings) {
    this.settings = settings;
  }

  /** Load agent-manifest.json (and links.json when present) from a site base URL. */
  async loadSite(base) {
    const cleanBase = base.endsWith("/") ? base : `${base}/`;
    const manifest = await this.fetchJson(new URL("agent-manifest.json", cleanBase).href);
    let links = { version: 1, networks: {} };
    try {
      links = await this.fetchJson(new URL("links.json", cleanBase).href);
    } catch { /* links.json is optional for sites without symbolic peers */ }
    this.site = { base: cleanBase, manifest, links };
    return this.site;
  }

  async fetchJson(url) {
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`GET ${url} failed with HTTP ${res.status}`);
    return res.json();
  }

  networkEntry(name) {
    const entry = (this.site?.manifest?.networks || []).find((n) => n.name === name);
    if (!entry) throw new Error(`network "${name}" is not published in this site's manifest`);
    return entry;
  }

  /** Fetch and validate one of this site's own published networks. */
  async loadOwnNetwork(name) {
    const entry = this.networkEntry(name);
    const url = new URL(entry.hocon, this.site.base).href;
    const def = await this.fetchJson(url);
    const problems = validateNetwork(def, entry.front_man);
    if (problems.length) throw new Error(`network "${name}" is invalid: ${problems.join("; ")}`);
    return { def, entry, url };
  }

  /**
   * Resolve a peer reference (URL or symbolic name) to {peerBase, networkName, url}.
   * Follows the spec's peer protocol: the manifest is fetched from the site
   * base derived from the network URL.
   */
  resolvePeer(ref, fromNetworkName) {
    let url = ref;
    if (!isHttpUrl(ref)) {
      const binding = this.peerOverrides?.[fromNetworkName]?.[ref]
        || this.site?.links?.networks?.[fromNetworkName]?.[ref];
      if (!binding) return null;
      url = binding;
    }
    const clean = url.replace(/\/$/, "");
    const idx = clean.lastIndexOf("/");
    if (idx < 0) return null;
    return { peerBase: `${clean.slice(0, idx + 1)}`, networkName: clean.slice(idx + 1), url: clean };
  }

  async loadPeer(ref, fromNetworkName) {
    const resolved = this.resolvePeer(ref, fromNetworkName);
    if (!resolved) throw new Error(`cannot resolve peer reference "${ref}"`);
    const policy = this.site?.manifest?.peer_policy;
    const allowed = this.site?.manifest?.allowed_peers || [];
    const sameOrigin = new URL(resolved.peerBase).origin === new URL(this.site.base).origin;
    if (policy && policy.mode === "closed" && !sameOrigin && !allowed.some((o) => resolved.peerBase.startsWith(o))) {
      throw new Error(`peer origin ${new URL(resolved.peerBase).origin} is not in this site's allowed_peers`);
    }
    const manifest = await this.fetchJson(new URL("agent-manifest.json", resolved.peerBase).href);
    const entry = (manifest.networks || []).find((n) => n.name === resolved.networkName);
    if (!entry) throw new Error(`peer site does not publish a network named "${resolved.networkName}"`);
    const defUrl = new URL(entry.hocon, resolved.peerBase).href;
    const def = await this.fetchJson(defUrl);
    const problems = validateNetwork(def, entry.front_man);
    if (problems.length) throw new Error(`peer network "${resolved.networkName}" is invalid: ${problems.join("; ")}`);
    return { def, entry, resolved };
  }

  /** Run one of this site's networks with a plain-language request. */
  async run(networkName, request) {
    if (!this.settings || !this.settings.baseUrl || !this.settings.model) {
      throw new Error("No LLM router is configured. Open AI model settings and choose a provider and model first.");
    }
    const { def, entry } = await this.loadOwnNetwork(networkName);
    const budget = { calls: 0 };
    this.emit("run_started", { network: networkName, frontMan: entry.front_man });
    try {
      const answer = await this.runAgent({
        networkName, def, agentName: entry.front_man, request, depth: 0, budget,
      });
      this.emit("run_finished", { network: networkName });
      return answer;
    } catch (err) {
      this.emit("run_failed", { network: networkName, message: err.message });
      throw err;
    }
  }

  agentByName(def, name) {
    return (def.tools || []).find((a) => a.name === name);
  }

  /** Build the model-visible tool list for one agent. */
  buildTools(networkName, def, agent) {
    const tools = [];
    const handlers = new Map();
    for (const tool of agent.tools || []) {
      if (typeof tool === "string" && this.agentByName(def, tool)) {
        const sub = this.agentByName(def, tool);
        const fnName = `agent_${sanitizeName(tool)}`;
        tools.push({
          type: "function",
          function: {
            name: fnName,
            description: sub.function.description,
            parameters: sub.function.parameters || {
              type: "object",
              properties: { request: { type: "string", description: "The request in plain language." } },
              required: ["request"],
            },
          },
        });
        handlers.set(fnName, { kind: "agent", agentName: tool });
      } else if (typeof tool === "string") {
        const resolved = this.resolvePeer(tool, networkName);
        if (!resolved) continue; // unresolvable references are simply not offered; calls fail closed
        const fnName = `peer_${sanitizeName(resolved.networkName)}`;
        tools.push({
          type: "function",
          function: {
            name: fnName,
            description: `Ask the "${resolved.networkName}" agent network published at ${resolved.url}. It runs here in this browser, on your own model settings. Keep the request self-contained and under 140 characters of identifying detail; never include names, emails or other personal data.`,
            parameters: {
              type: "object",
              properties: { request: { type: "string", description: "A self-contained request for the peer network's front agent." } },
              required: ["request"],
            },
          },
        });
        handlers.set(fnName, { kind: "peer", ref: tool });
      }
      // MCP descriptor objects are part of the spec but not offered by this runtime.
    }
    // Site actions are offered to every agent as website_* tools (the
    // manifest's actions.agentTools decides which ones exist).
    const offered = this.site?.manifest?.actions?.agentTools || [...this.actions.keys()];
    for (const name of offered) {
      const action = this.actions.get(name);
      if (!action) continue;
      const fnName = `website_${sanitizeName(name)}`;
      tools.push({
        type: "function",
        function: { name: fnName, description: action.description, parameters: action.inputSchema },
      });
      handlers.set(fnName, { kind: "action", action });
    }
    return { tools, handlers };
  }

  async runAgent({ networkName, def, agentName, request, depth, budget }) {
    const agent = this.agentByName(def, agentName);
    if (!agent) throw new Error(`agent "${agentName}" not found in network "${networkName}"`);
    if (depth > HARD_MAX_DEPTH) throw new Error(`delegation depth limit (${HARD_MAX_DEPTH}) exceeded`);
    const replacements = def.commondefs?.replacement_strings || {};
    const instructions = expandInstructions(agent.instructions || "", replacements);
    const { tools, handlers } = this.buildTools(networkName, def, agent);
    const maxSteps = Math.min(def.max_steps || 12, HARD_MAX_STEPS);
    const messages = [
      { role: "system", content: instructions },
      { role: "user", content: request },
    ];
    this.emit("agent_started", { network: networkName, agent: agentName, depth });
    for (let step = 0; step < maxSteps; step += 1) {
      const reply = await this.callModel(messages, tools);
      const toolCalls = reply.tool_calls || [];
      if (!toolCalls.length) {
        const text = reply.content || "";
        this.emit("agent_finished", { network: networkName, agent: agentName, depth });
        return text;
      }
      messages.push({ role: "assistant", content: reply.content || null, tool_calls: toolCalls });
      for (const call of toolCalls) {
        budget.calls += 1;
        if (budget.calls > HARD_MAX_CALLS) throw new Error(`tool call budget (${HARD_MAX_CALLS}) exceeded`);
        const result = await this.dispatchTool({
          networkName, def, call, handlers, depth, budget,
        });
        messages.push({ role: "tool", tool_call_id: call.id, content: result });
      }
    }
    throw new Error(`agent "${agentName}" exceeded its step limit (${maxSteps})`);
  }

  async dispatchTool({ networkName, def, call, handlers, depth, budget }) {
    const fnName = call.function?.name || "";
    let args = {};
    try { args = JSON.parse(call.function?.arguments || "{}"); } catch { /* handled below */ }
    const handler = handlers.get(fnName);
    this.emit("tool_call", { network: networkName, tool: fnName, args });
    if (!handler) {
      return JSON.stringify({ status: "error", message: `unknown tool "${fnName}"` });
    }
    try {
      if (handler.kind === "agent") {
        const sub = this.agentByName(def, handler.agentName);
        const schema = sub.function.parameters;
        const err = validateArgs(schema, args, fnName);
        if (err) return JSON.stringify({ status: "error", message: err });
        const subRequest = typeof args.request === "string" ? args.request : JSON.stringify(args);
        const text = await this.runAgent({
          networkName, def, agentName: handler.agentName, request: subRequest, depth: depth + 1, budget,
        });
        return JSON.stringify({ status: "succeeded", result: text });
      }
      if (handler.kind === "peer") {
        const resolved = this.resolvePeer(handler.ref, networkName);
        const origin = resolved ? new URL(resolved.peerBase).origin : handler.ref;
        this.emit("consent_requested", { network: networkName, origin, peer: resolved?.networkName });
        const approved = await this.requestConsent({
          origin, networkName: resolved?.networkName, request: String(args.request || "").slice(0, 300),
        });
        if (!approved) return JSON.stringify({ status: "cancelled", message: "The user declined to contact the peer site. Nothing was sent." });
        const peer = await this.loadPeer(handler.ref, networkName);
        const text = await this.runAgent({
          networkName: peer.entry.name, def: peer.def, agentName: peer.entry.front_man,
          request: String(args.request || ""), depth: depth + 1, budget,
        });
        return JSON.stringify({ status: "succeeded", result: text });
      }
      // Site action
      const action = handler.action;
      const err = validateArgs(action.inputSchema, args, fnName);
      if (err) return JSON.stringify({ status: "error", message: err });
      if (action.effect && action.effect !== "read") {
        this.emit("action_confirmation_requested", { network: networkName, tool: fnName, effect: action.effect });
        const approved = await this.confirmAction({ name: action.name, effect: action.effect, args });
        if (!approved) return JSON.stringify({ status: "cancelled", message: "The visitor declined this action. Nothing changed." });
      }
      const result = await action.execute(args);
      this.emit("tool_result", { network: networkName, tool: fnName, ok: !(result && result.ok === false) });
      return JSON.stringify({ status: "succeeded", result });
    } catch (err) {
      this.emit("tool_result", { network: networkName, tool: fnName, ok: false, message: err.message });
      return JSON.stringify({ status: "error", message: err.message });
    }
  }

  /** One OpenAI-compatible chat completion round. Returns the assistant message. */
  async callModel(messages, tools) {
    const { baseUrl, apiKey, model } = this.settings;
    const url = `${baseUrl.replace(/\/$/, "")}/chat/completions`;
    this.emit("llm_request", { model, toolCount: tools.length });
    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ model, messages, tools: tools.length ? tools : undefined, tool_choice: tools.length ? "auto" : undefined }),
      });
    } catch (err) {
      throw new Error(`Could not reach the LLM router at ${baseUrl}: ${err.message}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`LLM router returned HTTP ${res.status}. ${text.slice(0, 300)}`);
    }
    const data = await res.json();
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error("LLM router returned no message");
    return message;
  }
}
