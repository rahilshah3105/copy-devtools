// Content script - Runs in the context of web pages
// Can access page's window object including Redux store

// console.log('DevTools Data Exporter - Content Script Loaded');

// Bridge WebSocket and Console events emitted from MAIN world hook script to extension runtime.
window.addEventListener('message', (event) => {
    try {
        if (event.source !== window || !event.data) return;
        const payload = event.data;
        
        if ((payload.source === 'DEVTOOLS_WS_HOOK' || payload.source === 'DEVTOOLS_WS_HOOK_WORKER') && payload.data) {
            try {
                chrome.runtime.sendMessage({
                    type: 'websocketEvent',
                    data: {
                        ...payload.data,
                        pageUrl: window.location.href,
                        pageOrigin: window.location.origin
                    }
                }, () => void chrome.runtime.lastError);
            } catch (e) {
                if (e.message && String(e.message).includes('Extension context invalidated')) {
                    console.debug('DevTools Data Exporter: Extension reloaded. Please refresh the page.');
                }
            }
        }
        
        if (payload.source === 'DEVTOOLS_CONSOLE_HOOK' && payload.data) {
            try {
                chrome.runtime.sendMessage({
                    type: 'consoleLogEvent',
                    data: {
                        ...payload.data,
                        pageUrl: window.location.href,
                        pageOrigin: window.location.origin
                    }
                }, () => void chrome.runtime.lastError);
            } catch (e) {}
        }
    } catch (error) {
        // Ignore errors
    }
});

// Listen for messages from DevTools panel
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'getPageData') {
        collectPageData(message.dataType).then(data => {
            sendResponse({ success: true, data });
        });
        return true;
    }

    if (message.action === 'getReduxState') {
        const requestId = Date.now().toString() + Math.random().toString();

        // Set a timeout to resolve if we don't hear back from page-hook.js
        let responded = false;
        const timeout = setTimeout(() => {
            if (!responded) {
                window.removeEventListener('message', listener);
                responded = true;
                // Fallback (might be empty/unavailable in Isolated World)
                sendResponse({ success: true, data: getReduxState() });
            }
        }, 1500);

        const listener = (event) => {
            if (event.source !== window || !event.data) return;
            if (event.data.source === 'DEVTOOLS_REDUX_RESPONSE' && event.data.requestId === requestId) {
                window.removeEventListener('message', listener);
                if (!responded) {
                    responded = true;
                    clearTimeout(timeout);
                    sendResponse({ success: true, data: event.data.data });
                }
            }
        };

        window.addEventListener('message', listener);

        // Trigger request to MAIN world
        window.postMessage({
            action: 'DEVTOOLS_GET_REDUX_STATE',
            requestId: requestId
        }, '*');

        return true; // Keep message channel open for async sendResponse
    }

    if (message.action === 'getApplicationData') {
        getApplicationData().then(appData => {
            sendResponse({ success: true, data: appData });
        });
        return true; // Keep message channel open for async sendResponse
    }

    if (message.action === 'getDOMContent') {
        const domData = getDOMContent();
        sendResponse({ success: true, data: domData });
        return true;
    }
});

// Collect various types of page data
async function collectPageData(dataType) {
    try {
        switch (dataType) {
            case 'redux':
                return getReduxState();
            case 'application':
                return await getApplicationData();
            case 'dom':
                return getDOMContent();
            case 'all':
                return {
                    redux: getReduxState(),
                    application: await getApplicationData(),
                };
            default:
                return null;
        }
    } catch (error) {
        console.error('Error collecting page data:', error);
        return { error: error.message };
    }
}

// Get Redux state (multiple methods for compatibility)
function getReduxState() {
    try {
        const reduxData = {
            available: false,
            state: null,
            method: null
        };

        // Method 1: Check Redux DevTools Extension
        if (window.__REDUX_DEVTOOLS_EXTENSION__) {
            try {
                const extension = window.__REDUX_DEVTOOLS_EXTENSION__;
                reduxData.available = true;
                reduxData.method = 'Redux DevTools Extension';
                // Note: The extension API doesn't directly expose state, but we mark it as available
            } catch (e) {
                console.log('Redux DevTools found but cannot access:', e);
            }
        }

        // Method 2: Check for exposed store on window
        if (window.store && typeof window.store.getState === 'function') {
            try {
                reduxData.state = window.store.getState();
                reduxData.available = true;
                reduxData.method = 'window.store';
            } catch (e) {
                console.log('Store found but cannot get state:', e);
            }
        }

        // Method 3: Check common Redux store locations
        const commonStoreNames = ['__store__', '_store', 'reduxStore', 'Store'];
        for (const name of commonStoreNames) {
            if (window[name] && typeof window[name].getState === 'function') {
                try {
                    reduxData.state = window[name].getState();
                    reduxData.available = true;
                    reduxData.method = `window.${name}`;
                    break;
                } catch (e) {
                    // Continue to next method
                }
            }
        }

        // Method 4: Try to access React's internal instance
        if (!reduxData.state && typeof window.React !== 'undefined') {
            try {
                // Look for React DevTools hook
                if (window.__REACT_DEVTOOLS_GLOBAL_HOOK__) {
                    reduxData.method = 'React DevTools detected (state extraction requires additional setup)';
                }
            } catch (e) {
                // Silent fail
            }
        }

        return reduxData;
    } catch (error) {
        return { error: error.message, available: false };
    }
}

// Get Application tab data (localStorage, sessionStorage, cookies, caches, indexedDB)
async function getApplicationData() {
    try {
        const data = {
            localStorage: {},
            sessionStorage: {},
            cookies: document.cookie,
            caches: {},
            indexedDB: [],
            url: window.location.href,
            timestamp: new Date().toISOString()
        };

        // Get localStorage
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                data.localStorage[key] = localStorage.getItem(key);
            }
        } catch (e) {
            data.localStorage = { error: 'Cannot access localStorage: ' + e.message };
        }

        // Get sessionStorage
        try {
            for (let i = 0; i < sessionStorage.length; i++) {
                const key = sessionStorage.key(i);
                data.sessionStorage[key] = sessionStorage.getItem(key);
            }
        } catch (e) {
            data.sessionStorage = { error: 'Cannot access sessionStorage: ' + e.message };
        }

        // Get Caches
        try {
            if ('caches' in window) {
                const cacheKeys = await window.caches.keys();
                for (const cacheName of cacheKeys) {
                    const cache = await window.caches.open(cacheName);
                    const requests = await cache.keys();
                    data.caches[cacheName] = requests.map(req => req.url);
                }
            }
        } catch (e) {
            data.caches = { error: 'Cannot access caches: ' + e.message };
        }

        // Get IndexedDB references
        try {
            if ('indexedDB' in window && window.indexedDB.databases) {
                const dbs = await window.indexedDB.databases();
                data.indexedDB = dbs;
            }
        } catch (e) {
            data.indexedDB = [{ error: 'Cannot access indexedDB: ' + e.message }];
        }

        return data;
    } catch (error) {
        return { error: error.message };
    }
}

// Get DOM content
function getDOMContent() {
    try {
        return {
            html: document.documentElement.outerHTML,
            title: document.title,
            url: window.location.href,
            doctype: document.doctype ? document.doctype.name : 'html',
            characterSet: document.characterSet,
            readyState: document.readyState
        };
    } catch (error) {
        return { error: error.message };
    }
}

/*
// Removed to comply with Content Security Policy (CSP)
// This function was causing CSP violations on strict websites

// Inject script to access Redux from page context (advanced method)
function injectReduxAccessor() {
  const script = document.createElement('script');
  script.textContent = `
    (function() {
      window.__DEVTOOLS_EXPORTER__ = {
        getReduxState: function() {
          // Try multiple methods to access Redux
          if (window.store && typeof window.store.getState === 'function') {
            return window.store.getState();
          }
          if (window.__store__ && typeof window.__store__.getState === 'function') {
            return window.__store__.getState();
          }
          return null;
        }
      };
    })();
  `;
  (document.head || document.documentElement).appendChild(script);
  script.remove();
}
*/

// CSP-friendly approach: Don't inject scripts, rely on user's manual exposure
// Users should add: window.store = store; in their Redux setup
// See REDUX_SETUP_GUIDE.md for instructions

// === DEEP APPLICATION DATA ===
// The original getApplicationData() reported IndexedDB *database names* and Cache
// Storage *URLs*, which tells you a cache exists but not what is in it - and "what
// is actually cached" is the question you have when debugging stale data or an
// offline bug. Chrome's Application tab can show these but cannot export them.

const MAX_IDB_RECORDS_PER_STORE = 500;
const MAX_CACHE_ENTRIES = 200;
const MAX_CACHED_BODY_CHARS = 20000;

/** Read every object store in every database, with records, not just names. */
async function getIndexedDbContents() {
    if (!('indexedDB' in window)) {
        return { available: false, reason: 'indexedDB is not available in this context.' };
    }
    if (typeof window.indexedDB.databases !== 'function') {
        return { available: false, reason: 'indexedDB.databases() is unsupported in this browser, so databases cannot be enumerated.' };
    }

    const openDb = (name, version) => new Promise((resolve, reject) => {
        let request;
        try {
            request = version ? window.indexedDB.open(name, version) : window.indexedDB.open(name);
        } catch (e) {
            reject(e);
            return;
        }
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('open failed'));
        request.onblocked = () => reject(new Error('open blocked by another connection'));
        // A hung open must not wedge the whole export.
        setTimeout(() => reject(new Error('open timed out after 5s')), 5000);
    });

    const readStore = (db, storeName) => new Promise((resolve) => {
        try {
            const tx = db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            const request = store.getAll(undefined, MAX_IDB_RECORDS_PER_STORE);
            request.onsuccess = () => resolve({
                name: storeName,
                keyPath: store.keyPath,
                autoIncrement: store.autoIncrement,
                indexes: Array.from(store.indexNames || []),
                recordCount: request.result ? request.result.length : 0,
                truncated: request.result && request.result.length >= MAX_IDB_RECORDS_PER_STORE,
                records: request.result || []
            });
            request.onerror = () => resolve({ name: storeName, error: String(request.error || 'read failed'), records: [] });
            setTimeout(() => resolve({ name: storeName, error: 'read timed out', records: [] }), 5000);
        } catch (e) {
            resolve({ name: storeName, error: e.message, records: [] });
        }
    });

    const out = { available: true, databases: [] };

    try {
        const dbs = await window.indexedDB.databases();
        for (const info of dbs) {
            if (!info || !info.name) continue;
            const record = { name: info.name, version: info.version || null, objectStores: [] };
            try {
                const db = await openDb(info.name, info.version);
                const storeNames = Array.from(db.objectStoreNames || []);
                for (const storeName of storeNames) {
                    record.objectStores.push(await readStore(db, storeName));
                }
                db.close();
            } catch (e) {
                record.error = e.message;
            }
            out.databases.push(record);
        }
    } catch (e) {
        return { available: false, reason: e.message };
    }

    return out;
}

/** Cache Storage with response bodies, not just the request URLs. */
async function getCacheContents() {
    if (!('caches' in window)) {
        return { available: false, reason: 'Cache Storage is unavailable (requires a secure context).' };
    }

    const out = { available: true, caches: [] };

    try {
        const names = await window.caches.keys();
        for (const name of names) {
            const cache = await window.caches.open(name);
            const requests = await cache.keys();
            const record = {
                name,
                entryCount: requests.length,
                truncated: requests.length > MAX_CACHE_ENTRIES,
                entries: []
            };

            for (const request of requests.slice(0, MAX_CACHE_ENTRIES)) {
                const entry = { url: request.url, method: request.method };
                try {
                    const response = await cache.match(request);
                    if (response) {
                        entry.status = response.status;
                        entry.statusText = response.statusText;
                        entry.headers = Object.fromEntries(response.headers.entries());
                        const contentType = response.headers.get('content-type') || '';
                        // Only text-ish bodies are useful in an export; binary would
                        // bloat it for no diagnostic value.
                        if (/json|text|javascript|xml|html|csv/i.test(contentType)) {
                            const text = await response.clone().text();
                            entry.body = text.length > MAX_CACHED_BODY_CHARS
                                ? text.slice(0, MAX_CACHED_BODY_CHARS) + '…[truncated]'
                                : text;
                        } else {
                            entry.bodyOmitted = `binary or unknown content-type (${contentType || 'none'})`;
                        }
                    }
                } catch (e) {
                    entry.error = e.message;
                }
                record.entries.push(entry);
            }

            out.caches.push(record);
        }
    } catch (e) {
        return { available: false, reason: e.message };
    }

    return out;
}

/** Service worker registrations and their current lifecycle state. */
async function getServiceWorkerState() {
    if (!('serviceWorker' in navigator)) {
        return { available: false, reason: 'Service workers are unavailable in this context.' };
    }
    try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        return {
            available: true,
            controlled: !!navigator.serviceWorker.controller,
            controllerScriptUrl: navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null,
            registrations: registrations.map((reg) => ({
                scope: reg.scope,
                updateViaCache: reg.updateViaCache,
                installing: reg.installing ? { scriptURL: reg.installing.scriptURL, state: reg.installing.state } : null,
                waiting: reg.waiting ? { scriptURL: reg.waiting.scriptURL, state: reg.waiting.state } : null,
                active: reg.active ? { scriptURL: reg.active.scriptURL, state: reg.active.state } : null
            }))
        };
    } catch (e) {
        return { available: false, reason: e.message };
    }
}

/** Storage pressure - answers "is the quota why writes are failing?" */
async function getStorageEstimate() {
    if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
        return { available: false, reason: 'StorageManager.estimate() is unsupported.' };
    }
    try {
        const estimate = await navigator.storage.estimate();
        const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : null;
        return {
            available: true,
            usageBytes: estimate.usage || 0,
            quotaBytes: estimate.quota || 0,
            usagePercent: estimate.quota ? Number(((estimate.usage / estimate.quota) * 100).toFixed(2)) : null,
            breakdown: estimate.usageDetails || null,
            persisted
        };
    } catch (e) {
        return { available: false, reason: e.message };
    }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'getDeepApplicationData') {
        Promise.all([
            getIndexedDbContents(),
            getCacheContents(),
            getServiceWorkerState(),
            getStorageEstimate()
        ]).then(([indexedDB, caches, serviceWorker, storage]) => {
            sendResponse({
                success: true,
                data: {
                    url: window.location.href,
                    timestamp: new Date().toISOString(),
                    indexedDB,
                    caches,
                    serviceWorker,
                    storage
                }
            });
        }).catch((error) => sendResponse({ success: false, error: error.message }));
        return true;
    }

    if (message.action === 'getReduxActions') {
        const requestId = Date.now().toString() + Math.random().toString();
        let settled = false;

        const timeout = setTimeout(() => {
            if (settled) return;
            settled = true;
            window.removeEventListener('message', listener);
            sendResponse({
                success: true,
                data: {
                    available: false,
                    count: 0,
                    actions: [],
                    note: 'The page hook did not respond. Reload the page with the extension installed so dispatch can be wrapped before the first action.'
                }
            });
        }, 2000);

        const listener = (event) => {
            if (event.source !== window || !event.data) return;
            if (event.data.source !== 'DEVTOOLS_REDUX_ACTIONS_RESPONSE' || event.data.requestId !== requestId) return;
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            window.removeEventListener('message', listener);
            sendResponse({ success: true, data: event.data.data });
        };

        window.addEventListener('message', listener);
        window.postMessage({ action: 'DEVTOOLS_GET_REDUX_ACTIONS', requestId }, '*');
        return true;
    }
});
