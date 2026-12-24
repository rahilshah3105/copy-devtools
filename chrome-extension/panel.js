// Setup visible debugging
function logToUI(msg, isError = false) {
    const container = document.getElementById('debugLogs');
    if (!container) return;
    const div = document.createElement('div');
    div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
    if (isError) div.style.color = 'var(--status-error-text)';
    else if (msg.includes('WebSocket') || msg.includes('ws://') || msg.includes('wss://')) div.style.color = 'var(--heading-color)';
    container.appendChild(div);
    container.scrollTop = container.scrollHeight;
}

const originalLog = console.log;
const originalWarn = console.warn;
const originalError = console.error;
const STRICT_PROD_MODE = false;

function safeDebugString(value) {
    if (typeof value === 'string') return value;
    if (value === null || typeof value !== 'object') return String(value);
    try {
        return JSON.stringify(value);
    } catch (_) {
        return String(value);
    }
}

function callConsoleSafe(fn, args) {
    try {
        if (typeof fn === 'function') {
            return Function.prototype.apply.call(fn, console, args);
        }
    } catch (_) {
        // Ignore; panel debug logging should never crash user-facing functionality.
    }
    return undefined;
}

console.log = function (...args) {
    callConsoleSafe(originalLog, args);
    logToUI(args.map((a) => safeDebugString(a)).join(' '));
    };
    console.warn = function (...args) {
        callConsoleSafe(originalWarn, args);
        logToUI('WARN: ' + args.map((a) => safeDebugString(a)).join(' '), true);
    };
    console.error = function (...args) {
        callConsoleSafe(originalError, args);
        logToUI('ERROR: ' + args.map((a) => safeDebugString(a)).join(' '), true);
    };

    document.getElementById('clearDebugBtn')?.addEventListener('click', () => {
        const container = document.getElementById('debugLogs');
        if (container) container.innerHTML = '';
    });

    console.log("✅ DevTools Data Exporter Panel.js loaded");

    // Store captured network data
    let networkRequests = [];
    let webSocketMessages = [];
    let webSocketConnections = []; // Track WebSocket connections
    let consoleLogs = [];
    let tabId = null;
let inspectedPageUrl = '';
let inspectedPageOrigin = '';
    let debuggerAttached = false;

    // Maximum storage limits for safety
    const MAX_REQUESTS = 10000;
    const MAX_WS_MESSAGES = 5000;
    const MAX_CONSOLE_LOGS = 10000;
    const captureFilters = {
        searchTerm: '',
        requestType: 'all',
        requestStatus: 'all'
    };

const ERROR_LIKE_LOG_PATTERNS = [
    /failed to fetch/i,
    /request error/i,
    /network error/i,
    /typeerror/i,
    /referenceerror/i,
    /cannot read properties of/i,
    /exception/i,
    /decryption failed/i,
    /blockeddomainsstore/i
];

function shouldDropSiteConsoleEntry(level, source, text, originType) {
    if (!STRICT_PROD_MODE) return false;

    const lvl = String(level || 'log').toLowerCase();
    const src = String(source || '').toLowerCase();
    const txt = String(text || '');
    const origin = String(originType || '').toLowerCase();

    if ((lvl === 'error' || lvl === 'warn') && src !== 'extension' && origin !== 'extension') {
        return true;
    }

    if (lvl === 'log' && src !== 'extension' && origin !== 'extension' && ERROR_LIKE_LOG_PATTERNS.some((pattern) => pattern.test(txt))) {
        return true;
    }

    return false;
}

    // Get the inspected tab ID (it's a direct property, not via eval)
    tabId = chrome.devtools.inspectedWindow.tabId;
    console.log("✅ Inspected tab ID:", tabId);
    console.log("🔄 Extension ready - capturing network and WebSocket data...");

function extractOrigin(url) {
    try {
        return url ? new URL(url).origin : '';
    } catch (_) {
        return '';
    }
}

function isCurrentScopeUrl(url) {
    if (!inspectedPageOrigin) return true;
    return extractOrigin(url) === inspectedPageOrigin;
}

function resetCapturedDataForScope(reason) {
    networkRequests = [];
    webSocketMessages = [];
    consoleLogs = [];
    updateStats();
    if (reason) {
        console.log(`🔄 Reset captured data for current page scope: ${reason}`);
    }
}

function refreshInspectedPageContext(callback) {
    chrome.devtools.inspectedWindow.eval('window.location.href', (href, exceptionInfo) => {
        if (exceptionInfo) {
            console.warn('Could not evaluate inspected page URL:', exceptionInfo.value || exceptionInfo.description || exceptionInfo);
            if (typeof callback === 'function') callback();
            return;
        }

        inspectedPageUrl = typeof href === 'string' ? href : '';
        inspectedPageOrigin = extractOrigin(inspectedPageUrl);
        console.log(`🌐 Current inspected page: ${inspectedPageUrl || 'unknown'} (${inspectedPageOrigin || 'no-origin'})`);

        if (typeof callback === 'function') callback();
    });
}

    // Note: We use Network API instead of Debugger API to avoid Chrome's "debugging" popup
    // This captures WebSocket connections (URLs, headers, timing) but not individual message frames
    console.log("📝 Using Network API for non-intrusive capture (no browser popup!)");

refreshInspectedPageContext(() => {
        // Load existing network data (including WebSocket connections established before panel opened)
        loadExistingNetworkData();

        // Load queued WebSocket events captured by background/content-script before panel opened.
        loadQueuedWebSocketEvents();
        loadQueuedConsoleEvents();
    });

if (chrome.devtools && chrome.devtools.network && chrome.devtools.network.onNavigated) {
    chrome.devtools.network.onNavigated.addListener((newUrl) => {
        inspectedPageUrl = String(newUrl || '');
        inspectedPageOrigin = extractOrigin(inspectedPageUrl);
        resetCapturedDataForScope('onNavigated event');
        loadExistingNetworkData();
        loadQueuedWebSocketEvents();
        loadQueuedConsoleEvents();
    });
}



    // Capture console logs from DevTools (if available, mostly deprecated)
    if (chrome.devtools && chrome.devtools.console && chrome.devtools.console.onMessageAdded) {
        chrome.devtools.console.onMessageAdded.addListener((message) => {
            const lvl = (message.level || 'log').toLowerCase();
            if (shouldDropSiteConsoleEntry(lvl, message.source || 'console', message.text || '', '')) return;

            if (consoleLogs.length >= MAX_CONSOLE_LOGS) {
                consoleLogs = consoleLogs.slice(-Math.floor(MAX_CONSOLE_LOGS * 0.8));
            }
            consoleLogs.push({
                level: lvl,
                text: message.text || '',
                source: message.source || 'console',
                url: message.url || '',
                line: message.line || '',
                timestamp: new Date().toISOString()
            });
            updateStats();
        });
    }

    // Robust copy to clipboard helper for DevTools environment
    async function copyToClipboard(text) {
        try {
            // First try modern async API, requires document to be focused
            if (document.hasFocus && document.hasFocus() && navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(text);
                return;
            }
            throw new Error('Not focused or Modern API unavailable');
        } catch (err) {
            // Fallback for DevTools context whenever the user clicked but the iframe isn't fully focused
            return new Promise((resolve, reject) => {
                try {
                    const textarea = document.createElement('textarea');
                    textarea.value = text;
                    // Prevent scrolling and ensure it's out of viewport
                    textarea.style.position = 'fixed';
                    textarea.style.top = '-9999px';
                    textarea.style.left = '-9999px';
                    textarea.style.opacity = '0';
                    document.body.appendChild(textarea);
                    
                    textarea.select();
                    const successful = document.execCommand('copy');
                    document.body.removeChild(textarea);
                    
                    if (successful) {
                        resolve();
                    } else {
                        reject(new Error('execCommand("copy") failed'));
                    }
                } catch (fallbackErr) {
                    reject(fallbackErr);
                }
            });
        }
    }

    // Sanitize text to prevent XSS
    function sanitizeText(text) {
        if (typeof text !== 'string') return String(text);
        return text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function getHeaderValue(headers, headerName) {
        if (!headers || !headerName) return '';
        const target = String(headerName).toLowerCase();

        if (Array.isArray(headers)) {
            const found = headers.find((h) => h && h.name && String(h.name).toLowerCase() === target);
            return found && found.value ? String(found.value) : '';
        }

        if (typeof headers === 'object') {
            for (const [key, value] of Object.entries(headers)) {
                if (String(key).toLowerCase() === target) {
                    return String(value);
                }
            }
        }

        return '';
    }

    function isLikelyWebSocketRequest(entry) {
        if (!entry) return false;

        const url = entry.request?.url || entry.url || '';
        const resourceType = String(entry._resourceType || entry.type || '').toLowerCase();
        const status = entry.response?.status;
        const reqHeaders = entry.request?.headers || entry.headers || [];
        const resHeaders = entry.response?.headers || [];

        const reqUpgrade = getHeaderValue(reqHeaders, 'upgrade').toLowerCase();
        const resUpgrade = getHeaderValue(resHeaders, 'upgrade').toLowerCase();
        const wsKey = getHeaderValue(reqHeaders, 'sec-websocket-key');
        const wsVersion = getHeaderValue(reqHeaders, 'sec-websocket-version');
        const wsAccept = getHeaderValue(resHeaders, 'sec-websocket-accept');

        return (
            resourceType.includes('websocket') ||
            resourceType === 'socket' ||
            url.startsWith('ws://') ||
            url.startsWith('wss://') ||
            /\/ws(\/|\?|$)/i.test(url) ||
            status === 101 ||
            reqUpgrade === 'websocket' ||
            resUpgrade === 'websocket' ||
            !!wsKey ||
            !!wsVersion ||
            !!wsAccept
        );
    }

    function normalizeText(value) {
        return String(value || '').toLowerCase();
    }

    function getRequestType(entry) {
        if (!entry) return 'other';

        const url = entry.request?.url || entry.url || '';
        const resourceType = normalizeText(entry._resourceType || entry.type || '');

        if (isLikelyWebSocketRequest(entry)) return 'websocket';
        if (resourceType.includes('document')) return 'document';
        if (resourceType.includes('stylesheet') || url.endsWith('.css')) return 'stylesheet';
        if (resourceType.includes('script') || url.endsWith('.js') || url.endsWith('.mjs')) return 'script';
        if (resourceType.includes('image') || /\.(png|jpe?g|gif|webp|svg|ico)(\?|$)/i.test(url)) return 'image';
        if (resourceType.includes('media') || /\.(mp4|webm|mp3|wav|ogg)(\?|$)/i.test(url)) return 'media';
        if (resourceType.includes('font') || /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(url)) return 'font';
        if (resourceType.includes('xhr') || resourceType.includes('fetch') || resourceType.includes('api')) return 'xhr';

        return 'other';
    }

    function getRequestStatusBucket(entry) {
        const status = Number(entry?.response?.status);
        if (!Number.isFinite(status)) return 'pending';
        if (status >= 200 && status < 300) return '2xx';
        if (status >= 300 && status < 400) return '3xx';
        if (status >= 400 && status < 500) return '4xx';
        if (status >= 500) return '5xx';
        return 'pending';
    }

    function matchesSearchTerm(value, term) {
        if (!term) return true;
        return normalizeText(value).includes(term);
    }

    function requestMatchesFilters(entry) {
        if (!entry) return false;

        const searchTerm = normalizeText(captureFilters.searchTerm.trim());
        const requestType = captureFilters.requestType;
        const requestStatus = captureFilters.requestStatus;

        if (requestType !== 'all' && getRequestType(entry) !== requestType) {
            return false;
        }

        if (requestStatus !== 'all' && getRequestStatusBucket(entry) !== requestStatus) {
            return false;
        }

        if (!searchTerm) return true;

        const requestHeaders = Array.isArray(entry.request?.headers)
            ? entry.request.headers.map((header) => `${header?.name || ''}: ${header?.value || ''}`).join('\n')
            : '';
        const responseHeaders = Array.isArray(entry.response?.headers)
            ? entry.response.headers.map((header) => `${header?.name || ''}: ${header?.value || ''}`).join('\n')
            : '';
        const postData = entry.request?.postData?.text || '';

        return [
            entry.request?.url,
            entry.request?.method,
            entry.response?.status,
            entry.response?.statusText,
            entry._resourceType,
            requestHeaders,
            responseHeaders,
            postData
        ].some((field) => matchesSearchTerm(field, searchTerm));
    }

    function consoleLogMatchesFilters(logEntry) {
        const searchTerm = normalizeText(captureFilters.searchTerm.trim());
        if (!searchTerm) return true;

        return [
            logEntry?.text,
            logEntry?.source,
            logEntry?.url,
            logEntry?.line,
            logEntry?.level
        ].some((field) => matchesSearchTerm(field, searchTerm));
    }

    function websocketMatchesFilters(entry) {
        const searchTerm = normalizeText(captureFilters.searchTerm.trim());
        if (!searchTerm) return true;

        return [
            entry?.url,
            entry?.payload,
            entry?.protocol,
            entry?.extensions,
            entry?.direction,
            entry?.eventType,
            entry?.reason,
            entry?.code
        ].some((field) => matchesSearchTerm(field, searchTerm));
    }

    function getFilteredNetworkRequests() {
        return networkRequests.filter(requestMatchesFilters);
    }

    function getFilteredWebSocketMessages() {
        return webSocketMessages.filter(websocketMatchesFilters);
    }

    function getFilteredConsoleLogs() {
        return consoleLogs.filter(consoleLogMatchesFilters);
    }

    function updateFilterSummary() {
        const summaryEl = document.getElementById('filterSummary');
        if (!summaryEl) return;

        const parts = [];
        if (captureFilters.searchTerm) parts.push(`search: "${captureFilters.searchTerm}"`);
        if (captureFilters.requestType !== 'all') parts.push(`type: ${captureFilters.requestType}`);
        if (captureFilters.requestStatus !== 'all') parts.push(`status: ${captureFilters.requestStatus}`);

        summaryEl.textContent = parts.length > 0
            ? `Showing filtered data (${parts.join(', ')}).`
            : 'Showing all captured data.';
    }

    function applyFiltersFromUI() {
        const searchInput = document.getElementById('searchFilter');
        const requestTypeSelect = document.getElementById('requestTypeFilter');
        const requestStatusSelect = document.getElementById('requestStatusFilter');

        captureFilters.searchTerm = searchInput ? searchInput.value.trim() : '';
        captureFilters.requestType = requestTypeSelect ? requestTypeSelect.value : 'all';
        captureFilters.requestStatus = requestStatusSelect ? requestStatusSelect.value : 'all';

        updateFilterSummary();
        updateStats();
    }

    function buildExportSnapshot() {
        return {
            timestamp: new Date().toISOString(),
            url: inspectedPageUrl || window.location.href,
            origin: inspectedPageOrigin || extractOrigin(inspectedPageUrl || window.location.href),
            filters: { ...captureFilters },
            counts: {
                networkRequests: getFilteredNetworkRequests().length,
                webSocketMessages: getFilteredWebSocketMessages().length,
                consoleLogs: getFilteredConsoleLogs().length
            },
            networkRequests: getFilteredNetworkRequests(),
            webSocketMessages: getFilteredWebSocketMessages(),
            consoleLogs: getFilteredConsoleLogs()
        };
    }

    function triggerDownload(filename, content, mimeType = 'application/octet-stream') {
        const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = 'none';
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function escapeCsvValue(value) {
        const text = String(value ?? '');
        return `"${text.replace(/"/g, '""')}"`;
    }

    function exportNetworkRequestsToCsv(requests) {
        const rows = [
            ['Captured At', 'Method', 'URL', 'Status', 'Status Text', 'Type', 'Load Time (ms)', 'Request Headers', 'Response Headers', 'Request Body'].map(escapeCsvValue).join(',')
        ];

        requests.forEach((request) => {
            const requestHeaders = Array.isArray(request?.request?.headers)
                ? request.request.headers.map((header) => `${header?.name || ''}: ${header?.value || ''}`).join(' | ')
                : '';
            const responseHeaders = Array.isArray(request?.response?.headers)
                ? request.response.headers.map((header) => `${header?.name || ''}: ${header?.value || ''}`).join(' | ')
                : '';

            rows.push([
                request?.startedDateTime || request?.timestamp || '',
                request?.request?.method || 'unknown',
                request?.request?.url || request?.url || 'unknown',
                request?.response?.status ?? '',
                request?.response?.statusText || '',
                request?._resourceType || request?.type || 'unknown',
                typeof request?.time === 'number' ? request.time.toFixed(2) : '',
                requestHeaders,
                responseHeaders,
                request?.request?.postData?.text || ''
            ].map(escapeCsvValue).join(','));
        });

        return rows.join('\n');
    }

    function getHeadersArray(headers) {
        if (!Array.isArray(headers)) return [];
        return headers
            .filter((header) => header && header.name)
            .map((header) => ({
                name: String(header.name),
                value: String(header.value ?? '')
            }));
    }

    function exportNetworkRequestsToHar(requests) {
        const entries = requests.map((request) => {
            const startedDateTime = request?.startedDateTime || request?.timestamp || new Date().toISOString();
            const requestHeaders = getHeadersArray(request?.request?.headers);
            const responseHeaders = getHeadersArray(request?.response?.headers);
            const requestBodyText = request?.request?.postData?.text || '';
            const responseBodySize = request?.response?.content?.size ?? (request?.response?.content?.text ? String(request.response.content.text).length : -1);

            return {
                startedDateTime,
                time: typeof request?.time === 'number' ? request.time : 0,
                request: {
                    method: request?.request?.method || 'GET',
                    url: request?.request?.url || request?.url || '',
                    httpVersion: request?.request?.httpVersion || 'HTTP/1.1',
                    cookies: getHeadersArray(request?.request?.cookies),
                    headers: requestHeaders,
                    queryString: [],
                    headersSize: -1,
                    bodySize: requestBodyText ? requestBodyText.length : 0,
                    postData: requestBodyText
                        ? {
                            mimeType: getHeaderValue(requestHeaders, 'content-type') || 'application/octet-stream',
                            text: requestBodyText
                        }
                        : undefined
                },
                response: {
                    status: request?.response?.status || 0,
                    statusText: request?.response?.statusText || '',
                    httpVersion: request?.response?.httpVersion || 'HTTP/1.1',
                    cookies: getHeadersArray(request?.response?.cookies),
                    headers: responseHeaders,
                    content: {
                        size: responseBodySize,
                        mimeType: request?.response?.content?.mimeType || '',
                        text: request?.response?.content?.text || undefined
                    },
                    redirectURL: request?.response?.redirectURL || '',
                    headersSize: -1,
                    bodySize: responseBodySize
                },
                cache: {},
                timings: request?.timings || {},
                pageref: 'page_1',
                _resourceType: request?._resourceType || request?.type || 'unknown',
                serverIPAddress: request?.serverIPAddress || '',
                connection: request?.connection || ''
            };
        });

        return {
            log: {
                version: '1.2',
                creator: {
                    name: 'DevTools Data Exporter Pro',
                    version: '2.0.0'
                },
                pages: [{
                    startedDateTime: new Date().toISOString(),
                    id: 'page_1',
                    title: inspectedPageUrl || window.location.href,
                    pageTimings: {}
                }],
                entries
            }
        };
    }

    function exportCurrentDataAsJson() {
        const snapshot = buildExportSnapshot();
        triggerDownload(`devtools-export-${Date.now()}.json`, JSON.stringify(snapshot, null, 2), 'application/json');
        showStatus(`✅ JSON export downloaded (${snapshot.counts.networkRequests} network, ${snapshot.counts.webSocketMessages} websocket, ${snapshot.counts.consoleLogs} console entries)`, 'success');
    }

    function exportCurrentDataAsCsv() {
        const filteredNetworkRequests = getFilteredNetworkRequests();
        const csv = exportNetworkRequestsToCsv(filteredNetworkRequests);
        triggerDownload(`devtools-network-export-${Date.now()}.csv`, csv, 'text/csv');
        showStatus(`✅ CSV export downloaded (${filteredNetworkRequests.length} network requests)`, 'success');
    }

    function exportCurrentDataAsHar() {
        const filteredNetworkRequests = getFilteredNetworkRequests();
        const har = exportNetworkRequestsToHar(filteredNetworkRequests);
        triggerDownload(`devtools-network-export-${Date.now()}.har`, JSON.stringify(har, null, 2), 'application/har+json');
        showStatus(`✅ HAR export downloaded (${filteredNetworkRequests.length} network requests)`, 'success');
    }

    function pushWebSocketEntry(entry) {
        if (webSocketMessages.length >= MAX_WS_MESSAGES) {
            webSocketMessages = webSocketMessages.slice(-Math.floor(MAX_WS_MESSAGES * 0.8));
        }

        webSocketMessages.push(entry);
    }

    // Load existing network data from HAR (HTTP Archive)
    // This captures WebSocket connections that were established BEFORE the panel was opened
    async function loadExistingNetworkData() {
        try {
            console.log('🔄 Loading existing network data (including WebSockets)...');

            chrome.devtools.network.getHAR((harLog) => {
                if (!harLog || !harLog.entries) {
                    console.log('⚠️ No HAR data available');
                    return;
                }

                console.log(`📊 Found ${harLog.entries.length} network entries in HAR`);

                let wsCount = 0;
                harLog.entries.forEach((entry) => {
                    const entryUrl = entry.request?.url || '';

                    // Check if it's a WebSocket connection
                    const isWebSocket = isLikelyWebSocketRequest(entry);

                    if (isWebSocket) {
                        wsCount++;
                        const url = entry.request?.url || '';
                        console.log('✅ Found existing WebSocket connection:', url);

                        // Add to WebSocket messages
                        pushWebSocketEntry({
                            url: url,
                            resourceType: entry._resourceType || 'websocket',
                            timestamp: entry.startedDateTime || new Date().toISOString(),
                            request: entry.request,
                            response: entry.response,
                            time: entry.time,
                            serverIPAddress: entry.serverIPAddress,
                            connection: entry.connection,
                            _fromHAR: true
                        });
                    }

                    // Also add to regular network requests if not already there
                    if (networkRequests.length < MAX_REQUESTS) {
                        networkRequests.push({
                            request: entry.request,
                            response: entry.response,
                            _resourceType: entry._resourceType,
                            time: entry.time,
                            _fromHAR: true
                        });
                    }
                });

                console.log(`✅ Loaded ${wsCount} existing WebSocket connections from HAR`);
                console.log(`📊 Total WebSocket count: ${webSocketMessages.length}`);
                updateStats();
            });
        } catch (error) {
            console.error('❌ Error loading existing network data:', error);
        }
    }

    // Listen for network requests from devtools.js
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        try {
            if (message && message.type === 'networkRequest' && message.data) {
                if (message.tabId && tabId && message.tabId !== tabId) {
                    return;
                }
                console.log('📥 Network request received:', message.data.request?.url);
                processNetworkRequest(message.data);
                return;
            }
            if (message && message.type === 'websocketEvent' && message.data) {
                if (message.tabId && tabId && message.tabId !== tabId) {
                    return;
                }
                processWebSocketEvent(message.data);
                return;
            }

            if (message && message.type === 'consoleLogEvent' && message.data) {
                if (message.tabId && tabId && message.tabId !== tabId) {
                    return;
                }
                // Suppress any site warn/error that slipped through the hook
                const evtLevel = (message.data.level || 'log').toLowerCase();
                const evtOrigin = message.data.originType || '';
                if (shouldDropSiteConsoleEntry(evtLevel, message.data.source || 'console', message.data.text || '', evtOrigin)) return;
                if (consoleLogs.length >= MAX_CONSOLE_LOGS) {
                    consoleLogs = consoleLogs.slice(-Math.floor(MAX_CONSOLE_LOGS * 0.8));
                }
                consoleLogs.push({
                    level: evtLevel,
                    text: message.data.text || '',
                    source: message.data.source || 'console',
                    url: message.data.url || window.location.href,
                    line: message.data.line || '',
                    timestamp: message.data.timestamp || new Date().toISOString(),
                    count: 1
                });
                updateStats();
                return;
            }
        } catch (error) {
            console.error('Error processing message:', error);
        }
    });

    async function loadQueuedWebSocketEvents() {
        try {
            if (!tabId) return;

            const response = await chrome.runtime.sendMessage({
                type: 'getWsEvents',
                tabId,
                pageOrigin: inspectedPageOrigin
            });

            if (!response || !response.success || !Array.isArray(response.events)) {
                return;
            }

            response.events.forEach((event) => {
                processWebSocketEvent(event);
            });

            if (response.events.length > 0) {
                console.log(`✅ Loaded ${response.events.length} queued WebSocket events from background`);
            }
        } catch (error) {
            console.error('Error loading queued WebSocket events:', error);
        }
    }

    async function loadQueuedConsoleEvents() {
        try {
            if (!tabId) return;

            const response = await chrome.runtime.sendMessage({
                type: 'getConsoleEvents',
                tabId,
                pageOrigin: inspectedPageOrigin
            });

            if (!response || !response.success || !Array.isArray(response.events)) {
                return;
            }

            response.events.forEach((event) => {
                const queuedLevel = event.level || 'log';
                if (shouldDropSiteConsoleEntry(queuedLevel, event.source || 'console', event.text || '', event.originType || '')) {
                    return;
                }
                if (consoleLogs.length >= MAX_CONSOLE_LOGS) {
                    consoleLogs = consoleLogs.slice(-Math.floor(MAX_CONSOLE_LOGS * 0.8));
                }
                consoleLogs.push({
                    level: event.level || 'log',
                    text: event.text || '',
                    source: event.source || 'console',
                    url: event.url || '',
                    line: event.line || '',
                    timestamp: event.timestamp || new Date().toISOString(),
                    count: 1
                });
            });

            if (response.events.length > 0) {
                console.log(`✅ Loaded ${response.events.length} queued console events from background`);
                updateStats();
            }
        } catch (error) {
            console.error('Error loading queued console events:', error);
        }
    }

    function processWebSocketEvent(eventData) {
        try {
            const entry = {
                source: 'page-hook',
                eventType: eventData.type || 'message',
                direction: eventData.direction || null,
                url: eventData.url || 'unknown',
                connectionId: eventData.connectionId || null,
                timestamp: eventData.timestamp || new Date().toISOString(),
                payload: eventData.data || null,
                protocol: eventData.protocol || '',
                extensions: eventData.extensions || '',
                code: eventData.code,
                reason: eventData.reason,
                wasClean: eventData.wasClean
            };

            pushWebSocketEntry(entry);
            updateStats();
        } catch (error) {
            console.error('Error processing WebSocket event:', error);
        }
    }

    // Process network request and categorize
    async function processNetworkRequest(request) {
        // Enforce storage limits to prevent memory issues
        if (networkRequests.length >= MAX_REQUESTS) {
            console.warn('Maximum request limit reached. Clearing oldest requests.');
            networkRequests = networkRequests.slice(-Math.floor(MAX_REQUESTS * 0.8));
        }

        try {
            networkRequests.push(request);

            // Check if it's a WebSocket - robust detection methods
            const url = request.request?.url || '';
            const resourceType = request._resourceType || request.type || '';
            const isWebSocket = isLikelyWebSocketRequest(request);

            console.log('🔍 Request check:', {
                url: url.substring(0, 50),
                resourceType,
                isWebSocket
            });

            if (isWebSocket) {
                console.log('✅ WebSocket detected!', url);

                // Add to WebSocket list
                pushWebSocketEntry({
                    url: url,
                    resourceType: resourceType,
                    timestamp: new Date().toISOString(),
                    request: request.request,
                    response: request.response
                });

                console.log('📊 WebSocket messages count:', webSocketMessages.length);
            }

            updateStats();
        } catch (error) {
            console.error('Error processing network request:', error);
        }
    }

    // Get WebSocket frames using DevTools API
    function getWebSocketFrames(request) {
        return new Promise((resolve, reject) => {
            try {
                if (request && typeof request.getContent === 'function') {
                    const timeout = setTimeout(() => {
                        reject(new Error('Timeout getting WebSocket frames'));
                    }, 5000);

                    request.getContent((content, encoding) => {
                        clearTimeout(timeout);
                        resolve(content);
                    });
                } else {
                    resolve(null);
                }
            } catch (e) {
                reject(e);
            }
        });
    }

    // Update statistics display
    function updateStats() {
        try {
            const networkCountEl = document.getElementById('networkCount');
            const wsCountEl = document.getElementById('wsCount');
            const consoleCountEl = document.getElementById('consoleCount');
            const dataSizeEl = document.getElementById('dataSize');
            const wsNotice = document.getElementById('wsNotice');

            const filteredNetworkRequests = getFilteredNetworkRequests();
            const filteredWebSocketMessages = getFilteredWebSocketMessages();
            const filteredConsoleLogs = getFilteredConsoleLogs();

            if (networkCountEl) networkCountEl.textContent = filteredNetworkRequests.length;
            if (wsCountEl) wsCountEl.textContent = filteredWebSocketMessages.length;
            if (consoleCountEl) consoleCountEl.textContent = filteredConsoleLogs.length;

            // Show WebSocket notice when WebSocket data is detected
            if (wsNotice && filteredWebSocketMessages.length > 0) {
                wsNotice.style.display = 'block';
            }

            // Calculate total data size
            let totalSize = 0;
            filteredNetworkRequests.forEach(req => {
                if (req && req.response && req.response.content) {
                    totalSize += req.response.content.size || 0;
                }
            });

            if (dataSizeEl) {
                const sizeInKB = (totalSize / 1024).toFixed(2);
                dataSizeEl.textContent = `${sizeInKB} KB`;
            }
        } catch (error) {
            console.error('Error updating stats:', error);
        }
    }

    // Copy all network requests to clipboard
    document.getElementById('copyAllNetwork').addEventListener('click', async () => {
        const filteredNetworkRequests = getFilteredNetworkRequests();
        if (filteredNetworkRequests.length === 0) {
            showStatus('No network requests captured yet. Reload the page with DevTools Network tab open.', 'error');
            return;
        }

        try {
            // Format network data for copying
            const formattedData = await formatNetworkRequests(filteredNetworkRequests);

            // Copy to clipboard
            await copyToClipboard(formattedData);
            showStatus(`✅ Successfully copied ${filteredNetworkRequests.length} network requests to clipboard!`, 'success');
        } catch (error) {
            console.error('Copy error:', error);
            const errorMsg = sanitizeText(error.message || String(error));
            showStatus(`❌ Error copying data: ${errorMsg}`, 'error');
        }
    });

    // Copy WebSocket messages to clipboard
    document.getElementById('copyWebSockets').addEventListener('click', async () => {
        const filteredWebSocketMessages = getFilteredWebSocketMessages();
        if (filteredWebSocketMessages.length === 0) {
            showStatus('No WebSocket messages captured yet. Make sure WebSocket connections are active.', 'error');
            return;
        }

        try {
            const formattedData = formatWebSocketMessages(filteredWebSocketMessages);
            await copyToClipboard(formattedData);
            showStatus(`✅ Successfully copied ${filteredWebSocketMessages.length} WebSocket connections to clipboard!`, 'success');
        } catch (error) {
            console.error('Copy error:', error);
            const errorMsg = sanitizeText(error.message || String(error));
            showStatus(`❌ Error copying data: ${errorMsg}`, 'error');
        }
    });

    // Clear captured data
    document.getElementById('clearData').addEventListener('click', () => {
        networkRequests = [];
        webSocketMessages = [];
        consoleLogs = [];
        chrome.runtime.sendMessage({ type: 'clearWsEvents', tabId, pageOrigin: inspectedPageOrigin }, () => {
            void chrome.runtime.lastError;
        });
        updateStats();
        showStatus('🗑️ All captured data cleared', 'success');
    });

    // Helper to forward content-script requests via background service worker
    // Since DevTools panels don't have access to chrome.tabs API
    async function fetchPageDataFromBackground(action) {
        return new Promise((resolve, reject) => {
            chrome.runtime.sendMessage({
                type: 'relayToContentScript',
                tabId: tabId,
                action: action
            }, (response) => {
                if (chrome.runtime.lastError) {
                    reject(chrome.runtime.lastError);
                } else {
                    resolve(response);
                }
            });
        });
    }

    // Copy Application Data (localStorage, sessionStorage, cookies)
    document.getElementById('copyApplicationData').addEventListener('click', async () => {
        try {
            showStatus('📊 Collecting application data...', 'success');

            const response = await fetchPageDataFromBackground('getApplicationData');

            if (response && response.success) {
                const formattedData = formatApplicationData(response.data);
                await copyToClipboard(formattedData);
                showStatus('✅ Application data copied to clipboard!', 'success');
            } else {
                throw new Error(response?.error || 'Failed to get application data');
            }
        } catch (error) {
            console.error('Application data error:', error);
            showStatus(`❌ Error: ${sanitizeText(error.message || String(error))}. Make sure you're on a valid webpage.`, 'error');
        }
    });

    // Copy Redux State
    document.getElementById('copyReduxState').addEventListener('click', async () => {
        try {
            showStatus('⚛️ Checking for Redux state...', 'success');

            const response = await fetchPageDataFromBackground('getReduxState');

            if (response && response.success && response.data) {
                const formattedData = formatReduxState(response.data);
                await copyToClipboard(formattedData);
                showStatus('✅ Redux state copied to clipboard!', 'success');
            } else {
                throw new Error(response?.error || 'Redux state not found');
            }
        } catch (error) {
            console.error('Redux state error:', error);
            showStatus(`❌ Redux not found. Make sure Redux DevTools is installed or window.store is exposed.`, 'error');
        }
    });

    // Copy Console Logs
    document.getElementById('copyConsoleLogs').addEventListener('click', async () => {
        const filteredConsoleLogs = getFilteredConsoleLogs();
        if (filteredConsoleLogs.length === 0) {
            showStatus('No console logs captured. Open Console tab and interact with the page.', 'error');
            return;
        }

        try {
            const formattedData = formatConsoleLogs(filteredConsoleLogs);
            await copyToClipboard(formattedData);
            showStatus(`✅ Copied ${filteredConsoleLogs.length} console logs to clipboard!`, 'success');
        } catch (error) {
            console.error('Console logs error:', error);
            showStatus(`❌ Error: ${sanitizeText(error.message || String(error))}`, 'error');
        }
    });

    // Copy DOM Content
    document.getElementById('copyDOMContent').addEventListener('click', async () => {
        try {
            showStatus('🌐 Extracting DOM content...', 'success');

            const response = await fetchPageDataFromBackground('getDOMContent');

            if (response && response.success) {
                const formattedData = formatDOMContent(response.data);
                await copyToClipboard(formattedData);
                showStatus('✅ DOM content copied to clipboard!', 'success');
            } else {
                throw new Error(response?.error || 'Failed to get DOM content');
            }
        } catch (error) {
            console.error('DOM content error:', error);
            showStatus(`❌ Error: ${sanitizeText(error.message || String(error))}`, 'error');
        }
    });

    // Copy EVERYTHING
    document.getElementById('copyEverything').addEventListener('click', async () => {
        try {
            showStatus('⭐ Collecting ALL data... This may take a moment...', 'success');

            let allData = {
                timestamp: new Date().toISOString(),
                url: window.location.href, // This might just show DevTools URL, actual URL is in DOM/App data
                sections: {}
            };

            // Network requests
            const filteredNetworkRequests = getFilteredNetworkRequests();
            const filteredWebSocketMessages = getFilteredWebSocketMessages();
            const filteredConsoleLogs = getFilteredConsoleLogs();

            if (filteredNetworkRequests.length > 0) {
                allData.sections.networkRequests = await formatNetworkRequests(filteredNetworkRequests);
            }

            // WebSocket messages
            if (filteredWebSocketMessages.length > 0) {
                allData.sections.webSocketMessages = formatWebSocketMessages(filteredWebSocketMessages);
            }

            // Console logs
            if (filteredConsoleLogs.length > 0) {
                allData.sections.consoleLogs = formatConsoleLogs(filteredConsoleLogs);
            }

            // Application data
            try {
                const appResponse = await fetchPageDataFromBackground('getApplicationData');
                if (appResponse && appResponse.success) {
                    allData.sections.applicationData = formatApplicationData(appResponse.data);
                }
            } catch (e) {
                allData.sections.applicationData = 'Could not access application data: ' + e.message;
            }

            // Redux state
            try {
                const reduxResponse = await fetchPageDataFromBackground('getReduxState');
                if (reduxResponse && reduxResponse.success && reduxResponse.data) {
                    allData.sections.reduxState = formatReduxState(reduxResponse.data);
                }
            } catch (e) {
                allData.sections.reduxState = 'Redux state not available: ' + e.message;
            }

            // Format everything
            const finalOutput = formatEverything(allData);
            await copyToClipboard(finalOutput);

            showStatus('✅ EVERYTHING copied to clipboard! Check your paste destination.', 'success');
        } catch (error) {
            console.error('Copy everything error:', error);
            showStatus(`❌ Error: ${sanitizeText(error.message || String(error))}`, 'error');
        }
    });

    // Format network requests for clipboard
    // Format network requests for clipboard
    async function formatNetworkRequests(requests) {
        const friendlyResourceType = (type) => {
            if (!type) return 'Unknown';
            const lower = String(type).toLowerCase();
            switch (lower) {
                case 'document': return 'Page Document (HTML)';
                case 'stylesheet': return 'Style Sheet (CSS)';
                case 'image': return 'Image File';
                case 'media': return 'Media File (Audio/Video)';
                case 'font': return 'Font File';
                case 'script': return 'JavaScript File';
                case 'xhr': return 'API Request (XHR)';
                case 'fetch': return 'API Request (Fetch)';
                case 'websocket': return 'WebSocket Connection';
                case 'ping': return 'Ping/Heartbeat';
                default: return type.toUpperCase();
            }
        };

        try {
            let output = '='.repeat(80) + '\n';
            output += '🚀 EXPORTED NETWORK REQUESTS LOG 🚀\n';
            output += `Captured at: ${new Date().toISOString()}\n`;
            output += `Total requests: ${requests.length}\n`;
            output += '='.repeat(80) + '\n\n';

            for (let i = 0; i < requests.length; i++) {
                try {
                    const req = requests[i];
                    if (!req) continue;

                    const url = req.request?.url || 'unknown';
                    const method = req.request?.method || 'unknown';
                    const status = req.response?.status || 'unknown';
                    const statusText = req.response?.statusText || '';
                    const resourceType = req._resourceType || 'unknown';
                    const timeMs = typeof req.time === 'number' ? req.time.toFixed(2) : '0';
                    const friendlyType = friendlyResourceType(resourceType);

                    output += `Request #${i + 1}: ${method} ${url}\n`;
                    output += `-`.repeat(80) + `\n`;
                    output += `• Status: ${status} ${statusText}\n`;
                    output += `• Type: ${friendlyType}\n`;
                    output += `• Load Time: ${timeMs} ms\n\n`;

                    // Request headers
                    if (req.request?.headers && Array.isArray(req.request.headers)) {
                        output += `[Request Headers (Sent by Browser)]\n`;
                        req.request.headers.forEach(header => {
                            if (header && header.name && header.value) {
                                output += `  ${header.name}: ${header.value}\n`;
                            }
                        });
                        output += `\n`;
                    }

                    // Request body
                    if (req.request?.postData) {
                        output += `[Request Body (Data Sent to Server)]\n`;
                        output += `  ${req.request.postData.text || '(binary data)'}\n\n`;
                    }

                    // Response headers
                    if (req.response?.headers && Array.isArray(req.response.headers)) {
                        output += `[Response Headers (Received from Server)]\n`;
                        req.response.headers.forEach(header => {
                            if (header && header.name && header.value) {
                                output += `  ${header.name}: ${header.value}\n`;
                            }
                        });
                        output += `\n`;
                    }

                    // Response body
                    try {
                        if (typeof req.getContent === 'function') {
                            const content = await new Promise((resolve, reject) => {
                                const timeout = setTimeout(() => reject(new Error('Timeout')), 3000);
                                req.getContent((content, encoding) => {
                                    clearTimeout(timeout);
                                    resolve({ content, encoding });
                                });
                            });

                            if (content && content.content) {
                                const sizeKB = (content.content.length / 1024).toFixed(2);
                                output += `[Response Content (Size: ${sizeKB} KB)]\n`;
                                if (content.encoding === 'base64') {
                                    output += `  (base64 encoded - binary data)\n`;
                                } else {
                                    // Truncate very long responses
                                    const body = content.content.length > 10000
                                        ? content.content.substring(0, 10000) + '\n  ... (truncated)'
                                        : content.content;
                                    // Indent body
                                    const indentedBody = body.split('\n').map(line => `  ${line}`).join('\n');
                                    output += indentedBody + '\n';
                                }
                                output += `\n`;
                            }
                        }
                    } catch (e) {
                        // Skip response body log if not available
                    }

                    output += '='.repeat(80) + '\n\n';
                } catch (reqError) {
                    console.error(`Error formatting request ${i + 1}:`, reqError);
                    output += `\nError formatting this request: ${reqError.message}\n\n`;
                }
            }

            return output;
        } catch (error) {
            console.error('Error in formatNetworkRequests:', error);
            throw new Error('Failed to format network requests');
        }
    }

    // Format WebSocket messages for clipboard
    function formatWebSocketMessages(messages) {
        try {
            // 1. Deduplicate identical messages (since background queues and live listeners can sometimes duplicate)
            const uniqueMessages = [];
            const seen = new Set();
            messages.forEach(ws => {
                if (!ws) return;
                const sig = JSON.stringify({
                    url: ws.url,
                    cid: ws.connectionId,
                    ts: ws.timestamp,
                    type: ws.eventType || ws.resourceType,
                    dir: ws.direction,
                    code: ws.code,
                    payload: typeof ws.payload === 'string' && ws.payload.length > 200 ? ws.payload.substring(0, 200) : ws.payload
                });
                if (!seen.has(sig)) {
                    seen.add(sig);
                    uniqueMessages.push(ws);
                }
            });

// 2. Group by URL and Connection ID to separate different connections to the same endpoint
            const grouped = {};
            uniqueMessages.forEach(ws => {
                const url = ws.url || 'unknown';
                const cid = ws.connectionId ? `_cid_${ws.connectionId}` : '';
                const groupKey = `${url}${cid}`;
                
                if (!grouped[groupKey]) {
                    grouped[groupKey] = {
                        url: url,
                        connectionId: ws.connectionId,
                        messages: []
                    };
                }
                grouped[groupKey].messages.push(ws);
            });

            let output = '='.repeat(80) + '\n';
            output += 'WEBSOCKET CONNECTIONS EXPORT\n';
            output += `Captured at: ${new Date().toISOString()}\n`;
            if (messages.length !== uniqueMessages.length) {
                output += `Total events: ${uniqueMessages.length} (filtered out ${messages.length - uniqueMessages.length} duplicates)\n`;
            } else {
                output += `Total events: ${uniqueMessages.length}\n`;
            }
            output += '='.repeat(80) + '\n\n';

            let groupCounter = 1;
            for (const [groupKey, groupData] of Object.entries(grouped)) {
                const groupMessages = groupData.messages;
                const isPageHook = groupMessages.some(m => m.source === 'page-hook');

                output += `Stream Group #${groupCounter}\n`;
                output += '-'.repeat(80) + '\n';
                output += `URL: ${groupData.url}\n`;
                if (groupData.connectionId) {
                    output += `Connection ID: #${groupData.connectionId}\n`;
                }
                output += `Source: ${isPageHook ? 'Page WebSocket Hook & Network' : 'Network API'}\n`;
                output += '-'.repeat(80) + '\n\n';

                groupMessages.forEach((ws) => {
                    try {
                        const timeRaw = ws.timestamp || 'unknown time';
                        // Keep just the Time portion for a cleaner display
                        const time = timeRaw.includes('T') ? timeRaw.split('T')[1].replace('Z', '') : timeRaw;

                        if (ws.source === 'page-hook') {
                            const evType = (ws.eventType || 'message').toUpperCase();
                            const dir = ws.direction ? ` ${ws.direction.toUpperCase()}` : '';
                            
                            output += `[${time}] [${evType}${dir}]`;

                            if (ws.payload !== null && typeof ws.payload !== 'undefined') {
                                let p = String(ws.payload);
                                if (p.includes('\n')) {
                                    output += `\n    Payload:\n      ${p.replace(/\n/g, '\n      ')}\n`;
                                } else {
                                    output += ` Payload: ${p}\n`;
                                }
                            } else {
                                const meta = [];
                                if (ws.protocol) meta.push(`Protocol: ${ws.protocol}`);
                                if (ws.extensions) meta.push(`Ext: ${ws.extensions}`);
                                if (typeof ws.code !== 'undefined') meta.push(`Code: ${ws.code}`);
                                if (ws.reason) meta.push(`Reason: ${ws.reason}`);
                                if (typeof ws.wasClean !== 'undefined') meta.push(`Clean: ${ws.wasClean}`);
                                
                                if (meta.length > 0) {
                                    output += ` ${meta.join(' | ')}`;
                                }
                                output += '\n';
                            }
                        } else {
                            // Network API connection
                            output += `[${time}] [NETWORK HTTP UPGRADE]\n`;
                            if (ws.request && ws.request.method) {
                                output += `    Method: ${ws.request.method}\n`;
                            }
                            if (ws.response && ws.response.status) {
                                output += `    Status: ${ws.response.status} ${ws.response.statusText || ''}\n`;
                            }
                        }
                    } catch (wsError) {
                        console.error(`Error formatting WebSocket event:`, wsError);
                        output += `[Error formatting this event]\n`;
                    }
                });
                
                output += '\n';
                groupCounter++;
            }

            output += '='.repeat(80) + '\n';
            output += '\n📝 NOTE: This export contains deduplicated timeline structures.\n';
            output += '   - Connection handshake logs (Network API)\n';
            output += '   - Timeline frames & open/close logs (Page WebSocket hook)\n';
            output += '\n✨ No annoying "debugging" popups - works seamlessly!\n';
            return output;
        } catch (error) {
            console.error('Error in formatWebSocketMessages:', error);
            throw new Error('Failed to format WebSocket messages');
        }
    }

    // Show status message
    function showStatus(message, type) {
        try {
            const statusEl = document.getElementById('status');
            if (!statusEl) return;

            statusEl.textContent = sanitizeText(message);
            statusEl.className = `status ${type}`;
            statusEl.style.display = 'block';

            setTimeout(() => {
                statusEl.style.display = 'none';
            }, 5000);
        } catch (error) {
            console.error('Error showing status:', error);
        }
    }

    const searchFilterEl = document.getElementById('searchFilter');
    const requestTypeFilterEl = document.getElementById('requestTypeFilter');
    const requestStatusFilterEl = document.getElementById('requestStatusFilter');
    const clearFiltersBtn = document.getElementById('clearFilters');

    [searchFilterEl, requestTypeFilterEl, requestStatusFilterEl].forEach((element) => {
        if (!element) return;
        element.addEventListener('input', applyFiltersFromUI);
        element.addEventListener('change', applyFiltersFromUI);
    });

    if (clearFiltersBtn) {
        clearFiltersBtn.addEventListener('click', () => {
            if (searchFilterEl) searchFilterEl.value = '';
            if (requestTypeFilterEl) requestTypeFilterEl.value = 'all';
            if (requestStatusFilterEl) requestStatusFilterEl.value = 'all';
            applyFiltersFromUI();
            showStatus('Filters reset', 'success');
        });
    }

    document.getElementById('exportJson')?.addEventListener('click', () => {
        exportCurrentDataAsJson();
    });

    document.getElementById('exportCsv')?.addEventListener('click', () => {
        exportCurrentDataAsCsv();
    });

    document.getElementById('exportHar')?.addEventListener('click', () => {
        exportCurrentDataAsHar();
    });

    updateFilterSummary();

    // Format Application Data (localStorage, sessionStorage, cookies)
    function formatApplicationData(data) {
        let output = '='.repeat(80) + '\n';
        output += 'APPLICATION DATA EXPORT\n';
        output += `Captured at: ${data.timestamp || new Date().toISOString()}\n`;
        output += `URL: ${data.url || 'unknown'}\n`;
        output += '='.repeat(80) + '\n\n';

        // localStorage
        output += 'LOCAL STORAGE\n';
        output += '-'.repeat(80) + '\n';
        if (data.localStorage && typeof data.localStorage === 'object') {
            const keys = Object.keys(data.localStorage);
            if (keys.length > 0) {
                keys.forEach(key => {
                    output += `${key}: ${data.localStorage[key]}\n`;
                });
            } else {
                output += '(empty)\n';
            }
        }
        output += '\n';

        // sessionStorage
        output += 'SESSION STORAGE\n';
        output += '-'.repeat(80) + '\n';
        if (data.sessionStorage && typeof data.sessionStorage === 'object') {
            const keys = Object.keys(data.sessionStorage);
            if (keys.length > 0) {
                keys.forEach(key => {
                    output += `${key}: ${data.sessionStorage[key]}\n`;
                });
            } else {
                output += '(empty)\n';
            }
        }
        output += '\n';

        // Cookies
        output += 'COOKIES\n';
        output += '-'.repeat(80) + '\n';
        output += data.cookies || '(no cookies)';
        output += '\n\n';

        // Cache Storage
        output += 'CACHE STORAGE\n';
        output += '-'.repeat(80) + '\n';
        if (data.caches && Object.keys(data.caches).length > 0) {
            for (const [cacheName, requests] of Object.entries(data.caches)) {
                output += `[Cache: ${cacheName}]\n`;
                if (Array.isArray(requests) && requests.length > 0) {
                    requests.forEach(req => output += `  - ${req}\n`);
                } else if (requests.error) {
                    output += `  ${requests.error}\n`;
                } else {
                    output += `  (empty)\n`;
                }
            }
        } else {
            output += '(empty or unavailable)\n';
        }
        output += '\n';

        // IndexedDB
        output += 'INDEXED DB\n';
        output += '-'.repeat(80) + '\n';
        if (data.indexedDB && Array.isArray(data.indexedDB) && data.indexedDB.length > 0) {
            data.indexedDB.forEach(db => {
                if (db.error) {
                    output += `${db.error}\n`;
                } else {
                    output += `Database: ${db.name} (Version: ${db.version})\n`;
                }
            });
        } else {
            output += '(empty or unavailable)\n';
        }
        output += '\n';

        output += '='.repeat(80) + '\n';
        return output;
    }

    // Format Redux State
    function formatReduxState(data) {
        let output = '='.repeat(80) + '\n';
        output += 'REDUX STATE EXPORT\n';
        output += `Captured at: ${new Date().toISOString()}\n`;
        output += `Available: ${data.available ? 'Yes' : 'No'}\n`;
        if (data.method) {
            output += `Method: ${data.method}\n`;
        }
        output += '='.repeat(80) + '\n\n';

        if (data.state) {
            output += 'STATE:\n';
            output += JSON.stringify(data.state, null, 2);
        } else if (data.available) {
            output += 'Redux is available but state could not be accessed.\n';
            output += '\nTo export Redux state, ensure your app exposes the store:\n';
            output += '  window.store = store; // Add this in your Redux setup\n';
        } else {
            output += 'Redux state not found.\n';
            output += '\nTo enable Redux export:\n';
            output += '1. Install Redux DevTools Extension\n';
            output += '2. Or expose your store: window.store = store;\n';
        }

        output += '\n' + '='.repeat(80) + '\n';
        return output;
    }

    // Format Console Logs
    function formatConsoleLogs(logs) {
        let output = '='.repeat(80) + '\n';
        output += 'CONSOLE LOGS EXPORT\n';
        output += `Captured at: ${new Date().toISOString()}\n`;
        
        // Group consecutive identical logs 
        let groupedLogs = [];
        let currentGroup = null;

        logs.forEach(log => {
            // Group by text, level, url, and line just like Chrome DevTools
            if (!currentGroup || currentGroup.text !== log.text || currentGroup.level !== log.level || currentGroup.url !== log.url || currentGroup.line !== log.line) {
                if (currentGroup) {
                    groupedLogs.push(currentGroup);
                }
                currentGroup = { ...log, count: 1 };
            } else {
                currentGroup.count++;
            }
        });
        if (currentGroup) {
            groupedLogs.push(currentGroup);
        }

        output += `Total logs: ${logs.length} (Grouped into ${groupedLogs.length} unique traces)\n`;
        output += '='.repeat(80) + '\n\n';

        groupedLogs.forEach((log) => {
            let prefix = `[${log.timestamp}] `;
            if (log.count > 1) {
                prefix += `(${log.count}) `;
            }
            
            // Format location string like "content.js:24 "
            let sourceLoc = '';
            if (log.url) {
                try {
                    const u = new URL(log.url);
                    const file = u.pathname.substring(u.pathname.lastIndexOf('/') + 1) || u.hostname;
                    sourceLoc = `${file}:${log.line} `;
                } catch(e) {
                    sourceLoc = `${log.url}:${log.line} `;
                }
            } else if (log.source && log.source !== 'console') {
                sourceLoc = `[${log.source}] `;
            }

            output += `${prefix}[${log.level.toUpperCase()}] ${sourceLoc}${log.text}\n`;
        });

        output += '\n' + '='.repeat(80) + '\n';
        return output;
    }

    // Format DOM Content
    function formatDOMContent(data) {
        let output = '='.repeat(80) + '\n';
        output += 'DOM/HTML CONTENT EXPORT\n';
        output += `Captured at: ${new Date().toISOString()}\n`;
        output += `URL: ${data.url || 'unknown'}\n`;
        output += `Title: ${data.title || 'unknown'}\n`;
        output += `Character Set: ${data.characterSet || 'unknown'}\n`;
        output += '='.repeat(80) + '\n\n';

        output += 'FULL HTML:\n';
        output += '-'.repeat(80) + '\n';
        output += data.html || '(no HTML content)';
        output += '\n\n' + '='.repeat(80) + '\n';

        return output;
    }

    // Format Everything Combined
    function formatEverything(allData) {
        let output = '╔'.repeat(40) + '╗\n';
        output += '║  COMPLETE DEVTOOLS DATA EXPORT - ALL SECTIONS  ║\n';
        output += '╚'.repeat(40) + '╝\n';
        output += `Exported at: ${allData.timestamp}\n`;
        output += `URL: ${allData.url}\n`;
        output += '='.repeat(80) + '\n\n';

        const sections = allData.sections;
        let sectionCount = 0;

        if (sections.networkRequests) {
            output += '\n\n' + '█'.repeat(80) + '\n';
            output += '  SECTION 1: NETWORK REQUESTS\n';
            output += '█'.repeat(80) + '\n\n';
            output += sections.networkRequests;
            sectionCount++;
        }

        if (sections.webSocketMessages) {
            output += '\n\n' + '█'.repeat(80) + '\n';
            output += `  SECTION ${sectionCount + 1}: WEBSOCKET MESSAGES\n`;
            output += '█'.repeat(80) + '\n\n';
            output += sections.webSocketMessages;
            sectionCount++;
        }

        if (sections.applicationData) {
            output += '\n\n' + '█'.repeat(80) + '\n';
            output += `  SECTION ${sectionCount + 1}: APPLICATION DATA\n`;
            output += '█'.repeat(80) + '\n\n';
            output += sections.applicationData;
            sectionCount++;
        }

        if (sections.reduxState) {
            output += '\n\n' + '█'.repeat(80) + '\n';
            output += `  SECTION ${sectionCount + 1}: REDUX STATE\n`;
            output += '█'.repeat(80) + '\n\n';
            output += sections.reduxState;
            sectionCount++;
        }

        if (sections.consoleLogs) {
            output += '\n\n' + '█'.repeat(80) + '\n';
            output += `  SECTION ${sectionCount + 1}: CONSOLE LOGS\n`;
            output += '█'.repeat(80) + '\n\n';
            output += sections.consoleLogs;
            sectionCount++;
        }

        output += '\n\n' + '═'.repeat(80) + '\n';
        output += `  END OF EXPORT - ${sectionCount} SECTIONS INCLUDED\n`;
        output += '═'.repeat(80) + '\n';

        return output;
    }

    // Initialize
    try {
        updateStats();
        console.log('Network & WebSocket Copy Pro - Panel initialized');
    } catch (error) {
        console.error('Initialization error:', error);
    }

    /**
     * Explicit bridge for panel-extras.js.
     *
     * The capture buffers and helpers above live in this file's lexical scope.
     * Rather than depend on cross-<script> lexical sharing (which breaks the
     * moment this file is wrapped in an IIFE), everything the extras panel needs
     * is published here by name. Getters are used so the extras always read the
     * live arrays rather than a snapshot taken at load time.
     */
    window.__DEVTOOLS_PANEL__ = {
        get networkRequests() { return networkRequests; },
        get webSocketMessages() { return webSocketMessages; },
        get consoleLogs() { return consoleLogs; },
        get tabId() { return tabId; },
        get inspectedPageUrl() { return inspectedPageUrl; },
        get inspectedPageOrigin() { return inspectedPageOrigin; },
        get captureFilters() { return captureFilters; },
        getFilteredNetworkRequests,
        getFilteredWebSocketMessages,
        getFilteredConsoleLogs,
        buildExportSnapshot,
        triggerDownload,
        showStatus,
        copyToClipboard,
        updateStats
    };

    window.dispatchEvent(new CustomEvent('devtools-panel-ready'));
