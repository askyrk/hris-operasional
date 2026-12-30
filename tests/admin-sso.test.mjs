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
    URL, URLSearchParams, document, location: { hostname, origin: 'https://' + hostname, reload() {} },
    localStorage: { removeItem: key => local.delete(key) },
    supabase: { createClient: (url, anon, options) => ({ options, auth: {}, rpc: async () => ({ data: null }) }) }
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

test('tenant selection requires a unique match even for a single account', () => {
  const {context: c} = portal();
  const a = { slug: 'first', domain: 'first.veropsa.com' };
  const b = { slug: 'second', domains: ['Second.veropsa.com'] };
  const tenant = { domain: 'second.veropsa.com' };
  assert.equal(c.selectHrCompany([a,b], tenant), b);
  assert.equal(c.selectHrCompany([a], tenant), null);
  assert.equal(c.selectHrCompany([a,b], {...tenant,slug:'first'}), null);
  assert.equal(c.selectHrCompany([a,b], {}), null);
  assert.equal(c.selectHrCompany([a], {}), a);
  assert.equal(c.selectHrCompany([a,b], {slug:'second'}), b);
});

test('auto-login waits for domain resolution and rejects a conflicting ?c with a switcher', async () => {
  const { context: c, link } = portal();
  c.location.search = '?c=other';
  let resolve, called = false;
  c.sb.rpc = (_, args) => {
    assert.equal(args.p_slug, null);
    assert.equal(args.p_domain, 'pamuja.veropsa.com');
    return new Promise(done => { resolve = done; });
  };
  c.sb.auth.getSession = async () => {
    called = true;
    return { data: {session:{access_token:'token'}} };
  };
  c.sb.auth.getUser = async () => ({data:{user:{id:'user'}}});
  c.sb.from = table => ({select: (_, opts) => ({
    eq(){return this;}, in(){return this;},
    order(key){assert.equal(key,'id');return this;},
    range(){
      assert.equal(opts.count,'exact');
      return {count:1,data:[table==='user_roles' ? {id:'role',company_id:'id',is_active:true} : {id:'id',slug:'other'}]};
    }
  })});
  c.document.createElement = () => ({});
  link.classList = {remove() {}};
  link.appendChild = node => { link.child = node; };
  const login = c.checkHrSession();
  await Promise.resolve();
  assert.equal(called,false);
  resolve({data:{ok:true,slug:'pamuja'}});
  await login;
  assert.equal(called,true);
  assert.equal(c.activeCompany,null);
  assert.equal(link.child.href,'https://account.veropsa.com/switcher');
});

test('blocked cookies show recovery and never open the dashboard', async () => {
  const {context:c,auth,link} = portal();
  link.classList = { remove() {} };
  Object.defineProperty(c.document, 'cookie', { get: () => '', set() {} });
  let attempts = 0;
  c.sb.auth.getSession = () => attempts++;
  assert.throws(() => auth.storage.setItem(auth.storageKey,'session'), /SSO_STORAGE/);
  await c.checkHrSession();
  assert.equal(attempts,0);
  assert.match(link.textContent,/Izinkan cookie/);
});

test('partial chunk write fails read-back and discards the incomplete session', () => {
  const {context:c,auth,jar} = portal();
  const original = Object.getOwnPropertyDescriptor(c.document,'cookie');
  Object.defineProperty(c.document,'cookie',{ ...original, set(line) {
    if (!line.startsWith('veropsa-auth.1=')) original.set(line);
  }});
  assert.throws(() => auth.storage.setItem(auth.storageKey,'x'.repeat(4000)), /SSO_STORAGE/);
  assert.equal(auth.storage.getItem(auth.storageKey),null);
  assert.equal(jar.size,0);
});

test('Web Locks serialize chunks between two tabs on the same origin', async () => {
  const a = portal(), b = portal();
  let pending = Promise.resolve();
  const names = [];
  const locks = {request(name,fn) {
    names.push(name);
    pending = pending.then(fn);
    return pending;
  }};
  a.context.navigator = b.context.navigator = {locks};
  b.context.document = a.context.document;
  const key = a.auth.storageKey;
  await Promise.all([a.auth.storage.setItem(key,'A'.repeat(6100)),b.auth.storage.setItem(key,'B'.repeat(3456))]);
  assert.equal(await a.auth.storage.getItem(key),'B'.repeat(3456));
  assert.equal(names.length,3);
  assert.equal(new Set(names).size,1);
  assert.equal(a.jar.get(key+'.n'),'2');
});

test('preview login shows a recovery message when localStorage is blocked', async () => {
  const {context:c,link} = portal('localhost');
  link.classList = { remove() {} };
  c.localStorage.setItem = () => { throw Error('blocked'); };
  await c.checkHrSession();
  assert.match(link.textContent,/penyimpanan situs/);
  assert.equal(c.activeCompany,null);
});
