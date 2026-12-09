import {
  applicationDefault,
  cert,
  getApp,
  getApps,
  initializeApp,
  type App,
} from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage, type Storage } from 'firebase-admin/storage';
import { getFirebaseConfig, type FirebaseServerConfig } from './config';

type CachedFirebase = {
  signature: string;
  app: App;
  db: Firestore;
  storage: Storage;
  config: FirebaseServerConfig;
};

const globalFirebase = globalThis as typeof globalThis & {
  __vbFirebaseState?: CachedFirebase;
  __vbFirebaseTestOverrides?: {
    db?: Firestore;
    storageBucket?: unknown;
  };
};

const APP_NAME = 'viet-bac-page-hub';

function configSignature(cfg: FirebaseServerConfig): string {
  return [
    cfg.projectId,
    cfg.clientEmail || '',
    cfg.databaseId || '(default)',
    cfg.storageBucket,
    cfg.firestoreEmulatorHost || '',
    cfg.storageEmulatorHost || '',
  ].join('|');
}

function getOrCreateState(requireBucket = false): CachedFirebase {
  const cfg = getFirebaseConfig({ requireBucket });
  const sig = configSignature(cfg);
  const existing = globalFirebase.__vbFirebaseState;
  if (existing && existing.signature === sig) {
    return existing;
  }

  let app: App;
  const named = getApps().find((a) => a.name === APP_NAME);
  if (named) {
    app = getApp(APP_NAME);
  } else if (cfg.clientEmail && cfg.privateKey) {
    app = initializeApp(
      {
        credential: cert({
          projectId: cfg.projectId,
          clientEmail: cfg.clientEmail,
          privateKey: cfg.privateKey,
        }),
        projectId: cfg.projectId,
        ...(cfg.storageBucket ? { storageBucket: cfg.storageBucket } : {}),
      },
      APP_NAME
    );
  } else if (cfg.useApplicationDefault) {
    app = initializeApp(
      {
        credential: applicationDefault(),
        projectId: cfg.projectId,
        ...(cfg.storageBucket ? { storageBucket: cfg.storageBucket } : {}),
      },
      APP_NAME
    );
  } else {
    // Emulator mode (FIRESTORE_EMULATOR_HOST / FIREBASE_STORAGE_EMULATOR_HOST)
    app = initializeApp(
      {
        projectId: cfg.projectId,
        ...(cfg.storageBucket ? { storageBucket: cfg.storageBucket } : {}),
      },
      APP_NAME
    );
  }

  const db = cfg.databaseId ? getFirestore(app, cfg.databaseId) : getFirestore(app);
  try {
    db.settings({ ignoreUndefinedProperties: true });
  } catch {
    // Firestore settings may already be locked if module hot-reloaded in dev.
  }
  const storage = getStorage(app);

  const state: CachedFirebase = { signature: sig, app, db, storage, config: cfg };
  globalFirebase.__vbFirebaseState = state;
  return state;
}

export function getFirestoreDb(): Firestore {
  if (globalFirebase.__vbFirebaseTestOverrides?.db) {
    return globalFirebase.__vbFirebaseTestOverrides.db;
  }
  return getOrCreateState(false).db;
}

export function getFirebaseBucket() {
  if (globalFirebase.__vbFirebaseTestOverrides?.storageBucket) {
    return globalFirebase.__vbFirebaseTestOverrides.storageBucket as ReturnType<Storage['bucket']>;
  }
  const state = getOrCreateState(true);
  return state.storage.bucket(state.config.storageBucket);
}

export function canSignStorageUrls(): boolean {
  try {
    return getFirebaseConfig({ requireBucket: false }).hasSigningCredentials;
  } catch {
    return false;
  }
}

export function setFirebaseTestOverrides(
  overrides: { db?: Firestore; storageBucket?: unknown } | null
): void {
  if (process.env.NODE_ENV === 'production' && process.env.VB_ALLOW_TEST_OVERRIDES !== '1') {
    throw new Error('Test overrides cannot be enabled in production.');
  }
  globalFirebase.__vbFirebaseTestOverrides = overrides ?? undefined;
}
