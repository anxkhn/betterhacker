import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { isPublicAddress, openTarget, publicTarget, resolvePublic, startPublicProxy } from './public-proxy.ts';

test('blocks non-global IPv4 and IPv6 including metadata, mapped addresses and documentation ranges', () => {
  for (const ip of ['0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254',
    '168.63.129.16', '172.16.1.1', '172.31.255.255', '192.168.1.1', '192.0.0.8', '192.0.2.1', '192.88.99.1',
    '198.18.0.1', '198.19.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fc00::1', 'fe80::1', 'ff02::1',
    '2001:db8::1', '2001::1', '2001:20::1', '2002:7f00:1::', '3fff::1', 'fe80::1%lo']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '172.32.1.1', '2001:4860:4860::8888', '2606:4700:4700::1111']) {
    assert.equal(isPublicAddress(ip), true, ip);
  }
});

test('validates every DNS answer and pins the selected numeric address', async () => {
  await assert.rejects(resolvePublic('mixed.example', async () => [
    { address: '1.1.1.1', family: 4 }, { address: '::1', family: 6 },
  ]), /blocked address/);
  await assert.rejects(resolvePublic('empty.example', async () => []), /blocked address/);
  await assert.rejects(resolvePublic('127.1'), /blocked address/);
  assert.deepEqual(await resolvePublic('public.example', async () => [
    { address: '2606:4700:4700::1111', family: 6 }, { address: '1.1.1.1', family: 4 },
  ]), { address: '1.1.1.1', family: 4 });
});

test('PDF requests use the address check and do not follow redirects', async () => {
  const signal = AbortSignal.timeout(5_000);
  for (const url of ['http://127.0.0.1/a.pdf', 'http://localhost/a.pdf', 'http://168.63.129.16/a.pdf', 'http://example.com:8080/a.pdf']) {
    await assert.rejects(openTarget(url, true, {}, signal), /blocked/);
  }
  const server = createServer((_req, res) => { res.writeHead(302, { Location: 'http://127.0.0.1:1/' }).end(); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await openTarget(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, false, {}, signal);
    assert.equal(response.statusCode, 302);
    response.destroy();
  } finally { server.close(); }
});

test('rejects schemes, credentials and non-web ports and normalizes disguised IPs', () => {
  for (const url of ['file:///etc/passwd', 'ftp://example.com', 'http://user:pass@example.com',
    'http://example.com:8080', 'https://example.com:22']) assert.throws(() => publicTarget(url));
  assert.equal(publicTarget('http://2130706433').hostname, '127.0.0.1');
  assert.equal(publicTarget('http://0x7f000001').hostname, '127.0.0.1');
});

test('live proxy blocks private HTTP targets and CONNECT tunnels', async () => {
  const proxy = await startPublicProxy({ hosts: new Set(['blocked.example']) });
  const endpoint = new URL(proxy.server);
  const status = (path: string, method = 'GET') => new Promise<number>((resolve, reject) => {
    const req = request({ hostname: endpoint.hostname, port: endpoint.port, path, method, agent: false });
    req.on('response', (response) => { response.resume(); resolve(response.statusCode!); });
    req.on('connect', (response, socket) => { socket.destroy(); resolve(response.statusCode!); });
    req.on('error', reject);
    req.end();
  });
  try {
    for (const target of ['http://127.0.0.1/', 'http://localhost/', 'http://169.254.169.254/',
      'http://[::1]/', 'http://2130706433/', 'http://example.com:8080/', 'http://blocked.example/']) assert.equal(await status(target), 403);
    for (const target of ['127.0.0.1:443', '[::1]:443', '169.254.169.254:80',
      'example.com:22', 'user@example.com:443', 'example.com:443/path', 'blocked.example:443']) assert.equal(await status(target, 'CONNECT'), 403);
  } finally { await proxy.close(); }
});
