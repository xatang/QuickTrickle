/**
 * QuickTrickle - Background Service Worker
 * Main coordination between webRequest monitoring, auto-add logic, and UI
 */

import { log, logError, findMatchingGroupRule } from '../utils/helpers.js';
import { getGroups, addDomain } from '../utils/apiClient.js';
import { 
  initializeWebRequestMonitor, 
  tabInfo, 
  processingDomains,
  cleanupTab,
  resetTabErrors,
  setDomainErrorCallback
} from './webRequestMonitor.js';

// Auto-reload debounce
const reloadTimers = {}; // tabId -> timeout
const tabUrls = {}; // tabId -> last URL before error
const RELOAD_DELAY = 1000; // 1 second delay

// Default extension settings
const DEFAULT_SETTINGS = {
  autoAddEnabled: false,
  apiBase: 'http://my.keenetic.net:8080/api/v1',
  defaultGroup: '',
  autoAddGroup: '',
  reloadAfterManual: true,
  reloadAfterAuto: true,
  enableLogging: false
};

/**
 * Ensure default settings exist without overwriting user-saved values
 */
async function ensureDefaultSettings() {
  try {
    const current = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
    const missing = {};

    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      if (current[key] === undefined) {
        missing[key] = value;
      }
    }

    if (Object.keys(missing).length > 0) {
      await chrome.storage.local.set(missing);
      log('Applied missing default settings:', Object.keys(missing));
    }
  } catch (error) {
    logError('Failed to initialize default settings:', error);
  }
}

/**
 * Handle domain error notification from webRequestMonitor
 */
async function onDomainError(domain, tabId, mainFrameUrl) {
  // Save the main frame URL if provided
  if (mainFrameUrl && !mainFrameUrl.startsWith('chrome://') && !mainFrameUrl.startsWith('edge://')) {
    tabUrls[tabId] = mainFrameUrl;
    log('Saved main frame URL for tab', tabId, ':', mainFrameUrl);
  }
  
  // Update badge
  updateTabBadge(tabId);
  
  // Check auto-add
  await checkAutoAddForDomain(domain, tabId);
}

// Set callback for webRequestMonitor
setDomainErrorCallback(onDomainError);

/**
 * Schedule tab reload with debounce
 * Delays reload by RELOAD_DELAY ms, canceling previous scheduled reload
 */
function scheduleTabReload(tabId) {
  // Clear existing timer for this tab
  if (reloadTimers[tabId]) {
    clearTimeout(reloadTimers[tabId]);
  }
  
  // Schedule new reload
  reloadTimers[tabId] = setTimeout(async () => {
    log('Reloading tab after auto-add:', tabId);
    
    try {
      // Get current tab info
      const tab = await chrome.tabs.get(tabId);
      
      // If tab has no URL or error page, use saved URL
      if (!tab.url || tab.url === 'chrome-error://chromewebberror/' || tab.url.startsWith('chrome://') || tab.url.startsWith('edge://')) {
        if (tabUrls[tabId]) {
          log('Navigating to saved URL:', tabUrls[tabId]);
          await chrome.tabs.update(tabId, { url: tabUrls[tabId] });
        } else {
          log('No saved URL, reloading anyway');
          await chrome.tabs.reload(tabId);
        }
      } else {
        // Normal reload
        await chrome.tabs.reload(tabId);
      }
    } catch (error) {
      logError('Error reloading tab:', error);
    }
    
    delete reloadTimers[tabId];
  }, RELOAD_DELAY);
  
  log('Scheduled tab reload in', RELOAD_DELAY, 'ms for tab:', tabId);
}

// Initialize on install
chrome.runtime.onInstalled.addListener((details) => {
  log('Extension installed, reason:', details.reason);

  // Set defaults only for missing keys (do not overwrite user settings)
  ensureDefaultSettings();
  
  // Open settings page on first install
  if (details.reason === 'install') {
    chrome.tabs.create({
      url: chrome.runtime.getURL('src/settings/settings.html')
    });
  }
  
  // Initialize webRequest monitoring
  initializeWebRequestMonitor();
});

// Initialize on startup
ensureDefaultSettings();
initializeWebRequestMonitor();

// Handle tab close
chrome.tabs.onRemoved.addListener((tabId) => {
  cleanupTab(tabId);
  delete tabUrls[tabId];
  delete reloadTimers[tabId];
});

// Handle tab update (navigation)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    // Save the URL for potential reload later
    if (changeInfo.url && !changeInfo.url.startsWith('chrome://') && !changeInfo.url.startsWith('edge://')) {
      tabUrls[tabId] = changeInfo.url;
    }
    resetTabErrors(tabId);
    updateTabBadge(tabId);
  }
});

// Message handler
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'GET_TAB_ERRORS') {
    handleGetTabErrors(request, sendResponse);
    return true;
  } else if (request.type === 'GET_TAB_LOADED_DOMAINS') {
    handleGetTabLoadedDomains(request, sendResponse);
    return true;
  } else if (request.type === 'GET_GROUPS') {
    handleGetGroups(request, sendResponse);
    return true;
  } else if (request.type === 'ADD_DOMAIN') {
    handleAddDomain(request, sendResponse);
    return true;
  } else if (request.type === 'reloadTab') {
    handleReloadTab(request, sendResponse);
    return true;
  }
  
  return true;
});

/**
 * Handle reloadTab request from popup
 */
async function handleReloadTab(request, sendResponse) {
  try {
    const { tabId, checkSetting } = request;
    
    let shouldReload = true;
    if (checkSetting) {
      const settings = await chrome.storage.local.get(['reloadAfterManual']);
      const reloadAfterManual = settings.reloadAfterManual !== undefined ? settings.reloadAfterManual : true;
      shouldReload = reloadAfterManual;
    }
    
    if (shouldReload) {
      // Get current tab info
      const tab = await chrome.tabs.get(tabId);
      
      // If tab has no URL or error page, use saved URL
      if (!tab.url || tab.url === 'chrome-error://chromewebberror/' || tab.url.startsWith('chrome://') || tab.url.startsWith('edge://')) {
        if (tabUrls[tabId]) {
          log('Navigating to saved URL:', tabUrls[tabId]);
          await chrome.tabs.update(tabId, { url: tabUrls[tabId] });
        } else {
          log('No saved URL, reloading anyway');
          await chrome.tabs.reload(tabId);
        }
      } else {
        // Normal reload
        await chrome.tabs.reload(tabId);
      }
    }
    
    sendResponse({ success: true });
  } catch (error) {
    console.error('[QuickTrickle Background] Error reloading tab:', error);
    sendResponse({ success: false, error: error.message });
  }
}

/**
 * Handle GET_TAB_LOADED_DOMAINS request from popup
 */
function handleGetTabLoadedDomains(request, sendResponse) {
  const tabId = request.tabId;

  if (tabId && tabInfo[tabId]) {
    const info = tabInfo[tabId];
    const loadedDomains = [];

    for (const domain in (info.loadedDomains || {})) {
      loadedDomains.push({
        domain: domain,
        count: info.loadedDomains[domain].count,
        urls: info.loadedDomains[domain].urls
      });
    }

    sendResponse({
      success: true,
      loadedDomains: loadedDomains
    });
  } else {
    sendResponse({
      success: false,
      loadedDomains: []
    });
  }
}

/**
 * Handle GET_TAB_ERRORS request from popup
 */
function handleGetTabErrors(request, sendResponse) {
  const tabId = request.tabId;
  
  if (tabId && tabInfo[tabId]) {
    const info = tabInfo[tabId];
    const errorDomains = [];
    
    for (const domain in info.errorDomains) {
      errorDomains.push({
        domain: domain,
        count: info.errorDomains[domain].count,
        errors: info.errorDomains[domain].errors
      });
    }
    
    sendResponse({
      success: true,
      errorDomains: errorDomains,
      errorCount: info.errorCount,
      totalRequests: info.requestCount
    });
  } else {
    sendResponse({
      success: false,
      errorDomains: [],
      errorCount: 0
    });
  }
}

/**
 * Handle GET_GROUPS request from settings/popup
 */
async function handleGetGroups(request, sendResponse) {
  try {
    const apiBase = request.apiBase || 'http://my.keenetic.net:8080/api/v1';
    const groups = await getGroups(apiBase);
    sendResponse({ success: true, groups: groups });
  } catch (error) {
    logError('Error fetching groups:', error);
    sendResponse({ success: false, error: error.message });
  }
}

/**
 * Handle ADD_DOMAIN request from popup
 */
async function handleAddDomain(request, sendResponse) {
  try {
    const settings = await chrome.storage.local.get(['apiBase']);
    const apiBase = settings.apiBase || 'http://my.keenetic.net:8080/api/v1';
    
    await addDomain(request.domain, request.groupId, apiBase);
    
    sendResponse({ success: true, domain: request.domain });
  } catch (error) {
    logError('Error adding domain:', error);
    sendResponse({ success: false, error: error.message });
  }
}

/**
 * Check and auto-add domain if enabled
 */
async function checkAutoAddForDomain(domain, tabId) {
  try {
    // Validate domain
    if (!domain || domain.length < 3 || /^\d+\.\d+$/.test(domain)) {
      log('Invalid domain for auto-add, skipping:', domain);
      return;
    }
    
    const settings = await chrome.storage.local.get(['autoAddEnabled', 'autoAddGroup', 'apiBase', 'reloadAfterAuto']);
    
    if (!settings.autoAddEnabled || !settings.autoAddGroup || !domain) {
      return;
    }
    
    // Check if domain is already being processed (prevent duplicates)
    if (processingDomains.has(domain)) {
      log('Domain is already being processed, skipping:', domain);
      return;
    }
    
    // Lock domain for processing
    processingDomains.add(domain);
    
    log('Auto-add check for domain:', domain);
    
    const apiBase = settings.apiBase || 'http://my.keenetic.net:8080/api/v1';
    
    try {
      // Get groups with rules
      const groups = await getGroups(apiBase);
      const targetGroup = groups.find(g => g.id === settings.autoAddGroup);
      
      if (!targetGroup) {
        log('Auto-add group not found:', settings.autoAddGroup);
        return;
      }
      
      // Check if domain already matches any enabled group rule
      const existingMatch = findMatchingGroupRule(domain, groups);
      if (existingMatch) {
        log('Domain already covered by MT rule, skipping:', domain, '->', existingMatch.name, existingMatch.rule);
        return;
      }
      
      // Add domain
      log('Auto-adding domain from webRequest:', domain);
      await addDomain(domain, targetGroup.id, apiBase);
      log('Auto-added domain:', domain);
      
      // Remove domain from errorDomains since it's now added
      if (tabInfo[tabId] && tabInfo[tabId].errorDomains) {
        delete tabInfo[tabId].errorDomains[domain];
        log('Removed auto-added domain from errorDomains:', domain);
      }
      
      // Show success notification
      chrome.action.setBadgeText({
        text: '✓',
        tabId: tabId
      });
      chrome.action.setBadgeBackgroundColor({
        color: '#00aa00',
        tabId: tabId
      });
      
      // Schedule tab reload with debounce (if enabled)
      const reloadAfterAuto = settings.reloadAfterAuto !== undefined ? settings.reloadAfterAuto : true;
      if (reloadAfterAuto) {
        scheduleTabReload(tabId);
      }
      
      // Restore normal badge after 2 seconds
      setTimeout(() => {
        updateTabBadge(tabId);
      }, 2000);
      
    } finally {
      // Always unlock domain after processing
      processingDomains.delete(domain);
    }
    
  } catch (error) {
    logError('Error in auto-add:', error);
    processingDomains.delete(domain);
  }
}

/**
 * Update badge for tab
 */
function updateTabBadge(tabId) {
  if (!tabInfo[tabId]) {
    chrome.action.setBadgeText({ text: '', tabId: tabId });
    return;
  }
  
  const info = tabInfo[tabId];
  const errorCount = Object.keys(info.errorDomains).length;
  
  if (errorCount > 0) {
    chrome.action.setBadgeText({
      text: errorCount.toString(),
      tabId: tabId
    });
    
    chrome.action.setBadgeBackgroundColor({
      color: '#ff4444',
      tabId: tabId
    });
  } else {
    chrome.action.setBadgeText({
      text: '',
      tabId: tabId
    });
  }
}

log('Background service worker initialized');
