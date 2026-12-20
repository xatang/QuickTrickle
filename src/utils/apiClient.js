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
  const url = `${normalizedApiBase}/groups/${groupId}/rules?save=true`;
  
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

/**
 * Parse a single SSE event block into { event, data, id }
 * @param {string} block
 * @returns {{ event: string, data: string, id: string } | null}
 */
function parseSseBlock(block) {
  let event = 'message';
  let id = '';
  const dataLines = [];

  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(':')) continue;
    const colonIdx = rawLine.indexOf(':');
    const field = colonIdx === -1 ? rawLine : rawLine.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : rawLine.slice(colonIdx + 1);
    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'event') event = value;
    else if (field === 'id') id = value;
    else if (field === 'data') dataLines.push(value);
  }

  if (dataLines.length === 0) return null;
  return { event, id, data: dataLines.join('\n') };
}

/**
 * Connect to MagiTrickle DNS Journal SSE stream (/dns/journal)
 * Caller MUST call close() when popup closes to avoid hitting the 429 connection limit.
 *
 * @param {string} apiBase
 * @param {Object} handlers
 * @param {(status: string, message?: string) => void} [handlers.onStatus]
 * @param {(info: { size: number, resumed: boolean }) => void} [handlers.onHello]
 * @param {(entry: Object, eventId: string) => void} [handlers.onEntry]
 * @param {string} [handlers.lastEventId]
 * @returns {{ close: () => void }}
 */
export function connectDnsJournal(apiBase, handlers = {}) {
  const { onStatus, onHello, onEntry, lastEventId } = handlers;
  const normalizedApiBase = (apiBase || '').trim().replace(/\/+$/, '');
  const url = `${normalizedApiBase}/dns/journal`;
  const controller = new AbortController();
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    controller.abort();
  };

  (async () => {
    try {
      onStatus?.('connecting');
      const headers = { Accept: 'text/event-stream' };
      if (lastEventId) {
        headers['Last-Event-ID'] = lastEventId;
      }

      const response = await fetch(url, {
        headers,
        signal: controller.signal,
        cache: 'no-store'
      });

      if (response.status === 404) {
        onStatus?.('unsupported', 'DNS Journal requires MagiTrickle 0.9+');
        return;
      }
      if (response.status === 429) {
        onStatus?.('busy', 'Too many open journal connections (close Journal in other tabs)');
        return;
      }
      if (!response.ok || !response.body) {
        onStatus?.('error', `HTTP ${response.status}`);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() || '';

        for (const block of parts) {
          const parsed = parseSseBlock(block);
          if (!parsed) continue;

          if (parsed.event === 'hello') {
            try {
              const info = JSON.parse(parsed.data);
              onHello?.(info);
              onStatus?.(info.size > 0 ? 'live' : 'disabled', info.size > 0 ? '' : 'DNS journal is disabled on router');
            } catch (err) {
              logError('Failed to parse journal hello:', err);
            }
          } else if (parsed.event === 'entry') {
            try {
              const entry = JSON.parse(parsed.data);
              onEntry?.(entry, parsed.id);
            } catch (err) {
              logError('Failed to parse journal entry:', err);
            }
          }
        }
      }

      if (!closed) {
        onStatus?.('closed', 'Journal stream closed');
      }
    } catch (error) {
      if (closed || error?.name === 'AbortError') return;
      logError('DNS journal stream error:', error);
      onStatus?.('error', error.message || 'Connection failed');
    }
  })();

  return { close };
}
