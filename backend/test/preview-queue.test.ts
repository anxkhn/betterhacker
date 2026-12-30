import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { PRIVATE_HOST_PATTERN } from '../src/screenshot.ts';
import * as store from '../src/store.ts';
import * as urls from '../src/url-key.ts';

test('capture the submitted host and slash without changing the shared cache key', () => {
  const link = 'https://www.example.org/story/?utm_source=hn&id=4#replies';
  assert.equal(urls.normalizeUrl(link), 'https://example.org/story?id=4');
  assert.equal(urls.captureUrl(link), 'https://www.example.org/story/?id=4');
  assert.equal(urls.captureUrl('file:///local'), null);
  assert.equal(urls.captureUrl('https://user:pass@www.example.org/'), 'https://www.example.org/');
});

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const queries: string[] = [];
  const d1 = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      const bind = (...args: (string | number)[]) => ({
        first: () => {
          queries.push(sql);
          return stmt.get(...args) ?? null;
        },
        all: () => {
          queries.push(sql);
          return { results: stmt.all(...args) };
        },
        run: () => {
          queries.push(sql);
          return { meta: { changes: Number(stmt.run(...args).changes) } };
        },
      });
      return { bind, ...bind() };
    },
    batch: async (list: { run(): unknown }[]) => list.map((stmt) => stmt.run()),
  } as unknown as D1Database;
  return { db, d1, queries };
}

test('one lookup per 100 stories includes captures; an idle queue never re-reads the rankings', async (t) => {
  const { db, d1, queries } = fixture();
  t.after(() => db.close());
  const ids = Array.from({ length: 500 }, (_, i) => i + 1);
  db.exec(`INSERT INTO shots (url_key, url, status, captured_at, source)
           VALUES ('a', 'https://example.org/', 'ok', 123, 'agent')`);
  for (const id of ids) db.prepare(`INSERT INTO stories VALUES (?, ?, '{}', 1)`).run(id, id === 500 ? null : 'a');
  const rows = await store.getKnownStories(d1, ids);
  assert.equal(rows.size, 500);
  assert.equal(rows.get(1)?.captured_at, 123);
  assert.equal(rows.get(500)?.status, null);
  assert.equal(queries.length, 5);
  queries.length = 0;
  await store.prioritizeTop(d1, ids, rows);
  assert.ok(queries.every(sql => !sql.includes('stories') && !sql.includes('UPDATE')));
});

test('current Top stories overtake old work without stealing leases or bypassing retry delays', async (t) => {
  const { db, d1 } = fixture();
  t.after(() => db.close());
  const ids = Array.from({ length: 500 }, (_, i) => i + 1);
  const now = store.nowSec();
  for (const [id, status] of [[501, 'pending'], [500, 'pending'], [200, 'pending'], [30, 'pending'],
    [1, 'ok'], [2, 'retry'], [3, 'claimed'], [4, 'dead']] as const) {
    db.prepare(`INSERT INTO stories VALUES (?, ?, '{}', ?)`).run(id, String(id), now);
    db.prepare(`INSERT INTO shots (url_key, url, status, enqueued_at, next_retry_at) VALUES (?, ?, ?, ?, ?)`)
      .run(String(id), `https://example.org/${id}`, status, now - id - 600, id === 2 ? now + 600 : 0);
  }
  const rank = async (list: number[], frontOnly = false) =>
    store.prioritizeTop(d1, list, await store.getKnownStories(d1, list), frontOnly);
  await rank(ids);
  const before = db.prepare('SELECT total_changes() AS n').get();
  await rank(ids);
  assert.deepEqual(db.prepare('SELECT total_changes() AS n').get(), before);
  // A story already indexed from New can reach the front page between full sweeps.
  await rank([501], true);
  assert.equal(db.prepare('SELECT priority FROM shots WHERE url_key = ?').get('501')?.priority, 3);
  assert.equal(db.prepare('SELECT priority FROM shots WHERE url_key = ?').get('500')?.priority, 1);
  await rank(ids);
  assert.equal((await store.claimJobs(d1, 'test', 1, 120))[0].urlKey, '30');
  assert.equal((await store.claimJobs(d1, 'test', 1, 120))[0].urlKey, '200');
  assert.equal((await store.staleJobs(d1, 300, 1))[0].urlKey, '500');
  await rank([501]);
  assert.equal((await store.claimJobs(d1, 'test', 1, 120))[0].urlKey, '501');
  assert.equal((await store.claimJobs(d1, 'test', 1, 120))[0].urlKey, '500');
  assert.deepEqual(await store.claimJobs(d1, 'test', 1, 120), []);
});

test('expiry only returns obsolete files and preserves live leases and referenced articles', async (t) => {
  const { db, d1 } = fixture();
  t.after(() => db.close());
  db.exec(`INSERT INTO shots (url_key, url, status, enqueued_at, captured_at, lease_until) VALUES
    ('used', 'https://example.org/used', 'ok', 1, 1, 0),
    ('old', 'https://example.org/old', 'ok', 1, 1, 0),
    ('new', 'https://example.org/new', 'ok', 1, unixepoch(), 0),
    ('lease', 'https://example.org/lease', 'claimed', 1, NULL, unixepoch()+120),
    ('dead', 'https://example.org/dead', 'dead', 1, NULL, 0);
    INSERT INTO stories VALUES (1, 'used', '{}', 1)`);
  assert.deepEqual(await store.pruneExpiredShots(d1, 604800), ['old']);
  const kept = db.prepare('SELECT url_key FROM shots ORDER BY url_key').all();
  assert.deepEqual(kept.map(r => r.url_key), ['lease', 'new', 'used']);
});

test('a URL with outside spaces has a key and a capture URL', () => {
  const link = ' \u00a0https://example.org/a\n';
  assert.equal(urls.normalizeUrl(link), 'https://example.org/a');
  assert.equal(urls.captureUrl(link), 'https://example.org/a');
});

test('an IPv6 /64 is one client', () => {
  assert.equal(urls.clientNetwork('203.0.113.7'), '203.0.113.7');
  assert.equal(urls.clientNetwork('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2');
  assert.equal(urls.clientNetwork('2001:db8::5'), urls.clientNetwork('2001:db8::6'));
  assert.notEqual(urls.clientNetwork('2001:db8:0:1::5'), urls.clientNetwork('2001:db8::5'));
});

test('the hosted browser never gets a private host', () => {
  const blocked = new RegExp(PRIVATE_HOST_PATTERN);
  for (const url of ['http://127.0.0.1/', 'https://10.0.0.1:443/x', 'http://[::1]/', 'http://localhost', 'http://a.localhost:80/',
    'http://db.internal/', 'http://printer.local./', 'http://user@localhost/', 'ws://169.254.169.254/']) assert.ok(blocked.test(url), url);
  for (const url of ['https://example.org/127.0.0.1/', 'https://localhost.example.org/', 'https://1.1.1.1.example.org/',
    'https://example.org/?u=http://localhost/', 'https://internal.example/', 'https://notlocal/']) assert.ok(!blocked.test(url), url);
});

test('an expired lease counts as an attempt and ends in a dead row', async (t) => {
  const { db, d1 } = fixture();
  t.after(() => db.close());
  const now = store.nowSec();
  db.prepare(`INSERT INTO shots (url_key, url, status, enqueued_at, lease_until) VALUES
    ('crash', 'https://example.org/', 'claimed', 1, 5), ('live', 'https://example.org/2', 'claimed', 1, ?)`).run(now + 60);
  const row = () => db.prepare(`SELECT status, attempts, next_retry_at FROM shots WHERE url_key = 'crash'`).get()!;
  for (const [attempts, delay] of [[1, 300], [2, 1_200]]) {
    assert.equal(await store.reclaimExpiredLeases(d1, 3), 1);
    assert.equal(row().status, 'retry');
    assert.equal(row().attempts, attempts);
    assert.ok(Number(row().next_retry_at) >= now + delay && Number(row().next_retry_at) < now + delay + 305);
    db.exec(`UPDATE shots SET status = 'claimed', lease_until = 5 WHERE url_key = 'crash'`);
  }
  // A broken renderer is not the fault of the page.
  await store.releaseJob(d1, 'crash');
  assert.deepEqual({ ...row(), next_retry_at: 0 }, { status: 'pending', attempts: 2, next_retry_at: 0 });
  db.exec(`UPDATE shots SET status = 'claimed', lease_until = 5 WHERE url_key = 'crash'`);
  await store.reclaimExpiredLeases(d1, 3);
  assert.equal(row().status, 'dead');
  assert.equal(await store.reclaimExpiredLeases(d1, 3), 0);
});

test('a dead www variant does not block another address, and visitors cannot choose the URL', async (t) => {
  const { db, d1 } = fixture();
  t.after(() => db.close());
  db.exec(`INSERT INTO shots (url_key, url, status, attempts, enqueued_at) VALUES
    ('a', 'https://www.example.org/', 'dead', 3, 1), ('b', 'https://www.example.org/b', 'ok', 1, 1)`);
  const url = (key: string) => ({ ...db.prepare('SELECT url, status, attempts FROM shots WHERE url_key = ?').get(key) });
  await store.enqueue(d1, [{ urlKey: 'a', url: 'https://www.example.org/' }, { urlKey: 'b', url: 'https://example.org/b' }]);
  assert.equal(url('a').status, 'dead');
  assert.deepEqual(url('b'), { url: 'https://www.example.org/b', status: 'ok', attempts: 1 });
  await store.enqueue(d1, [{ urlKey: 'a', url: 'https://example.org/' }]);
  assert.deepEqual(url('a'), { url: 'https://example.org/', status: 'pending', attempts: 0 });

  db.prepare(`INSERT INTO stories VALUES (1, 'c', ?, 1)`).run(JSON.stringify({ url: 'https://example.org/c/' }));
  assert.equal(await store.enqueuePriority(d1, 'c'), 'queued');
  assert.equal(url('c').url, 'https://example.org/c/');
  assert.equal(await store.enqueuePriority(d1, 'missing'), 'unknown_story');
});

test('telemetry stops writing at its daily limit', async (t) => {
  const { db, d1 } = fixture();
  t.after(() => db.close());
  const update = { viewport: 'mobile', source: 'agent', sessions: 0, b0: 40, b1: 0, b2: 0, b3: 0, err: 0, sumMs: 0 } as const;
  for (let i = 0; i < 100; i++) await store.recordRumBatch(d1, '2026-12-31', [update]);
  assert.equal(db.prepare('SELECT b0 FROM rum_daily').get()!.b0, store.RUM_DAILY_EVENTS);
});

test('the browser budget is reserved before a capture and corrected after it', async (t) => {
  const { db, d1 } = fixture();
  t.after(() => db.close());
  const reserve = () => store.reserveBudget(d1, 'today', 20_000, 50_000);
  assert.deepEqual([await reserve(), await reserve(), await reserve()], [true, true, false]);
  await store.settleBudget(d1, 'today', -15_000, true);
  assert.equal((await store.getBudget(d1, 'today')).browserMs, 25_000);
  assert.equal(await reserve(), true);
});
