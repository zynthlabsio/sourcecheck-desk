/**
 * A scripted OpenAI-compatible mock LLM for the end-to-end test.
 *
 * It plays each agent's part deterministically, keyed on the agent's
 * instructions and on how many tool results the conversation already has:
 *
 *   coordinator : delegate to researcher -> synthesizer -> citation_auditor
 *                 peer -> final brief
 *   researcher  : run one real website_search_wikipedia call -> findings
 *   synthesizer : draft brief with a Sources list (no tool calls)
 *   auditor     : run one real website_fetch_page_text call -> verdict
 *
 * The tool calls it requests are real: the runtime executes them against
 * the live Wikipedia API and the live page, so the test exercises the
 * whole composition, not a simulation of it.
 *
 * Usage: node tests/mock-llm.mjs [port]   (default 8078)
 */

import http from "node:http";

const port = Number(process.argv[2] || 8078);

function toolCall(id, name, args) {
  return {
    role: "assistant",
    content: null,
    tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  };
}

function finalText(text) {
  return { role: "assistant", content: text };
}

function pickTool(tools, fragment) {
  const tool = (tools || []).find((t) => t.function?.name?.includes(fragment));
  return tool?.function?.name;
}

function script(body) {
  const messages = body.messages || [];
  const system = messages.find((m) => m.role === "system")?.content || "";
  const toolResults = messages.filter((m) => m.role === "tool").length;
  const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content || "";
  const tools = body.tools || [];

  if (system.includes("coordinator of SourceCheck Desk")) {
    if (toolResults === 0) {
      return toolCall("c1", pickTool(tools, "researcher"), { request: `Research this question: ${lastUser}` });
    }
    if (toolResults === 1) {
      return toolCall("c2", pickTool(tools, "synthesizer"), { request: `Question: ${lastUser}\n\nFindings:\n${messages.filter((m) => m.role === "tool").at(-1).content}` });
    }
    if (toolResults === 2) {
      return toolCall("c3", pickTool(tools, "citation_auditor"), { request: `Audit this brief:\n${messages.filter((m) => m.role === "tool").at(-1).content}` });
    }
    return finalText("FINAL BRIEF (mock): The brief passed through research, synthesis and audit.\n\nCitation audit\nThe auditor's verdicts are included above.");
  }
  if (system.includes("You are the researcher")) {
    if (toolResults === 0) {
      return toolCall("r1", pickTool(tools, "search_wikipedia"), { query: "solid-state battery", limit: 3 });
    }
    return finalText(`Findings (mock write-up of real tool results):\n${messages.filter((m) => m.role === "tool").at(-1).content.slice(0, 800)}`);
  }
  if (system.includes("You are the writer")) {
    return finalText("DRAFT BRIEF (mock): Solid-state batteries replace the liquid electrolyte of a lithium-ion cell with a solid one [1].\n\nSources\n1. Solid-state battery — Wikipedia — https://en.wikipedia.org/wiki/Solid-state_battery");
  }
  if (system.includes("You are the Citation Auditor")) {
    if (toolResults === 0) {
      return toolCall("a1", pickTool(tools, "fetch_page_text"), { url: "https://en.wikipedia.org/wiki/Solid-state_battery" });
    }
    return finalText("VERDICT (mock): Claim [1] — SUPPORTED. Summary: 1 supported, 0 not supported, 0 could not check.");
  }
  return finalText("(mock) No script for this agent.");
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization, content-type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
  if (req.method === "POST" && req.url.endsWith("/chat/completions")) {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      try {
        const message = script(JSON.parse(raw));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: "mock-1", object: "chat.completion", choices: [{ index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: String(err) } }));
      }
    });
    return;
  }
  res.writeHead(404); res.end();
});

server.listen(port, "127.0.0.1", () => {
  console.log(`mock-llm listening on http://127.0.0.1:${port}/v1`);
});
