# STATUS — Cognizant Open Agentic Web Challenge entry

*Last updated: 2026-12-03. Rules verdict: ../RULES.md.*

## Live and public

- **Live site: https://zynthlabsio.github.io/sourcecheck-desk/**
- **Repo: https://github.com/zynthlabsio/sourcecheck-desk** (public, MIT)
- Deadline: **11 Jan 2027, 16:00 UTC** (23:00 WIB).
  **Submit target: 8 Jan 2027** — three days of buffer. Nothing about
  this entry is due before January; it is built early on purpose.

## Done and verified

- [x] Rules verified from the live challenge page and the official spec
      repo (`../RULES.md`). Stage One requirements all met by the live
      site: conforming manifest JSON, a runtime file, an interaction
      interface.
- [x] Two networks published and validated by our own runtime:
      `research_desk` (coordinator → researcher, synthesizer, peer) and
      `citation_auditor` (auditor), per the spec's MVP Profile 0.3 data
      model.
- [x] Original browser runtime (`runtime/runtime.js`): manifest loading
      and validation, agent loop, sub-agent dispatch, peer protocol
      (manifest fetch, exact-name match, caller-side execution), consent
      hook, write-confirmation hook, step/depth/call budgets.
- [x] Six live, keyless site actions: OpenAlex, Crossref, Wikipedia,
      Hacker News, GitHub repository search, and a page reader (direct
      fetch with a clearly labelled reader-proxy fallback).
- [x] End-to-end test PASSES (`node tests/e2e.mjs`): a scripted model
      endpoint plays all four agents while the page makes REAL calls —
      the Wikipedia search and the auditor's page read must actually
      succeed, the consent card must appear before the peer call, and
      the no-key explorer must return live results.
- [x] Deployed on GitHub Pages; verified live on 2026-12-03: page
      loads, both networks appear in the selector, the peer loads
      through the production `links.json` binding, the explorer returns
      live Wikipedia results, and the spec files serve with
      `Access-Control-Allow-Origin: *` as the spec requires.
- [x] Screenshot captured: `docs/screenshots/desk-with-explorer-results.png`.
- [x] Devpost text drafted: `DEVPOST-DRAFT.md`.
- [x] **Real-model run completed end-to-end** (2026-12-03, recorded in
      `REAL-RUN.md`): the desk ran against a real LLM (pinned
      `nvidia/nemotron-3-ultra-550b-a55b:free` on the keyless Kilo
      free lane, entered at runtime only — the site stays BYOK).
      Brief on solid-state batteries for EVs in 2026; the auditor
      returned 9 SUPPORTED, 1 NOT SUPPORTED (claim removed from the
      brief), 1 PARTIALLY SUPPORTED, 3 COULD NOT CHECK. The real
      model exposed seven bugs (rate-limit bursts, dropped citation
      markers, step-budget exhaustion, auditor over-fetching, table
      rendering, …) — all fixed in the shipped code, E2E re-verified.
- [x] Second screenshot captured:
      `docs/screenshots/brief-with-audit-verdicts.png` — the real
      run's completed brief with its audit verdict table.

## Honestly blocked / by design

- **Real-model behaviour: checked.** The desk is bring-your-own-key
  by design; the pre-submission real-model sanity run is DONE
  (2026-12-03, `REAL-RUN.md`) using a free lane at runtime. The
  on-camera run for the demo video can use the same lane or any key.
- **Otari account: optional.** The rules say "Optionally create an
  Otari account". Credit details are provided upon Devpost
  registration, which has not been done yet.
- **The spec repo was never executed.** It failed a runtime
  execution-risk check when cloned, so the runtime here is an
  independent implementation of the published spec (which the spec
  expressly allows). The repo stays quarantined in `../spec-repo/` —
  read-only reference only.

## Still to do (final submission phase)

1. **Register on Devpost and submit** using `DEVPOST-DRAFT.md`
   (organizer: use the account/identity details already on file).
   Registration also unlocks the Otari credit information. Both
   gallery screenshots are already captured in `docs/screenshots/`.
2. **Re-check the spec version.** The rules pin the spec "as of the
   start of the Submission Period" (11 Nov 2026); the repo's current
   MVP spec is dated 18 Nov 2026 (Profile 0.3) and that is what we
   built to. Re-read for changes in early January before submitting.
3. **Demo video (USER step — narration must be the entrant's own
   voice; AI narration is banned).** Under 2 minutes, on YouTube.
   Ready-to-record outline (≈1:50):
   - 0:00–0:15 — The problem: "AI research tools cite sources nobody
     checks. This is a desk whose citations get checked before you see
     them."
   - 0:15–0:35 — Show the live site. Pick Research Desk, ask a real
     question, point at the live trace as the agents work.
   - 0:35–0:55 — The consent moment: the desk stops and asks before
     contacting a second network. Approve it.
   - 0:55–1:25 — The finished brief with the audit attached. Read one
     SUPPORTED verdict and one flagged claim aloud.
   - 1:25–1:45 — Show `agent-manifest.json` and the Source Explorer
     (works with no key). Mention the auditor is a separate published
     network any site can call.
   - 1:45–1:55 — Close: "Built on the open agentic web spec, MIT
     licensed, live now." Show the URL.
   The run on camera should use a real model — a verified real run
   to imitate is recorded in `REAL-RUN.md`.
4. **Submit by 8 Jan 2027** (deadline 11 Jan 2027, 16:00 UTC).

## Deadline math

- Today: 3 Dec 2026. Time to deadline: ~5.5 weeks. Build is done;
  remaining work is the submission phase above, estimated under a day
  plus video recording. Target submission: **8 Jan 2027**.
