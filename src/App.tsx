import { useState } from 'react'
import './App.css'

/**
 * Landing page for DevTools Data Exporter Pro.
 *
 * Every claim here maps to something the extension actually does, and the
 * limitations section exists because the honest version of this pitch is more
 * convincing than the marketing one.
 */

const GAPS = [
  {
    title: 'Copy every request, not one at a time',
    chrome: 'Right-click → Copy as cURL. One request. Per right-click.',
    ours:
      'Convert the whole filtered capture at once into cURL, fetch, Axios, Python requests, PowerShell, HTTPie, wget, a .http file, a Postman collection, a k6 load test, a Playwright spec, or an OpenAPI 3.1 skeleton built from the traffic you actually observed.',
  },
  {
    title: 'Read Server-Sent Events',
    chrome: 'An SSE stream shows as one pending request with no readable frames.',
    ours:
      'EventSource is wrapped, so every event is captured with its id, event name and payload — including named events, which only fire on explicit listeners.',
  },
  {
    title: 'Export IndexedDB records',
    chrome: 'The Application tab displays records but has no export.',
    ours:
      'Every object store in every database, with its records, key path, indexes and auto-increment flag.',
  },
  {
    title: 'Export cached response bodies',
    chrome: 'Cache Storage shows the request URLs.',
    ours:
      'The URLs plus the cached status, headers and the response body itself for text-shaped content — which is the thing you need when debugging stale data.',
  },
  {
    title: 'Export Redux action history',
    chrome: 'Redux DevTools records every action and exposes no export API at all.',
    ours:
      'Dispatch is wrapped, so each action is captured with its type, payload and sequence — no paid tier, no store rewrite beyond exposing it once.',
  },
  {
    title: 'Keep console logs across a reload',
    chrome: 'Logs vanish unless you remembered to tick Preserve log.',
    ours:
      'Console output is captured as it happens and survives in the export with level, source and line.',
  },
]

const FORMATS = [
  'cURL', 'JavaScript fetch', 'Axios', 'Python requests', 'PowerShell',
  'HTTPie', 'wget', 'REST Client (.http)', 'Playwright test',
  'k6 load test', 'Postman collection', 'OpenAPI 3.1',
]

const SAMPLE = `curl --compressed \\
  -X POST 'https://api.example.com/v1/login' \\
  -H 'Content-Type: application/json' \\
  -H 'Authorization: Bearer «REDACTED:184ch…JXk0»' \\
  --data-raw '{"username":"rahil","password":"«REDACTED»"}'`

function Tabs() {
  const [active, setActive] = useState(0)
  return (
    <div className="tabs">
      <div className="tablist" role="tablist" aria-label="What it exports">
        {GAPS.map((gap, index) => (
          <button
            key={gap.title}
            role="tab"
            aria-selected={active === index}
            className={active === index ? 'tab is-active' : 'tab'}
            onClick={() => setActive(index)}
          >
            {gap.title}
          </button>
        ))}
      </div>
      <div className="tabpanel" role="tabpanel">
        <h3 className="tabpanel-title">{GAPS[active].title}</h3>
        <p className="compare compare--chrome">
          <span>DevTools today</span>
          {GAPS[active].chrome}
        </p>
        <p className="compare compare--ours">
          <span>With this extension</span>
          {GAPS[active].ours}
        </p>
      </div>
    </div>
  )
}

export default function App() {
  return (
    <>
      <header className="hero">
        <p className="eyebrow">Chrome extension · Manifest V3 · free</p>
        <h1>
          Export everything Chrome DevTools <em>won’t</em>.
        </h1>
        <p className="lede">
          Network requests, WebSocket frames, Server-Sent Events, IndexedDB records, cached response
          bodies, Redux actions and console logs — in one click, in the format you actually need,
          with credentials stripped out first.
        </p>
        <div className="cta">
          <a className="btn btn--primary" href="https://github.com/rahilshah3105/copy-devtools">
            Get it on GitHub
          </a>
          <a className="btn" href="#install">Install in 30 seconds</a>
        </div>
      </header>

      <main>
        <section className="section">
          <h2>The gap it fills</h2>
          <Tabs />
        </section>

        <section className="section">
          <h2>Redaction is on by default</h2>
          <p className="prose">
            An export is something you paste into a ticket, a Slack thread or an AI chat. All three
            are places a live session cookie must never reach — and Chrome’s own “Copy as cURL”
            hands you the <code>Cookie</code> header verbatim. That is precisely how tokens end up in
            bug reports.
          </p>
          <p className="prose">
            So this redacts first and asks questions later: <code>Authorization</code> and{' '}
            <code>Cookie</code> headers, secret-looking query parameters, password and token fields
            inside JSON bodies, and standalone patterns such as JWTs, AWS keys, GitHub tokens and
            card numbers. The placeholder keeps the original length and last four characters, so a
            capture stays debuggable without being replayable.
          </p>
          <pre className="code" aria-label="Example of a redacted cURL export">{SAMPLE}</pre>
          <p className="prose prose--muted">
            You can turn it off per category. Doing so replaces the panel banner with a red warning,
            because at that point the export genuinely is dangerous to share.
          </p>
        </section>

        <section className="section">
          <h2>Twelve output formats</h2>
          <ul className="chips">
            {FORMATS.map((format) => <li key={format}>{format}</li>)}
          </ul>
          <p className="prose prose--muted">
            Per-request formats are emitted for every captured call at once, each with a header
            comment naming the method, URL and observed status. Postman, OpenAPI and k6 are built
            from the whole capture.
          </p>
        </section>

        <section className="section">
          <h2>Reports, not just dumps</h2>
          <p className="prose">
            A raw HAR is the right format for a machine and the wrong one for everybody else. Two
            other exports exist for that reason: a <strong>Markdown report</strong> that leads with a
            plain-English summary, the failed requests and their bodies, the slowest calls and the
            console errors; and an <strong>AI brief</strong>, which is the same capture compressed to
            fit a prompt — failures first, with 200 successful asset requests reduced to a one-line
            index instead of eating the context window.
          </p>
          <p className="prose">
            There is also a baseline diff, for the “it worked before the deploy” case: capture, save
            a baseline, reproduce, and get back exactly which requests appeared, disappeared,
            changed status, or got materially slower.
          </p>
        </section>

        <section className="section" id="install">
          <h2>Install</h2>
          <ol className="steps">
            <li>Clone or download this repository.</li>
            <li>Open <code>chrome://extensions</code> and switch on <strong>Developer mode</strong>.</li>
            <li>Choose <strong>Load unpacked</strong> and select the <code>chrome-extension</code> folder.</li>
            <li>Open DevTools on any page and pick the <strong>Data Export</strong> tab.</li>
            <li>Reload the page so the capture starts from the first request.</li>
          </ol>
          <p className="prose prose--muted">
            For Redux action history, expose your store once — <code>window.store = store</code> — and
            reload with the extension already installed, so dispatch can be wrapped before the first
            action fires.
          </p>
        </section>

        <section className="section section--limits">
          <h2>What it does not do</h2>
          <ul className="prose">
            <li>
              <strong>Response bodies depend on DevTools.</strong> Bodies are read through the
              DevTools network API, so a request that finished before you opened the panel has no
              body to retrieve. Reload and capture again.
            </li>
            <li>
              <strong>Redaction is pattern-based, not semantic.</strong> It catches well-known
              credential shapes and suspicious key names. A bespoke token format that looks like
              ordinary text will get through — read an export before sharing it somewhere public.
            </li>
            <li>
              <strong>EPS-style derived fields are not invented.</strong> Where a value is not
              available, it is reported as unavailable with the reason, rather than shown as a dash
              that looks like a bug.
            </li>
            <li>
              <strong>Redux time-travel history is not captured.</strong> Actions and payloads are;
              the reconstructed state at each step is not.
            </li>
            <li>
              <strong>It has not been through a third-party security review.</strong> It reads page
              state by design — read the source before trusting it on a sensitive origin.
            </li>
          </ul>
        </section>
      </main>

      <footer className="footer">
        <p>DevTools Data Exporter Pro · Manifest V3 · no telemetry, no account, no network calls of its own.</p>
      </footer>
    </>
  )
}
