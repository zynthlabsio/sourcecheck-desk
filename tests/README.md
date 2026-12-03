# Tests

## e2e.mjs — full-composition end-to-end test

Drives the real page in headless Chromium (via CDP) against a scripted local
mock LLM and verifies the whole system composes:

coordinator → researcher (a **real** Wikipedia search through the site action)
→ synthesizer → **consent card** → Citation Auditor peer network (a **real**
read of the cited page) → final brief. It also checks that the Source Explorer
runs a live OpenAlex search with no AI key at all.

The mock LLM (`mock-llm.mjs`) is deterministic: it plays each agent's part
based on the agent's instructions and the tool results so far, and the tool
calls it requests are executed for real by the runtime.

The auditor peer is redirected to the local copy through the runtime's
caller-owned peer overrides (Open Agentic Web MVP spec §3.2) — the published
`links.json` is never modified by the test.

```sh
# needs a Chromium binary; CHROME_BIN points at it
CHROME_BIN=/path/to/chrome-headless-shell node tests/e2e.mjs
```

Exits non-zero and prints the failing checks (plus the run trace) on failure.
Internet access is required: the Wikipedia calls are real. (The keyless
explorer check uses Wikipedia because it is reachable from every network we
test on; the OpenAlex and Crossref actions share the same code path and
their endpoints and `Access-Control-Allow-Origin: *` headers are verified
separately at API level.)
