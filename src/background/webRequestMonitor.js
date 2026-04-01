/**
 * WebRequest Monitor
 * Tracks all network requests and detects errors
 * Based on ZeroOmega's web_request_monitor.coffee
 */

import { getBaseDomain, shouldIgnoreError, log, logError } from '../utils/helpers.js';

// Constants
const LOADING_TIMEOUT = 5000; // 5 seconds
const MAXREQUESTCACHE = 1000; // Maximum requests per tab

// Storage
export const requests = {}; // requestId -> requestInfo
export const tabInfo = {}; // tabId -> {requests, errorDomains, errorCount, etc}
export const recentRequests = []; // Array of recent requests for timeout checking
export const processingDomains = new Set(); // Domains currently being processed (prevent duplicates)

// Callback for domain errors
let domainErrorCallback = null;
let isMonitorInitialized = false;
let timeoutCheckTimer = null;

/**
 * Set callback for domain errors
 */
export function setDomainErrorCallback(callback) {
  domainErrorCallback = callback;
}

/**
 * Initialize webRequest monitoring
 */
export function initializeWebRequestMonitor() {
  if (!chrome.webRequest) {
    log('webRequest API not available');
    return;
  }

  if (isMonitorInitialized) {
    log('webRequest monitoring already initialized, skipping');
    return;
  }
  
  log('Initializing webRequest monitoring...');
  
  // Track request start
  chrome.webRequest.onBeforeRequest.addListener(
    handleRequestStart,
    { urls: ['<all_urls>'] }
  );
  
  // Track headers received
  chrome.webRequest.onHeadersReceived.addListener(
    handleHeadersReceived,
    { urls: ['<all_urls>'] },
    ['responseHeaders']
  );

  // Track redirects (some redirects should be treated as completed)
  chrome.webRequest.onBeforeRedirect.addListener(
    handleRequestRedirected,
    { urls: ['<all_urls>'] }
  );
  
  // Track successful completion
  chrome.webRequest.onCompleted.addListener(
    handleRequestCompleted,
    { urls: ['<all_urls>'] }
  );
  
  // Track ERRORS - main part for detecting blocked content
  chrome.webRequest.onErrorOccurred.addListener(
    handleRequestError,
    { urls: ['<all_urls>'] }
  );
  
  // Check for request timeouts periodically
  timeoutCheckTimer = setInterval(checkRequestTimeouts, 1000);
  isMonitorInitialized = true;
  
  log('webRequest monitoring activated');
}

/**
 * Handle request start
 */
function handleRequestStart(details) {
  if (details.tabId < 0) return; // Ignore background requests
  
  const req = {
    ...details,
    _startTime: Date.now(),
    status: 'start'
  };
  
  requests[details.requestId] = req;
  recentRequests.push(req);
  
  // Initialize tab info if needed
  if (!tabInfo[details.tabId]) {
    tabInfo[details.tabId] = createNewTabInfo();
  }
  
  updateTabRequestInfo(details.tabId, 'start', req);
}

/**
 * Handle headers received
 */
function handleHeadersReceived(details) {
  const reqInfo = requests[details.requestId];
  if (!reqInfo) return;
  
  reqInfo.noTimeout = true;
  reqInfo.status = 'ongoing';
  
  if (reqInfo.timeoutCalled && tabInfo[details.tabId]) {
    updateTabRequestInfo(details.tabId, 'ongoing', details);
  }
}

/**
 * Handle request completed
 */
function handleRequestCompleted(details) {
  const reqInfo = requests[details.requestId];
  if (reqInfo && tabInfo[details.tabId]) {
    updateTabRequestInfo(details.tabId, 'done', details);
  }
  delete requests[details.requestId];
}

/**
 * Handle request redirected
 * Redirects to data:/about: are considered completed
 */
function handleRequestRedirected(details) {
  const url = details.redirectUrl;
  if (!url) return;

  if (url.startsWith('data:') || url.startsWith('about:')) {
    handleRequestCompleted(details);
  }
}

/**
 * Handle request error - main error detection
 */
function handleRequestError(details) {
  const reqInfo = requests[details.requestId];
  delete requests[details.requestId];
  
  if (details.tabId < 0) return;
  
  // Filter errors (based on ZeroOmega logic)
  if (shouldIgnoreError(details)) {
    return;
  }

  // ERR_ABORTED is noisy: only treat as timeoutAbort if request actually timed out
  if (details.error === 'net::ERR_ABORTED') {
    if (reqInfo && reqInfo.timeoutCalled && !reqInfo.noTimeout && tabInfo[details.tabId]) {
      updateTabRequestInfo(details.tabId, 'timeoutAbort', details);
    }
    return;
  }
  
  // Process error
  if (reqInfo && tabInfo[details.tabId]) {
    updateTabRequestInfo(details.tabId, 'error', details);
  }
  
  log('Request error:', {
    url: details.url,
    error: details.error,
    tabId: details.tabId
  });
}

/**
 * Create new tab info object
 */
function createNewTabInfo() {
  return {
    requests: {},
    requestStatus: {},
    requestCount: 0,
    ongoingCount: 0,
    errorCount: 0,
    doneCount: 0,
    errorDomains: {}, // domain -> {count, errors: []}
    loadedDomains: {}, // domain -> {count, urls: []}
    summary: {}
  };
}

/**
 * Update tab request info
 */
function updateTabRequestInfo(tabId, status, details) {
  const info = tabInfo[tabId];
  if (!info) return;
  
  const requestId = details.requestId;
  
  // Reset counters on new main frame navigation
  if (status === 'start' && details.type === 'main_frame') {
    if (details.url && details.url.indexOf('chrome://errorpage/') !== 0) {
      const newInfo = createNewTabInfo();
      for (const key in newInfo) {
        info[key] = newInfo[key];
      }
    }
  }
  
  // Clean old requests if too many
  if (info.requestCount > MAXREQUESTCACHE) {
    const now = Date.now();
    for (const reqId in info.requests) {
      if (reqId === requestId) continue;
      if (info.requestStatus[reqId] === 'done') {
        delete info.requests[reqId];
        delete info.requestStatus[reqId];
      } else {
        const req = info.requests[reqId];
        if (req && req._startTime && (now - req._startTime) > 10 * 60 * 1000) {
          delete info.requests[reqId];
          delete info.requestStatus[reqId];
        }
      }
    }
    info.requestCount = Object.keys(info.requests).length;
  }
  
  // Update request info
  const reqInfo = info.requests[requestId] || {};
  const statusInfo = reqInfo.statusInfo || {};
  statusInfo[status] = Date.now();
  
  info.requests[requestId] = {
    ...reqInfo,
    ...details,
    statusInfo: statusInfo
  };
  
  // Update counters
  const oldStatus = info.requestStatus[requestId];
  if (oldStatus) {
    const oldCategory = getEventCategory(oldStatus);
    info[oldCategory + 'Count']--;
  } else {
    if (status !== 'timeoutAbort') {
      info.requestCount++;
    }
  }
  
  info.requestStatus[requestId] = status;
  const category = getEventCategory(status);
  info[category + 'Count']++;
  
  // Track error domains
  if (category === 'error') {
    try {
      const urlObj = new URL(details.url);
      const hostname = urlObj.hostname;
      const baseDomain = getBaseDomain(hostname);
      
      // Skip if base domain is invalid or looks like partial IP
      if (!baseDomain || baseDomain.length < 3 || /^\d+\.\d+$/.test(baseDomain)) {
        log('Skipping invalid base domain:', baseDomain, 'from hostname:', hostname);
        return;
      }
      
      // Skip localhost and local IPs
      if (hostname === 'localhost' || /^127\./.test(hostname) || 
          /^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(hostname)) {
        log('Skipping local address:', hostname);
        return;
      }
      
      if (!info.errorDomains[baseDomain]) {
        info.errorDomains[baseDomain] = {
          count: 0,
          errors: []
        };
      }
      
      info.errorDomains[baseDomain].count++;
      info.errorDomains[baseDomain].errors.push({
        error: details.error,
        url: details.url,
        timestamp: Date.now()
      });
      
      log('Domain error tracked:', baseDomain, '(from:', hostname, ')', details.error);
      
      // Get main frame URL for this tab (for potential reload)
      let mainFrameUrl = null;
      if (details.type === 'main_frame') {
        mainFrameUrl = details.url;
      } else {
        // Try to find main_frame request for this tab
        for (const reqId in info.requests) {
          const req = info.requests[reqId];
          if (req && req.type === 'main_frame' && req.url) {
            mainFrameUrl = req.url;
            break;
          }
        }
      }
      
      // Notify about new error domain via callback
      if (domainErrorCallback) {
        domainErrorCallback(baseDomain, tabId, mainFrameUrl);
      }
      
    } catch (e) {
      logError('Error parsing URL:', details.url, e);
    }
  }

  // Track successfully loaded domains
  if (category === 'done') {
    try {
      if (!details.url) return;

      const urlObj = new URL(details.url);
      const hostname = urlObj.hostname;
      const baseDomain = getBaseDomain(hostname);

      // Skip invalid/partial values
      if (!baseDomain || baseDomain.length < 3 || /^\d+\.\d+$/.test(baseDomain)) {
        return;
      }

      // Skip localhost and local IPs
      if (hostname === 'localhost' || /^127\./.test(hostname) ||
          /^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(hostname)) {
        return;
      }

      if (!info.loadedDomains[baseDomain]) {
        info.loadedDomains[baseDomain] = {
          count: 0,
          urls: []
        };
      }

      info.loadedDomains[baseDomain].count++;
      const urls = info.loadedDomains[baseDomain].urls;
      if (urls.length < 10) {
        urls.push(details.url);
      }
    } catch (e) {
      logError('Error parsing loaded domain URL:', details.url, e);
    }
  }
}

/**
 * Get event category from status
 */
function getEventCategory(status) {
  const categories = {
    start: 'ongoing',
    ongoing: 'ongoing',
    timeout: 'error',
    error: 'error',
    timeoutAbort: 'error',
    done: 'done'
  };
  return categories[status] || 'ongoing';
}

/**
 * Check request timeouts (5 seconds)
 */
function checkRequestTimeouts() {
  const now = Date.now();
  
  while (recentRequests.length > 0) {
    const req = recentRequests[0];
    const reqInfo = requests[req.requestId];
    
    if (reqInfo && !reqInfo.noTimeout) {
      if (now - req._startTime < LOADING_TIMEOUT) {
        break;
      } else {
        reqInfo.timeoutCalled = true;
        if (tabInfo[req.tabId]) {
          updateTabRequestInfo(req.tabId, 'timeout', reqInfo);
        }
      }
    }
    
    recentRequests.shift();
  }
}

/**
 * Clean up tab info on tab close
 */
export function cleanupTab(tabId) {
  delete tabInfo[tabId];
}

/**
 * Reset tab error domains
 */
export function resetTabErrors(tabId) {
  if (tabInfo[tabId]) {
    tabInfo[tabId].errorDomains = {};
  }
}
