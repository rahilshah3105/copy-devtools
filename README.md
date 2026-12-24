# DevTools Data Exporter Pro

A Chrome extension that exports what Chrome DevTools will not, plus the landing page for it.

```
chrome-extension/   the extension itself (load this unpacked)
src/                the landing page (React + Vite)
```

## The gap

| What you want | DevTools today | This extension |
| --- | --- | --- |
| Replay the API calls behind a bug | Right-click → Copy as cURL, one request at a time | The whole filtered capture at once, in 12 formats |
| Read a Server-Sent Events stream | One pending request, no readable frames | Every event with its id, name and payload |
| Export IndexedDB records | Displays them; no export | Every store, with records, key path and indexes |
| Export a cached response body | Shows the request URLs | URLs, status, headers **and** the body |
| Export Redux action history | Redux DevTools has no export API | Type, payload and sequence per action |
| Keep console logs across a reload | Gone unless Preserve log was ticked | Captured with level, source and line |

## Output formats

cURL · JavaScript fetch · Axios · Python requests · PowerShell · HTTPie · wget ·
REST Client `.http` · Playwright test · k6 load test · Postman collection · OpenAPI 3.1

Per-request formats are emitted for every captured call at once, each prefixed with a comment
naming the method, URL and observed status. Postman, OpenAPI and k6 are built from the whole
capture — the OpenAPI document is a skeleton derived from traffic that actually happened, with real
example payloads, which is usually closer to the truth than a hand-written spec that drifted.

## Redaction is on by default

An export is something you paste into a ticket, a Slack thread or an AI chat. All three are places
a live session cookie must not reach, and Chrome's own "Copy as cURL" hands you the `Cookie` header
verbatim — which is exactly how tokens end up in bug reports.

Redacted by default:

- `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie` and ~15 other credential headers
- Query parameters whose name looks secret (`token`, `api_key`, `password`, `signature`, …)
- Password/token/secret fields inside JSON and form-encoded bodies, walked key by key
- Standalone patterns: JWTs, AWS access keys, GitHub / Slack / Stripe / OpenAI / Anthropic tokens,
  private key blocks, `user:pass@host` URLs, and card numbers

Placeholders keep the original length and last four characters — `«REDACTED:184ch…JXk0»` — so a
capture stays debuggable without being replayable. Email redaction is off by default because test
addresses are usually legitimate data.

Each category can be switched off. Turning redaction off replaces the panel banner with a red
warning, because at that point the export really is unsafe to share.

## Reports

- **Markdown report** — plain-English summary, failed requests with bodies, slowest calls, largest
  responses, an API call index and console errors. For a ticket or a PR comment.
- **AI brief** — the same capture compressed to fit a prompt. Failures first; 200 successful asset
  requests collapse to a one-line index instead of consuming the context window.
- **Baseline diff** — for "it worked before the deploy". Capture, save a baseline, reproduce, and
  get back which requests appeared, disappeared, changed status or got materially slower.

## Install

1. Clone or download this repository.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. **Load unpacked** → select the `chrome-extension` folder.
4. Open DevTools on any page and pick the **Data Export** tab.
5. Reload the page, so capture starts from the first request.

For Redux action history, expose the store once — `window.store = store` — and reload with the
extension already installed so `dispatch` can be wrapped before the first action fires.

## Landing page

```bash
npm install
npm run dev      # http://localhost:5173
npm run build
```

## Tests

```bash
node chrome-extension/lib/lib.test.cjs    # 32 assertions over redaction, codegen and reporting
```

The browser-level suites (hook installation, IndexedDB/Cache/service-worker collection, Redux
dispatch wrapping, and the panel UI including redaction) run under **Chrome for Testing** —
Chrome 137+ ignores `--load-extension`, so a stock Chrome build cannot load an unpacked extension
from the command line.

## Limitations

- **Response bodies depend on DevTools.** Bodies are read through the DevTools network API, so a
  request that finished before the panel opened has no body to retrieve. Reload and capture again.
- **Redaction is pattern-based, not semantic.** It catches well-known credential shapes and
  suspicious key names. A bespoke token format that looks like ordinary prose will get through —
  read an export before posting it publicly.
- **Redux time-travel is not captured.** Actions and payloads are; reconstructed state per step is
  not.
- **`indexedDB.databases()` is required** to enumerate databases. Where the browser does not
  support it, the export says so rather than reporting an empty result.
- **No third-party security review.** The extension reads page state by design. Read the source
  before trusting it on a sensitive origin.

## Privacy

No telemetry, no account, no network requests of its own. Captured data stays in
`chrome.storage.local` for the inspected tab until you clear it.
