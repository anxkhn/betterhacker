import { lookup } from 'node:dns/promises';
import { createServer, request, type IncomingHttpHeaders, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, connect, isIP, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';
import { blocksHostname, loadHosts } from './blocker.ts';

export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      address === '168.63.129.16' || // Azure platform endpoint, public only by its number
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

/** The host and its direct neighbours can have public addresses too. */
function isOwnNetwork(address: string): boolean {
  const own = new BlockList();
  for (const { address: net, cidr, family } of Object.values(networkInterfaces()).flatMap((list) => list ?? [])) {
    if (cidr) own.addSubnet(net, Number(cidr.split('/')[1]), family === 'IPv4' ? 'ipv4' : 'ipv6');
  }
  return own.check(address, isIP(address) === 4 ? 'ipv4' : 'ipv6');
}

type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
export async function resolvePublic(host: string, resolve: Resolver = (name) => lookup(name, { all: true })) {
  host = host.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host);
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address) || isOwnNetwork(address))) throw new Error('blocked address');
  return addresses.find(({ family }) => family === 4) ?? addresses[0];
}

/** GET without redirects. With publicOnly it connects only to the address that was checked. */
export async function openTarget(raw: string, publicOnly: boolean, headers: Record<string, string>, signal: AbortSignal): Promise<IncomingMessage> {
  const url = publicOnly ? publicTarget(raw) : new URL(raw);
  const pinned = publicOnly ? await resolvePublic(url.hostname) : undefined;
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : request)(url, {
      agent: false, headers, signal,
      ...(pinned && { lookup: (_host, options, callback) => options.all
        ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family) }),
    }, resolve);
    req.on('error', reject);
    req.end();
  });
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
        response.on('error', () => outgoing.destroy());
        try {
          // Throws on a status below 100, which a hostile server can send.
          outgoing.writeHead(response.statusCode ?? 502, headers);
          response.pipe(outgoing);
        } catch {
          response.destroy();
          outgoing.destroy();
        }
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
    // A fixed port lets the firewall close the rest of loopback to the service user.
    server.listen(Number(process.env.BETTERHACKER_PROXY_PORT ?? 0), '127.0.0.1', resolve);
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
