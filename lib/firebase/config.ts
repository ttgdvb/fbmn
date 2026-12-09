import { HubError } from '../meta.mjs';

export interface FirebaseServerConfig {
  projectId: string;
  clientEmail?: string;
  privateKey?: string;
  storageBucket: string;
  databaseId?: string;
  useApplicationDefault: boolean;
  firestoreEmulatorHost?: string;
  storageEmulatorHost?: string;
  hasSigningCredentials: boolean;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function normalizePrivateKey(value: string): string {
  return unquote(value).replace(/\\n/g, '\n');
}

function parseServiceAccountJson(): {
  projectId?: string;
  clientEmail?: string;
  privateKey?: string;
} | null {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as {
      project_id?: string;
      client_email?: string;
      private_key?: string;
    };
    return {
      projectId: parsed.project_id?.trim(),
      clientEmail: parsed.client_email?.trim(),
      privateKey: parsed.private_key ? normalizePrivateKey(parsed.private_key) : undefined,
    };
  } catch {
    throw new HubError(
      'FIREBASE_SERVICE_ACCOUNT_KEY không phải JSON hợp lệ.',
      503
    );
  }
}

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
}

export function getFirebaseConfig(options?: { requireBucket?: boolean }): FirebaseServerConfig {
  if (typeof window !== 'undefined') {
    throw new Error('Firebase Admin config cannot be accessed in browser code.');
  }

  const serviceAccount = parseServiceAccountJson();
  const fileConfig = (() => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return require('../../firebase-applet-config.json') as {
        projectId?: string;
        firestoreDatabaseId?: string;
        storageBucket?: string;
      };
    } catch {
      return {};
    }
  })();

  const projectId =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.GOOGLE_CLOUD_PROJECT?.trim() ||
    serviceAccount?.projectId ||
    fileConfig.projectId ||
    '';
  const clientEmail =
    process.env.FIREBASE_CLIENT_EMAIL?.trim() || serviceAccount?.clientEmail || '';
  const privateKey = process.env.FIREBASE_PRIVATE_KEY
    ? normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY)
    : serviceAccount?.privateKey || '';
  const storageBucket =
    process.env.FIREBASE_STORAGE_BUCKET?.trim() || fileConfig.storageBucket || '';
  const databaseId =
    process.env.FIREBASE_DATABASE_ID?.trim() || fileConfig.firestoreDatabaseId || undefined;
  const firestoreEmulatorHost = process.env.FIRESTORE_EMULATOR_HOST?.trim() || undefined;
  const storageEmulatorHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST?.trim() || undefined;
  const hasExplicitCert = Boolean(clientEmail && privateKey);
  const hasAdc = Boolean(process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()) || !hasExplicitCert;
  const isEmulator = Boolean(firestoreEmulatorHost);

  if (!projectId && !isEmulator) {
    throw new HubError(
      'Firebase chưa được cấu hình. Cần đặt FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY và FIREBASE_STORAGE_BUCKET.',
      503
    );
  }

  if (options?.requireBucket && !storageBucket) {
    throw new HubError(
      'Thiếu cấu hình kho tệp Cloud Storage for Firebase (FIREBASE_STORAGE_BUCKET).',
      503
    );
  }

  return {
    projectId: projectId || 'demo-viet-bac-page-hub',
    clientEmail: clientEmail || undefined,
    privateKey: privateKey || undefined,
    storageBucket,
    databaseId,
    useApplicationDefault: hasAdc,
    firestoreEmulatorHost,
    storageEmulatorHost,
    hasSigningCredentials: hasExplicitCert,
  };
}

export function getBootstrapSecret(): string {
  return process.env.OWNER_BOOTSTRAP_SECRET?.trim() || '';
}

export function getRuntimeConfig() {
  return {
    HUB_ENCRYPTION_KEY: process.env.HUB_ENCRYPTION_KEY || '',
    APP_ORIGIN: process.env.APP_ORIGIN || '',
    META_APP_ID: process.env.META_APP_ID || '',
    META_APP_SECRET: process.env.META_APP_SECRET || '',
    META_GRAPH_VERSION: process.env.META_GRAPH_VERSION || '',
    META_CONFIG_ID: process.env.META_CONFIG_ID || '',
  };
}
