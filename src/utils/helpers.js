/**
 * Utility functions for QuickTrickle extension
 */

import { getDomain } from '../vendor/tldts.esm.min.js';

/**
 * Get base domain from hostname (removes subdomains)
 * Example: rr5---sn-4g5ednd7.googlevideo.com -> googlevideo.com
 * Uses PSL-aware parser (tldts) for accurate eTLD+1 extraction
 * @param {string} hostname - Full hostname
 * @returns {string} Base domain
 */
export function getBaseDomain(hostname) {
  if (!hostname || typeof hostname !== 'string') {
    return hostname;
  }

  hostname = hostname.toLowerCase();

  if (hostname === 'localhost') {
    return hostname;
  }

  // Check if it's an IP address (IPv4)
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(hostname)) {
    return hostname; // Return IP as-is
  }
  
  // Check if it's IPv6
  if (hostname.includes(':')) {
    return hostname; // Return IPv6 as-is
  }
  
  const parsedDomain = getDomain(hostname, {
    allowPrivateDomains: true,
    detectIp: true,
    validateHostname: false
  });

  // getDomain returns null for unknown/invalid hostnames.
  // In that case keep previous behavior and return hostname as-is.
  return parsedDomain || hostname;
}

/**
 * Filter subdomains, keeping only base domains
 * @param {Array} domains - Array of domain objects
 * @returns {Array} Filtered array with base domains only
 */
export function filterSubdomains(domains) {
  const domainMap = new Map();
  
  domains.forEach(domainObj => {
    const domain = domainObj.domain;
    const baseDomain = getBaseDomain(domain);
    const sourceErrors = Array.isArray(domainObj.errors) ? domainObj.errors : [];
    const sourceUrls = Array.isArray(domainObj.urls) ? domainObj.urls : [];
    
    // If base domain already exists, merge the data
    if (!domainMap.has(baseDomain)) {
      domainMap.set(baseDomain, {
        domain: baseDomain,
        original: domain,
        count: domainObj.count || 0,
        errors: sourceErrors,
        urls: sourceUrls
      });
    } else {
      // Increase error count for base domain
      const existing = domainMap.get(baseDomain);
      existing.count += domainObj.count || 0;
      existing.errors = existing.errors.concat(sourceErrors);
      existing.urls = existing.urls.concat(sourceUrls);
    }
  });
  
  return Array.from(domainMap.values());
}

/**
 * Check if error should be ignored (ad-blocker, system URLs, etc.)
 * Based on ZeroOmega error filtering logic
 * @param {Object} details - Error details from webRequest
 * @returns {boolean} True if error should be ignored
 */
export function shouldIgnoreError(details) {
  const error = details.error || '';
  const url = details.url || '';
  
  // Ignore incomplete chunked encoding
  if (error === 'net::ERR_INCOMPLETE_CHUNKED_ENCODING') return true;
  
  // Ignore ad-blocker errors
  if (error.indexOf('BLOCKED') >= 0) return true;
  
  // Ignore file errors
  if (error.indexOf('net::ERR_FILE_') === 0) return true;
  
  // Ignore Firefox errors
  if (error.indexOf('NS_ERROR_ABORT') === 0) return true;
  
  // Ignore local and system URLs
  if (url.indexOf('file:') === 0) return true;
  if (url.indexOf('chrome') === 0) return true;
  if (url.indexOf('about:') === 0) return true;
  if (url.indexOf('moz-') === 0) return true;
  
  // Ignore ad-blocker redirects to localhost
  if (url.indexOf('://127.0.0.1') > 0) return true;
  if (url.indexOf('://localhost') > 0) return true;
  
  // Ignore local network IP addresses
  if (url.match(/^https?:\/\/(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)/)) return true;
  
  // Handle ERR_ABORTED
  if (error === 'net::ERR_ABORTED') {
    // Will be handled by caller if it's a timeout abort
    return false;
  }
  
  return false;
}

/**
 * Check if logging is enabled
 */
async function isLoggingEnabled() {
  try {
    const settings = await chrome.storage.local.get(['enableLogging']);
    return settings.enableLogging !== undefined ? settings.enableLogging : false; // Default: disabled
  } catch (error) {
    return false; // Default to disabled if can't read storage
  }
}

/**
 * Log with consistent prefix
 * @param {string} message - Log message
 * @param  {...any} args - Additional arguments
 */
export async function log(message, ...args) {
  if (await isLoggingEnabled()) {
    console.log(`[QuickTrickle] ${message}`, ...args);
  }
}

/**
 * Log error with consistent prefix (always logs, regardless of setting)
 * @param {string} message - Error message
 * @param  {...any} args - Additional arguments
 */
export function logError(message, ...args) {
  console.error(`[QuickTrickle] ${message}`, ...args);
}

/**
 * Check if a domain matches a single MagiTrickle rule
 * @param {string} domain - Lowercase hostname or base domain
 * @param {Object} ruleObj - { type, rule, enable }
 * @returns {boolean}
 */
export function matchesRule(domain, ruleObj) {
  if (!domain || !ruleObj || ruleObj.enable === false || !ruleObj.rule) {
    return false;
  }

  const target = domain.toLowerCase().replace(/\.$/, '');
  const pattern = String(ruleObj.rule).trim().toLowerCase().replace(/\.$/, '');
  if (!pattern) return false;

  const type = (ruleObj.type || 'namespace').toLowerCase();

  if (type === 'namespace') {
    return target === pattern || target.endsWith(`.${pattern}`);
  }
  if (type === 'domain') {
    return target === pattern;
  }
  if (type === 'wildcard') {
    try {
      const escaped = pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.');
      return new RegExp(`^${escaped}$`, 'i').test(target);
    } catch {
      return false;
    }
  }
  if (type === 'regex') {
    try {
      return new RegExp(ruleObj.rule, 'i').test(target);
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Find the first enabled MagiTrickle group matching the given domain
 * @param {string} domain
 * @param {Array} groups
 * @returns {{ kind: string, id: string, name: string, interface: string, ruleId: string, ruleType: string, rule: string } | null}
 */
export function findMatchingGroupRule(domain, groups) {
  if (!domain || !Array.isArray(groups)) return null;

  for (const group of groups) {
    if (!group || group.enable === false || !Array.isArray(group.rules)) continue;
    for (const ruleObj of group.rules) {
      if (matchesRule(domain, ruleObj)) {
        return {
          kind: 'group',
          id: group.id,
          name: group.name,
          interface: group.interface || '',
          ruleId: ruleObj.id || '',
          ruleType: ruleObj.type || 'namespace',
          rule: ruleObj.rule
        };
      }
    }
  }

  return null;
}
