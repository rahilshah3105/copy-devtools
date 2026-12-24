// === STEALTH HOOK REGISTRY ===
if (!Function.prototype.toString.__DEVTOOLS_HOOK_INSTALLED__) {
    const originalToString = Function.prototype.toString;
    const hookRegistry = new Map();
    const newToString = function() {
        if (hookRegistry.has(this)) {
            return hookRegistry.get(this);
        }
        return originalToString.call(this);
    };
    newToString.hookRegistry = hookRegistry;
    newToString.__DEVTOOLS_HOOK_INSTALLED__ = true;
    try {
        Function.prototype.toString = newToString;
    } catch (_) {}
}

const registerStealthHook = (hookedFn, nativeSig) => {
    try {
        if (Function.prototype.toString.hookRegistry) {
            Function.prototype.toString.hookRegistry.set(hookedFn, nativeSig);
        }
    } catch (_) {}
};

// === CONSOLE INTERCEPTOR ===
(function captureConsole() {
    if (window.__DEVTOOLS_CONSOLE_HOOK_INSTALLED__) return;
    window.__DEVTOOLS_CONSOLE_HOOK_INSTALLED__ = true;

    const STRICT_PROD_MODE = false;
    const EMIT_DEDUPE_WINDOW_MS = 5000;
    const MAX_RECENT_EMITS = 500;
    const REPEAT_WINDOW_MS = 30000;
    const MAX_NON_EXTENSION_REPEATS_PER_WINDOW = 2;
    const FORCE_NON_EXTENSION_ERRORS_TO_INFO = STRICT_PROD_MODE;
    const SUPPRESS_NON_EXTENSION_WARN_ERROR = STRICT_PROD_MODE;
    const SUPPRESS_NON_EXTENSION_ERROR_LIKE_LOG = STRICT_PROD_MODE;
    const MUTE_NON_EXTENSION_CONSOLE_OUTPUT = STRICT_PROD_MODE;

    const NOISY_PATTERNS = {
        suppress: [
            /\[Cloudflare Turnstile\]\s*Compatibility layer enabled\.?/i,
            /apple-mobile-web-app-capable.*deprecated/i,
            /\[Intercom\]\s*Launcher is disabled/i,
            /\[GSI_LOGGER\]/i,
            /A matching frame for #repo-content-turbo-frame was missing from the response, transforming into full-page Visit\.?/i,
            /%c%d\s*font-size\s*:\s*0/i,
            /^\[REACT_QUERY_CLIENT\]\s*QueryClient error:/i,
            /^Failed to connect to the backend\.?/i,
            /^Socket\.io connect_error:/i
        ],
        downgradeToInfo: [
            /\[MCP\]\s*Unified registry fetch succeeded but returned 0 servers/i,
            /^\[Violation\].*setTimeout.*\d+ms/i,
            /^\[Violation\].*longtask.*\d+ms/i
        ]
    };

    const ACTIONABLE_ERROR_PATTERNS = [
        /uncaught/i,
        /unhandled/i,
        /typeerror/i,
        /referenceerror/i,
        /syntaxerror/i,
        /securityerror/i,
        /failed to fetch/i,
        /network request failed/i,
        /cannot read/i,
        /is not a function/i,
        /permission denied/i,
        /csp|content security policy/i,
        /ERR_[A-Z_]+/
    ];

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

    const recentEmits = new Map();
    const repeatCounter = new Map();

    const safeStringify = (value) => {
        if (value instanceof Error) return value.stack || value.message || String(value);
        if (typeof value === 'string') return value;
        if (value === null || typeof value !== 'object') return String(value);

        const seen = new WeakSet();
        try {
            return JSON.stringify(value, (key, current) => {
                if (typeof current === 'object' && current !== null) {
                    if (seen.has(current)) return '[Circular]';
                    seen.add(current);
                }
                return current;
            });
        } catch (_) {
            return String(value);
        }
    };

    const shouldSuppress = (message) => NOISY_PATTERNS.suppress.some((pattern) => pattern.test(message));
    const shouldDowngrade = (message) => NOISY_PATTERNS.downgradeToInfo.some((pattern) => pattern.test(message));

    const getScriptOriginType = (sourceUrl) => {
        if (!sourceUrl) return 'unknown';
        if (sourceUrl.startsWith('chrome-extension://')) return 'extension';

        try {
            const source = new URL(sourceUrl);
            const current = window.location;
            if (source.origin === current.origin) return 'first-party';
            if (source.hostname === current.hostname) return 'first-party';
            if (source.hostname.endsWith(`.${current.hostname}`) || current.hostname.endsWith(`.${source.hostname}`)) {
                return 'first-party';
            }
            return 'third-party';
        } catch (_) {
            return 'unknown';
        }
    };

    const isLikelyActionable = (message) => ACTIONABLE_ERROR_PATTERNS.some((pattern) => pattern.test(message));

    const callOriginalConsole = (fn, args, thisArg) => {
        try {
            if (typeof fn === 'function') {
                return Function.prototype.apply.call(fn, thisArg || console, args);
            }
        } catch (_) {
            // Swallow to avoid breaking page execution when console methods are patched oddly by sites/extensions.
        }
        return undefined;
    };

    const shouldSkipDuplicate = (level, text, sourceLoc, sourceUrl) => {
        const now = Date.now();
        const key = `${level}|${text}|${sourceLoc}|${sourceUrl || ''}`;
        const lastSeen = recentEmits.get(key);

        recentEmits.set(key, now);
        if (recentEmits.size > MAX_RECENT_EMITS) {
            for (const [cachedKey, timestamp] of recentEmits) {
                if (now - timestamp > EMIT_DEDUPE_WINDOW_MS) {
                    recentEmits.delete(cachedKey);
                }
                if (recentEmits.size <= MAX_RECENT_EMITS) break;
            }
        }

        return typeof lastSeen === 'number' && (now - lastSeen) < EMIT_DEDUPE_WINDOW_MS;
    };

    const shouldThrottleByRepeat = (level, text, originType) => {
        // Keep extension-level diagnostics intact.
        if (originType === 'extension') return false;
        if (level !== 'error' && level !== 'warn') return false;

        const now = Date.now();
        const normalizedText = String(text || '')
            .replace(/https?:\/\/\S+/g, '[url]')
            .replace(/\b\d+\b/g, '[n]')
            .trim();
        const key = `${originType}|${level}|${normalizedText}`;
        const record = repeatCounter.get(key);

        if (!record || (now - record.startTs) > REPEAT_WINDOW_MS) {
            repeatCounter.set(key, { count: 1, startTs: now });
            return false;
        }

        record.count += 1;
        if (record.count > MAX_NON_EXTENSION_REPEATS_PER_WINDOW) {
            return true;
        }

        return false;
    };

    const getCallerDetails = (stack) => {
        const details = { display: '', url: '' };
        if (!stack) return details;

        const lines = stack.split('\n');

        // Scan every stack frame starting from line 1 (skip the bare "Error" line).
        // We skip chrome-extension:// frames — those belong to our own hook or to
        // other extensions (e.g. React DevTools installHook.js) that wrap console
        // methods between us and the real site caller.  The first https?:// URL we
        // encounter is the actual originating script.
        for (let i = 1; i < lines.length; i++) {
            const urlMatch = lines[i].match(/((?:https?|chrome-extension):\/\/[^\s)]+)/);
            if (!urlMatch) continue;

            const candidateUrl = urlMatch[1];
            if (candidateUrl.startsWith('chrome-extension://')) continue; // skip extension frames

            details.url = candidateUrl;
            try {
                const parsed = new URL(candidateUrl);
                const fileName = parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname;
                const lineMatch = candidateUrl.match(/:(\d+)(?::\d+)?$/);
                details.display = lineMatch ? `${fileName}:${lineMatch[1]}` : fileName;
            } catch (_) {
                details.display = candidateUrl;
            }
            return details;
        }

        // No site URL found in stack — all frames were extension code.
        return details; // url = '' → getScriptOriginType('') → 'unknown' → suppressed
    };

    const emit = (type, args, sourceLoc = '', sourceUrl = '') => {
        try {
            const text = args.map(safeStringify).join(' ');
            if (shouldSuppress(text)) return;

            const originType = getScriptOriginType(sourceUrl);

            if (SUPPRESS_NON_EXTENSION_WARN_ERROR && (type === 'error' || type === 'warn') && originType !== 'extension') {
                // 'unknown' origin means no caller URL was resolved — treat as non-extension noise
                return;
            }

            if (
                SUPPRESS_NON_EXTENSION_ERROR_LIKE_LOG &&
                type === 'log' &&
                originType !== 'extension' &&
                ERROR_LIKE_LOG_PATTERNS.some((pattern) => pattern.test(text))
            ) {
                return;
            }

            let level = (
                shouldDowngrade(text) ||
                ((type === 'error' || type === 'warn') && originType === 'third-party' && !isLikelyActionable(text))
            ) ? 'info' : type;

            if (FORCE_NON_EXTENSION_ERRORS_TO_INFO && (type === 'error' || type === 'warn') && originType !== 'extension') {
                level = 'info';
            }

            if (shouldThrottleByRepeat(type, text, originType)) return;

            if (shouldSkipDuplicate(level, text, sourceLoc, sourceUrl)) return;

            window.postMessage({
                source: 'DEVTOOLS_CONSOLE_HOOK',
                data: {
                    level,
                    text,
                    source: 'console',
                    url: window.location.href,
                    line: sourceLoc,
                    sourceUrl,
                    originType,
                    timestamp: new Date().toISOString()
                }
            }, '*');
        } catch(e) {}
    };

    ['log', 'warn', 'error', 'info', 'debug'].forEach(level => {
        const orig = console[level];
        console[level] = function(...args) {
            // For warn/error: resolve caller origin first so we can bail out
            // immediately without touching any other logic if it is a site event.
            // For log/info/debug: still resolve so metadata is accurate in the panel.
            let callerInfo = '';
            let callerUrl = '';
            try {
                throw new Error();
            } catch (err) {
                const callerDetails = getCallerDetails(err.stack);
                callerInfo = callerDetails.display;
                callerUrl = callerDetails.url;
            }

            const originType = getScriptOriginType(callerUrl);

            // In strict production mode, fully mute non-extension noise from native browser console.
            if (MUTE_NON_EXTENSION_CONSOLE_OUTPUT && originType !== 'extension') {
                if (SUPPRESS_NON_EXTENSION_WARN_ERROR && (level === 'error' || level === 'warn')) {
                    return undefined;
                }

                if (SUPPRESS_NON_EXTENSION_ERROR_LIKE_LOG && level === 'log') {
                    const text = args.map(safeStringify).join(' ');
                    if (ERROR_LIKE_LOG_PATTERNS.some((pattern) => pattern.test(text))) {
                        return undefined;
                    }
                }
            }

            emit(level, args, callerInfo, callerUrl);
            return callOriginalConsole(orig, args, this);
        };
        registerStealthHook(console[level], `function ${level}() { [native code] }`);
    });

    window.addEventListener('error', (e) => {
        const errFile = e.filename || '';
        // Only forward errors originating from extension scripts, not from any page/site script
        if (!errFile.startsWith('chrome-extension://')) return;
        emit('error', [e.message || String(e)], errFile ? `${errFile}:${e.lineno}` : '', errFile);
    });

    try {
        if (typeof PerformanceObserver !== 'undefined') {
            new PerformanceObserver((list) => {
                for (const entry of list.getEntries()) {
                    if (entry.duration > 50) {
                        emit('warn', [`[Violation] Forced reflow / 'longtask' handler took ${Math.round(entry.duration)}ms`], '');
                    }
                }
            }).observe({entryTypes: ['longtask']});
        }
    } catch(e) {}
})();

// === REDUX STORE INTERCEPTOR ===
(function captureRedux() {
    if (window.__DEVTOOLS_REDUX_HOOK_INSTALLED__) return;
    window.__DEVTOOLS_REDUX_HOOK_INSTALLED__ = true;

    function isStore(obj) {
        return obj && typeof obj === 'object' && typeof obj.getState === 'function' && typeof obj.dispatch === 'function';
    }

    const handler = {
        apply: function (target, thisArg, argumentsList) {
            const result = Reflect.apply(target, thisArg, argumentsList);
            
            if (isStore(result)) {
                window.__captured_redux_store__ = result;
                return result;
            }

            if (typeof result === 'function') {
                return new Proxy(result, handler);
            }

            return result;
        }
    };

    let devtoolsExt = window.__REDUX_DEVTOOLS_EXTENSION__;
    let devtoolsCompose = window.__REDUX_DEVTOOLS_EXTENSION_COMPOSE__;

    try {
        if (devtoolsExt && typeof devtoolsExt === 'function') devtoolsExt = new Proxy(devtoolsExt, handler);
        if (devtoolsCompose && typeof devtoolsCompose === 'function') devtoolsCompose = new Proxy(devtoolsCompose, handler);

        Object.defineProperty(window, '__REDUX_DEVTOOLS_EXTENSION__', {
            get() { return devtoolsExt; },
            set(val) { typeof val === 'function' ? devtoolsExt = new Proxy(val, handler) : devtoolsExt = val; },
            configurable: true,
            enumerable: true
        });

        Object.defineProperty(window, '__REDUX_DEVTOOLS_EXTENSION_COMPOSE__', {
            get() { return devtoolsCompose; },
            set(val) { typeof val === 'function' ? devtoolsCompose = new Proxy(val, handler) : devtoolsCompose = val; },
            configurable: true,
            enumerable: true
        });
    } catch(e) { /* Ignore if property is locked */ }
})();

// === WEBSOCKET HOOK ===
if (!window.__DEVTOOLS_WS_HOOK_INSTALLED__) {
    window.__DEVTOOLS_WS_HOOK_INSTALLED__ = true;

    const NativeWebSocket = window.WebSocket;
    let connectionIdCounter = 0;

    if (NativeWebSocket) {
        const emit = (type, payload) => {
            window.postMessage({
                source: 'DEVTOOLS_WS_HOOK',
                data: {
                    type,
                    timestamp: new Date().toISOString(),
                    ...payload
                }
            }, '*');
        };

        const toSafeText = (data) => {
            try {
                if (typeof data === 'string') return data;
                if (data instanceof ArrayBuffer) return `[ArrayBuffer ${data.byteLength} bytes]`;
                if (ArrayBuffer.isView(data)) return `[TypedArray ${data.byteLength || data.length} bytes]`;
                if (typeof Blob !== 'undefined' && data instanceof Blob) {
                    return `[Blob ${data.size} bytes type=${data.type || 'unknown'}]`;
                }
                return String(data);
            } catch (_) {
                return '[unserializable payload]';
            }
        };

        const decodeBinary = (buffer) => {
            try {
                const decoder = new TextDecoder('utf-8', { fatal: true });
                return decoder.decode(buffer);
            } catch (_) {
                try {
                    const view = new Uint8Array(buffer);
                    if (view.length > 200) {
                        return `[Binary ${view.length} bytes]`;
                    }
                    return `[Binary] Hex: ${Array.from(view.slice(0, 50)).map(b => b.toString(16).padStart(2, '0')).join(' ')}${view.length > 50 ? '...' : ''}`;
                } catch (e) {
                    return '[unserializable binary]';
                }
            }
        };

        const processAndEmitMessage = (url, connectionId, direction, data) => {
            if (data instanceof ArrayBuffer) {
                emit('message', { url, connectionId, direction, data: decodeBinary(data) });
            } else if (ArrayBuffer.isView(data)) {
                emit('message', { url, connectionId, direction, data: decodeBinary(data.buffer) });
            } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
                data.text().then((text) => {
                    emit('message', { url, connectionId, direction, data: text });
                }).catch(() => {
                    emit('message', { url, connectionId, direction, data: `[Blob ${data.size} bytes]` });
                });
            } else {
                emit('message', { url, connectionId, direction, data: toSafeText(data) });
            }
        };

        function wrapWebSocketConstructor(BaseWebSocket) {
            if (typeof BaseWebSocket !== 'function') return BaseWebSocket;

            function Wrapped(url, protocols) {
                const ws = protocols !== undefined
                    ? new BaseWebSocket(url, protocols)
                    : new BaseWebSocket(url);

                const cid = ++connectionIdCounter;
                ws.__connectionId = cid;
                ws.__url = ws.url || String(url);

                // Ensure constructor property points to Wrapped
                Object.defineProperty(ws, 'constructor', {
                    value: Wrapped,
                    configurable: true,
                    writable: true
                });

                emit('open_attempt', { url: ws.__url, connectionId: cid, protocols: protocols || null });

                ws.addEventListener('open', () => emit('open', { url: ws.__url, connectionId: cid, protocol: ws.protocol || '', extensions: ws.extensions || '' }));
                ws.addEventListener('message', (event) => processAndEmitMessage(ws.__url, ws.__connectionId, 'incoming', event.data));
                ws.addEventListener('close', (event) => emit('close', { url: ws.__url, connectionId: cid, code: event.code, reason: event.reason, wasClean: event.wasClean }));
                ws.addEventListener('error', () => emit('error', { url: ws.__url, connectionId: cid }));

                return ws;
            }

            Wrapped.prototype = BaseWebSocket.prototype;
            Object.setPrototypeOf(Wrapped, BaseWebSocket);

            ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(prop => {
                if (prop in BaseWebSocket) {
                    Object.defineProperty(Wrapped, prop, { get: () => BaseWebSocket[prop] });
                }
            });

            return Wrapped;
        }

        let currentWebSocket = wrapWebSocketConstructor(NativeWebSocket);
        registerStealthHook(currentWebSocket, 'function WebSocket() { [native code] }');
        try {
            Object.defineProperty(window, 'WebSocket', {
                get() { return currentWebSocket; },
                set(val) {
                    if (val !== currentWebSocket) {
                        currentWebSocket = wrapWebSocketConstructor(val);
                        registerStealthHook(currentWebSocket, 'function WebSocket() { [native code] }');
                    }
                },
                configurable: true
            });
        } catch (e) {
            window.WebSocket = currentWebSocket;
        }

        // Prototype-level send interceptor
        const nativeSend = NativeWebSocket.prototype.send;
        NativeWebSocket.prototype.send = function send(data) {
            const result = nativeSend.apply(this, arguments);
            try {
                const cid = this.__connectionId || 0;
                const url = this.__url || this.url || 'unknown';
                processAndEmitMessage(url, cid, 'outgoing', data);
            } catch (_) {}
            return result;
        };
        registerStealthHook(NativeWebSocket.prototype.send, 'function send() { [native code] }');

        emit('hook_installed', { url: window.location.href });
    }

    // === WORKER INTERCEPTOR ===
    const workerHookScript = `
    (function() {
        if (self.__DEVTOOLS_WS_HOOK_INSTALLED__) return;
        self.__DEVTOOLS_WS_HOOK_INSTALLED__ = true;
        
        const NativeWebSocket = self.WebSocket;
        let connectionIdCounter = 0;
        
        if (NativeWebSocket) {
            const emit = (type, payload) => {
                self.postMessage({
                    source: 'DEVTOOLS_WS_HOOK_WORKER',
                    data: {
                        type,
                        timestamp: new Date().toISOString(),
                        ...payload
                    }
                });
            };
            
            const toSafeText = (data) => {
                try {
                    if (typeof data === 'string') return data;
                    if (data instanceof ArrayBuffer) return '[ArrayBuffer ' + data.byteLength + ' bytes]';
                    if (ArrayBuffer.isView(data)) return '[TypedArray ' + (data.byteLength || data.length) + ' bytes]';
                    if (typeof Blob !== 'undefined' && data instanceof Blob) {
                        return '[Blob ' + data.size + ' bytes type=' + (data.type || 'unknown') + ']';
                    }
                    return String(data);
                } catch (_) {
                    return '[unserializable payload]';
                }
            };
            
            const decodeBinary = (buffer) => {
                try {
                    const decoder = new TextDecoder('utf-8', { fatal: true });
                    return decoder.decode(buffer);
                } catch (_) {
                    try {
                        const view = new Uint8Array(buffer);
                        if (view.length > 200) return '[Binary ' + view.length + ' bytes]';
                        return '[Binary] Hex: ' + Array.from(view.slice(0, 50)).map(b => b.toString(16).padStart(2, '0')).join(' ') + (view.length > 50 ? '...' : '');
                    } catch (e) {
                        return '[unserializable binary]';
                    }
                }
            };
            
            const processAndEmitMessage = (url, connectionId, direction, data) => {
                if (data instanceof ArrayBuffer) {
                    emit('message', { url, connectionId, direction, data: decodeBinary(data) });
                } else if (ArrayBuffer.isView(data)) {
                    emit('message', { url, connectionId, direction, data: decodeBinary(data.buffer) });
                } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
                    data.text().then((text) => {
                        emit('message', { url, connectionId, direction, data: text });
                    }).catch(() => {
                        emit('message', { url, connectionId, direction, data: '[Blob ' + data.size + ' bytes]' });
                    });
                } else {
                    emit('message', { url, connectionId, direction, data: toSafeText(data) });
                }
            };
            
            function wrapWebSocket(BaseWebSocket) {
                if (typeof BaseWebSocket !== 'function') return BaseWebSocket;
                
                function Wrapped(url, protocols) {
                    const ws = protocols !== undefined
                        ? new BaseWebSocket(url, protocols)
                        : new BaseWebSocket(url);
                    
                    const cid = ++connectionIdCounter;
                    ws.__connectionId = cid;
                    ws.__url = ws.url || String(url);
                    
                    Object.defineProperty(ws, 'constructor', {
                        value: Wrapped,
                        configurable: true,
                        writable: true
                    });
                    
                    emit('open_attempt', { url: ws.__url, connectionId: cid, protocols: protocols || null });
                    
                    ws.addEventListener('open', () => emit('open', { url: ws.__url, connectionId: cid, protocol: ws.protocol || '', extensions: ws.extensions || '' }));
                    ws.addEventListener('message', (event) => processAndEmitMessage(ws.__url, ws.__connectionId, 'incoming', event.data));
                    ws.addEventListener('close', (event) => emit('close', { url: ws.__url, connectionId: cid, code: event.code, reason: event.reason, wasClean: event.wasClean }));
                    ws.addEventListener('error', () => emit('error', { url: ws.__url, connectionId: cid }));
                    
                    return ws;
                }
                
                Wrapped.prototype = BaseWebSocket.prototype;
                Object.setPrototypeOf(Wrapped, BaseWebSocket);
                
                ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(prop => {
                    if (prop in BaseWebSocket) {
                        Object.defineProperty(Wrapped, prop, { get: () => BaseWebSocket[prop] });
                    }
                });
                
                return Wrapped;
            }
            
            let currentWS = wrapWebSocket(NativeWebSocket);
            Object.defineProperty(self, 'WebSocket', {
                get() { return currentWS; },
                set(val) {
                    if (val !== currentWS) {
                        currentWS = wrapWebSocket(val);
                    }
                },
                configurable: true
            });
            
            const nativeSend = NativeWebSocket.prototype.send;
            NativeWebSocket.prototype.send = function send(data) {
                const result = nativeSend.apply(this, arguments);
                try {
                    const cid = this.__connectionId || 0;
                    const url = this.__url || this.url || 'unknown';
                    processAndEmitMessage(url, cid, 'outgoing', data);
                } catch (_) {}
                return result;
            };
        }
    })();
    \n`;

    // Intercept Worker
    if (typeof window.Worker !== 'undefined') {
        const NativeWorker = window.Worker;
        function WrappedWorker(scriptURL, options) {
            let resolvedURL;
            try {
                resolvedURL = new URL(scriptURL, window.location.href).href;
            } catch (e) {
                resolvedURL = String(scriptURL);
            }

            const isSameOrigin = resolvedURL.startsWith(window.location.origin) || !/^[a-z]+:/i.test(resolvedURL);
            const isModule = options && options.type === 'module';

            if (!isSameOrigin || isModule || resolvedURL.startsWith('blob:')) {
                return new NativeWorker(scriptURL, options);
            }

            const blobScript = `
                // Interceptor hook
                \${workerHookScript}
                
                // Override importScripts to resolve against the original script URL
                const originalImportScripts = self.importScripts;
                self.importScripts = function(...urls) {
                    const resolved = urls.map(u => new URL(u, "\${resolvedURL}").href);
                    return originalImportScripts.apply(self, resolved);
                };
                
                // Load original worker script
                self.importScripts("\${resolvedURL}");
            `;

            const blob = new Blob([blobScript], { type: 'application/javascript' });
            const blobURL = URL.createObjectURL(blob);
            const worker = new NativeWorker(blobURL, options);

            const originalAddEventListener = worker.addEventListener;
            worker.addEventListener = function(type, listener, useCapture) {
                if (type === 'message') {
                    const wrappedListener = function(event) {
                        if (event.data && event.data.source === 'DEVTOOLS_WS_HOOK_WORKER') {
                            window.postMessage(event.data, '*');
                            return;
                        }
                        return listener.call(this, event);
                    };
                    listener.__wrapped = listener.__wrapped || [];
                    listener.__wrapped.push({ original: listener, wrapped: wrappedListener });
                    return originalAddEventListener.call(worker, type, wrappedListener, useCapture);
                }
                return originalAddEventListener.apply(worker, arguments);
            };

            const originalRemoveEventListener = worker.removeEventListener;
            worker.removeEventListener = function(type, listener, useCapture) {
                if (type === 'message' && listener.__wrapped) {
                    const entry = listener.__wrapped.find(e => e.original === listener);
                    if (entry) {
                        return originalRemoveEventListener.call(worker, type, entry.wrapped, useCapture);
                    }
                }
                return originalRemoveEventListener.apply(worker, arguments);
            };

            Object.defineProperty(worker, 'onmessage', {
                get() { return worker.__onmessage; },
                set(listener) {
                    if (worker.__onmessage) {
                        worker.removeEventListener('message', worker.__onmessage);
                    }
                    worker.__onmessage = listener;
                    if (listener) {
                        worker.addEventListener('message', listener);
                    }
                },
                configurable: true
            });

            // Immediately capture and swallow worker websocket hook logs
            originalAddEventListener.call(worker, 'message', function(event) {
                if (event.data && event.data.source === 'DEVTOOLS_WS_HOOK_WORKER') {
                    window.postMessage(event.data, '*');
                    event.stopImmediatePropagation();
                }
            });

            return worker;
        }

        WrappedWorker.prototype = NativeWorker.prototype;
        Object.setPrototypeOf(WrappedWorker, NativeWorker);
        window.Worker = WrappedWorker;
        registerStealthHook(WrappedWorker, 'function Worker() { [native code] }');
    }

    // Intercept SharedWorker
    if (typeof window.SharedWorker !== 'undefined') {
        const NativeSharedWorker = window.SharedWorker;
        function WrappedSharedWorker(scriptURL, options) {
            let resolvedURL;
            try {
                resolvedURL = new URL(scriptURL, window.location.href).href;
            } catch (e) {
                resolvedURL = String(scriptURL);
            }

            const isSameOrigin = resolvedURL.startsWith(window.location.origin) || !/^[a-z]+:/i.test(resolvedURL);
            const isModule = options && options.type === 'module';

            if (!isSameOrigin || isModule || resolvedURL.startsWith('blob:')) {
                return new NativeSharedWorker(scriptURL, options);
            }

            const blobScript = `
                // Interceptor hook
                \${workerHookScript}
                
                // Override importScripts to resolve against the original script URL
                const originalImportScripts = self.importScripts;
                self.importScripts = function(...urls) {
                    const resolved = urls.map(u => new URL(u, "\${resolvedURL}").href);
                    return originalImportScripts.apply(self, resolved);
                };
                
                // Load original worker script
                self.importScripts("\${resolvedURL}");
            `;

            const blob = new Blob([blobScript], { type: 'application/javascript' });
            const blobURL = URL.createObjectURL(blob);
            const sw = new NativeSharedWorker(blobURL, options);

            const port = sw.port;
            const originalAddEventListener = port.addEventListener;
            port.addEventListener = function(type, listener, useCapture) {
                if (type === 'message') {
                    const wrappedListener = function(event) {
                        if (event.data && event.data.source === 'DEVTOOLS_WS_HOOK_WORKER') {
                            window.postMessage(event.data, '*');
                            return;
                        }
                        return listener.call(this, event);
                    };
                    listener.__wrapped = listener.__wrapped || [];
                    listener.__wrapped.push({ original: listener, wrapped: wrappedListener });
                    return originalAddEventListener.call(port, type, wrappedListener, useCapture);
                }
                return originalAddEventListener.apply(port, arguments);
            };

            const originalRemoveEventListener = port.removeEventListener;
            port.removeEventListener = function(type, listener, useCapture) {
                if (type === 'message' && listener.__wrapped) {
                    const entry = listener.__wrapped.find(e => e.original === listener);
                    if (entry) {
                        return originalRemoveEventListener.call(port, type, entry.wrapped, useCapture);
                    }
                }
                return originalRemoveEventListener.apply(port, arguments);
            };

            Object.defineProperty(port, 'onmessage', {
                get() { return port.__onmessage; },
                set(listener) {
                    if (port.__onmessage) {
                        port.removeEventListener('message', port.__onmessage);
                    }
                    port.__onmessage = listener;
                    if (listener) {
                        port.addEventListener('message', listener);
                    }
                },
                configurable: true
            });

            // Immediately capture and swallow worker websocket hook logs
            originalAddEventListener.call(port, 'message', function(event) {
                if (event.data && event.data.source === 'DEVTOOLS_WS_HOOK_WORKER') {
                    window.postMessage(event.data, '*');
                    event.stopImmediatePropagation();
                }
            });

            return sw;
        }

        WrappedSharedWorker.prototype = NativeSharedWorker.prototype;
        Object.setPrototypeOf(WrappedSharedWorker, NativeSharedWorker);
        window.SharedWorker = WrappedSharedWorker;
        registerStealthHook(WrappedSharedWorker, 'function SharedWorker() { [native code] }');
    }

    // Listen for requests from the content script to extract Redux state
    window.addEventListener('message', (event) => {
        if (event.source !== window || !event.data) return;
        
        if (event.data.action === 'DEVTOOLS_GET_REDUX_STATE') {
            const requestId = event.data.requestId;
            
            const reduxData = {
                available: false,
                state: null,
                method: null
            };

            try {
                // Method 1: Check Intercepted Redux Store (Works perfectly if Redux DevTools is enabled in the app)
                if (window.__captured_redux_store__ && typeof window.__captured_redux_store__.getState === 'function') {
                    reduxData.state = window.__captured_redux_store__.getState();
                    reduxData.available = true;
                    reduxData.method = 'Redux DevTools Interceptor';
                }
                // Method 2: Check Redux DevTools Extension (Fallback)
                else if (window.__REDUX_DEVTOOLS_EXTENSION__) {
                    reduxData.available = true;
                    reduxData.method = 'Redux DevTools Extension';
                }

                // Method 3: Check for exposed store on window
                if (!reduxData.state && window.store && typeof window.store.getState === 'function') {
                    reduxData.state = window.store.getState();
                    reduxData.available = true;
                    reduxData.method = 'window.store';
                } else if (!reduxData.state) {
                    // Method 3: Check common Redux store locations
                    const commonStoreNames = ['__store__', '_store', 'reduxStore', 'Store'];
                    for (const name of commonStoreNames) {
                        if (window[name] && typeof window[name].getState === 'function') {
                            reduxData.state = window[name].getState();
                            reduxData.available = true;
                            reduxData.method = `window.${name}`;
                            break;
                        }
                    }
                }

                // Method 4: Scan React DOM Tree for Provider (Extremely reliable fallback)
                if (!reduxData.state) {
                    try {
                        const allElems = document.querySelectorAll('*');
                        for (let i = 0; i < allElems.length; i++) {
                            const el = allElems[i];
                            const keys = Object.keys(el);
                            for (const key of keys) {
                                if (key.startsWith('__reactContainer$') || key.startsWith('__reactFiber$')) {
                                    let queue = [el[key]];
                                    let visited = new Set();

                                    while (queue.length > 0 && visited.size < 10000) {
                                        let node = queue.shift();
                                        if (!node || visited.has(node)) continue;
                                        visited.add(node);

                                        const props = node.memoizedProps || node.pendingProps;
                                        if (props && props.store && typeof props.store.getState === 'function') {
                                            reduxData.state = props.store.getState();
                                            reduxData.available = true;
                                            reduxData.method = 'React HTML Tree Scanner';
                                            break;
                                        }
                                        if (props && props.children && props.children.props && props.children.props.store && typeof props.children.props.store.getState === 'function') {
                                            reduxData.state = props.children.props.store.getState();
                                            reduxData.available = true;
                                            reduxData.method = 'React HTML Tree Scanner';
                                            break;
                                        }

                                        if (node.child) queue.push(node.child);
                                        if (node.sibling) queue.push(node.sibling);
                                    }
                                }
                                if (reduxData.state) break;
                            }
                            if (reduxData.state) break;
                        }
                    } catch (e) { }
                }

                // Method 5: Try to access React's internal instance (last resort)
                if (!reduxData.state && typeof window.React !== 'undefined' && window.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
                    reduxData.method = 'React DevTools detected';
                    reduxData.available = true;
                }
            } catch (e) {
                reduxData.error = e.message;
            }

            window.postMessage({
                source: 'DEVTOOLS_REDUX_RESPONSE',
                requestId: requestId,
                data: reduxData
            }, '*');
        }
    });
}

// === SERVER-SENT EVENTS (EventSource) INTERCEPTOR ===
// Chrome DevTools shows an SSE stream as a single pending request and gives you
// no way to read, let alone export, the individual events. For anything built on
// SSE - LLM token streams, live dashboards, progress feeds - that makes the
// Network tab useless. Wrapping EventSource is the only way to see the frames.
// Events ride the existing WS channel so the content-script bridge needs no change.
if (!window.__DEVTOOLS_SSE_HOOK_INSTALLED__ && typeof window.EventSource !== 'undefined') {
    window.__DEVTOOLS_SSE_HOOK_INSTALLED__ = true;

    const NativeEventSource = window.EventSource;
    const MAX_SSE_PAYLOAD = 10000;

    const emitSse = (detail) => {
        try {
            window.postMessage({
                source: 'DEVTOOLS_WS_HOOK',
                data: Object.assign({ transport: 'sse', timestamp: new Date().toISOString() }, detail)
            }, '*');
        } catch (_) {}
    };

    const truncate = (value) => {
        const text = typeof value === 'string' ? value : String(value == null ? '' : value);
        return text.length > MAX_SSE_PAYLOAD ? text.slice(0, MAX_SSE_PAYLOAD) + '…[truncated]' : text;
    };

    function WrappedEventSource(url, config) {
        const source = config !== undefined
            ? new NativeEventSource(url, config)
            : new NativeEventSource(url);

        const resolvedUrl = String(url);
        emitSse({ url: resolvedUrl, eventType: 'open-request', direction: 'meta', withCredentials: !!(config && config.withCredentials) });

        source.addEventListener('open', () => {
            emitSse({ url: resolvedUrl, eventType: 'open', direction: 'meta' });
        });

        source.addEventListener('error', () => {
            emitSse({ url: resolvedUrl, eventType: 'error', direction: 'meta', readyState: source.readyState });
        });

        // The default `message` event, plus any named event the app subscribes to.
        source.addEventListener('message', (event) => {
            emitSse({
                url: resolvedUrl,
                eventType: 'message',
                direction: 'receive',
                lastEventId: event.lastEventId || '',
                payload: truncate(event.data)
            });
        });

        // Named SSE events only fire on explicit listeners, so intercept
        // addEventListener to mirror whatever the application registers.
        const nativeAdd = source.addEventListener.bind(source);
        source.addEventListener = function (type, listener, options) {
            if (type !== 'message' && type !== 'open' && type !== 'error') {
                nativeAdd(type, (event) => {
                    emitSse({
                        url: resolvedUrl,
                        eventType: type,
                        direction: 'receive',
                        lastEventId: event.lastEventId || '',
                        payload: truncate(event.data)
                    });
                }, options);
            }
            return nativeAdd(type, listener, options);
        };

        const nativeClose = source.close.bind(source);
        source.close = function () {
            emitSse({ url: resolvedUrl, eventType: 'close', direction: 'meta' });
            return nativeClose();
        };

        return source;
    }

    WrappedEventSource.prototype = NativeEventSource.prototype;
    Object.setPrototypeOf(WrappedEventSource, NativeEventSource);
    ['CONNECTING', 'OPEN', 'CLOSED'].forEach((prop) => {
        try {
            Object.defineProperty(WrappedEventSource, prop, { get: () => NativeEventSource[prop] });
        } catch (_) {}
    });

    try {
        window.EventSource = WrappedEventSource;
        registerStealthHook(WrappedEventSource, 'function EventSource() { [native code] }');
    } catch (_) {}
}

// === REDUX ACTION HISTORY ===
// Redux DevTools records actions but exposes no export API, which is the single
// most-requested thing it cannot do. Subscribing to the store only reports that
// *something* changed, not what - so the dispatch function is wrapped instead,
// which is the only way to recover the action type and payload.
if (!window.__DEVTOOLS_REDUX_ACTIONS_INSTALLED__) {
    window.__DEVTOOLS_REDUX_ACTIONS_INSTALLED__ = true;

    const MAX_ACTIONS = 2000;
    const history = [];
    window.__DEVTOOLS_REDUX_ACTION_LOG__ = history;

    const safeClone = (value, depth) => {
        const level = depth || 0;
        if (level > 6) return '[depth limit]';
        if (value === null || typeof value !== 'object') return value;
        if (Array.isArray(value)) return value.slice(0, 100).map((item) => safeClone(item, level + 1));
        const out = {};
        Object.keys(value).slice(0, 80).forEach((key) => {
            try {
                out[key] = safeClone(value[key], level + 1);
            } catch (_) {
                out[key] = '[unserialisable]';
            }
        });
        return out;
    };

    const record = (action) => {
        try {
            history.push({
                seq: history.length + 1,
                timestamp: new Date().toISOString(),
                type: action && action.type ? String(action.type) : '(no type)',
                payload: safeClone(action)
            });
            if (history.length > MAX_ACTIONS) history.splice(0, history.length - MAX_ACTIONS);
        } catch (_) {}
    };

    const instrument = (store) => {
        if (!store || typeof store.dispatch !== 'function' || store.__DEVTOOLS_DISPATCH_WRAPPED__) return false;
        const nativeDispatch = store.dispatch.bind(store);
        store.dispatch = function (action) {
            record(action);
            return nativeDispatch(action);
        };
        store.__DEVTOOLS_DISPATCH_WRAPPED__ = true;
        return true;
    };

    // The store may be assigned after this script runs, so watch for it rather
    // than giving up on the first miss.
    const STORE_NAMES = ['store', '__store__', '_store', 'reduxStore', 'Store'];
    let attempts = 0;
    const poll = setInterval(() => {
        attempts += 1;
        let found = false;
        STORE_NAMES.forEach((name) => {
            if (instrument(window[name])) found = true;
        });
        if (found || attempts > 40) clearInterval(poll);
    }, 250);

    window.addEventListener('message', (event) => {
        if (event.source !== window || !event.data) return;
        if (event.data.action !== 'DEVTOOLS_GET_REDUX_ACTIONS') return;
        window.postMessage({
            source: 'DEVTOOLS_REDUX_ACTIONS_RESPONSE',
            requestId: event.data.requestId,
            data: {
                available: history.length > 0,
                count: history.length,
                actions: history.slice(-500),
                note: history.length === 0
                    ? 'No actions recorded. Expose your store as window.store before the first dispatch, or reload with the extension already installed.'
                    : null
            }
        }, '*');
    });
}
