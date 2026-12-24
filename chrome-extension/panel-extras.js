/**
 * The export surface: code generation, redaction, reports and deep page state.
 *
 * Kept out of panel.js so the original capture logic stays untouched; this file
 * talks to it only through the `window.__DEVTOOLS_PANEL__` bridge.
 */
(function () {
  'use strict';

  var Redact = window.DevToolsRedact;
  var Codegen = window.DevToolsCodegen;
  var Report = window.DevToolsReport;

  /** Redaction is ON by default - an export is something you paste elsewhere. */
  var redactOptions = {
    enabled: true,
    headers: true,
    queryParams: true,
    bodies: true,
    patterns: true,
    emails: false,
    keepLast4: true
  };

  /** Previous capture held for the diff feature. */
  var savedSnapshot = null;

  function panel() {
    return window.__DEVTOOLS_PANEL__ || null;
  }

  function status(message, kind) {
    var bridge = panel();
    if (bridge && bridge.showStatus) bridge.showStatus(message, kind || 'success');
  }

  function el(id) {
    return document.getElementById(id);
  }

  /** Apply the current redaction settings to a whole snapshot. */
  function prepareSnapshot() {
    var bridge = panel();
    if (!bridge) return { snapshot: null, stats: null };

    var raw = bridge.buildExportSnapshot();
    if (!redactOptions.enabled) {
      return { snapshot: raw, stats: null };
    }

    var stats = {};
    var snapshot = Object.assign({}, raw, {
      networkRequests: (raw.networkRequests || []).map(function (entry) {
        return Redact.redactEntry(entry, redactOptions, stats);
      }),
      webSocketMessages: (raw.webSocketMessages || []).map(function (event) {
        return Object.assign({}, event, {
          payload: Redact.redactText(event.payload, redactOptions, stats),
          url: Redact.redactUrl(event.url, redactOptions, stats)
        });
      }),
      consoleLogs: (raw.consoleLogs || []).map(function (log) {
        return Object.assign({}, log, {
          text: Redact.redactText(log.text, redactOptions, stats)
        });
      }),
      redacted: true
    });

    return { snapshot: snapshot, stats: stats };
  }

  function redactionSummary(stats) {
    if (!redactOptions.enabled) return 'Redaction is OFF - this export may contain live credentials.';
    return Redact.summarizeStats(stats);
  }

  function updateRedactionBanner(stats) {
    var banner = el('redactionBanner');
    if (!banner) return;

    if (!redactOptions.enabled) {
      banner.className = 'xp-banner xp-banner--danger';
      banner.textContent = '⚠ Redaction is OFF. Exports will contain Authorization headers, cookies and tokens in full. Do not paste them into a chat, ticket or AI assistant.';
      return;
    }

    banner.className = 'xp-banner xp-banner--safe';
    banner.textContent = '🔒 Redaction is ON. ' + (stats ? redactionSummary(stats) : 'Credentials are replaced with placeholders before anything leaves this panel.');
  }

  function timestampSlug() {
    return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  }

  function withNoData(count, what) {
    if (count > 0) return false;
    status('Nothing to export - no ' + what + ' captured yet. Reload the inspected page to capture traffic.', 'error');
    return true;
  }

  // ------------------------------------------------------------ code export

  function currentFormat() {
    var select = el('codeFormat');
    return select ? select.value : 'curl';
  }

  function generateCode() {
    var prepared = prepareSnapshot();
    if (!prepared.snapshot) return null;

    var entries = prepared.snapshot.networkRequests || [];
    if (withNoData(entries.length, 'network requests')) return null;

    updateRedactionBanner(prepared.stats);

    var formatId = currentFormat();
    var apiOnly = el('apiOnly') ? el('apiOnly').checked : true;

    try {
      return {
        formatId: formatId,
        meta: Codegen.formatMeta(formatId),
        text: Codegen.generate(formatId, entries, {
          apiOnly: apiOnly,
          includeAllHeaders: el('allHeaders') ? el('allHeaders').checked : false,
          redacted: redactOptions.enabled,
          name: prepared.snapshot.url
        }),
        count: apiOnly ? entries.filter(Codegen.isApiLike).length : entries.length
      };
    } catch (error) {
      status('Code generation failed: ' + error.message, 'error');
      return null;
    }
  }

  function copyCode() {
    var result = generateCode();
    if (!result) return;
    panel().copyToClipboard(result.text).then(function () {
      status('✅ Copied ' + result.count + ' request(s) as ' + result.meta.label + '. ' + redactionSummary(prepareSnapshot().stats), 'success');
    });
  }

  function downloadCode() {
    var result = generateCode();
    if (!result) return;
    panel().triggerDownload(
      'devtools-capture-' + timestampSlug() + '.' + result.meta.extension,
      result.text,
      result.meta.mimeType
    );
    status('✅ Downloaded ' + result.count + ' request(s) as ' + result.meta.label + '.', 'success');
  }

  function previewCode() {
    var result = generateCode();
    if (!result) return;
    var preview = el('codePreview');
    if (!preview) return;
    preview.textContent = result.text;
    preview.hidden = false;
    status('Previewing ' + result.count + ' request(s) as ' + result.meta.label + '.', 'success');
  }

  // ------------------------------------------------------------- reporting

  function copyMarkdown() {
    var prepared = prepareSnapshot();
    if (!prepared.snapshot) return;
    updateRedactionBanner(prepared.stats);

    var markdown = Report.toMarkdown(prepared.snapshot, {
      redacted: redactOptions.enabled,
      redactionSummary: redactionSummary(prepared.stats)
    });
    panel().copyToClipboard(markdown).then(function () {
      status('✅ Markdown report copied (' + markdown.length.toLocaleString() + ' chars). Paste into a ticket or PR.', 'success');
    });
  }

  function downloadMarkdown() {
    var prepared = prepareSnapshot();
    if (!prepared.snapshot) return;
    var markdown = Report.toMarkdown(prepared.snapshot, {
      redacted: redactOptions.enabled,
      redactionSummary: redactionSummary(prepared.stats)
    });
    panel().triggerDownload('devtools-report-' + timestampSlug() + '.md', markdown, 'text/markdown');
    status('✅ Markdown report downloaded.', 'success');
  }

  function copyAiBrief() {
    var prepared = prepareSnapshot();
    if (!prepared.snapshot) return;
    updateRedactionBanner(prepared.stats);

    var brief = Report.toAiBrief(prepared.snapshot, { redacted: redactOptions.enabled });
    panel().copyToClipboard(brief).then(function () {
      status('✅ AI brief copied (' + brief.length.toLocaleString() + ' chars, failures first). Paste into any assistant.', 'success');
    });
  }

  function showStats() {
    var prepared = prepareSnapshot();
    if (!prepared.snapshot) return;

    var stats = Report.computeStats(prepared.snapshot);
    var target = el('capturePanelStats');
    if (!target) return;

    var hosts = Object.keys(stats.byHost).sort(function (a, b) { return stats.byHost[b] - stats.byHost[a]; });
    var rows = [
      ['Requests', stats.requestCount],
      ['Failed (4xx/5xx/none)', stats.failureCount],
      ['Transferred', Report.formatBytes(stats.totalBytes)],
      ['Median duration', Report.formatMs(stats.medianMs)],
      ['p95 duration', Report.formatMs(stats.p95Ms)],
      ['Console errors', stats.errorCount],
      ['Console warnings', stats.warningCount],
      ['WebSocket / SSE events', stats.socketCount],
      ['Distinct hosts', hosts.length]
    ];

    target.innerHTML = '<p>' + Report.summarise(stats) + '</p><table class="xp-table"><tbody>'
      + rows.map(function (row) {
        return '<tr><th>' + row[0] + '</th><td>' + row[1] + '</td></tr>';
      }).join('')
      + '</tbody></table>'
      + (hosts.length ? '<p class="xp-muted">Hosts: ' + hosts.slice(0, 10).map(function (h) {
        return h + ' ×' + stats.byHost[h];
      }).join(', ') + (hosts.length > 10 ? ', …' : '') + '</p>' : '');
    target.hidden = false;
    status('Capture analysed.', 'success');
  }

  // ------------------------------------------------------------- snapshots

  function saveBaseline() {
    var prepared = prepareSnapshot();
    if (!prepared.snapshot) return;
    savedSnapshot = prepared.snapshot;
    var button = el('diffAgainstBaseline');
    if (button) button.disabled = false;
    status('✅ Baseline saved (' + (savedSnapshot.networkRequests || []).length + ' requests). Reproduce the problem, then click "Diff vs baseline".', 'success');
  }

  function diffAgainstBaseline() {
    if (!savedSnapshot) {
      status('Save a baseline first.', 'error');
      return;
    }
    var prepared = prepareSnapshot();
    if (!prepared.snapshot) return;

    var diff = Report.diffSnapshots(savedSnapshot, prepared.snapshot);
    var preview = el('codePreview');
    if (preview) {
      preview.textContent = diff;
      preview.hidden = false;
    }
    panel().copyToClipboard(diff).then(function () {
      status('✅ Diff copied and shown below.', 'success');
    });
  }

  // --------------------------------------------------- deep page state

  function sendToContentScript(action) {
    return new Promise(function (resolve) {
      var bridge = panel();
      if (!bridge || !bridge.tabId) {
        resolve({ success: false, error: 'No inspected tab is available.' });
        return;
      }
      chrome.runtime.sendMessage({ type: 'relayToContentScript', tabId: bridge.tabId, action: action }, function (response) {
        if (chrome.runtime.lastError) {
          resolve({ success: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { success: false, error: 'No response from the content script. Reload the inspected page.' });
      });
    });
  }

  function copyDeepApplicationData() {
    status('Reading IndexedDB records, Cache Storage bodies and service worker state…', 'success');
    sendToContentScript('getDeepApplicationData').then(function (response) {
      if (!response.success) {
        status('Could not read page storage: ' + response.error, 'error');
        return;
      }

      var data = response.data;
      if (redactOptions.enabled) {
        var stats = {};
        data = JSON.parse(Redact.redactBody(JSON.stringify(data), 'application/json', redactOptions, stats));
        updateRedactionBanner(stats);
      }

      var dbCount = (data.indexedDB && data.indexedDB.databases || []).length;
      var recordCount = (data.indexedDB && data.indexedDB.databases || []).reduce(function (sum, db) {
        return sum + (db.objectStores || []).reduce(function (inner, store) { return inner + (store.recordCount || 0); }, 0);
      }, 0);
      var cacheCount = (data.caches && data.caches.caches || []).length;

      panel().copyToClipboard(JSON.stringify(data, null, 2)).then(function () {
        status('✅ Copied deep page state: ' + dbCount + ' database(s) with ' + recordCount
          + ' record(s), ' + cacheCount + ' cache(s), service worker and quota info.', 'success');
      });
    });
  }

  function copyReduxActions() {
    sendToContentScript('getReduxActions').then(function (response) {
      if (!response.success) {
        status('Could not read Redux actions: ' + response.error, 'error');
        return;
      }

      var data = response.data || {};
      if (!data.available) {
        status(data.note || 'No Redux actions recorded.', 'error');
        return;
      }

      var payload = data;
      if (redactOptions.enabled) {
        var stats = {};
        payload = JSON.parse(Redact.redactBody(JSON.stringify(data), 'application/json', redactOptions, stats));
        updateRedactionBanner(stats);
      }

      var types = {};
      (payload.actions || []).forEach(function (action) {
        types[action.type] = (types[action.type] || 0) + 1;
      });
      var summary = Object.keys(types)
        .sort(function (a, b) { return types[b] - types[a]; })
        .slice(0, 5)
        .map(function (type) { return type + ' ×' + types[type]; })
        .join(', ');

      panel().copyToClipboard(JSON.stringify(payload, null, 2)).then(function () {
        status('✅ Copied ' + payload.count + ' Redux action(s). Most frequent: ' + summary, 'success');
      });
    });
  }

  // ----------------------------------------------------------------- setup

  function populateFormats() {
    var select = el('codeFormat');
    if (!select || !Codegen) return;

    var groups = { perRequest: [], bulk: [] };
    Codegen.formatList().forEach(function (format) {
      groups[format.bulk ? 'bulk' : 'perRequest'].push(format);
    });

    var html = '<optgroup label="Per request (all at once)">'
      + groups.perRequest.map(function (f) { return '<option value="' + f.id + '">' + f.label + '</option>'; }).join('')
      + '</optgroup><optgroup label="Whole capture">'
      + groups.bulk.map(function (f) { return '<option value="' + f.id + '">' + f.label + '</option>'; }).join('')
      + '</optgroup>';

    select.innerHTML = html;
  }

  function bindRedactionToggles() {
    var map = {
      redactEnabled: 'enabled',
      redactHeaders: 'headers',
      redactQuery: 'queryParams',
      redactBodies: 'bodies',
      redactPatterns: 'patterns',
      redactEmails: 'emails'
    };

    Object.keys(map).forEach(function (id) {
      var input = el(id);
      if (!input) return;
      input.checked = redactOptions[map[id]];
      input.addEventListener('change', function () {
        redactOptions[map[id]] = input.checked;
        if (map[id] === 'enabled') {
          ['redactHeaders', 'redactQuery', 'redactBodies', 'redactPatterns', 'redactEmails'].forEach(function (childId) {
            var child = el(childId);
            if (child) child.disabled = !input.checked;
          });
        }
        updateRedactionBanner(null);
      });
    });
  }

  function bind(id, handler) {
    var node = el(id);
    if (node) node.addEventListener('click', handler);
  }

  function init() {
    if (!Redact || !Codegen || !Report) {
      status('Export libraries failed to load. Reload the DevTools panel.', 'error');
      return;
    }

    populateFormats();
    bindRedactionToggles();
    updateRedactionBanner(null);

    bind('copyCode', copyCode);
    bind('downloadCode', downloadCode);
    bind('previewCode', previewCode);
    bind('copyMarkdown', copyMarkdown);
    bind('downloadMarkdown', downloadMarkdown);
    bind('copyAiBrief', copyAiBrief);
    bind('showStats', showStats);
    bind('saveBaseline', saveBaseline);
    bind('diffAgainstBaseline', diffAgainstBaseline);
    bind('copyDeepAppData', copyDeepApplicationData);
    bind('copyReduxActions', copyReduxActions);

    var closePreview = el('closePreview');
    if (closePreview) {
      closePreview.addEventListener('click', function () {
        var preview = el('codePreview');
        if (preview) preview.hidden = true;
      });
    }
  }

  if (window.__DEVTOOLS_PANEL__) {
    init();
  } else {
    window.addEventListener('devtools-panel-ready', init, { once: true });
    // panel.js may already have finished before this listener attached.
    setTimeout(function () {
      if (window.__DEVTOOLS_PANEL__ && !window.__DEVTOOLS_EXTRAS_READY__) init();
    }, 500);
  }
  window.__DEVTOOLS_EXTRAS_READY__ = true;
}());
