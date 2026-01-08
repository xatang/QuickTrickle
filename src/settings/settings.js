/**
 * QuickTrickle Settings Page
 * Handles settings UI, form submission, and group loading
 */

// Default settings
const DEFAULT_API_BASE = 'http://my.keenetic.net:8080/api/v1';

// DOM Elements
let apiBaseInput;
let defaultGroupSelect;
let autoAddToggle;
let autoAddGroupSelect;
let autoAddGroupContainer;
let reloadAfterManualToggle;
let reloadAfterAutoToggle;
let enableLoggingToggle;
let saveBtn;
let cancelBtn;
let statusMessage;

// Current groups cache
let availableGroups = [];

/**
 * Initialize settings page
 */
async function init() {
  // Get DOM elements
  apiBaseInput = document.getElementById('apiBase');
  defaultGroupSelect = document.getElementById('defaultGroup');
  autoAddToggle = document.getElementById('autoAddToggle');
  autoAddGroupSelect = document.getElementById('autoAddGroup');
  autoAddGroupContainer = document.getElementById('autoAddGroupContainer');
  reloadAfterManualToggle = document.getElementById('reloadAfterManualToggle');
  reloadAfterAutoToggle = document.getElementById('reloadAfterAutoToggle');
  enableLoggingToggle = document.getElementById('enableLoggingToggle');
  saveBtn = document.getElementById('saveBtn');
  cancelBtn = document.getElementById('cancelBtn');
  statusMessage = document.getElementById('statusMessage');

  // Setup event listeners
  autoAddToggle.addEventListener('click', () => handleToggleClick(autoAddToggle));
  reloadAfterManualToggle.addEventListener('click', () => handleToggleClick(reloadAfterManualToggle));
  reloadAfterAutoToggle.addEventListener('click', () => handleToggleClick(reloadAfterAutoToggle));
  enableLoggingToggle.addEventListener('click', () => handleToggleClick(enableLoggingToggle));
  saveBtn.addEventListener('click', handleSave);
  cancelBtn.addEventListener('click', handleCancel);
  apiBaseInput.addEventListener('change', handleApiBaseChange);

  // Load and display current settings
  await loadSettings();
}

/**
 * Load current settings from storage
 */
async function loadSettings() {
  try {
    const settings = await chrome.storage.local.get([
      'apiBase',
      'defaultGroup',
      'autoAddEnabled',
      'autoAddGroup',
      'reloadAfterManual',
      'reloadAfterAuto',
      'enableLogging'
    ]);

    // Set API base
    apiBaseInput.value = settings.apiBase || DEFAULT_API_BASE;

    // Load groups from API
    await loadGroups();

    // Set default group
    if (settings.defaultGroup) {
      defaultGroupSelect.value = settings.defaultGroup;
    }

    // Set auto-add toggle
    const autoAddEnabled = settings.autoAddEnabled || false;
    if (autoAddEnabled) {
      autoAddToggle.classList.add('active');
      autoAddGroupContainer.classList.remove('hidden');
    } else {
      autoAddGroupContainer.classList.add('hidden');
    }

    // Set auto-add group
    if (settings.autoAddGroup) {
      autoAddGroupSelect.value = settings.autoAddGroup;
    }

    // Set reload toggles (default to true)
    const reloadAfterManual = settings.reloadAfterManual !== undefined ? settings.reloadAfterManual : true;
    const reloadAfterAuto = settings.reloadAfterAuto !== undefined ? settings.reloadAfterAuto : true;
    
    if (reloadAfterManual) {
      reloadAfterManualToggle.classList.add('active');
    }
    
    if (reloadAfterAuto) {
      reloadAfterAutoToggle.classList.add('active');
    }
    
    // Set logging toggle (default to false)
    const enableLogging = settings.enableLogging || false;
    if (enableLogging) {
      enableLoggingToggle.classList.add('active');
    }
  } catch (error) {
    console.error('[QuickTrickle] Error loading settings:', error);
    showStatus('Error loading settings', 'error');
  }
}

/**
 * Load groups from MagiTrickle API
 */
async function loadGroups() {
  const apiBase = apiBaseInput.value;

  try {
    // Send message to background to get groups
    const response = await chrome.runtime.sendMessage({
      type: 'GET_GROUPS',
      apiBase: apiBase
    });

    if (response.success && response.groups) {
      availableGroups = response.groups;
      populateGroupSelects(response.groups);
    } else {
      throw new Error(response.error || 'Failed to load groups');
    }
  } catch (error) {
    console.error('[QuickTrickle] Error loading groups:', error);
    showStatus('Failed to load groups from API', 'error');
    
    // Show error in selects
    defaultGroupSelect.innerHTML = '<option value="">Error loading groups</option>';
    autoAddGroupSelect.innerHTML = '<option value="">Error loading groups</option>';
  }
}

/**
 * Populate group select elements with loaded groups
 */
function populateGroupSelects(groups) {
  // Clear existing options
  defaultGroupSelect.innerHTML = '';
  autoAddGroupSelect.innerHTML = '';

  // Add placeholder for both selects
  const defaultPlaceholder = document.createElement('option');
  defaultPlaceholder.value = '';
  defaultPlaceholder.textContent = 'Select group...';
  defaultGroupSelect.appendChild(defaultPlaceholder);
  
  const autoAddPlaceholder = document.createElement('option');
  autoAddPlaceholder.value = '';
  autoAddPlaceholder.textContent = 'Select group...';
  autoAddGroupSelect.appendChild(autoAddPlaceholder);

  // Add groups to both selects
  groups.forEach(group => {
    // Default group select
    const defaultOption = document.createElement('option');
    defaultOption.value = group.id;
    defaultOption.textContent = group.name;
    defaultGroupSelect.appendChild(defaultOption);

    // Auto-add group select
    const autoAddOption = document.createElement('option');
    autoAddOption.value = group.id;
    autoAddOption.textContent = group.name;
    autoAddGroupSelect.appendChild(autoAddOption);
  });
}

/**
 * Handle toggle switch click
 */
function handleToggleClick(toggle) {
  toggle.classList.toggle('active');
  
  // Show/hide auto-add group container based on auto-add toggle
  if (toggle === autoAddToggle) {
    const isActive = toggle.classList.contains('active');
    if (isActive) {
      autoAddGroupContainer.classList.remove('hidden');
    } else {
      autoAddGroupContainer.classList.add('hidden');
    }
  }
}

/**
 * Handle API base change - reload groups
 */
async function handleApiBaseChange() {
  await loadGroups();
}

/**
 * Handle save button click
 */
async function handleSave() {
  try {
    // Disable button while saving
    saveBtn.disabled = true;
    saveBtn.textContent = '💾 Saving...';

    // Get values
    const apiBase = apiBaseInput.value.trim();
    const defaultGroup = defaultGroupSelect.value;
    const autoAddEnabled = autoAddToggle.classList.contains('active');
    const autoAddGroup = autoAddGroupSelect.value;
    const reloadAfterManual = reloadAfterManualToggle.classList.contains('active');
    const reloadAfterAuto = reloadAfterAutoToggle.classList.contains('active');
    const enableLogging = enableLoggingToggle.classList.contains('active');

    // Validate
    if (!apiBase) {
      showStatus('Please enter API base URL', 'error');
      return;
    }

    if (!defaultGroup) {
      showStatus('Please select default group', 'error');
      return;
    }

    if (autoAddEnabled && !autoAddGroup) {
      showStatus('Please select auto-add group', 'error');
      return;
    }

    // Save to storage
    await chrome.storage.local.set({
      apiBase: apiBase,
      defaultGroup: defaultGroup,
      autoAddEnabled: autoAddEnabled,
      autoAddGroup: autoAddGroup,
      reloadAfterManual: reloadAfterManual,
      reloadAfterAuto: reloadAfterAuto,
      enableLogging: enableLogging
    });

    // Show success message
    showStatus('Settings saved successfully! ✓', 'success');

    // Close settings page after 1 second
    setTimeout(() => {
      window.close();
    }, 1000);

  } catch (error) {
    console.error('[QuickTrickle] Error saving settings:', error);
    showStatus('Error saving settings', 'error');
  } finally {
    // Re-enable button
    saveBtn.disabled = false;
    saveBtn.textContent = '💾 Save Settings';
  }
}

/**
 * Handle cancel button click
 */
function handleCancel() {
  window.close();
}

/**
 * Show status message
 */
function showStatus(message, type) {
  statusMessage.textContent = message;
  statusMessage.className = `status-message ${type}`;
  
  // Auto-hide after 5 seconds
  setTimeout(() => {
    statusMessage.className = 'status-message';
  }, 5000);
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', init);
