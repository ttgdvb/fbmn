import crypto from 'node:crypto';
import { getBootstrapSecret } from './config';
import { HubError } from '../meta.mjs';
import { digest, secureEqual } from '../security.mjs';

export function isBootstrapConfigured(): boolean {
  return getBootstrapSecret().length >= 12;
}

export async function verifyBootstrapSecret(provided: unknown): Promise<void> {
  const expected = getBootstrapSecret();
  if (expected.length < 12) {
    throw new HubError(
      'Máy chủ chưa cấu hình mã kích hoạt chủ hệ thống (OWNER_BOOTSTRAP_SECRET tối thiểu 12 ký tự).',
      503
    );
  }
  if (typeof provided !== 'string' || !provided) {
    throw new HubError('Nhập mã kích hoạt chủ hệ thống.', 403);
  }
  const [actualHash, expectedHash] = await Promise.all([
    digest(provided),
    digest(expected),
  ]);
  if (!secureEqual(actualHash, expectedHash)) {
    throw new HubError('Mã kích hoạt chủ hệ thống chưa đúng.', 403);
  }
}

function stagingSigningKey(): string {
  const envKey = process.env.HUB_ENCRYPTION_KEY?.trim();
  if (envKey) return `staging-v1|${envKey}`;
  const fallback =
    (globalThis as { __hubStagingKey?: string }).__hubStagingKey ||
    ((globalThis as { __hubStagingKey?: string }).__hubStagingKey =
      crypto.randomBytes(32).toString('hex'));
  return `staging-v1|${fallback}`;
}

export function signStagingClaim(parts: string[]): string {
  return crypto
    .createHmac('sha256', stagingSigningKey())
    .update(parts.join('|'))
    .digest('hex');
}

export function verifyStagingClaim(parts: string[], token: unknown): boolean {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/i.test(token)) return false;
  const expected = signStagingClaim(parts);
  return secureEqual(token.toLowerCase(), expected);
}
