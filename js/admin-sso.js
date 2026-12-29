// Kompatibel dengan cookie-storage.js Veropsa Account (.n dan .0, .1, ...).
var adminSso = (function() {
  const key = 'veropsa-auth';
  const shared = location.hostname === 'veropsa.com' || location.hostname.endsWith('.veropsa.com');
  const attributes = '; Domain=.veropsa.com; Path=/; SameSite=Lax; Secure';
  const recovery = 'Sesi tidak dapat disimpan. Izinkan cookie dan penyimpanan situs, lalu muat ulang dan masuk kembali.';
  let failed = false;

  function blocked() {
    failed = true;
    const msg = document.getElementById('login-msg');
    if (msg) {
      msg.textContent = recovery;
      msg.classList?.remove('hidden');
    }
    throw new Error('SSO_STORAGE');
  }

  function cookies() {
    return new Map(document.cookie.split(/;\s*/).map(pair => {
      const i = pair.indexOf('=');
      return [pair.slice(0, i), pair.slice(i + 1)];
    }));
  }

  function expire(name) {
    document.cookie = name + '=; Max-Age=0' + attributes;
  }

  function ensureAvailable() {
    const probe = key + '-probe-' + Math.random().toString(36).slice(2);
    try {
      if (shared) {
        document.cookie = probe + '=1; Max-Age=30' + attributes;
        if (cookies().get(probe) !== '1') return blocked();
        expire(probe);
      } else {
        localStorage.setItem(probe, '1');
        if (localStorage.getItem(probe) !== '1') return blocked();
        localStorage.removeItem(probe);
      }
      failed = false;
    } catch { blocked(); }
  }

  function removeChunks(name, keep) {
    for (const part of cookies().keys()) {
      if (!part.startsWith(name + '.')) continue;
      const suffix = part.slice(name.length + 1);
      if (/^\d+$/.test(suffix) && Number(suffix) >= keep) expire(part);
    }
  }

  function read(name) {
    const parts = cookies();
    const count = Number(parts.get(name + '.n'));
    if (!Number.isInteger(count) || count < 1 || count > parts.size) return null;
    let value = '';
    for (let i = 0; i < count; i++) {
      const part = parts.get(name + '.' + i);
      if (part === undefined) return null;
      value += decodeURIComponent(part);
    }
    return value;
  }

  // Web Locks mengurutkan akses antar-tab. Di browser lama, gunakan penanda
  // singkat yang diverifikasi ulang sebelum menerbitkan jumlah potongan.
  function exclusive(operation) {
    const lock = key + '-chunks';
    if (globalThis.navigator?.locks?.request) {
      return navigator.locks.request(lock, () => operation(() => true)).catch(blocked);
    }
    if (!globalThis.navigator) return operation(() => true);
    const owner = Date.now() + '-' + Math.random();
    try {
      const held = localStorage.getItem(lock);
      if (held && Date.now() - Number(held.split('-')[0]) < 5000) return blocked();
      localStorage.setItem(lock, owner);
      const mine = () => localStorage.getItem(lock) === owner;
      if (!mine()) return blocked();
      return operation(mine);
    } catch { return blocked(); }
    finally {
      try { if (localStorage.getItem(lock) === owner) localStorage.removeItem(lock); } catch {}
    }
  }

  const storage = {
    getItem(name) {
      return exclusive(() => {
        try {
          const value = read(name);
          if (value === null && cookies().has(name + '.n')) failed = true;
          return value;
        } catch { failed = true; return null; }
      });
    },
    setItem(name, value) {
      return exclusive(mine => {
        const chunks = [''];
        for (const char of value) {
          const encoded = encodeURIComponent(char);
          if (chunks[chunks.length - 1].length + encoded.length > 3000) chunks.push('');
          chunks[chunks.length - 1] += encoded;
        }
        const attrs = '; Max-Age=34560000' + attributes;
        try {
          expire(name + '.n');
          if (cookies().has(name + '.n')) throw new Error();
          chunks.forEach((part, i) => {
            if (!mine()) throw new Error();
            document.cookie = name + '.' + i + '=' + part + attrs;
          });
          if (!mine()) throw new Error();
          removeChunks(name, chunks.length);
          document.cookie = name + '.n=' + chunks.length + attrs;
          if (!mine() || read(name) !== value) throw new Error();
          failed = false;
        } catch {
          try { if (mine()) { expire(name + '.n'); removeChunks(name, 0); } } catch {}
          blocked();
        }
      });
    },
    removeItem(name) {
      return exclusive(() => {
        try {
          expire(name + '.n');
          removeChunks(name, 0);
          expire(name);
          if (cookies().has(name + '.n') || cookies().has(name)) return blocked();
        } catch { blocked(); }
      });
    }
  };

  async function clearSession(projectUrl) {
    const legacy = 'sb-' + new URL(projectUrl).hostname.split('.')[0] + '-auth-token';
    for (const suffix of ['', '-code-verifier', '-user']) {
      if (shared) await storage.removeItem(key + suffix);
      try {
        localStorage.removeItem(key + suffix);
        localStorage.removeItem(legacy + suffix);
      } catch { if (!shared) blocked(); }
    }
  }

  return { shared, recovery, ensureAvailable, get failed() { return failed; },
    options: shared ? { auth: { storageKey: key, storage } } : undefined, clearSession };
})();
