// Run with Node 22.7+ using node --test tests/worker.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

const company_id = '00000000-0000-4000-8000-000000000001';
const key = 'demo/presensi/2026/01/00000000-0000-4000-8000-000000000002.png';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function request(env, path, body) {
  const options = body && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
    body: JSON.stringify(body)
  };
  const response = await worker.fetch(new Request('https://local.test' + path, options), env);
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('X-Frame-Options'), 'SAMEORIGIN');
  assert.equal(response.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  return response;
}

test('internal paths never reach the assets binding', async () => {
  const env = { ASSETS: { fetch: () => new Response('page') } };
  assert.equal((await request(env, '/admin')).status, 200);
  for (const path of ['/sql/standalone_monitoring_links.sql', '/sql/standalone_quick_eval.sql', '/.assetsignore', '/worker.js', '/wrangler.jsonc', '/.git/HEAD', '/.env']) {
    assert.equal((await request(env, path)).status, 404);
  }
});

test('only size and MIME compliant uploads reach R2', async () => {
  const writes = [];
  const env = { PHOTOS_BUCKET: { put: (...args) => writes.push(args) } };
  const data = { company_slug: 'demo', category: 'presensi', imageBase64: 'data:image/png;base64,' + png };
  const upload = async changes => (await request(env, '/api/upload-photo', { ...data, ...changes })).status;
  assert.equal(await upload({}), 200);
  assert.equal(await upload({ mimeType: 'image/jpeg' }), 415);
  assert.equal(await upload({ category: 'unknown' }), 400);
  assert.equal(await upload({ company_slug: 'demo/other' }), 400);
  for (const [category, kb] of [['saran_publik', 200], ['presensi', 300]]) {
    const bytes = Buffer.alloc(kb * 1024 + 1);
    Buffer.from(png, 'base64').copy(bytes);
    assert.equal(await upload({ category, imageBase64: bytes.toString('base64') }), 413);
  }
  assert.equal(writes.length, 1);
  assert.match(writes[0][0], /^demo\/presensi\/\d{4}\/\d{2}\/[a-f0-9-]+\.png$/);
  assert.equal(writes[0][2].httpMetadata.contentType, 'image/png');
});

test('archive listing, photo and batch deletion use the same key format', async t => {
  const permissions = { menus: ['pengaturan'], actions: ['manage_admins'], allowed_location_ids: null };
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.includes('/rpc/')
    ? { ok: true, is_active: true, is_super_admin: true, permissions }
    : [{ slug: 'demo' }]));
  const deleted = [];
  const invalid = [key + '\n', key.replace('/01/', '/13/'), key.replace('presensi', '..')];
  const objects = [key, ...invalid, key.replace('demo', 'other')].map(key => ({ key, size: 20 }));
  const env = { PHOTOS_BUCKET: {
    list: () => ({ objects }),
    get: () => ({ body: new Uint8Array(20) }),
    delete: batch => deleted.push(...batch)
  } };
  const list = await request(env, '/api/storage-list', { company_id, category: 'presensi' });
  assert.deepEqual((await list.json()).files.map(file => file.key), [key]);
  const remove = async keys => (await request(env, '/api/storage-delete', { company_id, keys })).status;
  for (const value of invalid) {
    assert.equal((await request(env, '/api/photo?key=' + encodeURIComponent(value))).status, 400);
    assert.equal(await remove([key, value]), 400);
  }
  assert.equal(await remove([key.replace('demo', 'other')]), 403);
  permissions.allowed_location_ids = ['one-site'];
  assert.equal(await remove([key]), 403);
  assert.deepEqual(deleted, []);
  permissions.allowed_location_ids = null;
  assert.equal(await remove([key, key]), 200);
  assert.deepEqual(deleted, [key]);
});

test('quick evaluation serves both public paths without forwarding the token to Assets', async () => {
  for (const path of ['/penilaian', '/penilaian/']) {
    const env = { ASSETS: { fetch(req) { return new Response(req.url); } } };
    const response = await request(env, path + '?token=test');
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'https://local.test/quick-eval.html');
  }
  const env = { ASSETS: { fetch(req) {
    return req.url.endsWith('.html') ? Response.redirect('https://local.test/quick-eval', 308) : new Response(req.url);
  } } };
  assert.equal(await (await request(env, '/penilaian?token=test')).text(), 'https://local.test/quick-eval');
});
