import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getBaseDomain,
  filterSubdomains,
  shouldIgnoreError,
  matchesRule,
  findMatchingGroupRule
} from '../src/utils/helpers.js';

test('getBaseDomain extracts eTLD+1 and preserves IPs and localhost', () => {
  assert.equal(getBaseDomain('www.youtube.com'), 'youtube.com');
  assert.equal(getBaseDomain('rr5---sn-4g5ednd7.googlevideo.com'), 'googlevideo.com');
  assert.equal(getBaseDomain('sub.example.co.uk'), 'example.co.uk');
  assert.equal(getBaseDomain('localhost'), 'localhost');
  assert.equal(getBaseDomain('192.168.1.1'), '192.168.1.1');
  assert.equal(getBaseDomain('2001:db8::1'), '2001:db8::1');
});

test('filterSubdomains merges subdomains into base domains', () => {
  const result = filterSubdomains([
    { domain: 'a.example.com', count: 2, urls: ['https://a.example.com/1'] },
    { domain: 'b.example.com', count: 3, urls: ['https://b.example.com/2'] },
    { domain: 'other.org', count: 1, errors: [{ url: 'https://other.org' }] }
  ]);

  assert.equal(result.length, 2);
  const example = result.find(d => d.domain === 'example.com');
  assert.equal(example.count, 5);
  assert.equal(example.urls.length, 2);
});

test('shouldIgnoreError filters local, browser, and adblock errors', () => {
  assert.equal(shouldIgnoreError({ error: 'net::ERR_BLOCKED_BY_CLIENT', url: 'https://ads.example.com' }), true);
  assert.equal(shouldIgnoreError({ error: 'net::ERR_CONNECTION_REFUSED', url: 'http://10.0.0.1/api' }), true);
  assert.equal(shouldIgnoreError({ error: 'net::ERR_FAILED', url: 'chrome://extensions' }), true);
  assert.equal(shouldIgnoreError({ error: 'net::ERR_CONNECTION_RESET', url: 'https://blocked.example.com' }), false);
  assert.equal(shouldIgnoreError({ error: 'net::ERR_TIMED_OUT', url: 'https://blocked.example.com' }), false);
});

test('matchesRule handles namespace, domain, wildcard, regex, and disabled rules', () => {
  assert.equal(matchesRule('youtube.com', { type: 'namespace', rule: 'youtube.com', enable: true }), true);
  assert.equal(matchesRule('www.youtube.com', { type: 'namespace', rule: 'youtube.com', enable: true }), true);
  assert.equal(matchesRule('notyoutube.com', { type: 'namespace', rule: 'youtube.com', enable: true }), false);

  assert.equal(matchesRule('exact.example.com', { type: 'domain', rule: 'exact.example.com', enable: true }), true);
  assert.equal(matchesRule('sub.exact.example.com', { type: 'domain', rule: 'exact.example.com', enable: true }), false);

  assert.equal(matchesRule('eu.cdn.example.com', { type: 'wildcard', rule: '*.cdn.example.com', enable: true }), true);
  assert.equal(matchesRule('api-1.example.com', { type: 'wildcard', rule: 'api-?.example.com', enable: true }), true);
  assert.equal(matchesRule('api-12.example.com', { type: 'wildcard', rule: 'api-?.example.com', enable: true }), false);

  assert.equal(matchesRule('s3.us-east.example.com', { type: 'regex', rule: '^s\\d+\\.us-.*\\.example\\.com$', enable: true }), true);
  assert.equal(matchesRule('test.com', { type: 'regex', rule: '[invalid(', enable: true }), false);

  assert.equal(matchesRule('youtube.com', { type: 'namespace', rule: 'youtube.com', enable: false }), false);
});

test('findMatchingGroupRule respects enabled groups and returns first match', () => {
  const groups = [
    {
      id: 'g1',
      name: 'Disabled Group',
      enable: false,
      rules: [{ id: 'r1', type: 'namespace', rule: 'example.com', enable: true }]
    },
    {
      id: 'g2',
      name: 'Streaming',
      interface: 'eth2.5',
      enable: true,
      rules: [{ id: 'r2', type: 'namespace', rule: 'stream.tv', enable: true }]
    }
  ];

  assert.equal(findMatchingGroupRule('example.com', groups), null);
  const match = findMatchingGroupRule('cdn.stream.tv', groups);
  assert.ok(match);
  assert.equal(match.id, 'g2');
  assert.equal(match.name, 'Streaming');
  assert.equal(match.rule, 'stream.tv');
});
