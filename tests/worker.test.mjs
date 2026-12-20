// Run with Node 22.7+ using node --test tests/worker.test.mjs
import test from 'node:test';
import { readFileSync } from 'node:fs';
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

const provisionPath = '/api/admin/provision-user';
const provisionEnv = { SUPABASE_URL: 'https://auth.test', SUPABASE_ANON_KEY: 'eyJ.mock-anon.signature', SUPABASE_SERVICE_ROLE_KEY: 'eyJ.mock-server-only.signature' };
const callerId = '00000000-0000-4000-8000-000000000003';
const target = { id: '00000000-0000-4000-8000-000000000004', email: 'admin@example.test' };
const provisionBody = { company_id, email: '  ADMIN@Example.test ', display_name: 'Rina' };
const manager = { ok: true, user_id: callerId, is_active: true, permissions: { actions: ['manage_admins'] } };

test('Worker avoids the unsupported redirect error mode', () => {
  const source = readFileSync(new URL('../worker.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\bredirect\b['"]?\s*:\s*['"`]error['"`]/);
});

function mockProvision(t, {
  publicKey = provisionEnv.SUPABASE_ANON_KEY,
  secret = provisionEnv.SUPABASE_SERVICE_ROLE_KEY,
  adminAuthorization = 'Bearer ' + provisionEnv.SUPABASE_SERVICE_ROLE_KEY,
  access = manager, authStatus = 200, checkStatus = 200, findStatus = 200, users = [], createStatus = 200 } = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'manual');
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, provisionEnv.SUPABASE_URL);
    const headers = new Headers(options.headers);
    calls.push({ pathname, method: options.method || 'GET', body: options.body && JSON.parse(options.body) });
    if (pathname === '/auth/v1/user' || pathname === '/rest/v1/rpc/hr_admin_get_my_access') {
      assert.equal(headers.get('apikey'), publicKey);
      assert.equal(headers.get('authorization'), 'Bearer test');
      if (pathname === '/auth/v1/user') return Response.json({ id: callerId }, { status: authStatus });
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), { p_company_id: company_id });
      return Response.json(access, { status: checkStatus });
    }
    assert.equal(headers.get('apikey'), secret);
    assert.equal(headers.get('authorization'), adminAuthorization);
    assert.equal(pathname, '/auth/v1/admin/users');
    if (options.method === 'POST') return Response.json(createStatus === 200 ? target : { message: options.body }, { status: createStatus });
    if (findStatus === 'network') throw new Error('mock-server-only');
    if (findStatus === 'invalid') return new Response('mock-server-only');
    if (findStatus !== 200) return Response.json({ message: 'mock-server-only' }, { status: findStatus });
    const start = (Number(searchParams.get('page')) - 1) * 100;
    return Response.json({ users: users.slice(start, start + 100) });
  });
  return calls;
}

const newKeys = {
  SUPABASE_PUBLISHABLE_KEY: '  sb_publishable_mock  ',
  SUPABASE_SECRET_KEY: '  sb_secret_mock  '
};

test('new keys take precedence and the secret is never a bearer token', async t => {
  const calls = mockProvision(t, {
    publicKey: 'sb_publishable_mock', secret: 'sb_secret_mock', adminAuthorization: null
  });
  const response = await request({ ...provisionEnv, ...newKeys }, provisionPath, provisionBody);
  assert.equal(response.status, 200);
  assert.deepEqual(calls.map(c => c.method), ['GET', 'POST', 'GET', 'POST']);
});

test('blank new keys fall back to trimmed legacy JWTs', async t => {
  mockProvision(t);
  const env = {
    SUPABASE_URL: provisionEnv.SUPABASE_URL,
    SUPABASE_SECRET_KEY: ' ', SUPABASE_PUBLISHABLE_KEY: ' ',
    SUPABASE_SERVICE_ROLE_KEY: ' ' + provisionEnv.SUPABASE_SERVICE_ROLE_KEY + ' ',
    SUPABASE_ANON_KEY: ' ' + provisionEnv.SUPABASE_ANON_KEY + ' '
  };
  assert.equal((await request(env, provisionPath, provisionBody)).status, 200);
});

for (const [format, keys, expected] of [
  ['publishable', newKeys, 'sb_publishable_mock'],
  ['legacy', {}, provisionEnv.SUPABASE_ANON_KEY]
]) {
  test('storage verifies the caller with the ' + format + ' key on both requests', async t => {
    const env = { ...provisionEnv, ...keys, PHOTOS_BUCKET: { list: () => ({ objects: [] }) } };
    t.mock.method(globalThis, 'fetch', async url => Response.json(url.includes('/rpc/')
      ? { ...manager, permissions: { menus: ['pengaturan'] } }
      : [{ slug: 'demo' }]));
    const response = await request(env, '/api/storage-list', { company_id, category: 'presensi' });
    assert.equal(response.status, 200);
    assert.equal(fetch.mock.callCount(), 2);
    for (const { arguments: [, options] } of fetch.mock.calls) {
      const headers = new Headers(options.headers);
      assert.equal(headers.get('apikey'), expected);
      assert.equal(headers.get('authorization'), 'Bearer test');
      assert.equal(options.redirect, 'manual');
    }
  });
}

test('provision requires POST, bearer token and configured secret', async t => {
  const calls = mockProvision(t);
  assert.equal((await request(provisionEnv, provisionPath)).status, 405);
  const missing = await worker.fetch(new Request('https://local.test' + provisionPath, { method: 'POST' }), provisionEnv);
  assert.equal(missing.status, 401);
  const response = await request({}, provisionPath, provisionBody);
  assert.equal(response.status, 503);
  assert.match((await response.json()).message, /belum dikonfigurasi/);
  assert.equal(calls.length, 0);
});

test('invalid session stops before role lookup', async t => {
  const calls = mockProvision(t, { authStatus: 401 });
  assert.equal((await request(provisionEnv, provisionPath, provisionBody)).status, 401);
  assert.equal(calls.length, 1);
});

for (const [reason, access] of Object.entries({
  'non-admin': { ok: false, is_active: false },
  'inactive': { ...manager, is_active: false, is_super_admin: true },
  'other company': { ...manager, company_id: target.id },
  'other caller': { ...manager, user_id: target.id },
  'label without permission': { ...manager, role: 'super_admin', permissions: { actions: [] } },
  'unnormalized permissions': { ...manager, permissions: {} }
})) {
  test('provision denies ' + reason, async t => {
    const calls = mockProvision(t, { access });
    assert.equal((await request(provisionEnv, provisionPath, provisionBody)).status, 403);
    assert.deepEqual(calls.map(c => c.pathname), ['/auth/v1/user', '/rest/v1/rpc/hr_admin_get_my_access']);
  });
}

test('rejects invalid inputs before Auth admin calls', async t => {
  const calls = mockProvision(t);
  for (const invalid of [{ email: 'bad' }, { company_id: 'bad' }, { custom_password: 'short' }]) {
    assert.equal((await request(provisionEnv, provisionPath, { ...provisionBody, ...invalid })).status, 400);
  }
  assert.ok(calls.every(c => !c.pathname.includes('/admin/')));
});

test('existing account on later page keeps password unchanged', async t => {
  const calls = mockProvision(t, { users: [...Array(100).fill({ email: 'other@example.test' }), target] });
  const response = await request(provisionEnv, provisionPath, { ...provisionBody, custom_password: 'Example234' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'existing', user_id: target.id, email: target.email });
  assert.equal(calls.length, 4);
  assert.ok(calls.filter(c => c.pathname.includes('/admin/')).every(c => c.method === 'GET'));
});

for (const custom of [false, true]) {
  test('creates new admin with ' + (custom ? 'custom' : 'generated') + ' password', async t => {
    const calls = mockProvision(t, { access: custom ? { ...manager, is_super_admin: true, permissions: {} } : manager });
    const body = custom ? { ...provisionBody, display_name: '', custom_password: 'Example234' } : provisionBody;
    const response = await request(provisionEnv, provisionPath, body);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const result = await response.json();
    const password = result.temp_password;
    if (custom) assert.equal(password, body.custom_password);
    else assert.match(password, /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)[A-HJ-NP-Za-km-z2-9]{12}$/);
    assert.deepEqual(result, { status: 'created', user_id: target.id, email: target.email, temp_password: password });
    assert.equal(calls.at(-1).method, 'POST');
    assert.deepEqual(calls.at(-1).body, {
      email: target.email, password, email_confirm: true, user_metadata: { full_name: custom ? 'admin' : 'Rina' }
    });
  });
}

test('provision trims Supabase URL before removing trailing slashes', async t => {
  mockProvision(t);
  const env = { ...provisionEnv, SUPABASE_URL: '  https://auth.test///  ' };
  assert.equal((await request(env, provisionPath, provisionBody)).status, 200);
});

for (const [options, code, status = 502] of [
  [{ authStatus: 503 }, 'auth_user:503'],
  [{ checkStatus: 400 }, 'check_admin:400'],
  [{ findStatus: 403 }, 'find_user:403'],
  [{ findStatus: 'network' }, 'find_user:network'],
  [{ findStatus: 'invalid' }, 'find_user:200'],
  [{ createStatus: 500 }, 'create_user:500'],
  [{ createStatus: 422 }, 'create_user:422', 400]
]) {
  test('provision reports only safe diagnostics for ' + code, async t => {
    const log = t.mock.method(console, 'error', () => {});
    mockProvision(t, options);
    const response = await request(provisionEnv, provisionPath, { ...provisionBody, custom_password: 'Example234' });
    assert.equal(response.status, status);
    const [stage, upstreamStatus] = code.split(':');
    assert.deepEqual(log.mock.calls.map(call => call.arguments), status === 502 ? [[{
      stage, status: Number(upstreamStatus) || upstreamStatus, message: 'Supabase user provisioning failed'
    }]] : []);
    const text = await response.text();
    assert.ok(JSON.parse(text).message.includes('[' + code + ']'));
    assert.doesNotMatch(text, /Example234|mock-server-only|Bearer test|mock-anon|admin@example/);
  });
}

for (const [stage, status, step] of [
  ['auth_user', 301, 1],
  ['check_admin', 302, 2],
  ['find_user', 307, 3],
  ['create_user', 308, 4]
]) {
  test('provision rejects redirects at ' + stage, async t => {
    const log = t.mock.method(console, 'error', () => {});
    mockProvision(t);
    fetch.mock.mockImplementationOnce(() => Response.redirect('https://redirect.test/', status), step - 1);
    const response = await request(provisionEnv, provisionPath, provisionBody);
    assert.equal(response.status, 502);
    assert.ok((await response.json()).message.includes(`[${stage}:${status}]`));
    assert.deepEqual(log.mock.calls[0].arguments, [{ stage, status, message: 'Supabase user provisioning failed' }]);
    assert.equal(fetch.mock.callCount(), step);
    for (const call of fetch.mock.calls) assert.equal(call.arguments[1].redirect, 'manual');
  });
}
