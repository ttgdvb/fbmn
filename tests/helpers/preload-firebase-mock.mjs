import fs from 'node:fs';
import {
  createMockBucket,
  createMockFirestore,
  startTestControlServer,
} from './firebase-mock.mjs';

if (process.env.VB_TEST_HARNESS === '1') {
  const db = createMockFirestore();
  let uploadBaseUrl = '';
  const bucket = createMockBucket({
    get baseUrl() {
      return uploadBaseUrl;
    },
  });

  const control = await startTestControlServer(db, bucket);
  uploadBaseUrl = control.baseUrl;

  if (process.env.VB_TEST_CONTROL_FILE) {
    fs.writeFileSync(
      process.env.VB_TEST_CONTROL_FILE,
      JSON.stringify({ controlUrl: control.baseUrl }),
      'utf8'
    );
  }

  globalThis.__vbFirebaseTestOverrides = {
    db,
    storageBucket: bucket,
  };
}
