# SourceCheck Desk

**Research briefs whose citations are independently re-read and checked by a second agent network — before you see them.**

SourceCheck Desk is an open agentic website built by [Zynth Labs](https://github.com/zynthlabsio) for the
[Cognizant Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com). It follows the
[Open Agentic Web MVP Profile 0.3](https://github.com/cognizant-ai-labs/agentic-web): the agent networks are
published as data (JSON), run entirely in the visitor's browser, and use the visitor's own choice of LLM
router and key — this site has no server and pays for no one's inference.

**Live site:** https://zynthlabsio.github.io/sourcecheck-desk/

## What it does

Ask the **Research Desk** a question. Three agents go to work:

1. **Coordinator** — plans the job and delegates.
2. **Researcher** — searches live public sources (OpenAlex, Wikipedia, Hacker News, GitHub) through the
   site's own actions and returns structured findings with URLs.
3. **Synthesizer** — writes a compact brief in which every factual claim carries a numbered citation.

Then, before you see the answer, the coordinator hands the draft to a second, separately published network —
the **Citation Auditor** — using the spec's peer protocol (manifest resolution + a visitor consent card).
The auditor re-reads each cited page and reports, claim by claim: **supported**, **not supported**, or
**could not check**. The coordinator softens or drops anything the auditor could not support.

The Citation Auditor is published as its own network
(`https://zynthlabsio.github.io/sourcecheck-desk/citation_auditor`), so **any other agentic website can
call it** under the same protocol — it runs in their visitors' browsers, on their own model settings, and
never receives their keys.

Every run is observable: the page shows a live trace of agent starts, model calls, tool calls, consent
requests and results. The desk's search tools also work without any AI key — try the Source Explorer on
the page.

## How it is put together

| File | Role |
|---|---|
| `agent-manifest.json` | The site's published index: networks, front agents, LLM router metadata, peer policy, site actions |
| `research_desk.network.json` | The research network (coordinator → researcher, synthesizer, + the auditor peer) in the Neuro SAN data model, serialized as JSON |
| `citation_auditor.network.json` | The auditor network, published independently so peers can call it |
| `links.json` | Peer bindings: `research_desk`'s `citation_auditor` reference resolves to the auditor's URL |
| `runtime/runtime.js` | Our own browser runtime: loads and validates networks, runs the agent loop (delegation, peer calls with consent, site actions with confirmation for writes), enforces step/depth/call budgets, fails closed |
| `site-actions.js` | The site's actions, offered to agents as `website_*` tools: `search_openalex`, `search_crossref`, `search_wikipedia`, `search_hacker_news`, `search_github_repos`, `fetch_page_text` |
| `index.html`, `app.js`, `styles.css` | The product interface: ask-the-desk chat, live trace, source explorer, BYOK model settings |

The runtime is an independent implementation of the published specification — the spec expressly allows
different implementations that produce and consume the same public artifacts and behaviors. No code from
the reference runtime is included.

### Models and keys

Inference is bring-your-own-key. Presets cover Mozilla Otari (`https://api.otari.ai/api/v1`, the router the
challenge provides credits for), OpenRouter, OpenAI and Groq, plus any custom OpenAI-compatible endpoint.
Keys are stored only in the visitor's browser (localStorage) and are sent only to the chosen router —
never to this site's host, never to a peer network.

### The page reader fallback

`fetch_page_text` first tries to read a page directly from the browser. Many publishers block that with
CORS, so on failure it falls back to the public reader proxy at `r.jina.ai` and labels the result
`via: "reader-proxy"`. If both fail, the action reports the claim's source as unreadable, and the auditor
marks the claim **could not check** rather than guessing.

## Run it locally

```sh
python3 -m http.server 8080 --directory .
# open http://127.0.0.1:8080/
```

Open **AI model settings**, pick a provider, paste a key, save, then ask a question. The Source Explorer
and the spec files need no key.

## Tests

`tests/e2e.mjs` drives the real page in headless Chromium against a scripted local mock LLM
(`tests/mock-llm.mjs`) and verifies the whole composition end to end: coordinator → researcher (real
Wikipedia search) → synthesizer → consent card → Citation Auditor peer (real page read) → final brief.
See `tests/README.md`.

## License

MIT — see [LICENSE](LICENSE). The agent networks' instructions are public by design, as the specification
intends; reuse them under the same license.
