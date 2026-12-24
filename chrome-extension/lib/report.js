/**
 * Human- and LLM-readable capture reports.
 *
 * A raw HAR is the right format for a machine and the wrong format for everyone
 * else. The two things developers actually do with a capture are (a) paste it
 * into a ticket or a chat so a human can read it, and (b) paste it into an AI
 * assistant and ask what broke. Both want prose-shaped Markdown with the
 * interesting requests first, not 4MB of JSON that blows the context window.
 *
 * `toMarkdown` is the shareable report. `toAiBrief` is the same capture
 * aggressively summarised to fit a prompt, leading with the failures.
 */
(function (root) {
  'use strict';

  var Codegen = root.DevToolsCodegen;

  function headerValue(headers, name) {
    if (!Array.isArray(headers)) return '';
    var target = String(name || '').toLowerCase();
    for (var i = 0; i < headers.length; i += 1) {
      if (headers[i] && String(headers[i].name || '').toLowerCase() === target) {
        return String(headers[i].value == null ? '' : headers[i].value);
      }
    }
    return '';
  }

  function urlOf(entry) {
    return String((entry && entry.request && entry.request.url) || (entry && entry.url) || '');
  }

  function methodOf(entry) {
    return String((entry && entry.request && entry.request.method) || 'GET').toUpperCase();
  }

  function statusOf(entry) {
    var status = Number(entry && entry.response && entry.response.status);
    return Number.isFinite(status) ? status : 0;
  }

  function timeOf(entry) {
    var time = Number(entry && entry.time);
    return Number.isFinite(time) && time >= 0 ? time : null;
  }

  function sizeOf(entry) {
    var size = Number(entry && entry.response && entry.response.bodySize);
    if (Number.isFinite(size) && size > 0) return size;
    var content = Number(entry && entry.response && entry.response.content && entry.response.content.size);
    return Number.isFinite(content) && content > 0 ? content : 0;
  }

  function shortUrl(url, max) {
    var limit = max || 90;
    try {
      var parsed = new URL(url);
      var text = parsed.pathname + (parsed.search || '');
      if (text.length > limit) text = text.slice(0, limit - 1) + '…';
      return parsed.host + text;
    } catch (_) {
      return String(url).slice(0, limit);
    }
  }

  function formatBytes(bytes) {
    if (!bytes) return '—';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function formatMs(ms) {
    if (ms === null) return '—';
    if (ms < 1000) return Math.round(ms) + ' ms';
    return (ms / 1000).toFixed(2) + ' s';
  }

  function responseBodyOf(entry) {
    if (typeof entry._responseBody === 'string') return entry._responseBody;
    if (entry.response && entry.response.content && typeof entry.response.content.text === 'string') {
      return entry.response.content.text;
    }
    return '';
  }

  function requestBodyOf(entry) {
    var postData = entry && entry.request && entry.request.postData;
    return (postData && typeof postData.text === 'string') ? postData.text : '';
  }

  function truncate(text, max) {
    var value = String(text == null ? '' : text);
    if (value.length <= max) return value;
    return value.slice(0, max) + '\n… [truncated, ' + (value.length - max) + ' more characters]';
  }

  function fenceLang(entry) {
    var type = headerValue(entry.response && entry.response.headers, 'content-type').toLowerCase();
    if (type.indexOf('json') !== -1) return 'json';
    if (type.indexOf('html') !== -1) return 'html';
    if (type.indexOf('xml') !== -1) return 'xml';
    if (type.indexOf('javascript') !== -1) return 'javascript';
    return '';
  }

  /** Aggregate numbers worth leading a report with. */
  function computeStats(snapshot) {
    var requests = snapshot.networkRequests || [];
    var logs = snapshot.consoleLogs || [];
    var sockets = snapshot.webSocketMessages || [];

    var failures = requests.filter(function (entry) {
      var status = statusOf(entry);
      return status === 0 || status >= 400;
    });

    var times = requests.map(timeOf).filter(function (t) { return t !== null; });
    times.sort(function (a, b) { return a - b; });

    var totalBytes = requests.reduce(function (sum, entry) { return sum + sizeOf(entry); }, 0);

    var byHost = {};
    requests.forEach(function (entry) {
      var host;
      try {
        host = new URL(urlOf(entry)).host;
      } catch (_) {
        host = 'unknown';
      }
      byHost[host] = (byHost[host] || 0) + 1;
    });

    var byStatus = {};
    requests.forEach(function (entry) {
      var status = statusOf(entry) || 'pending';
      byStatus[status] = (byStatus[status] || 0) + 1;
    });

    var errors = logs.filter(function (log) {
      return String(log && log.level || '').toLowerCase().indexOf('error') !== -1;
    });
    var warnings = logs.filter(function (log) {
      return String(log && log.level || '').toLowerCase().indexOf('warn') !== -1;
    });

    return {
      requestCount: requests.length,
      failureCount: failures.length,
      failures: failures,
      consoleCount: logs.length,
      errorCount: errors.length,
      warningCount: warnings.length,
      consoleErrors: errors,
      socketCount: sockets.length,
      totalBytes: totalBytes,
      medianMs: times.length ? times[Math.floor(times.length / 2)] : null,
      p95Ms: times.length ? times[Math.min(times.length - 1, Math.floor(times.length * 0.95))] : null,
      slowest: requests.slice().sort(function (a, b) { return (timeOf(b) || 0) - (timeOf(a) || 0); }).slice(0, 5),
      heaviest: requests.slice().sort(function (a, b) { return sizeOf(b) - sizeOf(a); }).slice(0, 5),
      byHost: byHost,
      byStatus: byStatus
    };
  }

  /** A one-paragraph plain-English verdict, so the report says something. */
  function summarise(stats) {
    var parts = [];

    if (stats.requestCount === 0) {
      return 'No network requests were captured. If the page was already loaded when DevTools opened, reload it and capture again.';
    }

    parts.push(stats.requestCount + ' request' + (stats.requestCount === 1 ? '' : 's')
      // Chrome reports bodySize -1 for cached/preflight responses, so a zero total
      // means "not reported", not "nothing transferred".
      + (stats.totalBytes > 0 ? ' totalling ' + formatBytes(stats.totalBytes) : ' (transfer size not reported)') + '.');

    if (stats.failureCount > 0) {
      parts.push('**' + stats.failureCount + ' failed** (4xx/5xx or no response).');
    } else {
      parts.push('No failed requests.');
    }

    if (stats.errorCount > 0) {
      parts.push('**' + stats.errorCount + ' console error' + (stats.errorCount === 1 ? '' : 's') + '**');
      if (stats.warningCount > 0) parts.push('and ' + stats.warningCount + ' warning' + (stats.warningCount === 1 ? '' : 's') + '.');
    }

    if (stats.p95Ms !== null && stats.p95Ms > 1000) {
      parts.push('Slowest 5% of requests took over ' + formatMs(stats.p95Ms) + '.');
    }

    return parts.join(' ');
  }

  /** Full Markdown report for a ticket, a PR comment, or a Slack thread. */
  function toMarkdown(snapshot, options) {
    var opts = options || {};
    var stats = computeStats(snapshot);
    var bodyLimit = opts.bodyLimit || 1500;
    var out = [];

    out.push('# Browser capture — ' + (snapshot.url || 'unknown page'));
    out.push('');
    out.push('*Captured ' + (snapshot.timestamp || new Date().toISOString()) + ' with DevTools Data Exporter Pro.*');
    if (opts.redacted) {
      out.push('');
      out.push('> **Secrets redacted.** Credentials were replaced with `«REDACTED»` placeholders before export. ' + (opts.redactionSummary || ''));
    }
    out.push('');
    out.push('## Summary');
    out.push('');
    out.push(summarise(stats));
    out.push('');
    out.push('| Metric | Value |');
    out.push('| --- | --- |');
    out.push('| Requests | ' + stats.requestCount + ' |');
    out.push('| Failed requests | ' + stats.failureCount + ' |');
    out.push('| Transferred | ' + formatBytes(stats.totalBytes) + ' |');
    out.push('| Median duration | ' + formatMs(stats.medianMs) + ' |');
    out.push('| p95 duration | ' + formatMs(stats.p95Ms) + ' |');
    out.push('| Console errors | ' + stats.errorCount + ' |');
    out.push('| Console warnings | ' + stats.warningCount + ' |');
    out.push('| WebSocket events | ' + stats.socketCount + ' |');
    out.push('');

    var statusKeys = Object.keys(stats.byStatus);
    if (statusKeys.length) {
      out.push('**Status codes:** ' + statusKeys.sort().map(function (key) {
        return key + ' ×' + stats.byStatus[key];
      }).join(', '));
      out.push('');
    }

    var hostKeys = Object.keys(stats.byHost).sort(function (a, b) { return stats.byHost[b] - stats.byHost[a]; });
    if (hostKeys.length) {
      out.push('**Hosts:** ' + hostKeys.slice(0, 8).map(function (key) {
        return key + ' ×' + stats.byHost[key];
      }).join(', ') + (hostKeys.length > 8 ? ', …' : ''));
      out.push('');
    }

    if (stats.failures.length > 0) {
      out.push('## Failed requests');
      out.push('');
      stats.failures.slice(0, 25).forEach(function (entry) {
        out.push('### ' + methodOf(entry) + ' ' + shortUrl(urlOf(entry)) + ' → ' + (statusOf(entry) || 'no response'));
        out.push('');
        out.push('`' + urlOf(entry) + '`');
        out.push('');
        var reqBody = requestBodyOf(entry);
        if (reqBody) {
          out.push('**Request body**');
          out.push('');
          out.push('```');
          out.push(truncate(reqBody, bodyLimit));
          out.push('```');
          out.push('');
        }
        var resBody = responseBodyOf(entry);
        if (resBody) {
          out.push('**Response body**');
          out.push('');
          out.push('```' + fenceLang(entry));
          out.push(truncate(resBody, bodyLimit));
          out.push('```');
          out.push('');
        }
      });
      if (stats.failures.length > 25) {
        out.push('_' + (stats.failures.length - 25) + ' further failures omitted from this report._');
        out.push('');
      }
    }

    if (stats.consoleErrors.length > 0) {
      out.push('## Console errors');
      out.push('');
      out.push('```');
      stats.consoleErrors.slice(0, 50).forEach(function (log) {
        out.push('[' + (log.level || 'error') + '] ' + String(log.text || '').slice(0, 500)
          + (log.url ? '  (' + log.url + (log.line ? ':' + log.line : '') + ')' : ''));
      });
      out.push('```');
      if (stats.consoleErrors.length > 50) {
        out.push('');
        out.push('_' + (stats.consoleErrors.length - 50) + ' further console errors omitted._');
      }
      out.push('');
    }

    if (stats.slowest.length > 0 && stats.slowest[0] && timeOf(stats.slowest[0])) {
      out.push('## Slowest requests');
      out.push('');
      out.push('| Duration | Size | Status | Request |');
      out.push('| --- | --- | --- | --- |');
      stats.slowest.forEach(function (entry) {
        out.push('| ' + formatMs(timeOf(entry)) + ' | ' + formatBytes(sizeOf(entry)) + ' | '
          + (statusOf(entry) || '—') + ' | `' + methodOf(entry) + ' ' + shortUrl(urlOf(entry), 60) + '` |');
      });
      out.push('');
    }

    if (stats.heaviest.length > 0 && sizeOf(stats.heaviest[0])) {
      out.push('## Largest responses');
      out.push('');
      out.push('| Size | Duration | Request |');
      out.push('| --- | --- | --- |');
      stats.heaviest.forEach(function (entry) {
        out.push('| ' + formatBytes(sizeOf(entry)) + ' | ' + formatMs(timeOf(entry)) + ' | `'
          + methodOf(entry) + ' ' + shortUrl(urlOf(entry), 60) + '` |');
      });
      out.push('');
    }

    var api = (snapshot.networkRequests || []).filter(function (entry) {
      return Codegen ? Codegen.isApiLike(entry) : true;
    });
    if (api.length > 0) {
      out.push('## API calls');
      out.push('');
      out.push('| # | Method | Endpoint | Status | Duration |');
      out.push('| --- | --- | --- | --- | --- |');
      api.slice(0, 60).forEach(function (entry, index) {
        out.push('| ' + (index + 1) + ' | ' + methodOf(entry) + ' | `' + shortUrl(urlOf(entry), 70) + '` | '
          + (statusOf(entry) || '—') + ' | ' + formatMs(timeOf(entry)) + ' |');
      });
      if (api.length > 60) {
        out.push('');
        out.push('_' + (api.length - 60) + ' further API calls omitted from this table._');
      }
      out.push('');
    }

    if (stats.socketCount > 0) {
      out.push('## WebSocket traffic');
      out.push('');
      out.push('```');
      (snapshot.webSocketMessages || []).slice(0, 60).forEach(function (event) {
        var dir = event.direction === 'send' ? '→' : (event.direction === 'receive' ? '←' : '·');
        out.push(dir + ' [' + (event.eventType || 'message') + '] ' + String(event.payload || event.url || '').slice(0, 300));
      });
      out.push('```');
      if (stats.socketCount > 60) {
        out.push('');
        out.push('_' + (stats.socketCount - 60) + ' further WebSocket events omitted._');
      }
      out.push('');
    }

    out.push('---');
    out.push('');
    out.push('Generated by [DevTools Data Exporter Pro](https://github.com/rahilshah3105/copy-devtools). '
      + 'Reproduce with: open DevTools → Data Export → Copy Everything.');

    return out.join('\n');
  }

  /**
   * A compact brief aimed at an AI assistant. Everything that is not evidence of
   * a problem is dropped, because context is the scarce resource: failures,
   * console errors, and a one-line index of everything else.
   */
  function toAiBrief(snapshot, options) {
    var opts = options || {};
    var stats = computeStats(snapshot);
    var bodyLimit = opts.bodyLimit || 800;
    var out = [];

    out.push('I captured browser traffic from ' + (snapshot.url || 'a page') + ' and need help working out what went wrong.');
    out.push('');
    out.push('CAPTURE SUMMARY');
    out.push('- ' + stats.requestCount + ' requests, ' + stats.failureCount + ' failed, ' + formatBytes(stats.totalBytes) + ' transferred');
    out.push('- ' + stats.errorCount + ' console errors, ' + stats.warningCount + ' warnings');
    out.push('- median ' + formatMs(stats.medianMs) + ', p95 ' + formatMs(stats.p95Ms));
    if (opts.redacted) out.push('- secrets were redacted before export; «REDACTED» placeholders are not the real values');
    out.push('');

    if (stats.failures.length > 0) {
      out.push('FAILED REQUESTS');
      stats.failures.slice(0, 12).forEach(function (entry, index) {
        out.push('');
        out.push((index + 1) + '. ' + methodOf(entry) + ' ' + urlOf(entry) + ' -> ' + (statusOf(entry) || 'no response'));
        var reqBody = requestBodyOf(entry);
        if (reqBody) out.push('   request: ' + truncate(reqBody, bodyLimit).replace(/\n/g, '\n   '));
        var resBody = responseBodyOf(entry);
        if (resBody) out.push('   response: ' + truncate(resBody, bodyLimit).replace(/\n/g, '\n   '));
      });
      out.push('');
    }

    if (stats.consoleErrors.length > 0) {
      out.push('CONSOLE ERRORS');
      stats.consoleErrors.slice(0, 20).forEach(function (log) {
        out.push('- ' + String(log.text || '').slice(0, 400) + (log.url ? '  @ ' + log.url + (log.line ? ':' + log.line : '') : ''));
      });
      out.push('');
    }

    var api = (snapshot.networkRequests || []).filter(function (entry) {
      return Codegen ? Codegen.isApiLike(entry) : true;
    });
    if (api.length > 0) {
      out.push('ALL API CALLS (for context)');
      api.slice(0, 50).forEach(function (entry) {
        out.push('- ' + methodOf(entry) + ' ' + shortUrl(urlOf(entry), 100) + ' -> ' + (statusOf(entry) || '—') + ', ' + formatMs(timeOf(entry)));
      });
      if (api.length > 50) out.push('- … ' + (api.length - 50) + ' more');
      out.push('');
    }

    out.push('Please identify the most likely root cause and what to check next.');
    return out.join('\n');
  }

  /**
   * Compare two captures. Useful for "it worked before the deploy" — point it at
   * a saved snapshot and the current one and it reports what changed.
   */
  function diffSnapshots(before, after) {
    var keyOf = function (entry) { return methodOf(entry) + ' ' + shortUrl(urlOf(entry), 200); };

    var beforeMap = {};
    (before.networkRequests || []).forEach(function (entry) { beforeMap[keyOf(entry)] = entry; });
    var afterMap = {};
    (after.networkRequests || []).forEach(function (entry) { afterMap[keyOf(entry)] = entry; });

    var added = Object.keys(afterMap).filter(function (key) { return !beforeMap[key]; });
    var removed = Object.keys(beforeMap).filter(function (key) { return !afterMap[key]; });
    var changed = Object.keys(afterMap)
      .filter(function (key) { return beforeMap[key]; })
      .map(function (key) {
        var a = beforeMap[key];
        var b = afterMap[key];
        var statusChanged = statusOf(a) !== statusOf(b);
        var aTime = timeOf(a);
        var bTime = timeOf(b);
        var slower = aTime !== null && bTime !== null && bTime > aTime * 1.5 && bTime - aTime > 100;
        if (!statusChanged && !slower) return null;
        return {
          key: key,
          fromStatus: statusOf(a),
          toStatus: statusOf(b),
          fromMs: aTime,
          toMs: bTime,
          statusChanged: statusChanged,
          slower: slower
        };
      })
      .filter(Boolean);

    var out = [];
    out.push('# Capture diff');
    out.push('');
    out.push('- Before: ' + (before.url || '?') + ' at ' + (before.timestamp || '?') + ' (' + (before.networkRequests || []).length + ' requests)');
    out.push('- After: ' + (after.url || '?') + ' at ' + (after.timestamp || '?') + ' (' + (after.networkRequests || []).length + ' requests)');
    out.push('');

    if (!added.length && !removed.length && !changed.length) {
      out.push('No differences in request set, status codes, or timings beyond the 1.5× noise threshold.');
      return out.join('\n');
    }

    if (changed.length) {
      out.push('## Changed');
      out.push('');
      changed.forEach(function (item) {
        var notes = [];
        if (item.statusChanged) notes.push('status ' + (item.fromStatus || '—') + ' → ' + (item.toStatus || '—'));
        if (item.slower) notes.push('slower ' + formatMs(item.fromMs) + ' → ' + formatMs(item.toMs));
        out.push('- `' + item.key + '` — ' + notes.join(', '));
      });
      out.push('');
    }

    if (added.length) {
      out.push('## New in "after" (' + added.length + ')');
      out.push('');
      added.slice(0, 50).forEach(function (key) { out.push('- `' + key + '`'); });
      out.push('');
    }

    if (removed.length) {
      out.push('## Gone from "after" (' + removed.length + ')');
      out.push('');
      removed.slice(0, 50).forEach(function (key) { out.push('- `' + key + '`'); });
      out.push('');
    }

    return out.join('\n');
  }

  root.DevToolsReport = {
    computeStats: computeStats,
    summarise: summarise,
    toMarkdown: toMarkdown,
    toAiBrief: toAiBrief,
    diffSnapshots: diffSnapshots,
    formatBytes: formatBytes,
    formatMs: formatMs
  };
}(typeof self !== 'undefined' ? self : this));
