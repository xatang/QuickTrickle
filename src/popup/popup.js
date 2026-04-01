/**
 * QuickTrickle Popup Script
 */

import { filterSubdomains } from '../utils/helpers.js';

let currentTab = null;
let blockedDomains = [];
let loadedDomains = [];
let groups = [];
let needsReload = false; // Flag to track if reload is needed
let activeTabName = 'blocked';

function sortDomainsByCount(domains) {
  return [...domains].sort((a, b) => (b.count || 0) - (a.count || 0));
}

function getTotalHits(domains) {
  return domains.reduce((sum, d) => sum + (d.count || 0), 0);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function shortenUrlForDisplay(url, maxLength = 90) {
  if (!url || url.length <= maxLength) return url;
  return `${url.slice(0, maxLength - 1)}…`;
}

function getDomainUrls(domainObj, source) {
  if (source === 'blocked') {
    const urls = (domainObj.errors || []).map(item => item?.url).filter(Boolean);
    return Array.from(new Set(urls));
  }

  const urls = Array.isArray(domainObj.urls) ? domainObj.urls.filter(Boolean) : [];
  return Array.from(new Set(urls));
}

document.addEventListener('DOMContentLoaded', async () => {
  console.log('[QuickTrickle Popup] Popup loaded');

  // Setup UI listeners first so Settings can always be opened,
  // even if API requests are slow/unavailable
  setupEventListeners();
  
  try {
    // Get current tab
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tabs[0];
    
    // Load groups
    await loadGroups();
    
    // Load domains
    await Promise.all([loadBlockedDomains(), loadLoadedDomains()]);
    updateTabCounters();
    renderActiveTab();
    
  } catch (error) {
    console.error('[QuickTrickle Popup] Error initializing popup:', error);
    renderActiveTab();
  }
});

// Handle popup close - schedule reload if needed
window.addEventListener('unload', () => {
  if (needsReload && currentTab && currentTab.id) {
    // Send message to background to reload tab
    chrome.runtime.sendMessage({
      type: 'reloadTab',
      tabId: currentTab.id,
      checkSetting: true
    }).catch(err => {
      console.error('[QuickTrickle Popup] Error sending reload message:', err);
    });
  }
});

/**
 * Load groups from API
 */
async function loadGroups() {
  try {
    const settings = await chrome.storage.local.get(['apiBase']);
    const apiBase = settings.apiBase || 'http://my.keenetic.net:8080/api/v1';
    
    const response = await chrome.runtime.sendMessage({
      type: 'GET_GROUPS',
      apiBase: apiBase
    });
    
    if (response && response.success && response.groups) {
      groups = response.groups;
      console.log('[QuickTrickle Popup] Groups loaded:', groups);
      updateGroupSelects();
    }
    
  } catch (error) {
    console.error('[QuickTrickle Popup] Error loading groups:', error);
  }
}

/**
 * Update group select dropdowns
 */
function updateGroupSelects() {
  chrome.storage.local.get(['defaultGroup'], (settings) => {
    const defaultGroupId = settings.defaultGroup || '';
    
    // Update "Add all" selects
    const addAllSelect = document.getElementById('addAllGroupSelect');
    const addAllLoadedSelect = document.getElementById('addAllLoadedGroupSelect');
    addAllSelect.innerHTML = '<option value="">Select group...</option>';
    addAllLoadedSelect.innerHTML = '<option value="">Select group...</option>';
    
    groups.forEach(group => {
      const option = document.createElement('option');
      option.value = group.id;
      option.textContent = group.name;
      
      if (group.id === defaultGroupId) {
        option.selected = true;
      }
      
      addAllSelect.appendChild(option);

      const loadedOption = document.createElement('option');
      loadedOption.value = group.id;
      loadedOption.textContent = group.name;

      if (group.id === defaultGroupId) {
        loadedOption.selected = true;
      }

      addAllLoadedSelect.appendChild(loadedOption);
    });
  });
}

/**
 * Load blocked domains from background
 */
async function loadBlockedDomains() {
  if (!currentTab) return;
  
  try {
    const response = await chrome.runtime.sendMessage({
      type: 'GET_TAB_ERRORS',
      tabId: currentTab.id
    });
    
    console.log('[QuickTrickle Popup] GET_TAB_ERRORS response:', response);
    
    if (response && response.success && response.errorDomains && response.errorDomains.length > 0) {
      // Apply subdomain filtering
      const filteredDomains = filterSubdomains(response.errorDomains);
      blockedDomains = sortDomainsByCount(filteredDomains);
      console.log('[QuickTrickle Popup] Filtered blocked domains:', blockedDomains);
    } else {
      blockedDomains = [];
    }
    
  } catch (error) {
    console.error('[QuickTrickle Popup] Error loading blocked domains:', error);
    blockedDomains = [];
  }
}

/**
 * Load loaded domains from background
 */
async function loadLoadedDomains() {
  if (!currentTab) return;

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'GET_TAB_LOADED_DOMAINS',
      tabId: currentTab.id
    });

    console.log('[QuickTrickle Popup] GET_TAB_LOADED_DOMAINS response:', response);

    if (response && response.success && response.loadedDomains && response.loadedDomains.length > 0) {
      const filteredDomains = filterSubdomains(response.loadedDomains);
      loadedDomains = sortDomainsByCount(filteredDomains);
      console.log('[QuickTrickle Popup] Filtered loaded domains:', loadedDomains);
    } else {
      loadedDomains = [];
    }
  } catch (error) {
    console.error('[QuickTrickle Popup] Error loading loaded domains:', error);
    loadedDomains = [];
  }
}

/**
 * Update tab counters
 */
function updateTabCounters() {
  document.getElementById('tabBlockedCount').textContent = blockedDomains.length;
  document.getElementById('tabLoadedCount').textContent = loadedDomains.length;
  document.getElementById('blockedHits').textContent = getTotalHits(blockedDomains);
  document.getElementById('loadedHits').textContent = getTotalHits(loadedDomains);
}

/**
 * Render currently active tab
 */
function renderActiveTab() {
  const isBlockedTab = activeTabName === 'blocked';
  const blockedSection = document.getElementById('blockedDomainsSection');
  const loadedSection = document.getElementById('loadedDomainsSection');
  const emptyState = document.getElementById('emptyState');
  const emptyStateText = document.querySelector('.empty-state-text');
  const tabBlockedBtn = document.getElementById('tabBlocked');
  const tabLoadedBtn = document.getElementById('tabLoaded');

  tabBlockedBtn.classList.toggle('active', isBlockedTab);
  tabLoadedBtn.classList.toggle('active', !isBlockedTab);

  const domains = isBlockedTab ? blockedDomains : loadedDomains;

  blockedSection.classList.add('hidden');
  loadedSection.classList.add('hidden');

  if (domains.length === 0) {
    emptyState.classList.remove('hidden');
    emptyStateText.textContent = isBlockedTab ? 'No blocked domains' : 'No loaded domains';
    return;
  }

  emptyState.classList.add('hidden');

  if (isBlockedTab) {
    blockedSection.classList.remove('hidden');
  } else {
    loadedSection.classList.remove('hidden');
  }

  displayDomains(domains, activeTabName);
}

/**
 * Display domains in UI
 */
async function displayDomains(domains, source) {
  const isBlocked = source === 'blocked';
  const listId = isBlocked ? 'domainsList' : 'loadedDomainsList';
  const countId = isBlocked ? 'blockedCount' : 'loadedCount';
  const domainsList = document.getElementById(listId);
  const countEl = document.getElementById(countId);
  
  domainsList.innerHTML = '';
  
  // Get default group from settings
  const settings = await chrome.storage.local.get(['defaultGroup']);
  const defaultGroupId = settings.defaultGroup || '';
  countEl.textContent = domains.length;
  
  domains.forEach((domainObj, index) => {
    const domain = domainObj.domain;
    const domainUrls = getDomainUrls(domainObj, source);
    const urlListTitle = source === 'blocked' ? 'Failed URLs' : 'Loaded URLs';
    const urlItems = domainUrls
      .map(url => {
        const safeUrl = escapeHtml(url);
        const shortSafeUrl = escapeHtml(shortenUrlForDisplay(url));
        return `
          <li class="domain-url-item" title="${safeUrl}">
            <span class="domain-url-text">${shortSafeUrl}</span>
            <button class="copy-url-btn" data-url="${safeUrl}" title="Copy full URL">Copy</button>
          </li>
        `;
      })
      .join('');
    const detailsHtml = domainUrls.length > 0
      ? `
      <details class="domain-details">
        <summary>${urlListTitle} (${domainUrls.length})</summary>
        <ul class="domain-url-list">${urlItems}</ul>
      </details>
    `
      : '';
    
    const domainItem = document.createElement('div');
    domainItem.className = 'domain-item';
    domainItem.dataset.domain = domain;
    domainItem.dataset.index = index;
    
    // Create group select options with placeholder
    const groupOptions = [
      `<option value="">Select group...</option>`,
      ...groups.map(g => {
        const selected = (defaultGroupId && g.id === defaultGroupId) ? 'selected' : '';
        return `<option value="${g.id}" ${selected}>${g.name}</option>`;
      })
    ].join('');
    
    domainItem.innerHTML = `
      <div class="domain-header">
        <div class="domain-name">${domain} <span class="domain-hit-count" title="Number of requests">(${domainObj.count || 0})</span></div>
        <div class="domain-controls">
          <select class="group-select" data-domain="${domain}" data-source="${source}">
            ${groupOptions}
          </select>
          <button class="btn btn-primary add-domain-btn" data-domain="${domain}" data-source="${source}">➕ Add</button>
        </div>
      </div>
      ${detailsHtml}
    `;
    
    domainsList.appendChild(domainItem);
  });
  
  // Add event listeners for "Add" buttons
  document.querySelectorAll(`#${listId} .add-domain-btn`).forEach(btn => {
    btn.addEventListener('click', handleAddDomain);
  });

  // Add event listeners for URL copy buttons
  document.querySelectorAll(`#${listId} .copy-url-btn`).forEach(btn => {
    btn.addEventListener('click', handleCopyUrl);
  });
}

/**
 * Copy URL from details list
 */
async function handleCopyUrl(event) {
  event.preventDefault();
  event.stopPropagation();

  const btn = event.currentTarget;
  const url = btn.dataset.url;
  if (!url) return;

  try {
    await navigator.clipboard.writeText(url);
    const originalText = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => {
      btn.textContent = originalText;
    }, 1000);
  } catch (error) {
    console.error('[QuickTrickle Popup] Failed to copy URL:', error);
  }
}

/**
 * Handle add single domain
 */
async function handleAddDomain(event) {
  const btn = event.target;
  const domain = btn.dataset.domain;
  const source = btn.dataset.source || 'blocked';
  const selectEl = document.querySelector(`.group-select[data-domain="${domain}"][data-source="${source}"]`);
  const groupId = selectEl.value;
  
  if (!groupId) {
    alert('Please select a group');
    return;
  }
  
  try {
    btn.disabled = true;
    btn.textContent = '⏳';
    
    // Find group with rules
    const group = groups.find(g => g.id === groupId);
    if (!group) {
      alert('Group not found');
      btn.disabled = false;
      btn.textContent = '➕ Add';
      return;
    }
    
    // Check if domain already exists in rules
    const existingRules = new Set(
      (group.rules || []).map(rule => rule.rule).filter(r => r)
    );
    
    if (existingRules.has(domain)) {
      console.log('[QuickTrickle Popup] Domain already exists in group:', domain);
      btn.textContent = '✓ Exists';
      btn.classList.remove('btn-primary');
      btn.classList.add('btn-success');
      
      // Remove from list after 1 second
      setTimeout(() => {
        removeDomainFromList(domain, source);
      }, 1000);
      return;
    }
    
    // Add domain via background
    await addDomainToAPI(domain, group.id);
    
    // Remove domain from list
    removeDomainFromList(domain, source);
    
    btn.textContent = '✓';
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-success');
    
    // Schedule reload (will execute when popup closes)
    needsReload = true;
    
    // Trigger reload immediately through background
    setTimeout(() => {
      chrome.runtime.sendMessage({
        type: 'reloadTab',
        tabId: currentTab.id,
        checkSetting: true
      });
    }, 100);
    
  } catch (error) {
    console.error('[QuickTrickle Popup] Error adding domain:', error);
    btn.disabled = false;
    btn.textContent = '❌';
    alert('Error adding domain: ' + error.message);
  }
}

/**
 * Handle "Add all" button for source list
 */
async function handleAddAllForSource(source) {
  const isBlocked = source === 'blocked';
  const selectEl = document.getElementById(isBlocked ? 'addAllGroupSelect' : 'addAllLoadedGroupSelect');
  const groupId = selectEl.value;
  
  if (!groupId) {
    alert('Please select a group');
    return;
  }
  
  const group = groups.find(g => g.id === groupId);
  if (!group) {
    alert('Group not found');
    return;
  }
  
  // Get existing rules in group
  const existingRules = new Set(
    (group.rules || []).map(rule => rule.rule).filter(r => r)
  );
  
  const btn = document.getElementById(isBlocked ? 'addAllBtn' : 'addAllLoadedBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Adding...';
  
  let successCount = 0;
  let skippedCount = 0;
  let errorCount = 0;
  
  const sourceDomains = isBlocked ? blockedDomains : loadedDomains;

  for (const domainObj of sourceDomains) {
    const domain = domainObj.domain;
    
    // Check if domain already exists
    if (existingRules.has(domain)) {
      console.log('[QuickTrickle Popup] Domain already exists, skipping:', domain);
      removeDomainFromList(domain, source);
      skippedCount++;
      continue;
    }
    
    try {
      await addDomainToAPI(domain, group.id);
      removeDomainFromList(domain, source);
      existingRules.add(domain);
      successCount++;
    } catch (error) {
      console.error('[QuickTrickle Popup] Error adding domain:', domain, error);
      errorCount++;
    }
  }
  
  btn.disabled = false;
  
  let statusText = `✓ Added: ${successCount}`;
  if (skippedCount > 0) {
    statusText += ` | Skipped: ${skippedCount}`;
  }
  
  btn.textContent = statusText;
  
  if (errorCount > 0) {
    alert(`Added: ${successCount}\nSkipped (already exists): ${skippedCount}\nErrors: ${errorCount}`);
  } else if (skippedCount > 0) {
    alert(`Added: ${successCount}\nSkipped (already exists): ${skippedCount}`);
  }
  
  // Trigger reload if domains were added
  if (successCount > 0) {
    needsReload = true;
    
    // Trigger reload immediately through background
    setTimeout(() => {
      chrome.runtime.sendMessage({
        type: 'reloadTab',
        tabId: currentTab.id,
        checkSetting: true
      });
    }, 100);
  }
  
  setTimeout(() => {
    btn.textContent = '➕ Add all';
  }, 3000);
}

async function handleAddAllBlocked() {
  await handleAddAllForSource('blocked');
}

async function handleAddAllLoaded() {
  await handleAddAllForSource('loaded');
}

/**
 * Add domain via API
 */
async function addDomainToAPI(domain, groupId) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({
      type: 'ADD_DOMAIN',
      domain: domain,
      groupId: groupId
    }, (response) => {
      if (response && response.success) {
        resolve();
      } else {
        reject(new Error(response?.error || 'Unknown error'));
      }
    });
  });
}

/**
 * Remove domain from list
 */
function removeDomainFromList(domain, source) {
  const listId = source === 'blocked' ? 'domainsList' : 'loadedDomainsList';
  const domainItem = document.querySelector(`#${listId} .domain-item[data-domain="${domain}"]`);
  if (domainItem) {
    domainItem.remove();
  }
  
  if (source === 'blocked') {
    blockedDomains = blockedDomains.filter(d => d.domain !== domain);
    blockedDomains = sortDomainsByCount(blockedDomains);
  } else {
    loadedDomains = loadedDomains.filter(d => d.domain !== domain);
    loadedDomains = sortDomainsByCount(loadedDomains);
  }

  updateTabCounters();
  renderActiveTab();
}

/**
 * Setup event listeners
 */
function setupEventListeners() {
  // Settings button
  document.getElementById('settingsBtn').addEventListener('click', openSettingsPage);
  
  // Tabs
  document.getElementById('tabBlocked').addEventListener('click', () => {
    activeTabName = 'blocked';
    renderActiveTab();
  });

  document.getElementById('tabLoaded').addEventListener('click', () => {
    activeTabName = 'loaded';
    renderActiveTab();
  });

  // "Add all" buttons
  document.getElementById('addAllBtn').addEventListener('click', handleAddAllBlocked);
  document.getElementById('addAllLoadedBtn').addEventListener('click', handleAddAllLoaded);
}

/**
 * Open settings page with fallback
 */
async function openSettingsPage() {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL('src/settings/settings.html') });
  } catch (error) {
    console.warn('[QuickTrickle Popup] tabs.create failed, fallback to openOptionsPage:', error);
    try {
      await chrome.runtime.openOptionsPage();
    } catch (fallbackError) {
      console.error('[QuickTrickle Popup] Failed to open settings page:', fallbackError);
      alert('Failed to open settings page');
    }
  }
}

console.log('[QuickTrickle Popup] Script loaded');
