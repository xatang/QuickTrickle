/**
 * QuickTrickle Popup Script
 */

import { filterSubdomains, getBaseDomain, findMatchingGroupRule } from '../utils/helpers.js';
import { connectDnsJournal } from '../utils/apiClient.js';

const MAX_JOURNAL_ENTRIES = 1000;
const MAX_JOURNAL_RENDER = 150;
const PLUS_ICON_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>';

let currentTab = null;
let blockedDomains = [];
let loadedDomains = [];
let groups = [];
let apiBase = 'http://my.keenetic.net:8080/api/v1';
let defaultGroupId = '';
let needsReload = false; // Flag to track if reload is needed
let activeTabName = 'blocked';

// Filters for Blocked / Loaded tabs
let hideRoutedBlocked = false;
let hideRoutedLoaded = false;

// DNS Journal state
let journalEntries = [];
const journalByBaseDomain = new Map(); // baseDomain -> latest entry
let journalStream = null;
let journalStatus = 'connecting';
let journalStatusMsg = '';
let journalPaused = false;
let journalSearchQuery = '';
let journalFilterMode = 'all';
let journalClientFilter = 'all'; // 'all' | 'this_pc' | '<ip>'
let myClientIp = '';
let journalRenderTimer = null;

function sortDomainsByCount(domains) {
  return [...domains].sort((a, b) => (b.count || 0) - (a.count || 0));
}

function getTotalHits(domains) {
  return domains.reduce((sum, d) => sum + (d.count || 0), 0);
}

function escapeHtml(value) {
  return String(value ?? '')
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

function formatTime(tsMs) {
  if (!tsMs) return '--:--:--';
  const d = new Date(tsMs);
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function stripClientPort(client) {
  if (!client) return '';
  // IPv6 [::1]:12345 or IPv4 10.0.0.10:54321
  if (client.startsWith('[')) {
    const end = client.indexOf(']');
    return end > 0 ? client.slice(1, end) : client;
  }
  const lastColon = client.lastIndexOf(':');
  return lastColon > 0 ? client.slice(0, lastColon) : client;
}

/**
 * Determine routing status for a domain (or journal entry).
 * Prefers MagiTrickle's real match from DNS Journal (includes subscriptions),
 * falls back to local matching against loaded groups/rules (covers DNS-cached domains
 * and rules added during this popup session).
 */
function getDomainRouteInfo(domain, entryOverride = null) {
  const entry = entryOverride || journalByBaseDomain.get(getBaseDomain(domain));
  if (entry && Array.isArray(entry.matches) && entry.matches.length > 0) {
    return entry.matches[0];
  }
  return findMatchingGroupRule(domain, groups);
}

function renderRouteBadgeHtml(routeInfo) {
  if (routeInfo) {
    const label = escapeHtml(routeInfo.name || routeInfo.id || 'Routed');
    const ruleDetail = routeInfo.rule
      ? `${routeInfo.ruleType || 'rule'}: ${routeInfo.rule}`
      : (routeInfo.kind || 'matched');
    const title = escapeHtml(`Routed via ${routeInfo.name || routeInfo.id} (${ruleDetail})`);
    return `<span class="route-badge route-badge-routed" title="${title}">● ${label}</span>`;
  }
  return `<span class="route-badge route-badge-direct" title="Not matched by any enabled rule (Direct)">Direct</span>`;
}

function renderDnsDiagHtml(entry) {
  if (!entry) return '';
  const rcode = entry.rcode || 'UNKNOWN';
  const rcodeClass = rcode === 'NOERROR' ? 'dns-rcode-ok' : 'dns-rcode-err';
  const answers = Array.isArray(entry.answers) ? entry.answers : [];
  const values = Array.from(new Set(answers.map(a => a.value).filter(Boolean)));
  let answerText = 'no records';
  if (values.length > 0) {
    const shown = values.slice(0, 3).join(', ');
    answerText = values.length > 3 ? `${shown} (+${values.length - 3})` : shown;
  }
  return `
    <div class="dns-diag">
      <span class="dns-rcode ${rcodeClass}">${escapeHtml(rcode)}</span>
      <span class="dns-answers">${escapeHtml(entry.type || 'A')} → ${escapeHtml(answerText)}</span>
    </div>
  `;
}

document.addEventListener('DOMContentLoaded', async () => {
  console.log('[QuickTrickle Popup] Popup loaded');

  // Setup UI listeners first so Settings can always be opened,
  // even if API requests are slow/unavailable
  setupEventListeners();

  try {
    const settings = await chrome.storage.local.get(['apiBase', 'defaultGroup', 'myClientIp', 'journalClientFilter']);
    apiBase = settings.apiBase || 'http://my.keenetic.net:8080/api/v1';
    defaultGroupId = settings.defaultGroup || '';
    myClientIp = settings.myClientIp || '';
    journalClientFilter = settings.journalClientFilter || 'all';

    // Get current tab
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tabs[0];

    // Start DNS journal SSE stream while popup is open
    startJournalStream();

    // Load groups and tab domains
    await loadGroups();
    await Promise.all([loadBlockedDomains(), loadLoadedDomains()]);
    updateTabCounters();
    renderActiveTab();
  } catch (error) {
    console.error('[QuickTrickle Popup] Error initializing popup:', error);
    renderActiveTab();
  }
});

function cleanupPopup() {
  if (journalStream) {
    journalStream.close();
    journalStream = null;
  }
  if (journalRenderTimer) {
    clearTimeout(journalRenderTimer);
    journalRenderTimer = null;
  }
  if (needsReload && currentTab && currentTab.id) {
    chrome.runtime.sendMessage({
      type: 'reloadTab',
      tabId: currentTab.id,
      checkSetting: true
    }).catch(err => {
      console.error('[QuickTrickle Popup] Error sending reload message:', err);
    });
    needsReload = false;
  }
}

window.addEventListener('pagehide', cleanupPopup);
window.addEventListener('unload', cleanupPopup);

/**
 * Start or restart the DNS Journal SSE stream
 */
function startJournalStream() {
  if (journalStream) {
    journalStream.close();
    journalStream = null;
  }

  journalStream = connectDnsJournal(apiBase, {
    onStatus: (status, message) => {
      journalStatus = status;
      journalStatusMsg = message || '';
      updateJournalStatusUi();
    },
    onHello: (info) => {
      if (!info.resumed) {
        journalEntries = [];
        journalByBaseDomain.clear();
      }
      scheduleJournalRender();
    },
    onEntry: (entry) => {
      if (!entry || !entry.name) return;

      // Always keep baseDomain lookup fresh for Blocked/Loaded badges & DNS diagnostics
      const baseDomain = getBaseDomain(entry.name);
      if (baseDomain) {
        journalByBaseDomain.set(baseDomain, entry);
      }

      if (!journalPaused) {
        journalEntries.push(entry);
        if (journalEntries.length > MAX_JOURNAL_ENTRIES) {
          journalEntries.splice(0, journalEntries.length - MAX_JOURNAL_ENTRIES);
        }
      }

      scheduleJournalRender();
    }
  });
}

function scheduleJournalRender() {
  if (journalRenderTimer) return;
  journalRenderTimer = setTimeout(() => {
    journalRenderTimer = null;
    detectMyClientIp();
    updateJournalClientSelect();
    updateTabCounters();
    renderActiveTab();
  }, 150);
}

/**
 * Auto-detect this machine's LAN IP by correlating current tab domains with DNS journal entries
 */
function detectMyClientIp() {
  const tabBaseDomains = new Set();
  for (const d of blockedDomains) tabBaseDomains.add(getBaseDomain(d.domain));
  for (const d of loadedDomains) tabBaseDomains.add(getBaseDomain(d.domain));
  if (tabBaseDomains.size === 0 || journalEntries.length === 0) return;

  const scores = new Map();
  const startIdx = Math.max(0, journalEntries.length - 400);
  for (let i = journalEntries.length - 1; i >= startIdx; i--) {
    const entry = journalEntries[i];
    const ip = stripClientPort(entry.client);
    if (!ip) continue;
    const base = getBaseDomain(entry.name);
    if (tabBaseDomains.has(base)) {
      scores.set(ip, (scores.get(ip) || 0) + 1);
    }
  }

  let bestIp = '';
  let bestScore = 0;
  for (const [ip, score] of scores.entries()) {
    if (score > bestScore) {
      bestScore = score;
      bestIp = ip;
    }
  }

  if (bestIp && bestIp !== myClientIp) {
    myClientIp = bestIp;
    chrome.storage.local.set({ myClientIp }).catch(() => {});
  }
}

/**
 * Populate the client IP filter dropdown from observed journal entries
 */
function updateJournalClientSelect() {
  const selectEl = document.getElementById('journalClientSelect');
  if (!selectEl) return;

  const counts = new Map();
  for (const entry of journalEntries) {
    const ip = stripClientPort(entry.client);
    if (ip) counts.set(ip, (counts.get(ip) || 0) + 1);
  }

  const sortedIps = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([ip]) => ip);

  if (myClientIp && !sortedIps.includes(myClientIp)) {
    sortedIps.unshift(myClientIp);
  }

  const options = [];
  options.push(`<option value="all"${journalClientFilter === 'all' ? ' selected' : ''}>All clients</option>`);
  if (myClientIp) {
    options.push(`<option value="this_pc"${journalClientFilter === 'this_pc' ? ' selected' : ''}>This PC (${escapeHtml(myClientIp)})</option>`);
  }
  for (const ip of sortedIps) {
    if (ip === myClientIp) continue;
    const selected = journalClientFilter === ip ? ' selected' : '';
    options.push(`<option value="${escapeHtml(ip)}"${selected}>${escapeHtml(ip)}</option>`);
  }

  selectEl.innerHTML = options.join('');
}

function updateJournalStatusUi() {
  const dot = document.getElementById('journalStatusDot');
  const banner = document.getElementById('journalBanner');
  const bannerText = document.getElementById('journalBannerText');
  const retryBtn = document.getElementById('journalRetryBtn');

  if (dot) {
    dot.className = `status-dot status-${journalStatus}`;
    dot.title = journalStatusMsg ? `DNS Journal: ${journalStatusMsg}` : `DNS Journal: ${journalStatus}`;
  }

  if (!banner || !bannerText || !retryBtn) return;

  if (journalStatus === 'live' || journalStatus === 'connecting') {
    banner.classList.add('hidden');
    retryBtn.classList.add('hidden');
  } else {
    banner.classList.remove('hidden');
    bannerText.textContent = journalStatusMsg || `DNS Journal: ${journalStatus}`;
    const canRetry = journalStatus === 'busy' || journalStatus === 'error' || journalStatus === 'closed';
    retryBtn.classList.toggle('hidden', !canRetry);
  }
}

/**
 * Load groups from API
 */
async function loadGroups() {
  try {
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
  const selectIds = ['addAllGroupSelect', 'addAllLoadedGroupSelect', 'journalTargetGroupSelect'];
  selectIds.forEach(id => {
    const selectEl = document.getElementById(id);
    if (!selectEl) return;
    const prevValue = selectEl.value;
    selectEl.innerHTML = '<option value="">Select group...</option>';

    groups.forEach(group => {
      const option = document.createElement('option');
      option.value = group.id;
      option.textContent = group.name;
      if ((prevValue && group.id === prevValue) || (!prevValue && group.id === defaultGroupId)) {
        option.selected = true;
      }
      selectEl.appendChild(option);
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

    if (response && response.success && response.errorDomains && response.errorDomains.length > 0) {
      const filteredDomains = filterSubdomains(response.errorDomains);
      blockedDomains = sortDomainsByCount(filteredDomains);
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

    if (response && response.success && response.loadedDomains && response.loadedDomains.length > 0) {
      const filteredDomains = filterSubdomains(response.loadedDomains);
      loadedDomains = sortDomainsByCount(filteredDomains);
    } else {
      loadedDomains = [];
    }
  } catch (error) {
    console.error('[QuickTrickle Popup] Error loading loaded domains:', error);
    loadedDomains = [];
  }
}

function getVisibleDomains(source) {
  const domains = source === 'blocked' ? blockedDomains : loadedDomains;
  const hideRouted = source === 'blocked' ? hideRoutedBlocked : hideRoutedLoaded;
  if (!hideRouted) return domains;
  return domains.filter(d => !getDomainRouteInfo(d.domain));
}

/**
 * Update tab counters
 */
function updateTabCounters() {
  document.getElementById('tabBlockedCount').textContent = blockedDomains.length;
  document.getElementById('tabLoadedCount').textContent = loadedDomains.length;
  document.getElementById('tabJournalCount').textContent = journalEntries.length;
  document.getElementById('blockedHits').textContent = getTotalHits(blockedDomains);
  document.getElementById('loadedHits').textContent = getTotalHits(loadedDomains);
}

/**
 * Render currently active tab
 */
function renderActiveTab() {
  const isBlockedTab = activeTabName === 'blocked';
  const isLoadedTab = activeTabName === 'loaded';
  const isJournalTab = activeTabName === 'journal';

  const blockedSection = document.getElementById('blockedDomainsSection');
  const loadedSection = document.getElementById('loadedDomainsSection');
  const journalSection = document.getElementById('journalSection');
  const emptyState = document.getElementById('emptyState');
  const emptyStateText = document.querySelector('.empty-state-text');

  document.getElementById('tabBlocked').classList.toggle('active', isBlockedTab);
  document.getElementById('tabLoaded').classList.toggle('active', isLoadedTab);
  document.getElementById('tabJournal').classList.toggle('active', isJournalTab);

  blockedSection.classList.add('hidden');
  loadedSection.classList.add('hidden');
  journalSection.classList.add('hidden');
  emptyState.classList.add('hidden');

  if (isJournalTab) {
    journalSection.classList.remove('hidden');
    updateJournalStatusUi();
    renderJournalList();
    return;
  }

  const allDomains = isBlockedTab ? blockedDomains : loadedDomains;
  const visibleDomains = getVisibleDomains(activeTabName);

  if (allDomains.length === 0) {
    emptyState.classList.remove('hidden');
    emptyStateText.textContent = isBlockedTab ? 'No blocked domains' : 'No loaded domains';
    return;
  }

  if (isBlockedTab) {
    blockedSection.classList.remove('hidden');
  } else {
    loadedSection.classList.remove('hidden');
  }

  displayDomains(visibleDomains, activeTabName);
}

/**
 * Display domains in Blocked / Loaded UI
 */
function displayDomains(domains, source) {
  const isBlocked = source === 'blocked';
  const listId = isBlocked ? 'domainsList' : 'loadedDomainsList';
  const countId = isBlocked ? 'blockedCount' : 'loadedCount';
  const domainsList = document.getElementById(listId);
  const countEl = document.getElementById(countId);

  domainsList.innerHTML = '';
  countEl.textContent = domains.length;

  if (domains.length === 0) {
    domainsList.innerHTML = '<div class="empty-state" style="padding: 20px 10px;"><div class="empty-state-text">All domains on this tab are already routed</div></div>';
    return;
  }

  domains.forEach((domainObj, index) => {
    const domain = domainObj.domain;
    const safeDomain = escapeHtml(domain);
    const routeInfo = getDomainRouteInfo(domain);
    const journalEntry = journalByBaseDomain.get(getBaseDomain(domain));
    const dnsDiagHtml = renderDnsDiagHtml(journalEntry);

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

    const detailsSummary = domainUrls.length > 0
      ? `${urlListTitle} (${domainUrls.length})${journalEntry ? ' • DNS' : ''}`
      : (journalEntry ? 'DNS info' : '');

    const detailsHtml = detailsSummary
      ? `
      <details class="domain-details">
        <summary>${detailsSummary}</summary>
        ${dnsDiagHtml}
        ${urlItems ? `<ul class="domain-url-list">${urlItems}</ul>` : ''}
      </details>
    `
      : '';

    const domainItem = document.createElement('div');
    domainItem.className = 'domain-item';
    domainItem.dataset.domain = domain;
    domainItem.dataset.index = index;

    const groupOptions = [
      `<option value="">Select group...</option>`,
      ...groups.map(g => {
        const selected = (defaultGroupId && g.id === defaultGroupId) ? 'selected' : '';
        return `<option value="${escapeHtml(g.id)}" ${selected}>${escapeHtml(g.name)}</option>`;
      })
    ].join('');

    domainItem.innerHTML = `
      <div class="domain-header">
        <div class="domain-name">
          <div class="domain-title-row">
            <span>${safeDomain}</span>
            <span class="domain-hit-count" title="Number of requests">(${domainObj.count || 0})</span>
            ${renderRouteBadgeHtml(routeInfo)}
          </div>
        </div>
        <div class="domain-controls">
          <select class="group-select" data-domain="${safeDomain}" data-source="${source}">
            ${groupOptions}
          </select>
          <button class="btn btn-primary add-domain-btn" data-domain="${safeDomain}" data-source="${source}">${PLUS_ICON_SVG}<span>Add</span></button>
        </div>
      </div>
      ${detailsHtml}
    `;

    domainsList.appendChild(domainItem);
  });

  document.querySelectorAll(`#${listId} .add-domain-btn`).forEach(btn => {
    btn.addEventListener('click', handleAddDomain);
  });

  document.querySelectorAll(`#${listId} .copy-url-btn`).forEach(btn => {
    btn.addEventListener('click', handleCopyUrl);
  });
}

/**
 * Render DNS Journal tab
 */
function renderJournalList() {
  const listEl = document.getElementById('journalList');
  const shownInfoEl = document.getElementById('journalShownInfo');
  if (!listEl || !shownInfoEl) return;

  const query = journalSearchQuery.trim().toLowerCase();
  const activeClientIp = journalClientFilter === 'this_pc'
    ? myClientIp
    : (journalClientFilter !== 'all' ? journalClientFilter : '');
  const filtered = [];

  // Iterate newest -> oldest
  for (let i = journalEntries.length - 1; i >= 0; i--) {
    const entry = journalEntries[i];
    const clientIp = stripClientPort(entry.client);

    if (activeClientIp && clientIp !== activeClientIp) continue;

    const routeInfo = getDomainRouteInfo(entry.name, entry);
    const isRouted = Boolean(routeInfo);

    if (journalFilterMode === 'direct' && isRouted) continue;
    if (journalFilterMode === 'routed' && !isRouted) continue;

    if (query) {
      const groupName = (routeInfo?.name || '').toLowerCase();
      const answersStr = (entry.answers || []).map(a => a.value).join(' ').toLowerCase();
      const haystack = `${entry.name.toLowerCase()} ${clientIp.toLowerCase()} ${groupName} ${answersStr}`;
      if (!haystack.includes(query)) continue;
    }

    filtered.push({ entry, routeInfo });
    if (filtered.length >= MAX_JOURNAL_RENDER) break;
  }

  shownInfoEl.textContent = filtered.length >= MAX_JOURNAL_RENDER
    ? `${MAX_JOURNAL_RENDER}+ / ${journalEntries.length}`
    : `${filtered.length} / ${journalEntries.length}`;

  listEl.innerHTML = '';

  if (filtered.length === 0) {
    const msg = journalEntries.length === 0
      ? (journalStatus === 'connecting' ? 'Connecting to DNS journal...' : 'No DNS queries yet')
      : 'No matching DNS queries';
    listEl.innerHTML = `<div class="empty-state" style="padding: 24px 10px;"><div class="empty-state-text">${escapeHtml(msg)}</div></div>`;
    return;
  }

  const fragment = document.createDocumentFragment();

  for (const { entry, routeInfo } of filtered) {
    const baseDomain = getBaseDomain(entry.name);
    const safeName = escapeHtml(entry.name);
    const safeBase = escapeHtml(baseDomain);
    const clientIp = escapeHtml(stripClientPort(entry.client));
    const timeStr = escapeHtml(formatTime(entry.time));
    const qtype = escapeHtml(entry.type || 'A');

    const item = document.createElement('div');
    item.className = 'journal-item';

    const addBtnHtml = !routeInfo && baseDomain && !/^\d+\.\d+\.\d+\.\d+$/.test(baseDomain)
      ? `<button class="btn btn-primary btn-xs journal-add-btn" data-domain="${safeBase}" title="Add ${safeBase} (namespace) to selected group">${PLUS_ICON_SVG}</button>`
      : '';

    item.innerHTML = `
      <div class="journal-row">
        <div class="journal-main">
          <div class="journal-domain">${safeName}</div>
          <div class="journal-sub">
            <span>${timeStr}</span>
            <span class="journal-client-ip" data-ip="${clientIp}" title="Click to filter by ${clientIp}">${clientIp}</span>
            <span class="journal-qtype">${qtype}</span>
            ${renderRouteBadgeHtml(routeInfo)}
          </div>
        </div>
        <div class="journal-actions">
          ${addBtnHtml}
        </div>
      </div>
      <details class="domain-details">
        <summary>Details (${escapeHtml(entry.rcode || 'OK')} • ${(entry.answers || []).length} ans)</summary>
        ${renderDnsDiagHtml(entry)}
      </details>
    `;

    fragment.appendChild(item);
  }

  listEl.appendChild(fragment);

  listEl.querySelectorAll('.journal-add-btn').forEach(btn => {
    btn.addEventListener('click', handleJournalAddDomain);
  });

  listEl.querySelectorAll('.journal-client-ip').forEach(el => {
    el.addEventListener('click', () => {
      const ip = el.dataset.ip;
      if (!ip) return;
      const targetVal = ip === myClientIp ? 'this_pc' : ip;
      journalClientFilter = journalClientFilter === targetVal ? 'all' : targetVal;
      chrome.storage.local.set({ journalClientFilter }).catch(() => {});
      updateJournalClientSelect();
      renderJournalList();
    });
  });
}

/**
 * Quick-add a domain from the Journal tab
 */
async function handleJournalAddDomain(event) {
  const btn = event.currentTarget;
  const domain = btn.dataset.domain;
  const selectEl = document.getElementById('journalTargetGroupSelect');
  const groupId = selectEl?.value || defaultGroupId;

  if (!groupId) {
    alert('Please select a target group above the journal list');
    return;
  }

  const group = groups.find(g => g.id === groupId);
  if (!group) {
    alert('Group not found');
    return;
  }

  try {
    btn.disabled = true;
    btn.textContent = '⏳';

    await addDomainToAPI(domain, group.id);
    recordAddedRuleLocally(group, domain);

    btn.textContent = '✓';
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-success');

    setTimeout(() => {
      renderActiveTab();
    }, 400);
  } catch (error) {
    console.error('[QuickTrickle Popup] Error adding journal domain:', error);
    btn.disabled = false;
    btn.textContent = '❌';
    alert('Error adding domain: ' + error.message);
  }
}

/**
 * Record newly added rule in memory so badges update immediately
 */
function recordAddedRuleLocally(group, domain) {
  if (!group) return;
  if (!Array.isArray(group.rules)) {
    group.rules = [];
  }
  const exists = group.rules.some(r => r.rule === domain && (r.type || 'namespace') === 'namespace');
  if (!exists) {
    group.rules.push({
      type: 'namespace',
      rule: domain,
      enable: true
    });
  }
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
  const btn = event.currentTarget;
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

    const group = groups.find(g => g.id === groupId);
    if (!group) {
      alert('Group not found');
      btn.disabled = false;
      btn.innerHTML = `${PLUS_ICON_SVG}<span>Add</span>`;
      return;
    }

    const existingRules = new Set(
      (group.rules || []).map(rule => rule.rule).filter(r => r)
    );

    if (existingRules.has(domain)) {
      btn.textContent = '✓ Exists';
      btn.classList.remove('btn-primary');
      btn.classList.add('btn-success');

      setTimeout(() => {
        removeDomainFromList(domain, source);
      }, 1000);
      return;
    }

    await addDomainToAPI(domain, group.id);
    recordAddedRuleLocally(group, domain);
    removeDomainFromList(domain, source);

    btn.textContent = '✓';
    btn.classList.remove('btn-primary');
    btn.classList.add('btn-success');

    needsReload = true;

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

  const existingRules = new Set(
    (group.rules || []).map(rule => rule.rule).filter(r => r)
  );

  const btn = document.getElementById(isBlocked ? 'addAllBtn' : 'addAllLoadedBtn');
  btn.disabled = true;
  btn.textContent = '⏳ Adding...';

  let successCount = 0;
  let skippedCount = 0;
  let errorCount = 0;

  const sourceDomains = [...getVisibleDomains(source)];

  for (const domainObj of sourceDomains) {
    const domain = domainObj.domain;

    if (existingRules.has(domain)) {
      removeDomainFromList(domain, source);
      skippedCount++;
      continue;
    }

    try {
      await addDomainToAPI(domain, group.id);
      recordAddedRuleLocally(group, domain);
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

  if (successCount > 0) {
    needsReload = true;

    setTimeout(() => {
      chrome.runtime.sendMessage({
        type: 'reloadTab',
        tabId: currentTab.id,
        checkSetting: true
      });
    }, 100);
  }

  setTimeout(() => {
    btn.innerHTML = `${PLUS_ICON_SVG}<span>Add all</span>`;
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

  document.getElementById('tabJournal').addEventListener('click', () => {
    activeTabName = 'journal';
    renderActiveTab();
  });

  // Hide routed toggles
  document.getElementById('hideRoutedBlocked').addEventListener('change', (e) => {
    hideRoutedBlocked = e.target.checked;
    renderActiveTab();
  });

  document.getElementById('hideRoutedLoaded').addEventListener('change', (e) => {
    hideRoutedLoaded = e.target.checked;
    renderActiveTab();
  });

  // "Add all" buttons
  document.getElementById('addAllBtn').addEventListener('click', handleAddAllBlocked);
  document.getElementById('addAllLoadedBtn').addEventListener('click', handleAddAllLoaded);

  // Journal controls
  document.getElementById('journalSearch').addEventListener('input', (e) => {
    journalSearchQuery = e.target.value;
    if (activeTabName === 'journal') renderJournalList();
  });

  document.getElementById('journalFilterMode').addEventListener('change', (e) => {
    journalFilterMode = e.target.value;
    if (activeTabName === 'journal') renderJournalList();
  });

  document.getElementById('journalClientSelect').addEventListener('change', (e) => {
    journalClientFilter = e.target.value || 'all';
    chrome.storage.local.set({ journalClientFilter }).catch(() => {});
    if (activeTabName === 'journal') renderJournalList();
  });

  document.getElementById('journalPauseBtn').addEventListener('click', () => {
    journalPaused = !journalPaused;
    const btn = document.getElementById('journalPauseBtn');
    btn.innerHTML = journalPaused
      ? '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="none"><polygon points="6 4 20 12 6 20 6 4"></polygon></svg>'
      : '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>';
    btn.title = journalPaused ? 'Resume live stream' : 'Pause live stream';
    btn.setAttribute('aria-label', btn.title);
  });

  document.getElementById('journalClearBtn').addEventListener('click', () => {
    journalEntries = [];
    updateTabCounters();
    if (activeTabName === 'journal') renderJournalList();
  });

  document.getElementById('journalRetryBtn').addEventListener('click', () => {
    startJournalStream();
  });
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
