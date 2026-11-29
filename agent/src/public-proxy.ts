import { lookup } from 'node:dns/promises';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import { blocksHostname, loadHosts } from './blocker.ts';

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (isIP(address) !== 6 || address.includes('%') || address.includes('.')) return false;
  const [left, right] = address.toLowerCase().split('::');
  const start = left ? left.split(':') : [];
  const end = right ? right.split(':') : [];
  const groups = right === undefined ? start : [...start, ...Array(8 - start.length - end.length).fill('0'), ...end];
  const [a, b] = groups.map((part) => parseInt(part, 16));
  return a >= 0x2000 && a <= 0x3fff &&
    !(a === 0x2001 && (b < 0x0200 || b === 0x0db8)) && a !== 0x2002 &&
    !(a === 0x3fff && b < 0x1000);
}

export function publicTarget(raw: string): URL {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      (url.port && !['80', '443'].includes(url.port))) throw new Error('blocked target');
  return url;
}

type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
export async function resolvePublic(host: string, resolve: Resolver = (name) => lookup(name, { all: true })) {
  host = host.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host);
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw new Error('blocked address');
  return addresses.find(({ family }) => family === 4) ?? addresses[0];
}

const HOP_HEADERS = ['connection', 'proxy-connection', 'proxy-authorization', 'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer'];

export async function startPublicProxy(options?: {
  hosts?: Set<string>;
  isAllowedHost?: (hostname: string) => boolean;
}) {
  const hosts = options?.hosts ?? await loadHosts();
  const isAllowedHost = options?.isAllowedHost;
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.setTimeout(16_000, () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    return socket;
  };
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = publicTarget(incoming.url ?? '');
      if (url.protocol !== 'http:') throw new Error('HTTPS requires CONNECT');
      if (blocksHostname(hosts, url.hostname) && !isAllowedHost?.(url.hostname)) throw new Error('blocked by 1Hosts');
      const pinned = await resolvePublic(url.hostname);
      if (incoming.destroyed) return;
      const headers: IncomingHttpHeaders = { ...incoming.headers, host: url.host };
      for (const key of String(headers.connection ?? '').split(',')) delete headers[key.trim().toLowerCase()];
      for (const key of HOP_HEADERS) delete headers[key];
      const upstream = request({ hostname: pinned.address, family: pinned.family, port: Number(url.port || 80),
        method: incoming.method, path: url.pathname + url.search, headers, agent: false }, (response) => {
        const headers = { ...response.headers };
        for (const key of HOP_HEADERS) delete headers[key];
        outgoing.writeHead(response.statusCode ?? 502, headers);
        response.pipe(outgoing);
        response.on('error', () => outgoing.destroy());
      });
      upstream.on('socket', track);
      upstream.on('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
      outgoing.on('close', () => upstream.destroy());
      incoming.on('error', () => upstream.destroy());
      incoming.pipe(upstream);
    } catch {
      outgoing.writeHead(403).end();
    }
  });
  server.on('connection', track);
  server.on('upgrade', (_request, socket) => socket.destroy());
  server.on('connect', async (incoming, client, head) => {
    client.on('error', () => client.destroy());
    try {
      const authority = incoming.url ?? '';
      if (!/^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9._-]+):(80|443)$/.test(authority)) throw new Error('blocked authority');
      const url = publicTarget(`https://${authority}`);
      if (blocksHostname(hosts, url.hostname) && !isAllowedHost?.(url.hostname)) throw new Error('blocked by 1Hosts');
      const pinned = await resolvePublic(url.hostname);
      if (client.destroyed) return;
      const upstream = track(connect({ host: pinned.address, family: pinned.family, port: Number(authority.endsWith(':80') ? 80 : 443) }));
      client.on('close', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
      upstream.on('close', () => client.destroy());
      upstream.once('connect', () => {
        if (client.destroyed) return upstream.destroy();
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('proxy did not bind');
  return {
    server: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
