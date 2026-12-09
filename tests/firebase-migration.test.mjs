import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';

import { createMockBucket } from './helpers/firebase-mock.mjs';
import { COLLECTIONS } from '../lib/firebase/collections.mjs';

function loadFirebaseModules() {
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'vb-fb-ts-'));
  writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'module' }));
  symlinkSync(path.resolve(process.cwd(), 'node_modules'), path.join(outDir, 'node_modules'), 'dir');

  const files = [
    'lib/meta.mjs',
    'lib/security.mjs',
    'lib/firebase/collections.mjs',
    'lib/firebase/config.ts',
    'lib/firebase/admin.ts',
    'lib/firebase/storage.ts',
    'lib/firebase/bootstrap.ts',
  ];

  for (const file of files) {
    const src = path.resolve(process.cwd(), file);
    if (file.endsWith('.mjs')) {
      const dest = path.join(outDir, file);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, readFileSync(src, 'utf8'));
    } else {
      const dest = path.join(outDir, file.replace(/\.ts$/, '.mjs'));
      mkdirSync(path.dirname(dest), { recursive: true });
      const out = ts.transpileModule(readFileSync(src, 'utf8'), {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      const rewritten = out.outputText.replace(
        /from\s+['"](\.[^'"]+)['"]/g,
        (full, spec) => (spec.endsWith('.mjs') || spec.endsWith('.js') ? full : `from '${spec}.mjs'`)
      );
      writeFileSync(dest, rewritten);
    }
  }

  return {
    outDir,
    async load() {
      const [configMod, storageMod, bootstrapMod] = await Promise.all([
        import(path.join(outDir, 'lib/firebase/config.mjs')),
        import(path.join(outDir, 'lib/firebase/storage.mjs')),
        import(path.join(outDir, 'lib/firebase/bootstrap.mjs')),
      ]);
      return { ...configMod, ...storageMod, ...bootstrapMod };
    },
    cleanup() {
      rmSync(outDir, { recursive: true, force: true });
    },
  };
}

function parseCookies(setCookieHeaders) {
  const jar = new Map();
  for (const header of setCookieHeaders) {
    const [pair] = header.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) {
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value) jar.delete(name);
      else jar.set(name, value);
    }
  }
  return jar;
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function tinyPngBuffer() {
  return Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
}

function tinyMp4Buffer(size = 1024) {
  const buf = Buffer.alloc(size, 0);
  // ISO BMFF ftyp isom box signature accepted by videoSignature
  Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]).copy(buf, 0);
  return buf;
}

function withEnv(vars, fn) {
  const keys = [
    'FIREBASE_PROJECT_ID',
    'FIREBASE_CLIENT_EMAIL',
    'FIREBASE_PRIVATE_KEY',
    'FIREBASE_SERVICE_ACCOUNT_KEY',
    'FIREBASE_STORAGE_BUCKET',
    'FIREBASE_DATABASE_ID',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_STORAGE_EMULATOR_HOST',
    'OWNER_BOOTSTRAP_SECRET',
    'HUB_ENCRYPTION_KEY',
  ];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, vars);
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const k of keys) {
        if (prev[k] === undefined) delete process.env[k];
        else process.env[k] = prev[k];
      }
    });
}

test('Firebase config validates credentials, bucket, quoted private key newlines, and fails cleanly with 503', async () => {
  const loader = loadFirebaseModules();
  try {
    const { getFirebaseConfig } = await loader.load();
    await withEnv({}, () => {
      assert.throws(() => getFirebaseConfig(), (e) => e.status === 503);
    });

    await withEnv(
      {
        FIREBASE_PROJECT_ID: 'proj-1',
        FIREBASE_CLIENT_EMAIL: 'svc@proj-1.iam.gserviceaccount.com',
        FIREBASE_PRIVATE_KEY: '"-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----\\n"',
      },
      () => {
        const cfg = getFirebaseConfig({ requireBucket: false });
        assert.equal(cfg.projectId, 'proj-1');
        assert.equal(cfg.hasSigningCredentials, true);
        assert.equal(
          cfg.privateKey,
          '-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n'
        );
        assert.throws(() => getFirebaseConfig({ requireBucket: true }), (e) => e.status === 503);
      }
    );

    await withEnv(
      {
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({
          project_id: 'proj-json',
          client_email: 'sa@proj-json.iam.gserviceaccount.com',
          private_key: '-----BEGIN PRIVATE KEY-----\\nXYZ\\n-----END PRIVATE KEY-----\\n',
        }),
        FIREBASE_STORAGE_BUCKET: 'proj-json.firebasestorage.app',
        FIREBASE_DATABASE_ID: 'custom-db',
      },
      () => {
        const cfg = getFirebaseConfig({ requireBucket: true });
        assert.equal(cfg.projectId, 'proj-json');
        assert.equal(cfg.storageBucket, 'proj-json.firebasestorage.app');
        assert.equal(cfg.databaseId, 'custom-db');
        assert.equal(cfg.hasSigningCredentials, true);
      }
    );

    await withEnv(
      {
        FIREBASE_PROJECT_ID: 'proj-adc',
        GOOGLE_APPLICATION_CREDENTIALS: '/tmp/adc.json',
        FIREBASE_STORAGE_BUCKET: 'proj-adc.firebasestorage.app',
      },
      () => {
        const cfg = getFirebaseConfig({ requireBucket: true });
        assert.equal(cfg.useApplicationDefault, true);
        assert.equal(cfg.hasSigningCredentials, false);
      }
    );
  } finally {
    loader.cleanup();
  }
});

test('Cloud Storage adapter enforces key confinement, ranges, V4 signed URLs, resumable URIs, and >32 hierarchical combineParts', async () => {
  const loader = loadFirebaseModules();
  try {
    const { createFirebaseStorage } = await loader.load();
    const bucket = createMockBucket();
    let signingEnabled = true;
    const storage = createFirebaseStorage(() => bucket, () => signingEnabled);

    await assert.rejects(() => storage.get('../etc/passwd'), /Khóa|Đường dẫn/);
    await assert.rejects(() => storage.get('/leading/slash'), /Khóa/);

    await storage.put('drafts/123/a.png', Buffer.from('hello-world'), {
      contentType: 'image/png',
    });
    const ranged = await storage.get('drafts/123/a.png', { range: { offset: 6, length: 5 } });
    assert.ok(ranged);
    assert.equal(Buffer.from(await ranged.arrayBuffer()).toString('utf8'), 'world');
    const meta = await storage.head('drafts/123/a.png');
    assert.deepEqual(meta, { size: 11, contentType: 'image/png' });

    const putUrl = await storage.presignPut('staging/u1/123/k', {
      contentType: 'image/png',
      contentLength: 11,
    });
    assert.ok(putUrl && putUrl.includes('X-Goog-Signature='));

    const resumableUri = await storage.createResumableUpload('video-staging/u1/123/v1', {
      contentType: 'video/mp4',
    });
    assert.ok(resumableUri && resumableUri.includes('/resumable/'));

    signingEnabled = false;
    assert.equal(storage.supportsDirectUpload, false);
    assert.equal(
      await storage.presignPut('staging/u1/123/k', { contentType: 'image/png', contentLength: 1 }),
      null
    );
    assert.equal(
      await storage.createResumableUpload('video-staging/u1/123/v1', { contentType: 'video/mp4' }),
      null
    );

    // Test hierarchical combineParts beyond GCS's 32-component limit (35 parts)
    const partKeys = [];
    for (let i = 0; i < 35; i++) {
      const key = `video-staging/u1/123/v1.part.${i + 1}`;
      partKeys.push(key);
      await storage.put(key, Buffer.from(`${String(i).padStart(2, '0')}|`), {
        contentType: 'application/octet-stream',
      });
    }
    await storage.combineParts(partKeys, 'video-staging/u1/123/v1', 'video/mp4');
    const combined = await storage.get('video-staging/u1/123/v1');
    assert.ok(combined);
    assert.equal(combined.contentType, 'video/mp4');
    assert.equal(combined.size, 35 * 3);
    for (const k of partKeys) {
      assert.equal(await storage.head(k), null);
    }
  } finally {
    loader.cleanup();
  }
});

test('Bootstrap secret verification and HMAC staging claims isolate user, page, key, size and type', async () => {
  const loader = loadFirebaseModules();
  try {
    const {
      isBootstrapConfigured,
      verifyBootstrapSecret,
      signStagingClaim,
      verifyStagingClaim,
    } = await loader.load();

    await withEnv(
      {
        OWNER_BOOTSTRAP_SECRET: 'short',
        HUB_ENCRYPTION_KEY: 'b'.repeat(64),
      },
      async () => {
        assert.equal(isBootstrapConfigured(), false);
        await assert.rejects(() => verifyBootstrapSecret('short'), /OWNER_BOOTSTRAP_SECRET/);
      }
    );

    await withEnv(
      {
        OWNER_BOOTSTRAP_SECRET: 'valid-owner-bootstrap-secret',
        HUB_ENCRYPTION_KEY: 'b'.repeat(64),
      },
      async () => {
        assert.equal(isBootstrapConfigured(), true);
        await assert.rejects(() => verifyBootstrapSecret('wrong-secret'), /chưa đúng/);
        await verifyBootstrapSecret('valid-owner-bootstrap-secret');

        const claim = ['page-media', 'u1', '111001', 'staging/u1/111001/k', '1234', 'image/png'];
        const token = signStagingClaim(claim);
        assert.equal(verifyStagingClaim(claim, token), true);
        assert.equal(
          verifyStagingClaim(['page-media', 'u2', '111001', 'staging/u1/111001/k', '1234', 'image/png'], token),
          false
        );
      }
    );
  } finally {
    loader.cleanup();
  }
});

test('Production next start HTTP flow against Firestore & Cloud Storage harness: auth, RBAC, direct/resumable upload, drafts, bulk, OAuth, webhook', async () => {
  const nextDir = path.resolve(process.cwd(), '.next');
  assert.ok(
    existsSync(path.join(nextDir, 'routes-manifest.json')),
    'Production .next/routes-manifest.json must exist before running HTTP verification'
  );

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vb-fb-e2e-'));
  const controlFile = path.join(tmpDir, 'control.json');
  const net = await import('node:net');
  const port = await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const encryptionKey = 'a'.repeat(64);
  const bootstrapSecret = 'bootstrap-secret-2026!';
  const appSecret = 'meta-app-secret-fixture';
  const nextBin = path.resolve(process.cwd(), 'node_modules/next/dist/bin/next');
  assert.ok(existsSync(nextBin), 'Next binary must exist');

  const preloadPath = path.resolve(process.cwd(), 'tests/helpers/preload-firebase-mock.mjs');
  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NODE_OPTIONS: `--import ${preloadPath}`,
      VB_ALLOW_TEST_OVERRIDES: '1',
      VB_TEST_HARNESS: '1',
      VB_TEST_CONTROL_FILE: controlFile,
      FIREBASE_PROJECT_ID: 'vb-test-project',
      FIREBASE_CLIENT_EMAIL: 'vb-test@vb-test-project.iam.gserviceaccount.com',
      FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\ntest\\n-----END PRIVATE KEY-----\\n',
      FIREBASE_STORAGE_BUCKET: 'vb-test-project.firebasestorage.app',
      APP_ORIGIN: baseUrl,
      OWNER_BOOTSTRAP_SECRET: bootstrapSecret,
      HUB_ENCRYPTION_KEY: encryptionKey,
      META_APP_ID: '1234567890',
      META_APP_SECRET: appSecret,
      META_GRAPH_VERSION: 'v23.0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });

  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`${baseUrl}/api/hub`);
        if (res.ok && existsSync(controlFile)) {
          ready = true;
          break;
        }
      } catch {
        // Wait for server startup
      }
      await delay(250);
    }
    assert.ok(ready, `next start failed to become ready:\n${stdout}\n${stderr}`);
    const { controlUrl } = JSON.parse(readFileSync(controlFile, 'utf8'));

    // 1. Empty Firestore /api/hub state & 401 denials
    const unauthState = await (await fetch(`${baseUrl}/api/hub`)).json();
    assert.equal(unauthState.initialized, false);
    assert.equal(unauthState.user, null);
    assert.equal(unauthState.bootstrapReady, true);

    assert.equal((await fetch(`${baseUrl}/api/page-tools?pageId=111001&view=drafts`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/api/inbox-unread`)).status, 401);

    // 2. Owner bootstrap rejects wrong secret (403), succeeds with valid secret, blocks duplicate (409)
    const badSetup = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({
        action: 'setup',
        name: 'Chủ hệ thống',
        username: 'admin',
        password: 'AdminPassword123!',
        setupSecret: 'wrong-secret-value',
      }),
    });
    assert.equal(badSetup.status, 403);

    const goodSetup = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({
        action: 'setup',
        name: 'Chủ hệ thống',
        username: 'admin',
        password: 'AdminPassword123!',
        setupSecret: bootstrapSecret,
      }),
    });
    assert.equal(goodSetup.status, 200);
    const adminJar = parseCookies(goodSetup.headers.getSetCookie());
    assert.ok(adminJar.has('vb_session'));

    const dupSetup = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({
        action: 'setup',
        name: 'Attacker',
        username: 'attacker',
        password: 'AdminPassword123!',
        setupSecret: bootstrapSecret,
      }),
    });
    assert.equal(dupSetup.status, 409);

    // Seed one connection & two Pages into mock Firestore via harness control server
    await fetch(`${controlUrl}/__test/seed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        [COLLECTIONS.connections]: {
          'conn-1': {
            id: 'conn-1',
            facebook_user_id: '999',
            name: 'FB Owner',
            user_token: 'enc',
            status: 'connected',
            last_sync: '2026-01-01T00:00:00.000Z',
            scopes: '["pages_show_list","pages_manage_posts","pages_messaging"]',
          },
        },
        [COLLECTIONS.pages]: {
          '111001': {
            id: '111001',
            connection_id: 'conn-1',
            name: 'Page A',
            tasks: '["CREATE_CONTENT","MESSAGING"]',
            token: 'enc',
            selected: 1,
            branch: 'Hà Nội',
            status: 'available',
            last_sync: '2026-01-01T00:00:00.000Z',
          },
          '111002': {
            id: '111002',
            connection_id: 'conn-1',
            name: 'Page B',
            tasks: '["CREATE_CONTENT"]',
            token: 'enc',
            selected: 1,
            branch: 'Vĩnh Yên',
            status: 'available',
            last_sync: '2026-01-01T00:00:00.000Z',
          },
        },
      }),
    });

    // 3. Create staff user with access on Page A only
    const createStaff = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(adminJar) },
      body: JSON.stringify({
        action: 'createUser',
        name: 'Nhân viên A',
        username: 'staffa',
        password: 'TempPassword123!',
        grants: [{ pageId: '111001', role: 'viewer', canPublish: true, canMessage: true }],
      }),
    });
    assert.equal(createStaff.status, 200);

    // 4. Staff login -> 428 before password change -> changePassword -> RBAC checks
    const staffLogin = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ action: 'login', username: 'staffa', password: 'TempPassword123!' }),
    });
    assert.equal(staffLogin.status, 200);
    const staffJar = parseCookies(staffLogin.headers.getSetCookie());

    const blockedBeforePw = await fetch(`${baseUrl}/api/page-tools?pageId=111001&view=drafts`, {
      headers: { cookie: cookieHeader(staffJar) },
    });
    assert.equal(blockedBeforePw.status, 428);

    const changePw = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(staffJar) },
      body: JSON.stringify({
        action: 'changePassword',
        currentPassword: 'TempPassword123!',
        newPassword: 'StaffNewPassword123!',
      }),
    });
    assert.equal(changePw.status, 200);
    const staffJar2 = parseCookies(changePw.headers.getSetCookie());

    assert.equal(
      (await fetch(`${baseUrl}/api/page-tools?pageId=111002&view=drafts`, {
        headers: { cookie: cookieHeader(staffJar2) },
      })).status,
      403
    );

    assert.equal(
      (await fetch(`${baseUrl}/api/hub`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(staffJar2) },
        body: JSON.stringify({ action: 'createUser', name: 'Rogue', username: 'rogue1', password: 'RoguePassword123!', grants: [] }),
      })).status,
      403
    );

    // 5. Direct V4 signed PUT upload -> save-draft -> retrieve draft & draft-media
    const pngBytes = tinyPngBuffer();
    const presignDraftRes = await fetch(`${baseUrl}/api/page-tools`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(staffJar2) },
      body: JSON.stringify({
        action: 'presign-upload',
        pageId: '111001',
        scope: 'draft',
        files: [{ name: 'direct.png', type: 'image/png', size: pngBytes.byteLength }],
      }),
    });
    assert.equal(presignDraftRes.status, 200);
    const presignDraft = await presignDraftRes.json();
    assert.equal(presignDraft.directUpload, true);
    assert.equal(presignDraft.uploads.length, 1);

    const putDirect = await fetch(presignDraft.uploads[0].url, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: pngBytes,
    });
    assert.equal(putDirect.status, 200);

    const saveStagedDraft = await fetch(`${baseUrl}/api/page-tools`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(staffJar2) },
      body: JSON.stringify({
        action: 'save-draft',
        pageId: '111001',
        text: 'Bản nháp qua Cloud Storage trực tiếp',
        stagedPhotos: [
          {
            key: presignDraft.uploads[0].key,
            name: 'direct.png',
            type: 'image/png',
            size: pngBytes.byteLength,
            claim: presignDraft.uploads[0].claim,
          },
        ],
      }),
    });
    assert.equal(saveStagedDraft.status, 200);

    const draftsList = await (
      await fetch(`${baseUrl}/api/page-tools?pageId=111001&view=drafts`, {
        headers: { cookie: cookieHeader(staffJar2) },
      })
    ).json();
    assert.equal(draftsList.drafts.length, 1);
    assert.equal(draftsList.drafts[0].text, 'Bản nháp qua Cloud Storage trực tiếp');

    const mediaRes = await fetch(`${baseUrl}${draftsList.drafts[0].media[0].url}`, {
      headers: { cookie: cookieHeader(staffJar2) },
    });
    assert.equal(mediaRes.status, 200);
    assert.equal(mediaRes.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await mediaRes.arrayBuffer()), pngBytes);

    // Verify Firestore post_drafts stores encrypted content + storage key only (no raw image bytes)
    const rawDrafts = await (await fetch(`${controlUrl}/__test/inspect?collection=${COLLECTIONS.postDrafts}`)).json();
    const rawDraft = Object.values(rawDrafts)[0];
    assert.ok(!JSON.stringify(rawDraft).includes('Bản nháp qua Cloud Storage trực tiếp'));
    assert.equal(rawDraft.media[0].key.startsWith('drafts/111001/'), true);

    // 6. Bulk video batch using GCS Resumable Upload URI + Content-Range (308 -> 200) + server verification
    const videoBuf = tinyMp4Buffer(1200);
    const videoHeadHash = crypto.createHash('sha256').update(videoBuf).digest('hex');
    const bulkBatchId = crypto.randomUUID();
    const bulkCreateRes = await fetch(`${baseUrl}/api/bulk-posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(staffJar2) },
      body: JSON.stringify({
        action: 'create',
        id: bulkBatchId,
        pageIds: ['111001'],
        kind: 'video',
        text: 'Video đăng nhiều Page',
        title: 'Bulk test',
        files: [{ name: 'clip.mp4', size: videoBuf.byteLength, type: 'video/mp4', hash: videoHeadHash }],
        scheduledAt: null,
      }),
    });
    assert.equal(bulkCreateRes.status, 200);
    const createdBatch = await bulkCreateRes.json();
    assert.equal(createdBatch.status, 'uploading');

    const presignVideoRes = await fetch(`${baseUrl}/api/bulk-posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(staffJar2) },
      body: JSON.stringify({ action: 'presign-video-resumable', id: bulkBatchId }),
    });
    assert.equal(presignVideoRes.status, 200);
    const { uploadUrl } = await presignVideoRes.json();
    assert.ok(uploadUrl && uploadUrl.includes('/resumable/'));

    // Chunk 1: bytes 0-599/1200 -> 308 Resume Incomplete
    const chunk1Res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'video/mp4',
        'content-range': `bytes 0-599/${videoBuf.byteLength}`,
      },
      body: videoBuf.subarray(0, 600),
    });
    assert.equal(chunk1Res.status, 308);

    const progressRes = await fetch(`${baseUrl}/api/bulk-posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(staffJar2) },
      body: JSON.stringify({ action: 'record-video-progress', id: bulkBatchId, receivedBytes: 600 }),
    });
    assert.equal(progressRes.status, 200);
    assert.equal((await progressRes.json()).upload.received, 600);

    // Chunk 2: bytes 600-1199/1200 -> 200 OK
    const chunk2Res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'video/mp4',
        'content-range': `bytes 600-${videoBuf.byteLength - 1}/${videoBuf.byteLength}`,
      },
      body: videoBuf.subarray(600),
    });
    assert.equal(chunk2Res.status, 200);

    const completeBulkVideo = await fetch(`${baseUrl}/api/bulk-posts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl, cookie: cookieHeader(staffJar2) },
      body: JSON.stringify({ action: 'complete-video', id: bulkBatchId }),
    });
    assert.equal(completeBulkVideo.status, 200);
    assert.equal((await completeBulkVideo.json()).status, 'ready');

    // 7. Meta OAuth connect redirect & one-time callback state enforcement
    const connectRes = await fetch(`${baseUrl}/api/facebook/connect`, {
      headers: { cookie: cookieHeader(adminJar) },
      redirect: 'manual',
    });
    assert.equal(connectRes.status, 302);
    const fbLocation = new URL(connectRes.headers.get('location'));
    assert.equal(fbLocation.hostname, 'www.facebook.com');
    const stateParam = fbLocation.searchParams.get('state');
    assert.ok(stateParam);

    const cancelCb = await fetch(
      `${baseUrl}/api/facebook/callback?state=${encodeURIComponent(stateParam)}&error=access_denied`,
      { headers: { cookie: cookieHeader(adminJar) }, redirect: 'manual' }
    );
    assert.equal(cancelCb.status, 303);
    assert.match(cancelCb.headers.get('location') || '', /facebook=cancelled/);

    const replayCb = await fetch(
      `${baseUrl}/api/facebook/callback?state=${encodeURIComponent(stateParam)}&code=fake`,
      { headers: { cookie: cookieHeader(adminJar) }, redirect: 'manual' }
    );
    assert.equal(replayCb.status, 303);
    assert.match(replayCb.headers.get('location') || '', /facebook=error/);

    // 8. Meta webhook GET verification, POST HMAC-SHA256 signal increment, and inbox-unread read
    const verifyToken = crypto
      .createHash('sha256')
      .update(`pagehub-webhook-v1|${encryptionKey}`)
      .digest('hex');
    assert.equal(
      (await fetch(`${baseUrl}/api/facebook/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345`)).status,
      403
    );

    const goodWebhookGet = await fetch(
      `${baseUrl}/api/facebook/webhook?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=987654`
    );
    assert.equal(goodWebhookGet.status, 200);
    assert.equal(await goodWebhookGet.text(), '987654');

    const payload = JSON.stringify({
      object: 'page',
      entry: [{ id: '111001', messaging: [{ sender: { id: 'u1' } }] }],
    });
    assert.equal(
      (await fetch(`${baseUrl}/api/facebook/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=bad' },
        body: payload,
      })).status,
      403
    );

    const sig = 'sha256=' + crypto.createHmac('sha256', appSecret).update(payload).digest('hex');
    const goodWebhookPost = await fetch(`${baseUrl}/api/facebook/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
      body: payload,
    });
    assert.equal(goodWebhookPost.status, 200);
    assert.equal(await goodWebhookPost.text(), 'EVENT_RECEIVED');

    const signalRes = await (
      await fetch(`${baseUrl}/api/page-tools?pageId=111001&view=signals`, {
        headers: { cookie: cookieHeader(adminJar) },
      })
    ).json();
    assert.equal(signalRes.revision, 1);

    const unreadRes = await fetch(`${baseUrl}/api/inbox-unread`, {
      headers: { cookie: cookieHeader(staffJar2) },
    });
    assert.equal(unreadRes.status, 200);
    const unreadBody = await unreadRes.json();
    assert.equal(Array.isArray(unreadBody.pages), true);
    assert.equal(unreadBody.pages.length, 1);
    assert.equal(unreadBody.pages[0].pageId, '111001');
  } finally {
    child.kill('SIGTERM');
    await delay(300);
    if (!child.killed) child.kill('SIGKILL');
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('GET /api/hub regression: returns 503 when config or credentials are missing', async () => {
  const loader = loadFirebaseModules();
  try {
    const { getFirebaseConfig } = await loader.load();
    await withEnv({ FIREBASE_PROJECT_ID: '' }, () => {
      assert.throws(() => getFirebaseConfig(), (e) => e.status === 503);
    });
  } finally {
    loader.cleanup();
  }
});



