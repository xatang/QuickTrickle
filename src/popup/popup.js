/**
 * QuickTrickle Popup Script
 */

import { filterSubdomains } from '../utils/helpers.js';

let currentTab = null;
let errorDomains = [];
let groups = [];
let needsReload = false; // Flag to track if reload is needed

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
    
    // Load blocked domains
    await loadBlockedDomains();
    
  } catch (error) {
    console.error('[QuickTrickle Popup] Error initializing popup:', error);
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
    
    // Update "Add all" select
    const addAllSelect = document.getElementById('addAllGroupSelect');
    addAllSelect.innerHTML = '<option value="">Select group...</option>';
    
    groups.forEach(group => {
      const option = document.createElement('option');
      option.value = group.id;
      option.textContent = group.name;
      
      if (group.id === defaultGroupId) {
        option.selected = true;
      }
      
      addAllSelect.appendChild(option);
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
      console.log('[QuickTrickle Popup] Filtered domains:', filteredDomains);
      
      errorDomains = filteredDomains;
      displayDomains(filteredDomains);
    } else {
      showEmptyState();
    }
    
  } catch (error) {
    console.error('[QuickTrickle Popup] Error loading blocked domains:', error);
    showEmptyState();
  }
}

/**
 * Display domains in UI
 */
async function displayDomains(domains) {
  const domainsList = document.getElementById('domainsList');
  const blockedSection = document.getElementById('blockedDomainsSection');
  const emptyState = document.getElementById('emptyState');
  const blockedCount = document.getElementById('blockedCount');
  
  domainsList.innerHTML = '';
  
  if (domains.length === 0) {
    showEmptyState();
    return;
  }
  
  // Get default group from settings
  const settings = await chrome.storage.local.get(['defaultGroup']);
  const defaultGroupId = settings.defaultGroup || '';
  
  // Show section
  blockedSection.classList.remove('hidden');
  emptyState.classList.add('hidden');
  blockedCount.textContent = domains.length;
  
  domains.forEach((domainObj, index) => {
    const domain = domainObj.domain;
    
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
        <div class="domain-name">${domain}</div>
        <div class="domain-controls">
          <select class="group-select" data-domain="${domain}">
            ${groupOptions}
          </select>
          <button class="btn btn-primary add-domain-btn" data-domain="${domain}">➕ Add</button>
        </div>
      </div>
    `;
    
    domainsList.appendChild(domainItem);
  });
  
  // Add event listeners for "Add" buttons
  document.querySelectorAll('.add-domain-btn').forEach(btn => {
    btn.addEventListener('click', handleAddDomain);
  });
}

/**
 * Show empty state
 */
function showEmptyState() {
  document.getElementById('blockedDomainsSection').classList.add('hidden');
  document.getElementById('emptyState').classList.remove('hidden');
}

/**
 * Handle add single domain
 */
async function handleAddDomain(event) {
  const btn = event.target;
  const domain = btn.dataset.domain;
  const selectEl = document.querySelector(`.group-select[data-domain="${domain}"]`);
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
        removeDomainFromList(domain);
      }, 1000);
      return;
    }
    
    // Add domain via background
    await addDomainToAPI(domain, group.id);
    
    // Remove domain from list
    removeDomainFromList(domain);
    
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
 * Handle "Add all" button
 */
async function handleAddAll() {
  const selectEl = document.getElementById('addAllGroupSelect');
  const groupId = selectEl.value;
  
  if (!groupId) {
    alert('Please select a group to add all domains');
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
  
  const btn = document.getElementById('addAllBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Adding...';
  
  let successCount = 0;
  let skippedCount = 0;
  let errorCount = 0;
  
  for (const domainObj of errorDomains) {
    const domain = domainObj.domain;
    
    // Check if domain already exists
    if (existingRules.has(domain)) {
      console.log('[QuickTrickle Popup] Domain already exists, skipping:', domain);
      removeDomainFromList(domain);
      skippedCount++;
      continue;
    }
    
    try {
      await addDomainToAPI(domain, group.id);
      removeDomainFromList(domain);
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
function removeDomainFromList(domain) {
  const domainItem = document.querySelector(`.domain-item[data-domain="${domain}"]`);
  if (domainItem) {
    domainItem.remove();
  }
  
  // Remove from array
  errorDomains = errorDomains.filter(d => d.domain !== domain);
  
  // Update counter
  document.getElementById('blockedCount').textContent = errorDomains.length;
  
  // Show empty state if all domains removed
  if (errorDomains.length === 0) {
    showEmptyState();
  }
}

/**
 * Setup event listeners
 */
function setupEventListeners() {
  // Settings button
  document.getElementById('settingsBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/settings/settings.html') });
  });
  
  // "Add all" button
  document.getElementById('addAllBtn').addEventListener('click', handleAddAll);
}

console.log('[QuickTrickle Popup] Script loaded');
