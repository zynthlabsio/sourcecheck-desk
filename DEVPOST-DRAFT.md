# Devpost submission draft — SourceCheck Desk

*Draft only. Do not submit yet: registration and submission happen in the
final step (see STATUS.md). Deadline: 11 Jan 2027, 16:00 UTC.*

## Project name

SourceCheck Desk

## Tagline (elevator pitch)

Research briefs whose citations are re-read and checked by a second,
independent agent network before you see them.

## Links

- Live site: https://zynthlabsio.github.io/sourcecheck-desk/
- Code: https://github.com/zynthlabsio/sourcecheck-desk (MIT)
- Demo video: TO RECORD — must be under 2 minutes and narrated by the
  entrant personally (AI narration is not allowed). Script outline in
  STATUS.md.

## Inspiration

AI research tools answer fluently and cite sources. The catch is that
nobody checks the citations: models cite papers that do not say what the
answer claims, and pages that do not exist. We wanted to use the open
agentic web the way it is meant to be used — not one agent doing
everything, but a second, separate agent network whose only job is to
doubt the first one.

## What it does

SourceCheck Desk is an agentic website built on the Open Agentic Web
specification (MVP Profile 0.3). It publishes two agent networks:

- **Research Desk.** A coordinator agent delegates to a researcher, which
  searches live public sources (OpenAlex, Crossref, Wikipedia, Hacker
  News, GitHub), then to a synthesizer, which writes a short brief in
  which every claim carries a citation.
- **Citation Auditor.** A separate network, published on its own so any
  site can call it. Before the brief reaches the reader, the desk asks
  the visitor for consent, then calls the auditor as a peer. The auditor
  re-reads each cited page and marks every claim SUPPORTED, NOT
  SUPPORTED, or COULD NOT CHECK. The final answer is the brief with the
  audit attached.

Everything runs in the visitor's browser. There is no server and no
account. The visitor brings their own model key (Mozilla Otari is the
preset; OpenRouter, OpenAI, Groq, or any OpenAI-compatible endpoint
works), and the key never leaves their browser except to the router they
chose. A no-key Source Explorer lets anyone run the same live searches
the agents use, so the site is useful even before you add a key.

## How we built it

The site is plain HTML, CSS, and JavaScript with no build step, hosted
on GitHub Pages. The networks are described in the spec's data model:
an `agent-manifest.json`, one resolved network JSON per network, and a
`links.json` that binds the desk's symbolic reference to the auditor to
its published URL. Because the spec is a data model rather than a
library, we wrote our own small runtime (`runtime/runtime.js`, about 300
lines) that loads and validates manifests, runs the agent loop, and
handles sub-agent calls, peer calls, consent, and write confirmations
exactly as the spec describes. The page's own capabilities are exposed
to the agents as site actions (`website_*` tools), as the spec intends.

The whole composition is covered by an end-to-end test
(`tests/e2e.mjs`) that drives the real page in a browser against a
scripted model endpoint while the site actions make real calls to the
live sources — so the test proves the plumbing, the consent flow, and
the peer call, not just the model's text.

## Challenges we ran into

The hardest design problem was honesty. A citation checker that quietly
fails is worse than none, so the auditor has a third verdict, COULD NOT
CHECK, and the page reader labels text that came through a reader proxy
instead of pretending it fetched the page itself. The second problem
was practical: public APIs rate-limit and fail, so the researcher works
with several independent sources, and a failed search returns an error
the agents can see and route around rather than a silent empty result.

## Accomplishments that we're proud of

- Two genuinely separate networks: the auditor is not a mode of the
  desk, it is a published peer with its own manifest, and the desk can
  only reach it through the spec's peer protocol, consent included.
- The audit is mechanical, not vibes: the auditor re-reads the actual
  cited pages at run time.
- No backend at all. The full stack — manifest, runtime, agents, tools —
  is static files anyone can fork, host, and point their own agents at.

## What we learned

Writing the runtime taught us the spec from the inside: how much of an
agent network is data (the manifest really is the program), and how
consent and write-confirmation stop being policy text and become simple
mechanical gates once you implement them. We also learned that a
checker agent changes the first agent's behaviour — the synthesizer
writes more careful claims when it knows it will be audited.

## What's next

- Let visitors register their own peer bindings in the page, so a desk
  can audit against an auditor hosted anywhere.
- Add more checker types: numeric-claim checking against source tables,
  and date/freshness checks.
- Publish a small directory page listing other agentic websites our
  networks can call, so the desk's world gets bigger than our own site.

## Built with

- Open Agentic Web specification (MVP Profile 0.3) — agent manifests,
  network definitions, links, peer protocol
- JavaScript (browser runtime written from scratch, no framework)
- Mozilla Otari (preset LLM router; any OpenAI-compatible router works)
- OpenAlex, Crossref, Wikipedia, Hacker News (Algolia), GitHub public
  APIs — all keyless
- GitHub Pages (hosting), Node.js + headless Chromium (end-to-end tests)

## Team

Zynth Labs — solo build.
