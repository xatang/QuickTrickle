/**
 * MagiTrickle API Client
 * Handles all communication with MagiTrickle API
 */

import { log, logError } from '../utils/helpers.js';

const REQUEST_TIMEOUT_MS = 5000;

/**
 * Fetch with timeout
 * @param {string} url
 * @param {Object} options
 * @param {number} timeoutMs
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Get groups from MagiTrickle API
 * @param {string} apiBase - API base URL
 * @returns {Promise<Array>} Array of groups
 */
export async function getGroups(apiBase) {
  const normalizedApiBase = (apiBase || '').trim().replace(/\/+$/, '');
  const endpoints = [
    `${normalizedApiBase}/groups?with_rules=true`,
    `${normalizedApiBase}/groups`,
    `${normalizedApiBase}/group`
  ];
  
  for (const endpoint of endpoints) {
    try {
      const response = await fetchWithTimeout(endpoint);
      if (response.ok) {
        const data = await response.json();
        const groups = data.groups || data.data || data;
        log('Groups fetched from:', endpoint);
        return Array.isArray(groups) ? groups : [];
      }
      logError('Failed to fetch from:', endpoint, `HTTP ${response.status}`);
    } catch (err) {
      if (err?.name === 'AbortError') {
        logError('Request timed out:', endpoint, `${REQUEST_TIMEOUT_MS}ms`);
      } else {
        logError('Failed to fetch from:', endpoint, err.message);
      }
    }
  }
  
  throw new Error('Failed to load groups from all endpoints');
}

/**
 * Add domain to MagiTrickle group
 * @param {string} domain - Domain to add
 * @param {string} groupId - Group ID
 * @param {string} apiBase - API base URL
 * @returns {Promise<void>}
 */
export async function addDomain(domain, groupId, apiBase) {
  if (!domain || typeof domain !== 'string') {
    throw new Error('Invalid domain');
  }
  
  domain = domain.trim();
  
  if (!domain) {
    throw new Error('Domain cannot be empty');
  }
  
  log('Adding domain to group:', { domain, groupId });
  
  const normalizedApiBase = (apiBase || '').trim().replace(/\/+$/, '');
  const url = `${normalizedApiBase}/groups/${groupId}/rules`;
  
  let response;
  try {
    response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '',
        type: 'namespace',
        rule: domain,
        enable: true
      })
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`Request timeout after ${REQUEST_TIMEOUT_MS}ms`);
    }
    throw error;
  }
  
  if (!response.ok) {
    const errorText = await response.text();
    logError('API error:', response.status, errorText);
    throw new Error(`HTTP ${response.status}: ${errorText}`);
  }
  
  log('Domain added successfully:', domain);
}
