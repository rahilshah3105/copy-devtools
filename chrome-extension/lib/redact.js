/**
 * Secret redaction for DevTools exports.
 *
 * Why this exists: the whole point of this extension is to make a capture easy
 * to paste somewhere else - a ticket, a Slack thread, an AI chat. Every one of
 * those destinations is a place a live session cookie or bearer token must not
 * end up. Chrome's own "Copy as cURL" ships the Cookie header verbatim, which is
 * exactly how tokens leak into bug reports.
 *
 * The rule here is: redact by default, and make the user opt out explicitly.
 *
 * Redaction preserves shape (length hint, last 4 chars for correlation) so an
 * export stays debuggable without being replayable.
 */
(function (root) {
  'use strict';

  /** Header names whose entire value is a credential. */
  var SECRET_HEADERS = [
    'authorization',
    'proxy-authorization',
    'cookie',
    'set-cookie',
    'x-api-key',
    'x-auth-token',
    'x-access-token',
    'x-csrf-token',
    'x-xsrf-token',
    'x-session-token',
    'x-amz-security-token',
    'x-goog-api-key',
    'api-key',
    'apikey',
    'auth-token',
    'session-token',
    'private-token',
    'x-shopify-access-token',
    'x-figma-token',
    'x-vault-token'
  ];

  /** Query/body keys that commonly hold credentials. */
  var SECRET_KEY_RE = /(pass(word|wd)?|secret|token|api[-_]?key|auth|credential|session[-_]?id|refresh[-_]?token|access[-_]?token|client[-_]?secret|private[-_]?key|signature|otp|pin|cvv|ssn|aadhaar|pan[-_]?number)/i;

  /**
   * High-confidence secret value patterns. Each needs to be specific enough that
   * it will not shred ordinary prose or IDs.
   */
  var VALUE_PATTERNS = [
    { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
    { name: 'aws-access-key', re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ABIA|ACCA)[A-Z0-9]{16}\b/g },
    { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
    { name: 'github-fine-grained', re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g },
    { name: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g },
    { name: 'stripe-key', re: /\b[sprk]k_(?:live|test)_[A-Za-z0-9]{16,}\b/g },
    { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
    { name: 'openai-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
    { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
    { name: 'sendgrid-key', re: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g },
    { name: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
    { name: 'private-key-block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
    { name: 'basic-auth-url', re: /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi },
    { name: 'card-number', re: /\b(?:4[0-9]{12}(?:[0-9]{3})?|5[1-5][0-9]{14}|3[47][0-9]{13}|6(?:011|5[0-9]{2})[0-9]{12})\b/g },
    { name: 'email', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g }
  ];

  var DEFAULT_OPTIONS = {
    enabled: true,
    headers: true,
    queryParams: true,
    bodies: true,
    patterns: true,
    emails: false, // off by default: too often legitimate test data
    keepLast4: true
  };

  function mask(value, keepLast4) {
    var text = String(value == null ? '' : value);
    if (!text) return text;
    if (keepLast4 && text.length > 8) {
      return '«REDACTED:' + text.length + 'ch…' + text.slice(-4) + '»';
    }
    return '«REDACTED»';
  }

  function isSecretHeader(name) {
    return SECRET_HEADERS.indexOf(String(name || '').toLowerCase()) !== -1;
  }

  function isSecretKey(key) {
    return SECRET_KEY_RE.test(String(key || ''));
  }

  function normalizeOptions(options) {
    var opts = {};
    Object.keys(DEFAULT_OPTIONS).forEach(function (key) {
      opts[key] = DEFAULT_OPTIONS[key];
    });
    if (options && typeof options === 'object') {
      Object.keys(options).forEach(function (key) {
        if (key in DEFAULT_OPTIONS) opts[key] = !!options[key];
      });
    }
    return opts;
  }

  /** Redact a free-text blob (body, console line, DOM, WS payload). */
  function redactText(text, options, stats) {
    var opts = normalizeOptions(options);
    if (!opts.enabled || !opts.patterns) return text;

    var out = String(text == null ? '' : text);
    if (!out) return out;

    VALUE_PATTERNS.forEach(function (pattern) {
      if (pattern.name === 'email' && !opts.emails) return;

      if (pattern.name === 'basic-auth-url') {
        out = out.replace(pattern.re, function (match, scheme, user) {
          if (stats) stats[pattern.name] = (stats[pattern.name] || 0) + 1;
          return scheme + user + ':«REDACTED»@';
        });
        return;
      }

      out = out.replace(pattern.re, function (match) {
        if (stats) stats[pattern.name] = (stats[pattern.name] || 0) + 1;
        return mask(match, opts.keepLast4);
      });
    });

    return out;
  }

  /** Redact `key=value` pairs by key name, for query strings and form bodies. */
  function redactKeyValueString(input, options, stats) {
    var opts = normalizeOptions(options);
    if (!opts.enabled) return input;

    var text = String(input == null ? '' : input);
    if (!text) return text;

    var redacted = text
      .split('&')
      .map(function (pair) {
        if (!pair) return pair;
        var idx = pair.indexOf('=');
        if (idx === -1) return pair;
        var key = pair.slice(0, idx);
        var value = pair.slice(idx + 1);
        var decodedKey = key;
        try {
          decodedKey = decodeURIComponent(key.replace(/\+/g, ' '));
        } catch (_) {
          /* keep raw key */
        }
        if (opts.queryParams && isSecretKey(decodedKey)) {
          if (stats) stats['param:' + decodedKey] = (stats['param:' + decodedKey] || 0) + 1;
          return key + '=' + encodeURIComponent(mask(value, opts.keepLast4));
        }
        return key + '=' + value;
      })
      .join('&');

    return opts.patterns ? redactText(redacted, opts, stats) : redacted;
  }

  /** Redact secret-looking params out of a full URL, leaving the rest readable. */
  function redactUrl(url, options, stats) {
    var opts = normalizeOptions(options);
    if (!opts.enabled) return url;

    var text = String(url == null ? '' : url);
    if (!text) return text;

    var hashIndex = text.indexOf('#');
    var hash = hashIndex === -1 ? '' : text.slice(hashIndex);
    var withoutHash = hashIndex === -1 ? text : text.slice(0, hashIndex);

    var queryIndex = withoutHash.indexOf('?');
    var base = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
    var query = queryIndex === -1 ? '' : withoutHash.slice(queryIndex + 1);

    if (opts.queryParams && query) {
      query = redactKeyValueString(query, opts, stats);
    }

    // Credentials embedded in the authority component (https://user:pass@host).
    if (opts.patterns) base = redactText(base, opts, stats);

    return base + (query ? '?' + query : '') + hash;
  }

  /** Redact a HAR-style headers array. Returns a new array. */
  function redactHeaders(headers, options, stats) {
    var opts = normalizeOptions(options);
    if (!Array.isArray(headers)) return [];

    return headers.map(function (header) {
      if (!header || !header.name) return header;
      var name = String(header.name);
      var value = String(header.value == null ? '' : header.value);

      if (opts.enabled && opts.headers && isSecretHeader(name)) {
        if (stats) stats['header:' + name.toLowerCase()] = (stats['header:' + name.toLowerCase()] || 0) + 1;
        return { name: name, value: mask(value, opts.keepLast4) };
      }

      return { name: name, value: opts.enabled ? redactText(value, opts, stats) : value };
    });
  }

  /**
   * Redact a request/response body. JSON is walked key-by-key so that secret
   * *keys* are caught even when the value itself looks innocuous; anything else
   * falls back to form-encoded then free-text handling.
   */
  function redactBody(body, contentType, options, stats) {
    var opts = normalizeOptions(options);
    if (!opts.enabled || !opts.bodies) return body;

    var text = String(body == null ? '' : body);
    if (!text) return text;

    var type = String(contentType || '').toLowerCase();

    if (type.indexOf('json') !== -1 || /^\s*[[{]/.test(text)) {
      try {
        var parsed = JSON.parse(text);
        return JSON.stringify(redactJsonValue(parsed, opts, stats), null, 2);
      } catch (_) {
        /* not valid JSON after all - fall through */
      }
    }

    if (type.indexOf('x-www-form-urlencoded') !== -1 || (/^[^=\s&]+=[^&]*(&[^=\s&]+=[^&]*)*$/.test(text) && text.indexOf('=') !== -1)) {
      return redactKeyValueString(text, opts, stats);
    }

    return redactText(text, opts, stats);
  }

  /** Recursively redact a parsed JSON structure by key name and value shape. */
  function redactJsonValue(value, options, stats, depth) {
    var opts = normalizeOptions(options);
    var level = depth || 0;
    if (level > 40) return value;

    if (Array.isArray(value)) {
      return value.map(function (item) {
        return redactJsonValue(item, opts, stats, level + 1);
      });
    }

    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (key) {
        if (isSecretKey(key)) {
          if (stats) stats['field:' + key] = (stats['field:' + key] || 0) + 1;
          var raw = value[key];
          out[key] = typeof raw === 'string' || typeof raw === 'number'
            ? mask(raw, opts.keepLast4)
            : '«REDACTED»';
          return;
        }
        out[key] = redactJsonValue(value[key], opts, stats, level + 1);
      });
      return out;
    }

    if (typeof value === 'string') return redactText(value, opts, stats);
    return value;
  }

  function headerValue(headers, name) {
    if (!Array.isArray(headers)) return '';
    var target = String(name || '').toLowerCase();
    for (var i = 0; i < headers.length; i += 1) {
      var header = headers[i];
      if (header && String(header.name || '').toLowerCase() === target) {
        return String(header.value == null ? '' : header.value);
      }
    }
    return '';
  }

  /**
   * Redact a whole HAR-style network entry. Returns a shallow-cloned entry so
   * the live capture buffer is never mutated - re-exporting with redaction off
   * must still produce the original bytes.
   */
  function redactEntry(entry, options, stats) {
    var opts = normalizeOptions(options);
    if (!entry) return entry;
    if (!opts.enabled) return entry;

    var request = entry.request || {};
    var response = entry.response || {};
    var requestContentType = headerValue(request.headers, 'content-type');
    var responseContentType = headerValue(response.headers, 'content-type');

    var clone = Object.assign({}, entry);

    clone.request = Object.assign({}, request, {
      url: redactUrl(request.url || entry.url, opts, stats),
      headers: redactHeaders(request.headers, opts, stats),
      cookies: opts.headers ? [] : request.cookies,
      queryString: Array.isArray(request.queryString)
        ? request.queryString.map(function (param) {
          if (!param) return param;
          if (opts.queryParams && isSecretKey(param.name)) {
            return { name: param.name, value: mask(param.value, opts.keepLast4) };
          }
          return param;
        })
        : request.queryString
    });

    if (request.postData) {
      clone.request.postData = Object.assign({}, request.postData, {
        text: redactBody(request.postData.text, request.postData.mimeType || requestContentType, opts, stats)
      });
    }

    clone.response = Object.assign({}, response, {
      headers: redactHeaders(response.headers, opts, stats),
      cookies: opts.headers ? [] : response.cookies
    });

    if (response.content && typeof response.content.text === 'string') {
      clone.response.content = Object.assign({}, response.content, {
        text: redactBody(response.content.text, response.content.mimeType || responseContentType, opts, stats)
      });
    }

    if (typeof entry.url === 'string') clone.url = redactUrl(entry.url, opts, stats);
    if (typeof entry._responseBody === 'string') {
      clone._responseBody = redactBody(entry._responseBody, responseContentType, opts, stats);
    }

    return clone;
  }

  /** Human-readable one-liner describing what a redaction pass removed. */
  function summarizeStats(stats) {
    if (!stats) return 'No redaction performed.';
    var keys = Object.keys(stats);
    if (keys.length === 0) return 'Redaction on - nothing matched.';

    var total = keys.reduce(function (sum, key) { return sum + stats[key]; }, 0);
    var detail = keys
      .sort(function (a, b) { return stats[b] - stats[a]; })
      .slice(0, 6)
      .map(function (key) { return key + ' ×' + stats[key]; })
      .join(', ');

    return 'Redacted ' + total + ' secret' + (total === 1 ? '' : 's') + ' (' + detail + (keys.length > 6 ? ', …' : '') + ').';
  }

  root.DevToolsRedact = {
    DEFAULT_OPTIONS: DEFAULT_OPTIONS,
    SECRET_HEADERS: SECRET_HEADERS,
    VALUE_PATTERNS: VALUE_PATTERNS,
    normalizeOptions: normalizeOptions,
    isSecretHeader: isSecretHeader,
    isSecretKey: isSecretKey,
    mask: mask,
    redactText: redactText,
    redactUrl: redactUrl,
    redactHeaders: redactHeaders,
    redactBody: redactBody,
    redactJsonValue: redactJsonValue,
    redactKeyValueString: redactKeyValueString,
    redactEntry: redactEntry,
    headerValue: headerValue,
    summarizeStats: summarizeStats
  };
}(typeof self !== 'undefined' ? self : this));
