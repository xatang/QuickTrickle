import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { getGroups, addDomain, connectDnsJournal } from '../src/utils/apiClient.js';

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        apiBase: `http://127.0.0.1:${port}/api/v1`,
        close: () => new Promise(r => server.close(r))
      });
    });
  });
}

test('getGroups fetches groups from /groups?with_rules=true', async () => {
  const mock = await startMockServer((req, res) => {
    if (req.url === '/api/v1/groups?with_rules=true') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        groups: [{ id: 'abc', name: 'TestGroup', rules: [{ type: 'namespace', rule: 'example.com', enable: true }] }]
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const groups = await getGroups(mock.apiBase);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].id, 'abc');
    assert.equal(groups[0].name, 'TestGroup');
  } finally {
    await mock.close();
  }
});

test('addDomain posts namespace rule with save=true', async () => {
  let receivedUrl = '';
  let receivedBody = null;

  const mock = await startMockServer((req, res) => {
    receivedUrl = req.url;
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      receivedBody = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'new-rule-id' }));
    });
  });

  try {
    await addDomain('example.com', 'grp123', mock.apiBase);
    assert.equal(receivedUrl, '/api/v1/groups/grp123/rules?save=true');
    assert.deepEqual(receivedBody, {
      name: '',
      type: 'namespace',
      rule: 'example.com',
      enable: true
    });
  } finally {
    await mock.close();
  }
});

test('connectDnsJournal parses SSE hello and chunked entry events', async () => {
  const mock = await startMockServer((req, res) => {
    if (req.url === '/api/v1/dns/journal') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('event: hello\ndata: {"size":1000,"resumed":false}\n\n');
      res.write('id: abc:1\nevent: entry\ndata: {"id":1,"name":"api.example.com"');
      setTimeout(() => {
        res.write(',"type":"A","rcode":"NOERROR","answers":[],"matches":[]}\n\n');
      }, 20);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const statuses = [];
    let hello = null;
    const entries = [];

    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('SSE test timed out')), 3000);
      const stream = connectDnsJournal(mock.apiBase, {
        onStatus: (s) => statuses.push(s),
        onHello: (info) => { hello = info; },
        onEntry: (entry, id) => {
          entries.push({ entry, id });
          clearTimeout(timeout);
          stream.close();
          resolve();
        }
      });
    });

    assert.ok(statuses.includes('live'));
    assert.deepEqual(hello, { size: 1000, resumed: false });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, 'abc:1');
    assert.equal(entries[0].entry.name, 'api.example.com');
  } finally {
    await mock.close();
  }
});

test('connectDnsJournal reports unsupported on 404 and busy on 429', async () => {
  for (const [httpCode, expectedStatus] of [[404, 'unsupported'], [429, 'busy']]) {
    const mock = await startMockServer((req, res) => {
      res.writeHead(httpCode);
      res.end();
    });

    try {
      const finalStatus = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Status test timed out')), 2000);
        connectDnsJournal(mock.apiBase, {
          onStatus: (s) => {
            if (s !== 'connecting') {
              clearTimeout(timeout);
              resolve(s);
            }
          }
        });
      });
      assert.equal(finalStatus, expectedStatus);
    } finally {
      await mock.close();
    }
  }
});
