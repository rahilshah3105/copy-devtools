/* Node test harness for the browser-targeted lib/ modules. */
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const sandbox = { self: {}, console, URL, TextEncoder, Number, JSON, Date, Math, RegExp, Array, Object, String, Error };
sandbox.self.self = sandbox.self;
vm.createContext(sandbox);
for (const file of ['redact.js', 'codegen.js', 'report.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), sandbox, { filename: file });
}
const { DevToolsRedact: R, DevToolsCodegen: C, DevToolsReport: P } = sandbox.self;

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); console.log('  ok   ' + name); pass++; }
  catch (e) { console.log('  FAIL ' + name + '\n       ' + e.message); fail++; }
}

const entry = {
  startedDateTime: '2026-12-24T10:00:00.000Z',
  time: 234.5,
  _resourceType: 'xhr',
  request: {
    method: 'POST',
    url: 'https://api.example.com/v1/login?api_key=SECRETKEY12345678&page=2',
    headers: [
      { name: 'Content-Type', value: 'application/json' },
      { name: 'Authorization', value: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk' },
      { name: 'Cookie', value: 'session=abc123def456ghi789; theme=dark' },
      { name: 'Content-Length', value: '91' },
      { name: 'sec-ch-ua', value: '"Chrome"' },
    ],
    postData: { mimeType: 'application/json', text: '{"username":"rahil","password":"hunter2","remember":true}' },
  },
  response: {
    status: 401, statusText: 'Unauthorized', bodySize: 52,
    headers: [{ name: 'Content-Type', value: 'application/json' }],
    content: { mimeType: 'application/json', size: 52, text: '{"error":"invalid_credentials","token":"abcd1234efgh5678"}' },
  },
};

console.log('\n-- redact --');
test('masks Authorization header', () => {
  const out = R.redactEntry(entry, { enabled: true }, {});
  const auth = R.headerValue(out.request.headers, 'authorization');
  assert.ok(auth.includes('REDACTED'), 'auth not redacted: ' + auth);
  assert.ok(!auth.includes('eyJhbGciOiJIUzI1NiJ9'), 'JWT leaked');
});
test('masks Cookie header', () => {
  const out = R.redactEntry(entry, { enabled: true }, {});
  assert.ok(R.headerValue(out.request.headers, 'cookie').includes('REDACTED'));
});
test('masks secret query param but keeps readable ones', () => {
  const out = R.redactEntry(entry, { enabled: true }, {});
  assert.ok(!out.request.url.includes('SECRETKEY12345678'), 'api_key leaked: ' + out.request.url);
  assert.ok(out.request.url.includes('page=2'), 'benign param lost');
});
test('masks password field inside JSON body', () => {
  const out = R.redactEntry(entry, { enabled: true }, {});
  assert.ok(!out.request.postData.text.includes('hunter2'), 'password leaked');
  assert.ok(out.request.postData.text.includes('rahil'), 'non-secret field lost');
});
test('masks token in response body', () => {
  const out = R.redactEntry(entry, { enabled: true }, {});
  assert.ok(!out.response.content.text.includes('abcd1234efgh5678'), 'response token leaked');
});
test('does NOT mutate the original entry', () => {
  R.redactEntry(entry, { enabled: true }, {});
  assert.strictEqual(entry.request.postData.text.includes('hunter2'), true, 'original mutated');
  assert.ok(R.headerValue(entry.request.headers, 'authorization').includes('eyJ'), 'original header mutated');
});
test('disabled returns identity', () => {
  assert.strictEqual(R.redactEntry(entry, { enabled: false }, {}), entry);
});
test('keeps last 4 chars for correlation', () => {
  assert.ok(R.mask('abcdefghijklmnop', true).endsWith('mnop»'));
});
test('detects standalone secret patterns', () => {
  const stats = {};
  const out = R.redactText('key AKIAIOSFODNN7EXAMPLE and ghp_abcdefghijklmnopqrstuvwxyz0123456789', { enabled: true }, stats);
  assert.ok(!out.includes('AKIAIOSFODNN7EXAMPLE'), 'aws key leaked');
  assert.ok(!out.includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'), 'gh token leaked');
});
test('emails off by default, on when asked', () => {
  assert.ok(R.redactText('a@b.com', { enabled: true }).includes('a@b.com'));
  assert.ok(!R.redactText('alice@example.com', { enabled: true, emails: true }).includes('alice@example.com'));
});
test('summary reports counts', () => {
  const stats = {}; R.redactEntry(entry, { enabled: true }, stats);
  assert.ok(/Redacted \d+ secret/.test(R.summarizeStats(stats)), R.summarizeStats(stats));
});

console.log('\n-- codegen --');
test('curl has method, url, headers, body', () => {
  const s = C.toCurl(entry);
  assert.ok(s.includes("-X POST"), 'no method');
  assert.ok(s.includes('api.example.com/v1/login'), 'no url');
  assert.ok(s.includes('--data-raw'), 'no body');
  assert.ok(!s.includes('Content-Length'), 'synthetic header included');
  assert.ok(!s.includes('sec-ch-ua'), 'sec-ch-ua included');
});
test('curl single-quote escaping is sound', () => {
  const e = JSON.parse(JSON.stringify(entry));
  e.request.postData.text = "it's a 'test'";
  const s = C.toCurl(e);
  assert.ok(s.includes("'\\''"), 'quotes not escaped: ' + s);
});
test('fetch is valid JS', () => {
  const s = C.toFetch(entry);
  assert.ok(s.startsWith('await fetch('), s.slice(0, 40));
  new Function('async function f(){' + s + '}');
});
test('powershell quotes doubled', () => {
  const e = JSON.parse(JSON.stringify(entry));
  e.request.postData.text = "o'brien";
  assert.ok(C.toPowerShell(e).includes("o''brien"));
});
test('python requests uses json= for json bodies', () => {
  assert.ok(C.toPythonRequests(entry).includes('json=payload'));
});
test('http file has request line', () => {
  assert.ok(C.toHttpFile(entry).includes('POST https://api.example.com/v1/login'));
});
test('postman collection is valid JSON with items', () => {
  const col = C.toPostmanCollection([entry]);
  assert.strictEqual(col.item.length, 1);
  assert.strictEqual(col.item[0].request.method, 'POST');
  JSON.parse(JSON.stringify(col));
});
test('openapi records observed path and status', () => {
  const spec = C.toOpenApi([entry]);
  assert.ok(spec.paths['/v1/login'], 'path missing: ' + Object.keys(spec.paths));
  assert.ok(spec.paths['/v1/login'].post.responses['401'], 'status missing');
  assert.strictEqual(spec.servers[0].url, 'https://api.example.com');
});
test('k6 script is valid JS', () => {
  const s = C.toK6([entry]);
  assert.ok(s.includes('http.post('));
  assert.ok(s.includes('check(res0'));
});
test('bulk generate produces one block per request', () => {
  const s = C.generate('curl', [entry, entry]);
  assert.strictEqual((s.match(/^curl/gm) || []).length, 2, s);
  assert.ok(s.includes('[1/2]') && s.includes('[2/2]'));
});
test('assets excluded from api-only generation', () => {
  const css = { _resourceType: 'stylesheet', request: { method: 'GET', url: 'https://x.com/a.css', headers: [] }, response: { status: 200, headers: [] } };
  assert.strictEqual(C.isApiLike(css), false);
  assert.strictEqual((C.generate('curl', [entry, css]).match(/^curl/gm) || []).length, 1);
});
test('unknown format throws', () => {
  assert.throws(() => C.generate('cobol', [entry]));
});
test('every advertised format generates without throwing', () => {
  C.formatList().forEach(f => {
    const out = C.generate(f.id, [entry]);
    assert.ok(typeof out === 'string' && out.length > 0, f.id + ' produced nothing');
  });
});
test('redacted entry still generates valid curl', () => {
  const out = C.toCurl(R.redactEntry(entry, { enabled: true }, {}));
  assert.ok(out.includes('REDACTED'));
  assert.ok(!out.includes('hunter2'));
});

console.log('\n-- report --');
const snapshot = {
  timestamp: '2026-12-24T10:00:00.000Z',
  url: 'https://app.example.com/dashboard',
  networkRequests: [entry, { _resourceType: 'xhr', time: 12, request: { method: 'GET', url: 'https://api.example.com/v1/me', headers: [] }, response: { status: 200, bodySize: 300, headers: [] } }],
  consoleLogs: [{ level: 'error', text: 'Uncaught TypeError: x is not a function', url: 'app.js', line: '12' }, { level: 'warn', text: 'deprecated' }],
  webSocketMessages: [{ direction: 'send', eventType: 'message', payload: 'ping' }],
};
test('stats counts failures and errors', () => {
  const s = P.computeStats(snapshot);
  assert.strictEqual(s.requestCount, 2);
  assert.strictEqual(s.failureCount, 1);
  assert.strictEqual(s.errorCount, 1);
  assert.strictEqual(s.warningCount, 1);
});
test('markdown leads with summary and lists failures', () => {
  const md = P.toMarkdown(snapshot);
  assert.ok(md.includes('# Browser capture'));
  assert.ok(md.includes('## Failed requests'));
  assert.ok(md.includes('401'));
  assert.ok(md.includes('## Console errors'));
});
test('ai brief is far shorter than raw json', () => {
  const brief = P.toAiBrief(snapshot);
  assert.ok(brief.length < JSON.stringify(snapshot).length, 'brief not smaller');
  assert.ok(brief.includes('FAILED REQUESTS'));
});
test('empty capture says so rather than lying', () => {
  assert.ok(P.toMarkdown({ networkRequests: [], consoleLogs: [], webSocketMessages: [] }).includes('No network requests were captured'));
});
test('diff detects status regression', () => {
  const after = JSON.parse(JSON.stringify(snapshot));
  after.networkRequests[1].response.status = 500;
  const d = P.diffSnapshots(snapshot, after);
  assert.ok(d.includes('status 200 → 500'), d);
});
test('diff reports no-change honestly', () => {
  assert.ok(P.diffSnapshots(snapshot, snapshot).includes('No differences'));
});
test('byte and ms formatting', () => {
  assert.strictEqual(P.formatBytes(2048), '2.0 KB');
  assert.strictEqual(P.formatMs(1500), '1.50 s');
});

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
