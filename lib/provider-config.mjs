import { HubError, validateVersion } from './meta.mjs';

export const activationMessage = 'Kết nối Facebook chưa được kích hoạt cho hệ thống này. Vui lòng liên hệ người vận hành.';

// These values belong to the webapp operator, never to a Page-management form.
export function providerConfig(values) {
  const appId = String(values.META_APP_ID || '').trim();
  const appSecret = String(values.META_APP_SECRET || '').trim();
  const graphVersion = String(values.META_GRAPH_VERSION || '').trim();
  const configId = String(values.META_CONFIG_ID || '').trim();
  if (![appId, appSecret, graphVersion, configId].some(Boolean)) return null;
  try {
    if (!/^\d{5,32}$/.test(appId) || !appSecret || appSecret.length > 512 || (configId && !/^\d{5,32}$/.test(configId))) throw new Error('Incomplete provider configuration');
    validateVersion(graphVersion);
  } catch {
    throw new HubError(activationMessage, 503);
  }
  return { appId, appSecret, graphVersion, configId };
}
