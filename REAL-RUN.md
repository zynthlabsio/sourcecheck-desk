# REAL-RUN — SourceCheck Desk with a real model

*2026-12-03. Companion to STATUS.md. The scripted-model E2E
(`tests/e2e.mjs`) proves the composition; this records what happened
when the desk ran against a real LLM.*

## Setup

- **Lane:** Kilo Code gateway free lane (keyless, no signup) via a
  local relay on this machine. The site is BYOK by design; the page's
  settings were pointed at the relay at runtime only. No key exists
  for this lane, and nothing was committed to the repo or the site.
- **Model (pinned):** `nvidia/nemotron-3-ultra-550b-a55b:free`.
  The lane's `kilo-auto/free` alias rotates underlying models, so the
  exact model was pinned for reproducibility. The model returned
  proper OpenAI-style `tool_calls` throughout.
- **Driver:** headless Chromium driving the real page and runtime (the
  same code paths as `tests/e2e.mjs`), peer resolved through the
  production `links.json` to the live site's manifest.
- **Question (identical for every run):** "Give me a short brief on
  the state of solid-state batteries for electric vehicles in 2026."
- The consent card appeared and was approved once in every completed
  run — the peer was never contacted without it.

## Runs

| # | When (UTC) | Outcome | Auditor verdicts |
|---|------------|---------|------------------|
| 1 | 07:13–07:23 | Completed (~18 model calls) | 3 SUPPORTED, 11 COULD NOT CHECK, 0 NOT SUPPORTED |
| 2 | 07:24–07:39 | Completed | 2 SUPPORTED, 12 COULD NOT CHECK, 0 NOT SUPPORTED |
| 3 | 07:45–07:54 | **Failed**: coordinator exceeded its step limit (14) | — (run failed visibly, no answer presented as complete) |
| 4 | 07:55–08:10 | Brief completed; **audit did not complete** (auditor exceeded its step limit) | none — coordinator presented the brief with an explicit "audit could not complete" note |
| 5 | 08:10–08:21 | **Completed end-to-end** (~20 model calls) | **9 SUPPORTED, 1 NOT SUPPORTED, 1 PARTIALLY SUPPORTED, 3 COULD NOT CHECK** (14 claim rows) |

Run 5 is the recorded confirmation run; its output is the screenshot
in `docs/screenshots/brief-with-audit-verdicts.png`.

### Run 5 detail

Flow: coordinator → researcher (7 batched search rounds, then its
write-up) → synthesizer → consent card → citation_auditor peer
(3 page fetches + Crossref searches) → coordinator presented the
brief with the audit attached.

Brief quality: coherent, current, honest about gaps; `[n]` citation
markers intact and matching a numbered Sources list (9 sources).
The auditor re-read the cited pages and returned a per-claim verdict
table. The single NOT SUPPORTED claim ("no company demonstrating
>1 GWh/year") was **removed from the brief by the coordinator**, as
the desk is designed to do, and the removal is stated in the audit
section. Verdicts spot-checked against the fetched source text
(e.g. the Wikipedia market-status quote) — accurate.

Honest caveats:

- Sources 4–5 in run 5's list are Crossref *searches* rather than
  documents. The claims resting on them are absence-of-evidence
  claims ("no primary papers returned"), which the auditor verified
  by repeating the searches — acceptable, but weaker sourcing craft
  than the rest of the list.
- The Samsung SDI claims could not be checked: the fetched page text
  was unreadable (the auditor reported it as blocked by an overlay),
  so those claims are flagged unverified rather than endorsed.
- The synthesizer was asked to use at most six sources and used
  nine. The audit still completed because the auditor's own
  five-source cap held.

## Bugs the real model exposed — and the fixes

All fixes are in the shipped code; the scripted E2E passes with the
final versions.

1. **Auditor fetch bursts tripped Wikipedia's rate limiter**
   (run 1: six parallel fetches, HTTP 429 on most, hence the wall of
   COULD NOT CHECK). Fix, in `site-actions.js`: page reads are paced
   through a serial queue (900 ms apart), retried with backoff on
   429/5xx, and only then fall back to the labelled reader proxy.
   The auditor is also instructed to fetch one page at a time.
2. **The coordinator dropped the brief's `[n]` markers** when
   presenting it (run 1). Fix: the coordinator must present the
   brief verbatim — markers and numbered Sources unchanged — and
   never add sources of its own.
3. **A pseudo-source appeared in the Sources list** ("Researcher
   summary of evidence gaps", run 1). Fix: the synthesizer may cite
   only sources the researcher actually opened; the researcher's
   own summary is never a source.
4. **Briefs cited sources nobody can re-read** (paywalled DOI and
   publisher pages, forum threads cited as evidence), making claims
   structurally unverifiable. Fix: researcher and synthesizer now
   prefer freely readable full-text sources, flag facts that rest
   only on abstracts/metadata, and treat forum threads as "what
   people are saying", never as evidence.
5. **Step-budget exhaustion** (runs 3–4). This model often makes
   one tool call per round instead of batching, and kept searching
   instead of writing up: the researcher burned its 14 steps, the
   coordinator retried it, then started researching itself and also
   exhausted its budget. Fixes: `max_steps` raised
   (research_desk 14 → 25, citation_auditor 14 → 25; the runtime's
   hard caps still bound every run); the researcher is told to
   batch independent searches into single responses; the coordinator
   is explicitly barred from calling `website_*` tools itself and
   given a fallback procedure for a failing researcher.
6. **The auditor ground through all 14 sources of a brief one by
   one and died at its step limit before writing any verdict**
   (run 4). Fixes: the auditor checks the FIRST FIVE sources only,
   must then stop fetching and write verdicts with what it has;
   claims on later sources get COULD NOT CHECK (not attempted). The
   synthesizer is asked to keep source lists short (≤ 6).
7. **Audit verdict tables rendered as raw pipe text** in the page.
   Fix: the page's Markdown renderer (`app.js`) now renders tables,
   with matching styles (`styles.css`).

Behaviour worth noting: the failure modes were honest throughout —
a visible "Run failed" instead of a half-finished answer presented
as done (run 3), an explicit "the audit could not complete" note
instead of invented verdicts (run 4), and removal of the one
unsupported claim rather than a quiet edit (run 5).

## Screenshot note

`docs/screenshots/brief-with-audit-verdicts.png` shows run 5's
completed brief with its audit table. After fix 7 (table rendering)
the image was re-rendered from run 5's recorded raw output through
the page's own renderer — replayed through the page using the
project's scripted-mock pattern — so the screenshot matches the
shipped UI exactly. Content is the real run's, byte for byte.

## Incident

One run attempt (between runs 2 and 3) was lost when a service
restart wiped this machine's `/tmp`, taking the scratch harness and
the first runs' raw model logs with it. The harness was rebuilt in
persistent workspace storage; the project files and run outputs
recorded here were unaffected.
