import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function portal(hostname = 'pamuja.veropsa.com', admin = true) {
  const jar = new Map(), writes = [], local = new Map(), link = {};
  const document = {
    get cookie() { return [...jar].map(([k, v]) => k + '=' + v).join('; '); },
    set cookie(line) {
      writes.push(line);
      const [name, value] = line.split(';')[0].split('=');
      if (line.includes('Max-Age=0')) jar.delete(name);
      else jar.set(name, value);
    },
    getElementById: () => link
  };
  const context = vm.createContext({
    URL, document, location: { hostname, origin: 'https://' + hostname, reload() {} },
    localStorage: { removeItem: key => local.delete(key) },
    supabase: { createClient: (url, anon, options) => ({ options, auth: {} }) }
  });
  context.window = context;
  for (const path of admin ? ['js/admin-sso.js', 'config.js', 'hr.js'] : ['config.js']) {
    vm.runInContext(readFileSync(new URL('../' + path, import.meta.url), 'utf8'), context);
  }
  return { context, jar, local, writes, link, auth: context.sb.options?.auth };
}

test('admin shares Account chunks and replaces long Unicode sessions without leftovers', () => {
  const { auth, jar, writes, link } = portal();
  assert.equal(link.href, 'https://account.veropsa.com/?next=https%3A%2F%2Fpamuja.veropsa.com%2Fadmin');
  assert.equal(auth.storageKey, 'veropsa-auth');
  const key = auth.storageKey;
  jar.set(key + '.n', '2');
  jar.set(key + '.0', encodeURIComponent('{"provider":'));
  jar.set(key + '.1', encodeURIComponent('"google"}'));
  assert.equal(auth.storage.getItem(key), '{"provider":"google"}');
  const data = 'a'.repeat(2999) + '👋 &%'.repeat(300);
  auth.storage.setItem(key, data);
  assert.equal(auth.storage.getItem(key), data);
  for (const value of jar.values()) assert.ok(value.length <= 3000);
  auth.storage.setItem(key, 'updated');
  assert.equal(jar.size, 2);
  for (const line of writes) assert.match(line, /Domain=\.veropsa\.com; Path=\/; SameSite=Lax; Secure/);
  jar.delete(key + '.0');
  assert.equal(auth.storage.getItem(key), null);
  jar.set(key + '.0', '%GG');
  assert.equal(auth.storage.getItem(key), null);
});

test('non-Veropsa hosts and other pages keep default Supabase storage', () => {
  for (const host of ['localhost', 'fakeveropsa.com', 'veropsa.com.example.org']) {
    assert.equal(portal(host).auth, undefined);
  }
  assert.equal(portal('pamuja.veropsa.com', false).auth, undefined);
});

test('automatic login uses the verified identity', async () => {
  const { context } = portal();
  const auth = context.sb.auth;
  auth.getSession = async () => ({ data: { session: { access_token: 'sample', user: { id: 'unverified' } } } });
  auth.getUser = async token => ({ data: { user: { id: token === 'sample' ? 'verified' : 'invalid' } } });
  let opened;
  context.openHrDashboard = user => { opened = user.id; };
  await context.checkHrSession();
  assert.equal(opened, 'verified');
});

test('logout clears session, orphan chunks and legacy storage even on sign-out failure', async () => {
  const { context, jar, local, writes } = portal();
  const legacy = 'sb-' + new URL(context.SUPABASE_URL).hostname.split('.')[0] + '-auth-token';
  for (const name of ['veropsa-auth', legacy, legacy + '-code-verifier', 'hris_dark']) local.set(name, '1');
  jar.set('veropsa-auth.3', 'orphan');
  jar.set('veropsa-auth-user.n', '1');
  jar.set('veropsa-auth-user.0', 'user');
  jar.set('other', 'keep');
  context.sb.auth.signOut = async () => { throw new Error('offline'); };
  await assert.rejects(context.logoutHr(), /offline/);
  assert.deepEqual([...jar.keys()], ['other']);
  assert.deepEqual([...local.keys()], ['hris_dark']);
  assert.ok(writes.every(line => line.includes('Max-Age=0')));
});
