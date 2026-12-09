import { getStorageDriver } from './config';
import { createLocalStorage } from './storage-local';
import { createS3Storage, type HubStorage } from './storage-s3';

const globalStorage = globalThis as typeof globalThis & {
  __hubStorageDrivers?: Map<string, HubStorage>;
};

export function getStorage(): HubStorage {
  const driver = getStorageDriver();
  const cache = (globalStorage.__hubStorageDrivers ??= new Map<string, HubStorage>());
  const cached = cache.get(driver);
  if (cached) return cached;

  const instance = driver === 's3' ? createS3Storage() : createLocalStorage();
  cache.set(driver, instance);
  return instance;
}

export type { HubStorage, VerifiedPart } from './storage-s3';
