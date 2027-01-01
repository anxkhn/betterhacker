import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getCommentPage, getItemDetail, getStoriesFromIds } from '../src/hn-api.ts';

test('partial feed failures retain retry IDs but skip deleted stories', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/2.json')) return new Response(null, { status: 503 });
    if (url.endsWith('/3.json')) return Response.json({ id: 3, deleted: true });
    return Response.json({ id: 1, type: 'story', title: 'First', time: 1 });
  });
  const { items, failedIds } = await getStoriesFromIds([1, 2, 3]);
  assert.deepEqual(items.map(item => item.id), [1]);
  assert.deepEqual(failedIds, [2]);
});

test('a stale empty discussion loads one bounded page and defers nested replies', async t => {
  const kids = Array.from({ length: 100 }, (_, i) => i + 2);
  let active = 0;
  let peak = 0;
  const calls = t.mock.method(globalThis, 'fetch', async url => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (url.includes('algolia')) return Response.json({ id: 1, children: [] });
    if (url.endsWith('/1.json')) return Response.json({ id: 1, kids, descendants: 101 });
    const id = Number(url.split('/').at(-1).split('.')[0]);
    return Response.json({ id, text: 'Reply', kids: id === 2 ? [102] : [] });
  });
  const item = await getItemDetail(1);
  assert.equal(peak, 6);
  assert.equal(calls.mock.callCount(), 22);
  assert.deepEqual(item.children.map(c => c.id), kids.slice(0, 20));
  assert.deepEqual(item.replyIds, kids.slice(20));
  const page = await getCommentPage(item.children[0].replyIds);
  assert.equal(page.comments[0].id, 102);
});
