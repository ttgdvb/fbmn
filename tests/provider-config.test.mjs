import test from 'node:test';
import assert from 'node:assert/strict';
import { providerConfig, activationMessage } from '../lib/provider-config.mjs';

test('An unactivated provider has no implicit shared Meta application', () => {
  assert.equal(providerConfig({}), null);
});

test('Provider configuration requires a complete, valid server-side application', () => {
  for (const values of [
    { META_APP_ID: '123456789' },
    { META_APP_ID: '123456789', META_APP_SECRET: 'fixture-secret', META_GRAPH_VERSION: 'invalid' },
    { META_APP_ID: '123456789', META_APP_SECRET: 'fixture-secret', META_GRAPH_VERSION: 'v25.0', META_CONFIG_ID: 'invalid' },
  ]) assert.throws(() => providerConfig(values), e => e.status === 503 && e.message === activationMessage && !e.message.includes('fixture-secret'));
});

test('Provider can prepare Meta once without collecting configuration from Page users', () => {
  const values = { META_APP_ID: '123456789', META_APP_SECRET: 'fixture-secret', META_GRAPH_VERSION: 'v25.0', META_CONFIG_ID: '987654321' };
  assert.deepEqual(providerConfig(values), { appId: '123456789', appSecret: 'fixture-secret', graphVersion: 'v25.0', configId: '987654321' });
});
