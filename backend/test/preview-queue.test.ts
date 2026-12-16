import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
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
        all: () => {
          queries.push(sql);
          return { results: stmt.all(...args) };
        },
        run: () => {
          queries.push(sql);
          return stmt.run(...args);
        },
      });
      return { bind, ...bind() };
    },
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
