import test from 'node:test';
import assert from 'node:assert/strict';
import { HubError, listManagedPages, exchangeCode, metaRequest } from '../lib/meta.mjs';
import { randomSecret, encrypt, decrypt, passwordHash, secureEqual } from '../lib/security.mjs';

const ok = data => new Response(JSON.stringify(data), { status: 200 });
test('Collect all Page batches, deduplicate IDs, and never follow provider next URLs', async () => {
  const requests = [];
  const pages = await listManagedPages('v25.0', 'user-test-token', async (url, options) => {
    requests.push(String(url));
    assert.equal(options.headers.Authorization, 'Bearer user-test-token');
    assert.equal(new URL(url).host, 'graph.facebook.com');
    assert.equal(new URL(url).searchParams.has('access_token'), false);
    return requests.length === 1 ? ok({ data: [{ id: '123', name: 'Page A', access_token: 'page-token', tasks: ['MANAGE'] }], paging: { next: 'https://untrusted.invalid/', cursors: { after: 'cursor-one' } } }) : ok({ data: [{ id: '456', name: 'Page B' }, { id: '123', name: 'Page A updated', access_token: 'updated' }] });
  });
  assert.equal(requests.length, 2);
  assert.equal(new URL(requests[1]).searchParams.get('after'), 'cursor-one');
  assert.deepEqual(pages.map(p => p.id), ['123', '456']);
  assert.equal(pages[0].name, 'Page A updated');
  assert.equal(pages[1].token, null);
});
test('An empty accessible Page list is a valid empty result', async () => {
  assert.deepEqual(await listManagedPages('v25.0', 'test', async () => ok({ data: [] })), []);
});
test('Broken pagination and malformed responses fail instead of returning a partial catalog', async () => {
  await assert.rejects(listManagedPages('v25.0', 'test', async () => ok({ data: [{ id: '1', name: 'A' }], paging: { next: 'more' } })), /đầy đủ/);
  await assert.rejects(listManagedPages('v25.0', 'test', async () => ok({ unexpected: true })), /hợp lệ/);
});
test('Provider errors are actionable and never echo provider secrets', async () => {
  await assert.rejects(metaRequest('v25.0', 'me', 'secret', async () => new Response(JSON.stringify({ error: { code: 190, message: 'provider raw secret-token-value' } }), { status: 400 })), e => e instanceof HubError && e.kind === 'token' && !e.message.includes('secret-token-value'));
  await assert.rejects(metaRequest('v25.0', 'me', 'secret', async () => { throw new Error('network secret'); }), e => e.kind === 'network' && !e.message.includes('secret'));
});
test('Code exchange uses the exact redirect and prefers the returned longer-lived token', async () => {
  let calls = 0;
  const grant = await exchangeCode({ appId: '12345', appSecret: 'fixture-secret', graphVersion: 'v25.0' }, 'fixture-code', 'https://example.test/api/facebook/callback', async url => {
    const parsed = new URL(url); calls++;
    if (calls === 1) { assert.equal(parsed.searchParams.get('redirect_uri'), 'https://example.test/api/facebook/callback'); assert.equal(parsed.searchParams.get('code'), 'fixture-code'); return ok({ access_token: 'short', expires_in: 10 }); }
    assert.equal(parsed.searchParams.get('fb_exchange_token'), 'short');
    return ok({ access_token: 'long', expires_in: 1000 });
  });
  assert.equal(grant.token, 'long'); assert.ok(grant.expires > Date.now() + 900000);
});
test('Encrypted credentials use fresh IVs and fail under a different key', async () => {
  const key = randomSecret();
  const first = await encrypt('private-page-token', key), second = await encrypt('private-page-token', key);
  assert.notEqual(first, second); assert.equal(first.includes('private-page-token'), false);
  assert.equal(await decrypt(first, key), 'private-page-token');
  await assert.rejects(decrypt(first, randomSecret()));
});
test('Password verification rejects a different password and uses per-account salts', async () => {
  const a = await passwordHash('local-test-password', 'salt-a'), b = await passwordHash('local-test-password', 'salt-b');
  assert.notEqual(a, b); assert.equal(secureEqual(a, await passwordHash('wrong-password', 'salt-a')), false); assert.equal(secureEqual(a, a), true);
});
