/**
 * MagiTrickle API Client
 * Handles all communication with MagiTrickle API
 */

import { log, logError } from '../utils/helpers.js';

/**
 * Get groups from MagiTrickle API
 * @param {string} apiBase - API base URL
 * @returns {Promise<Array>} Array of groups
 */
export async function getGroups(apiBase) {
  const endpoints = [
    `${apiBase}/groups?with_rules=true`,
    `${apiBase}/groups`,
    `${apiBase}/group`
  ];
  
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint);
      if (response.ok) {
        const data = await response.json();
        const groups = data.groups || data.data || data;
        log('Groups fetched from:', endpoint);
        return Array.isArray(groups) ? groups : [];
      }
    } catch (err) {
      logError('Failed to fetch from:', endpoint, err.message);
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
  
  const url = `${apiBase}/groups/${groupId}/rules`;
  
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '',
      type: 'namespace',
      rule: domain,
      enable: true
    })
  });
  
  if (!response.ok) {
    const errorText = await response.text();
    logError('API error:', response.status, errorText);
    throw new Error(`HTTP ${response.status}: ${errorText}`);
  }
  
  log('Domain added successfully:', domain);
}
