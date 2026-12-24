/**
 * Request code generation.
 *
 * The gap this fills: Chrome DevTools can "Copy as cURL" - for exactly one
 * request, via a right-click, one at a time. There is no way to take the 40
 * API calls a page fired during a bug repro and turn them into something you
 * can replay, hand to QA, or drop into a test. This module does that for a
 * whole filtered capture at once, in the format the receiver actually wants.
 *
 * Every generator takes HAR-style entries, so anything that can be exported to
 * HAR can be exported to all of these.
 */
(function (root) {
  'use strict';

  /** Headers Chrome synthesises that are noise in a replayed request. */
  var SKIPPED_HEADERS = [
    'content-length',
    'host',
    'connection',
    'keep-alive',
    'transfer-encoding',
    'upgrade-insecure-requests',
    'sec-fetch-dest',
    'sec-fetch-mode',
    'sec-fetch-site',
    'sec-fetch-user',
    'sec-ch-ua',
    'sec-ch-ua-mobile',
    'sec-ch-ua-platform',
    'sec-ch-ua-arch',
    'sec-ch-ua-full-version',
    'sec-ch-ua-full-version-list',
    'sec-ch-ua-model',
    'sec-ch-ua-platform-version',
    'sec-ch-ua-bitness',
    'sec-ch-ua-wow64',
    'dnt',
    ':authority',
    ':method',
    ':path',
    ':scheme'
  ];

  /** Resource types that are never interesting to replay as API calls. */
  var ASSET_TYPES = ['stylesheet', 'script', 'image', 'media', 'font'];

  function headersOf(entry, options) {
    var opts = options || {};
    var headers = (entry && entry.request && entry.request.headers) || [];
    if (!Array.isArray(headers)) return [];

    return headers.filter(function (header) {
      if (!header || !header.name) return false;
      var name = String(header.name).toLowerCase();
      if (name.charAt(0) === ':') return false;
      if (opts.includeAllHeaders) return true;
      return SKIPPED_HEADERS.indexOf(name) === -1;
    });
  }

  function urlOf(entry) {
    return String((entry && entry.request && entry.request.url) || (entry && entry.url) || '');
  }

  function methodOf(entry) {
    return String((entry && entry.request && entry.request.method) || 'GET').toUpperCase();
  }

  function bodyOf(entry) {
    var postData = entry && entry.request && entry.request.postData;
    if (!postData) return '';
    if (typeof postData.text === 'string') return postData.text;
    if (Array.isArray(postData.params)) {
      return postData.params
        .map(function (param) {
          return encodeURIComponent(param.name || '') + '=' + encodeURIComponent(param.value || '');
        })
        .join('&');
    }
    return '';
  }

  function contentTypeOf(entry) {
    var headers = (entry && entry.request && entry.request.headers) || [];
    for (var i = 0; i < headers.length; i += 1) {
      if (headers[i] && String(headers[i].name).toLowerCase() === 'content-type') {
        return String(headers[i].value || '');
      }
    }
    var postData = entry && entry.request && entry.request.postData;
    return (postData && postData.mimeType) || '';
  }

  function statusOf(entry) {
    var status = entry && entry.response && entry.response.status;
    return Number.isFinite(Number(status)) ? Number(status) : 0;
  }

  function typeOf(entry) {
    return String((entry && (entry._resourceType || entry.type)) || 'other').toLowerCase();
  }

  function isApiLike(entry) {
    var type = typeOf(entry);
    if (ASSET_TYPES.indexOf(type) !== -1) return false;
    if (type === 'xhr' || type === 'fetch') return true;

    var url = urlOf(entry);
    if (/\.(css|js|mjs|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|otf|mp4|webm|mp3)(\?|$)/i.test(url)) return false;
    return true;
  }

  function parseUrl(url) {
    try {
      return new URL(url);
    } catch (_) {
      return null;
    }
  }

  function prettyJsonIfPossible(text) {
    if (!text) return text;
    try {
      return JSON.stringify(JSON.parse(text), null, 2);
    } catch (_) {
      return text;
    }
  }

  function isJsonBody(entry) {
    return contentTypeOf(entry).toLowerCase().indexOf('json') !== -1;
  }

  // ---------------------------------------------------------------- shell quoting

  /** POSIX single-quote escaping: close, escape, reopen. */
  function shellQuote(value) {
    return "'" + String(value == null ? '' : value).replace(/'/g, "'\\''") + "'";
  }

  /** PowerShell single-quote escaping: double the quote. */
  function psQuote(value) {
    return "'" + String(value == null ? '' : value).replace(/'/g, "''") + "'";
  }

  function jsString(value) {
    return JSON.stringify(String(value == null ? '' : value));
  }

  // ---------------------------------------------------------------- generators

  function toCurl(entry, options) {
    var opts = options || {};
    var method = methodOf(entry);
    var url = urlOf(entry);
    var body = bodyOf(entry);
    var lines = [];
    var cont = opts.singleLine ? ' ' : ' \\\n  ';

    var parts = ['curl'];
    if (opts.compressed !== false) parts.push('--compressed');
    if (method !== 'GET' || body) parts.push('-X ' + method);
    parts.push(shellQuote(url));

    headersOf(entry, opts).forEach(function (header) {
      parts.push('-H ' + shellQuote(header.name + ': ' + header.value));
    });

    if (body) parts.push('--data-raw ' + shellQuote(body));

    lines.push(parts.join(cont));
    return lines.join('\n');
  }

  function toPowerShell(entry, options) {
    var opts = options || {};
    var method = methodOf(entry);
    var url = urlOf(entry);
    var body = bodyOf(entry);
    var headers = headersOf(entry, opts);

    var out = [];
    if (headers.length) {
      out.push('$headers = @{');
      headers.forEach(function (header) {
        out.push('  ' + psQuote(header.name) + ' = ' + psQuote(header.value));
      });
      out.push('}');
    }

    var invoke = ['Invoke-WebRequest -UseBasicParsing -Uri ' + psQuote(url)];
    invoke.push('-Method ' + method);
    if (headers.length) invoke.push('-Headers $headers');
    if (body) invoke.push('-Body ' + psQuote(body));
    if (contentTypeOf(entry)) invoke.push('-ContentType ' + psQuote(contentTypeOf(entry)));

    out.push(invoke.join(' `\n  '));
    return out.join('\n');
  }

  function toFetch(entry, options) {
    var opts = options || {};
    var method = methodOf(entry);
    var url = urlOf(entry);
    var body = bodyOf(entry);
    var headers = headersOf(entry, opts);

    var init = [];
    init.push('  method: ' + jsString(method));

    if (headers.length) {
      init.push('  headers: {\n' + headers.map(function (header) {
        return '    ' + jsString(header.name) + ': ' + jsString(header.value);
      }).join(',\n') + '\n  }');
    }

    if (body) {
      init.push('  body: ' + (isJsonBody(entry)
        ? 'JSON.stringify(' + prettyJsonIfPossible(body) + ')'
        : jsString(body)));
    }

    init.push('  credentials: "include"');

    return 'await fetch(' + jsString(url) + ', {\n' + init.join(',\n') + '\n});';
  }

  function toAxios(entry, options) {
    var opts = options || {};
    var method = methodOf(entry).toLowerCase();
    var url = urlOf(entry);
    var body = bodyOf(entry);
    var headers = headersOf(entry, opts);

    var config = ['  method: ' + jsString(method), '  url: ' + jsString(url)];

    if (headers.length) {
      config.push('  headers: {\n' + headers.map(function (header) {
        return '    ' + jsString(header.name) + ': ' + jsString(header.value);
      }).join(',\n') + '\n  }');
    }

    if (body) {
      config.push('  data: ' + (isJsonBody(entry) ? prettyJsonIfPossible(body) : jsString(body)));
    }

    return 'await axios({\n' + config.join(',\n') + '\n});';
  }

  function toPythonRequests(entry, options) {
    var opts = options || {};
    var method = methodOf(entry).toLowerCase();
    var url = urlOf(entry);
    var body = bodyOf(entry);
    var headers = headersOf(entry, opts);

    var out = [];
    if (headers.length) {
      out.push('headers = {');
      headers.forEach(function (header) {
        out.push('    ' + JSON.stringify(header.name) + ': ' + JSON.stringify(header.value) + ',');
      });
      out.push('}');
    }

    var args = [JSON.stringify(url)];
    if (headers.length) args.push('headers=headers');

    if (body) {
      if (isJsonBody(entry)) {
        out.push('payload = ' + prettyJsonIfPossible(body));
        args.push('json=payload');
      } else {
        out.push('payload = ' + JSON.stringify(body));
        args.push('data=payload');
      }
    }

    out.push('response = requests.' + method + '(' + args.join(', ') + ')');
    out.push('print(response.status_code, response.text)');
    return out.join('\n');
  }

  function toHttpFile(entry, options) {
    var opts = options || {};
    var parsed = parseUrl(urlOf(entry));
    var body = bodyOf(entry);

    var out = [];
    out.push('### ' + methodOf(entry) + ' ' + (parsed ? parsed.pathname : urlOf(entry)) + (statusOf(entry) ? '  → ' + statusOf(entry) : ''));
    out.push(methodOf(entry) + ' ' + urlOf(entry) + ' HTTP/1.1');

    headersOf(entry, opts).forEach(function (header) {
      out.push(header.name + ': ' + header.value);
    });

    if (body) {
      out.push('');
      out.push(isJsonBody(entry) ? prettyJsonIfPossible(body) : body);
    }

    return out.join('\n');
  }

  function toHttpie(entry, options) {
    var opts = options || {};
    var method = methodOf(entry);
    var body = bodyOf(entry);
    var parts = ['http'];

    if (body && isJsonBody(entry)) parts.push('--json');
    parts.push(method);
    parts.push(shellQuote(urlOf(entry)));

    headersOf(entry, opts).forEach(function (header) {
      parts.push(shellQuote(header.name + ':' + header.value));
    });

    var command = parts.join(' ');
    if (body) {
      // HTTPie reads a raw body from stdin, which keeps JSON intact.
      return 'echo ' + shellQuote(body) + ' | ' + command;
    }
    return command;
  }

  function toWget(entry, options) {
    var opts = options || {};
    var body = bodyOf(entry);
    var parts = ['wget', '--method=' + methodOf(entry)];

    headersOf(entry, opts).forEach(function (header) {
      parts.push('--header=' + shellQuote(header.name + ': ' + header.value));
    });

    if (body) parts.push('--body-data=' + shellQuote(body));
    parts.push('-O -');
    parts.push(shellQuote(urlOf(entry)));
    return parts.join(' \\\n  ');
  }

  function toPlaywright(entry, options) {
    var opts = options || {};
    var method = methodOf(entry).toLowerCase();
    var body = bodyOf(entry);
    var headers = headersOf(entry, opts);

    var config = [];
    if (headers.length) {
      config.push('  headers: {\n' + headers.map(function (header) {
        return '    ' + jsString(header.name) + ': ' + jsString(header.value);
      }).join(',\n') + '\n  }');
    }
    if (body) {
      config.push(isJsonBody(entry)
        ? '  data: ' + prettyJsonIfPossible(body)
        : '  data: ' + jsString(body));
    }

    var call = 'const response = await request.' + (method === 'delete' ? 'delete' : method) + '(' + jsString(urlOf(entry))
      + (config.length ? ', {\n' + config.join(',\n') + '\n}' : '') + ');';

    return call + '\nexpect(response.status()).toBe(' + (statusOf(entry) || 200) + ');';
  }

  function toK6(entries, options) {
    var opts = options || {};
    var api = entries.filter(isApiLike);

    var out = [];
    out.push('import http from "k6/http";');
    out.push('import { check, sleep } from "k6";');
    out.push('');
    out.push('export const options = { vus: 1, duration: "30s" };');
    out.push('');
    out.push('export default function () {');

    api.forEach(function (entry, index) {
      var headers = headersOf(entry, opts);
      var body = bodyOf(entry);
      var params = headers.length
        ? '{ headers: {\n' + headers.map(function (header) {
          return '      ' + jsString(header.name) + ': ' + jsString(header.value);
        }).join(',\n') + '\n    } }'
        : 'null';

      var args = [jsString(urlOf(entry))];
      if (body) args.push(jsString(body));
      args.push(params);

      out.push('  const res' + index + ' = http.' + methodOf(entry).toLowerCase() + '(' + args.join(', ') + ');');
      out.push('  check(res' + index + ', { "status is ' + (statusOf(entry) || 200) + '": (r) => r.status === ' + (statusOf(entry) || 200) + ' });');
    });

    out.push('  sleep(1);');
    out.push('}');
    return out.join('\n');
  }

  function toPostmanCollection(entries, options) {
    var opts = options || {};
    var api = entries.filter(isApiLike);

    return {
      info: {
        name: opts.name || ('DevTools capture ' + new Date().toISOString().slice(0, 19).replace('T', ' ')),
        description: 'Generated by DevTools Data Exporter Pro from a live browser capture.'
          + (opts.redacted ? ' Secrets were redacted before export - replace placeholders before replaying.' : ''),
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
      },
      item: api.map(function (entry) {
        var parsed = parseUrl(urlOf(entry));
        var body = bodyOf(entry);

        var request = {
          method: methodOf(entry),
          header: headersOf(entry, opts).map(function (header) {
            return { key: header.name, value: header.value, type: 'text' };
          }),
          url: parsed
            ? {
              raw: urlOf(entry),
              protocol: parsed.protocol.replace(':', ''),
              host: parsed.hostname.split('.'),
              port: parsed.port || undefined,
              path: parsed.pathname.split('/').filter(Boolean),
              query: Array.from(parsed.searchParams.entries()).map(function (pair) {
                return { key: pair[0], value: pair[1] };
              })
            }
            : { raw: urlOf(entry) }
        };

        if (body) {
          request.body = {
            mode: 'raw',
            raw: isJsonBody(entry) ? prettyJsonIfPossible(body) : body,
            options: { raw: { language: isJsonBody(entry) ? 'json' : 'text' } }
          };
        }

        return {
          name: methodOf(entry) + ' ' + (parsed ? parsed.pathname : urlOf(entry)),
          request: request,
          response: []
        };
      })
    };
  }

  /**
   * Build an OpenAPI 3.1 skeleton from observed traffic. This is a starting
   * point, not a specification: it records what the app actually called, with
   * real example payloads, which is usually far closer to the truth than a
   * hand-written spec that drifted.
   */
  function toOpenApi(entries, options) {
    var opts = options || {};
    var api = entries.filter(isApiLike);
    var servers = {};
    var paths = {};

    api.forEach(function (entry) {
      var parsed = parseUrl(urlOf(entry));
      if (!parsed) return;

      servers[parsed.origin] = true;

      var pathKey = parsed.pathname || '/';
      if (!paths[pathKey]) paths[pathKey] = {};

      var method = methodOf(entry).toLowerCase();
      var status = String(statusOf(entry) || 200);
      var requestBody = bodyOf(entry);

      var parameters = Array.from(parsed.searchParams.keys()).map(function (key) {
        return {
          name: key,
          in: 'query',
          required: false,
          schema: { type: 'string' },
          example: parsed.searchParams.get(key)
        };
      });

      var operation = paths[pathKey][method] || {
        summary: methodOf(entry) + ' ' + pathKey,
        parameters: parameters,
        responses: {}
      };

      if (requestBody) {
        operation.requestBody = {
          required: true,
          content: {}
        };
        var mime = isJsonBody(entry) ? 'application/json' : (contentTypeOf(entry).split(';')[0] || 'text/plain');
        operation.requestBody.content[mime] = {
          example: isJsonBody(entry) ? safeParse(requestBody) : requestBody
        };
      }

      var responseBody = entry._responseBody || (entry.response && entry.response.content && entry.response.content.text);
      var responseMime = (entry.response && entry.response.content && entry.response.content.mimeType) || 'application/json';
      operation.responses[status] = {
        description: (entry.response && entry.response.statusText) || 'Observed response',
        content: responseBody
          ? (function () {
            var content = {};
            content[responseMime.split(';')[0]] = {
              example: responseMime.indexOf('json') !== -1 ? safeParse(responseBody) : String(responseBody).slice(0, 2000)
            };
            return content;
          }())
          : undefined
      };

      paths[pathKey][method] = operation;
    });

    return {
      openapi: '3.1.0',
      info: {
        title: opts.name || 'Observed API',
        version: '0.1.0',
        description: 'Reverse-engineered from a live browser capture by DevTools Data Exporter Pro. '
          + 'Schemas are examples of real traffic, not authored contracts.'
      },
      servers: Object.keys(servers).map(function (origin) { return { url: origin }; }),
      paths: paths
    };
  }

  function safeParse(text) {
    try {
      return JSON.parse(text);
    } catch (_) {
      return String(text).slice(0, 2000);
    }
  }

  // ---------------------------------------------------------------- registry

  /**
   * Per-request generators. `bulk` generators that need the whole set (k6,
   * Postman, OpenAPI) are registered separately below.
   */
  var PER_REQUEST = {
    curl: { label: 'cURL', extension: 'sh', mimeType: 'text/x-shellscript', generate: toCurl },
    powershell: { label: 'PowerShell', extension: 'ps1', mimeType: 'text/plain', generate: toPowerShell },
    fetch: { label: 'JavaScript fetch', extension: 'js', mimeType: 'text/javascript', generate: toFetch },
    axios: { label: 'Axios', extension: 'js', mimeType: 'text/javascript', generate: toAxios },
    python: { label: 'Python requests', extension: 'py', mimeType: 'text/x-python', generate: toPythonRequests },
    http: { label: 'REST Client (.http)', extension: 'http', mimeType: 'text/plain', generate: toHttpFile },
    httpie: { label: 'HTTPie', extension: 'sh', mimeType: 'text/x-shellscript', generate: toHttpie },
    wget: { label: 'wget', extension: 'sh', mimeType: 'text/x-shellscript', generate: toWget },
    playwright: { label: 'Playwright test', extension: 'spec.ts', mimeType: 'text/typescript', generate: toPlaywright }
  };

  var BULK = {
    k6: {
      label: 'k6 load test',
      extension: 'js',
      mimeType: 'text/javascript',
      generate: function (entries, options) { return toK6(entries, options); }
    },
    postman: {
      label: 'Postman collection',
      extension: 'postman_collection.json',
      mimeType: 'application/json',
      generate: function (entries, options) { return JSON.stringify(toPostmanCollection(entries, options), null, 2); }
    },
    openapi: {
      label: 'OpenAPI 3.1',
      extension: 'openapi.json',
      mimeType: 'application/json',
      generate: function (entries, options) { return JSON.stringify(toOpenApi(entries, options), null, 2); }
    }
  };

  function formatList() {
    return Object.keys(PER_REQUEST)
      .map(function (key) { return { id: key, label: PER_REQUEST[key].label, bulk: false }; })
      .concat(Object.keys(BULK).map(function (key) {
        return { id: key, label: BULK[key].label, bulk: true };
      }));
  }

  function formatMeta(formatId) {
    return PER_REQUEST[formatId] || BULK[formatId] || null;
  }

  /**
   * Generate `formatId` for a whole set of entries. Per-request formats are
   * concatenated with a comment header per request so the output stays readable
   * when you paste 40 of them into a terminal or a scratch file.
   */
  function generate(formatId, entries, options) {
    var opts = options || {};
    var list = Array.isArray(entries) ? entries : [];

    if (BULK[formatId]) return BULK[formatId].generate(list, opts);

    var gen = PER_REQUEST[formatId];
    if (!gen) throw new Error('Unknown code format: ' + formatId);

    var subject = opts.apiOnly === false ? list : list.filter(isApiLike);
    if (subject.length === 0) subject = list;

    var commentPrefix = formatId === 'python' ? '# ' : (formatId === 'http' ? '' : '# ');
    var header = [];

    if (formatId === 'python') {
      header.push('import requests');
      header.push('');
    }
    if (formatId === 'axios') {
      header.push('import axios from "axios";');
      header.push('');
    }
    if (formatId === 'playwright') {
      header.push('import { test, expect } from "@playwright/test";');
      header.push('');
      header.push('test("replays captured API traffic", async ({ request }) => {');
    }

    var blocks = subject.map(function (entry, index) {
      var code = gen.generate(entry, opts);
      if (formatId === 'http') return code;

      var title = commentPrefix + '[' + (index + 1) + '/' + subject.length + '] '
        + methodOf(entry) + ' ' + urlOf(entry)
        + (statusOf(entry) ? ' → ' + statusOf(entry) : '');

      if (formatId === 'playwright') {
        return '  ' + title + '\n' + code.split('\n').map(function (line) { return '  ' + line; }).join('\n');
      }

      return title + '\n' + code;
    });

    var body = blocks.join(formatId === 'http' ? '\n\n' : '\n\n');
    var footer = formatId === 'playwright' ? '\n});' : '';

    return (header.length ? header.join('\n') + '\n' : '') + body + footer;
  }

  root.DevToolsCodegen = {
    SKIPPED_HEADERS: SKIPPED_HEADERS,
    isApiLike: isApiLike,
    formatList: formatList,
    formatMeta: formatMeta,
    generate: generate,
    toCurl: toCurl,
    toPowerShell: toPowerShell,
    toFetch: toFetch,
    toAxios: toAxios,
    toPythonRequests: toPythonRequests,
    toHttpFile: toHttpFile,
    toHttpie: toHttpie,
    toWget: toWget,
    toPlaywright: toPlaywright,
    toK6: toK6,
    toPostmanCollection: toPostmanCollection,
    toOpenApi: toOpenApi
  };
}(typeof self !== 'undefined' ? self : this));
