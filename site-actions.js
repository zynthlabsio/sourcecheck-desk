/**
 * SourceCheck Desk site actions.
 *
 * These are the capabilities the site itself owns and registers with the
 * browser runtime (agent-manifest.json lists them under actions.agentTools;
 * the runtime offers them to agents as website_* tools). Every action is a
 * read against a public, keyless API that permits browser CORS access, so
 * the desk's tools work for any visitor without an account anywhere:
 *
 *   - OpenAlex      (scholarly works)        https://api.openalex.org
 *   - Crossref      (scholarly works)        https://api.crossref.org
 *   - Wikipedia     (encyclopedia search)    https://en.wikipedia.org/w/api.php
 *   - Hacker News   (tech discussion)        https://hn.algolia.com
 *   - GitHub        (public repositories)    https://api.github.com
 *   - Page reader   (fetch + extract text; falls back to a public reader
 *                    proxy when a page blocks direct browser reads)
 *
 * Actions return plain JSON data. Failures come back as {ok: false, reason}
 * and change nothing — agents are instructed to report them honestly.
 */

const MAX_PAGE_CHARS = 6000;

function clampLimit(value, fallback = 5) {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(Math.max(n, 1), 10);
}

async function getJson(url) {
  // One retry on network errors and 429/5xx: these public APIs are reliable,
  // but a visitor's network path to them is not always.
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (res.ok) return res.json();
      lastErr = new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
      if (res.status !== 429 && res.status < 500) throw lastErr;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  throw lastErr;
}

function abstractFromInvertedIndex(index) {
  if (!index || typeof index !== "object") return "";
  const words = [];
  for (const [word, positions] of Object.entries(index)) {
    for (const pos of positions) words[pos] = word;
  }
  return words.filter(Boolean).slice(0, 60).join(" ");
}

async function searchOpenAlex({ query, limit }) {
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}&per-page=${clampLimit(limit)}`;
  const data = await getJson(url);
  const results = (data.results || []).map((w) => ({
    title: w.title || w.display_name || "",
    year: w.publication_year || null,
    authors: (w.authorships || []).slice(0, 3).map((a) => a.author?.display_name).filter(Boolean),
    venue: w.primary_location?.source?.display_name || null,
    cited_by: w.cited_by_count ?? null,
    doi: w.doi || null,
    url: w.primary_location?.landing_page_url || w.doi || w.id,
    abstract: abstractFromInvertedIndex(w.abstract_inverted_index),
  }));
  return { ok: true, source: "OpenAlex", query, count: results.length, results };
}

async function searchCrossref({ query, limit }) {
  const url = `https://api.crossref.org/works?query=${encodeURIComponent(query)}&rows=${clampLimit(limit)}`;
  const data = await getJson(url);
  const results = (data.message?.items || []).map((w) => ({
    title: (w.title || [])[0] || "",
    year: w.issued?.["date-parts"]?.[0]?.[0] || null,
    authors: (w.author || []).slice(0, 3).map((a) => [a.given, a.family].filter(Boolean).join(" ")).filter(Boolean),
    venue: (w["container-title"] || [])[0] || null,
    cited_by: w["is-referenced-by-count"] ?? null,
    doi: w.DOI ? `https://doi.org/${w.DOI}` : null,
    url: w.URL || (w.DOI ? `https://doi.org/${w.DOI}` : ""),
    abstract: String(w.abstract || "").replace(/<[^>]*>/g, "").slice(0, 400),
  }));
  return { ok: true, source: "Crossref", query, count: results.length, results };
}

function decodeEntities(text) {
  const el = document.createElement("textarea");
  el.innerHTML = text;
  return el.value;
}

async function searchWikipedia({ query, limit }) {
  const url = "https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*"
    + `&srsearch=${encodeURIComponent(query)}&srlimit=${clampLimit(limit)}`;
  const data = await getJson(url);
  const results = (data.query?.search || []).map((r) => ({
    title: r.title,
    snippet: decodeEntities(String(r.snippet || "").replace(/<[^>]*>/g, "")),
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
  }));
  return { ok: true, source: "Wikipedia", query, count: results.length, results };
}

async function searchHackerNews({ query, limit }) {
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&hitsPerPage=${clampLimit(limit)}`;
  const data = await getJson(url);
  const results = (data.hits || []).map((h) => ({
    title: h.title || h.story_title || "",
    url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
    points: h.points ?? null,
    comments: h.num_comments ?? null,
    author: h.author || null,
    date: h.created_at || null,
  }));
  return { ok: true, source: "Hacker News (Algolia)", query, count: results.length, results };
}

async function searchGitHubRepos({ query, limit }) {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=${clampLimit(limit)}`;
  const data = await getJson(url);
  const results = (data.items || []).map((r) => ({
    repo: r.full_name,
    description: r.description || "",
    stars: r.stargazers_count,
    language: r.language || null,
    updated: r.updated_at || null,
    url: r.html_url,
  }));
  return { ok: true, source: "GitHub", query, count: results.length, results };
}

function htmlToText(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, noscript, nav, footer, header, form").forEach((el) => el.remove());
  return (doc.body?.innerText || "").replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Page reads are paced and retried. During the 2026-12-03 real-model
 * run, the auditor fired six fetch_page_text calls in one parallel
 * burst and Wikipedia answered most of them with HTTP 429, leaving
 * nearly every claim "could not check". Reads therefore queue up here
 * with a short gap between them, and a rate-limited (429) or server
 * error answer is retried with backoff before the reader-proxy
 * fallback is tried.
 */
let pageReadChain = Promise.resolve();
let lastPageReadAt = 0;

function schedulePageRead(fn) {
  const task = pageReadChain.then(async () => {
    const wait = Math.max(0, 900 - (Date.now() - lastPageReadAt));
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try { return await fn(); } finally { lastPageReadAt = Date.now(); }
  });
  pageReadChain = task.then(() => {}, () => {});
  return task;
}

async function fetchDirectText(url) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) await new Promise((r) => setTimeout(r, attempt * 2500));
    try {
      const res = await fetch(url);
      if (res.ok) return await res.text();
      lastErr = new Error(`HTTP ${res.status}`);
      if (res.status !== 429 && res.status < 500) break;
    } catch (err) { lastErr = err; }
  }
  throw lastErr;
}

async function fetchPageText({ url }) {
  let parsed;
  try { parsed = new URL(url); } catch { return { ok: false, reason: `"${url}" is not a valid URL` }; }
  if (!/^https?:$/.test(parsed.protocol)) return { ok: false, reason: "Only http(s) URLs can be read" };
  return schedulePageRead(() => fetchPageTextPaced(parsed));
}

async function fetchPageTextPaced(parsed) {
  try {
    const html = await fetchDirectText(parsed.href);
    const text = htmlToText(html).slice(0, MAX_PAGE_CHARS);
    if (text.length < 40) throw new Error("page returned almost no readable text");
    return { ok: true, url: parsed.href, via: "direct", chars: text.length, text };
  } catch (directErr) {
    try {
      const res = await fetch(`https://r.jina.ai/${parsed.href}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = (await res.text()).trim().slice(0, MAX_PAGE_CHARS);
      if (text.length < 40) throw new Error("reader returned almost no text");
      return { ok: true, url: parsed.href, via: "reader-proxy", chars: text.length, text };
    } catch (proxyErr) {
      return {
        ok: false,
        url: parsed.href,
        reason: `Could not read the page (direct: ${directErr.message}; reader: ${proxyErr.message}). Treat claims citing it as unverified, not false.`,
      };
    }
  }
}

const QUERY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["query"],
  properties: {
    query: { type: "string", description: "Search terms." },
    limit: { type: "integer", description: "How many results to return (1-10, default 5)." },
  },
};

/** The action definitions, shared by the runtime registration and the page's source explorer. */
export const SITE_ACTIONS = [
  {
    name: "search_openalex",
    description: "Search OpenAlex for scholarly works (papers, reviews) on a topic. Returns titles, authors, year, venue, citation counts, DOIs/URLs and short abstracts. Use for academic or scientific questions.",
    effect: "read",
    inputSchema: QUERY_SCHEMA,
    execute: searchOpenAlex,
  },
  {
    name: "search_crossref",
    description: "Search Crossref for scholarly works (papers, reviews) on a topic. Returns titles, authors, year, venue, citation counts and DOI URLs. Use for academic or scientific questions, or when OpenAlex is unavailable.",
    effect: "read",
    inputSchema: QUERY_SCHEMA,
    execute: searchCrossref,
  },
  {
    name: "search_wikipedia",
    description: "Search Wikipedia articles on a topic. Returns titles, short snippets and article URLs. Use for general background and established facts.",
    effect: "read",
    inputSchema: QUERY_SCHEMA,
    execute: searchWikipedia,
  },
  {
    name: "search_hacker_news",
    description: "Search Hacker News stories on a topic. Returns titles, URLs, points, comment counts and dates. Use for technology community discussion and recent developments.",
    effect: "read",
    inputSchema: QUERY_SCHEMA,
    execute: searchHackerNews,
  },
  {
    name: "search_github_repos",
    description: "Search public GitHub repositories. Returns repo names, descriptions, star counts, languages and URLs. Use for questions about software projects and tools.",
    effect: "read",
    inputSchema: QUERY_SCHEMA,
    execute: searchGitHubRepos,
  },
  {
    name: "fetch_page_text",
    description: "Fetch a web page and return its readable text (up to ~6000 characters). Use to check what a cited source actually says. If the page cannot be read, the result says so — treat claims citing it as unverified, not false.",
    effect: "read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["url"],
      properties: { url: { type: "string", description: "The http(s) URL to read." } },
    },
    execute: fetchPageText,
  },
];

/** Register every site action with the runtime registry facade. */
export function registerSiteActions(actions) {
  for (const action of SITE_ACTIONS) actions.register(action);
}
