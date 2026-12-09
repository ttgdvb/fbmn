import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import ts from 'typescript';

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

function tinyPngBlob() {
  const bytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
  return new Blob([bytes], { type: 'image/png' });
}

function loadPlatformModule(relPath, outDir) {
  writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'module' }));
  const nm = path.join(outDir, 'node_modules');
  if (!existsSync(nm)) {
    symlinkSync(path.resolve(process.cwd(), 'node_modules'), nm, 'dir');
  }
  const files = [
    'lib/meta.mjs',
    'lib/security.mjs',
    'lib/platform/config.ts',
    'lib/platform/db-d1.ts',
    'lib/platform/bootstrap.ts',
    'lib/platform/storage-local.ts',
    'lib/platform/storage-s3.ts',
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
  return import(path.join(outDir, relPath.replace(/\.ts$/, '.mjs')));
}

test('D1 REST adapter issues parameterized queries and atomic batch requests', async () => {
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'vb-ts-'));
  const originalFetch = globalThis.fetch;
  const calls = [];

  process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acc-test';
  process.env.CLOUDFLARE_D1_DATABASE_ID = 'cf-db-test';
  process.env.CLOUDFLARE_API_TOKEN = 'cf-token-test';

  try {
    const { createD1RestDatabase } = await loadPlatformModule('lib/platform/db-d1.ts', outDir);
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url: String(url), body, headers: init.headers });
      if (body.batch) {
        if (body.batch.some((s) => s.sql.includes('FORCE_ROLLBACK'))) {
          return new Response(
            JSON.stringify({ success: false, errors: [{ message: 'UNIQUE constraint failed' }] }),
            { status: 400 }
          );
        }
        return new Response(
          JSON.stringify({
            success: true,
            result: body.batch.map(() => ({ success: true, results: [], meta: { changes: 1 } })),
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          result: [{ success: true, results: [{ id: 'row-1' }], meta: { changes: 1 } }],
        }),
        { status: 200 }
      );
    };

    const db = createD1RestDatabase();
    const row = await db.prepare('SELECT id FROM users WHERE username=?').bind('admin').first();
    assert.deepEqual(row, { id: 'row-1' });
    assert.equal(
      calls[0].url,
      'https://api.cloudflare.com/client/v4/accounts/cf-acc-test/d1/database/cf-db-test/query'
    );
    assert.deepEqual(calls[0].body, {
      sql: 'SELECT id FROM users WHERE username=?',
      params: ['admin'],
    });

    await db.batch([
      db.prepare('INSERT INTO workspace (id,platform_owner) VALUES (?,?)').bind('main', 'owner-bootstrap'),
      db.prepare('INSERT INTO users (id) VALUES (?)').bind('u-1'),
    ]);
    assert.deepEqual(calls[1].body, {
      batch: [
        { sql: 'INSERT INTO workspace (id,platform_owner) VALUES (?,?)', params: ['main', 'owner-bootstrap'] },
        { sql: 'INSERT INTO users (id) VALUES (?)', params: ['u-1'] },
      ],
    });

    await assert.rejects(
      () =>
        db.batch([
          db.prepare('INSERT INTO users (id) VALUES (?)').bind('u-2'),
          db.prepare('INSERT INTO FORCE_ROLLBACK VALUES (?)').bind('x'),
        ]),
      /UNIQUE constraint failed/
    );
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_D1_DATABASE_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('Local storage enforces key confinement and multipart assembly', async () => {
  const { createLocalStorage } = await import('../lib/platform/storage-local.ts');
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vb-storage-test-'));
  process.env.LOCAL_STORAGE_DIR = tempDir;

  try {
    const storage = createLocalStorage();
    await assert.rejects(() => storage.get('../etc/passwd'), /Invalid storage key/);

    await storage.put('drafts/123/a.png', Buffer.from('hello-world'), {
      httpMetadata: { contentType: 'image/png' },
    });
    const ranged = await storage.get('drafts/123/a.png', { range: { offset: 6, length: 5 } });
    assert.ok(ranged);
    assert.equal(Buffer.from(await ranged.arrayBuffer()).toString('utf8'), 'world');

    const mp = await storage.createMultipartUpload('bulk/u/b/video.mp4', {
      httpMetadata: { contentType: 'video/mp4' },
    });
    const p1 = await storage.resumeMultipartUpload('bulk/u/b/video.mp4', mp.uploadId).uploadPart(1, Buffer.from('ABC'));
    const p2 = await storage.resumeMultipartUpload('bulk/u/b/video.mp4', mp.uploadId).uploadPart(2, Buffer.from('DEFG'));
    const listed = await storage.listParts('bulk/u/b/video.mp4', mp.uploadId);
    assert.equal(listed.length, 2);
    await storage.resumeMultipartUpload('bulk/u/b/video.mp4', mp.uploadId).complete([
      { partNumber: 1, etag: p1.etag },
      { partNumber: 2, etag: p2.etag },
    ]);
    const merged = await storage.get('bulk/u/b/video.mp4');
    assert.equal(Buffer.from(await merged.arrayBuffer()).toString('utf8'), 'ABCDEFG');
  } finally {
    delete process.env.LOCAL_STORAGE_DIR;
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('Bootstrap secret verification, HMAC staging claims, and R2 presigned URL generation', async () => {
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'vb-boot-'));
  process.env.OWNER_BOOTSTRAP_SECRET = 'short';
  process.env.HUB_ENCRYPTION_KEY = 'b'.repeat(64);
  process.env.R2_ENDPOINT = 'https://acc123.r2.cloudflarestorage.com';
  process.env.R2_BUCKET = 'viet-bac-media';
  process.env.R2_ACCESS_KEY_ID = 'test-access-key';
  process.env.R2_SECRET_ACCESS_KEY = 'test-secret-key';

  try {
    const bootstrap = await loadPlatformModule('lib/platform/bootstrap.ts', outDir);
    assert.equal(bootstrap.isBootstrapConfigured(), false);
    await assert.rejects(() => bootstrap.verifyBootstrapSecret('short'), /OWNER_BOOTSTRAP_SECRET/);

    process.env.OWNER_BOOTSTRAP_SECRET = 'valid-owner-bootstrap-secret';
    assert.equal(bootstrap.isBootstrapConfigured(), true);
    await assert.rejects(() => bootstrap.verifyBootstrapSecret('wrong-secret'), /chưa đúng/);
    await bootstrap.verifyBootstrapSecret('valid-owner-bootstrap-secret');

    const token = bootstrap.signStagingClaim(['page-media', 'u1', '111001', 'staging/u1/111001/k', '1234', 'image/png']);
    assert.equal(
      bootstrap.verifyStagingClaim(['page-media', 'u1', '111001', 'staging/u1/111001/k', '1234', 'image/png'], token),
      true
    );
    assert.equal(
      bootstrap.verifyStagingClaim(['page-media', 'u2', '111001', 'staging/u1/111001/k', '1234', 'image/png'], token),
      false
    );

    const { createS3Storage } = await loadPlatformModule('lib/platform/storage-s3.ts', outDir);
    const s3 = createS3Storage();
    assert.equal(s3.supportsDirectUpload, true);
    const putUrl = await s3.presignPut('staging/u1/111001/k', {
      contentType: 'video/mp4',
      contentLength: 1024,
      expiresInSeconds: 300,
    });
    assert.ok(putUrl && putUrl.includes('viet-bac-media') && putUrl.includes('X-Amz-Signature='));
    const partUrl = await s3.presignUploadPart('video-staging/u1/111001/v1', 'up-1', 1, {
      contentLength: 8388608,
      expiresInSeconds: 300,
    });
    assert.ok(partUrl && partUrl.includes('uploadId=up-1') && partUrl.includes('partNumber=1'));
  } finally {
    delete process.env.OWNER_BOOTSTRAP_SECRET;
    delete process.env.HUB_ENCRYPTION_KEY;
    delete process.env.R2_ENDPOINT;
    delete process.env.R2_BUCKET;
    delete process.env.R2_ACCESS_KEY_ID;
    delete process.env.R2_SECRET_ACCESS_KEY;
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('Production next start HTTP flow: bootstrap, auth, RBAC, drafts, OAuth, and webhook', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vb-e2e-'));
  const sqlitePath = path.join(tmpDir, 'hub.sqlite');
  const storagePath = path.join(tmpDir, 'storage');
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

  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DB_DRIVER: 'sqlite',
      SQLITE_DB_PATH: sqlitePath,
      STORAGE_DRIVER: 'local',
      LOCAL_STORAGE_DIR: storagePath,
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
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {
        // Wait for server startup
      }
      await delay(250);
    }
    assert.ok(ready, `next start failed to become ready:\n${stdout}\n${stderr}`);

    // 1. Unauthenticated /api/hub state & 401 denial on protected routes
    const unauthState = await (await fetch(`${baseUrl}/api/hub`)).json();
    assert.equal(unauthState.initialized, false);
    assert.equal(unauthState.user, null);
    assert.equal(unauthState.bootstrapReady, true);

    const deniedTools = await fetch(`${baseUrl}/api/page-tools?pageId=123&view=drafts`);
    assert.equal(deniedTools.status, 401);

    // 2. Owner bootstrap rejects wrong secret (403) and succeeds with valid secret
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

    // Duplicate bootstrap blocked with 409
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

    // Seed one connection & two Pages directly into SQLite to verify per-Page RBAC + drafts
    const sqlite = process.getBuiltinModule('node:sqlite');
    const rawDb = new sqlite.DatabaseSync(sqlitePath);
    try {
      rawDb.exec(`
        INSERT INTO connections (id,facebook_user_id,name,user_token,status,last_sync,scopes)
        VALUES ('conn-1','999','FB Owner','enc','connected','2026-01-01T00:00:00.000Z','["pages_show_list"]');
        INSERT INTO pages (id,connection_id,name,tasks,token,selected,branch,status,last_sync)
        VALUES ('111001','conn-1','Page A','["CREATE_CONTENT"]','enc',1,'Hà Nội','available','2026-01-01T00:00:00.000Z');
        INSERT INTO pages (id,connection_id,name,tasks,token,selected,branch,status,last_sync)
        VALUES ('111002','conn-1','Page B','["CREATE_CONTENT"]','enc',1,'Vĩnh Yên','available','2026-01-01T00:00:00.000Z');
      `);
    } finally {
      rawDb.close();
    }

    // 3. Admin creates staff account with publish access on Page A only
    const createStaff = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        cookie: cookieHeader(adminJar),
      },
      body: JSON.stringify({
        action: 'createUser',
        name: 'Nhân viên A',
        username: 'staffa',
        password: 'TempPassword123!',
        grants: [{ pageId: '111001', role: 'viewer', canPublish: true, canMessage: false }],
      }),
    });
    assert.equal(createStaff.status, 200);

    // 4. Staff login -> must change password (428) -> change password -> access Page A allowed, Page B denied (403)
    const staffLogin = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({
        action: 'login',
        username: 'staffa',
        password: 'TempPassword123!',
      }),
    });
    assert.equal(staffLogin.status, 200);
    const staffJar = parseCookies(staffLogin.headers.getSetCookie());

    const blockedBeforePw = await fetch(`${baseUrl}/api/page-tools?pageId=111001&view=drafts`, {
      headers: { cookie: cookieHeader(staffJar) },
    });
    assert.equal(blockedBeforePw.status, 428);

    const changePw = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        cookie: cookieHeader(staffJar),
      },
      body: JSON.stringify({
        action: 'changePassword',
        currentPassword: 'TempPassword123!',
        newPassword: 'StaffNewPassword123!',
      }),
    });
    assert.equal(changePw.status, 200);
    const staffJar2 = parseCookies(changePw.headers.getSetCookie());

    const forbiddenPageB = await fetch(`${baseUrl}/api/page-tools?pageId=111002&view=drafts`, {
      headers: { cookie: cookieHeader(staffJar2) },
    });
    assert.equal(forbiddenPageB.status, 403);

    const forbiddenCreateUser = await fetch(`${baseUrl}/api/hub`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        cookie: cookieHeader(staffJar2),
      },
      body: JSON.stringify({
        action: 'createUser',
        name: 'Rogue',
        username: 'rogue1',
        password: 'RoguePassword123!',
        grants: [],
      }),
    });
    assert.equal(forbiddenCreateUser.status, 403);

    // 5. Save draft with PNG file & retrieve draft + draft-media on Page A
    const draftForm = new FormData();
    draftForm.set('action', 'save-draft');
    draftForm.set('pageId', '111001');
    draftForm.set('text', 'Bản nháp thử nghiệm Next.js');
    draftForm.append('photos', tinyPngBlob(), 'pixel.png');
    const savedDraftRes = await fetch(`${baseUrl}/api/page-tools`, {
      method: 'POST',
      headers: { origin: baseUrl, cookie: cookieHeader(staffJar2) },
      body: draftForm,
    });
    assert.equal(savedDraftRes.status, 200);
    const savedDraft = await savedDraftRes.json();
    assert.equal(savedDraft.ok, true);

    const draftsList = await (
      await fetch(`${baseUrl}/api/page-tools?pageId=111001&view=drafts`, {
        headers: { cookie: cookieHeader(staffJar2) },
      })
    ).json();
    assert.equal(draftsList.drafts.length, 1);
    assert.equal(draftsList.drafts[0].text, 'Bản nháp thử nghiệm Next.js');

    const mediaRes = await fetch(`${baseUrl}${draftsList.drafts[0].media[0].url}`, {
      headers: { cookie: cookieHeader(staffJar2) },
    });
    assert.equal(mediaRes.status, 200);
    assert.equal(mediaRes.headers.get('content-type'), 'image/png');

    // 6. Meta OAuth connect redirect & callback state verification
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

    // 7. Meta webhook GET verification & POST HMAC-SHA256 verification
    const verifyToken = crypto
      .createHash('sha256')
      .update(`pagehub-webhook-v1|${encryptionKey}`)
      .digest('hex');
    const badWebhookGet = await fetch(
      `${baseUrl}/api/facebook/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345`
    );
    assert.equal(badWebhookGet.status, 403);

    const goodWebhookGet = await fetch(
      `${baseUrl}/api/facebook/webhook?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=987654`
    );
    assert.equal(goodWebhookGet.status, 200);
    assert.equal(await goodWebhookGet.text(), '987654');

    const payload = JSON.stringify({
      object: 'page',
      entry: [{ id: '111001', messaging: [{ sender: { id: 'u1' } }] }],
    });
    const badWebhookPost = await fetch(`${baseUrl}/api/facebook/webhook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=bad' },
      body: payload,
    });
    assert.equal(badWebhookPost.status, 403);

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
  } finally {
    child.kill('SIGTERM');
    await delay(300);
    if (!child.killed) child.kill('SIGKILL');
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
