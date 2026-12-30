import './config.js';

// =============================================================================
// HRIS PAMUJA (VEROPSA) — CLOUDFLARE WORKER + STATIC ASSETS + R2 STORAGE
// File: worker.js (Zero build tools, pure Web Standards / Workers Runtime)
//
// Endpoints:
//   GET  /api/storage-health  -> cek kesiapan binding R2 (env.PHOTOS_BUCKET)
//   POST /api/upload-photo    -> validasi kategori, ukuran, magic bytes -> R2
//   GET  /api/photo?key=...   -> tiket admin HttpOnly untuk gambar privat
//   POST /api/photo?key=...   -> verifikasi kepemilikan melalui sesi karyawan
//   POST /api/photo-session   -> tiket khusus foto untuk admin terautentikasi
//   POST /api/admin/provision-user -> buat akun login untuk admin perusahaan
//   POST /api/storage-list    -> daftar & kuota arsip R2 per tenant (Admin Auth)
//   POST /api/storage-delete  -> hapus batch arsip R2 per tenant (Super Admin)
//   *    (lainnya)            -> teruskan ke env.ASSETS.fetch(request)
// =============================================================================

const ALLOWED_CATEGORY_LIST = [
  'presensi',
  'pengajuan',
  'insiden',
  'evaluasi',
  'saran_publik'
];
const ALLOWED_CATEGORIES = new Set(ALLOWED_CATEGORY_LIST);

const MAX_BYTES_GENERAL = 300 * 1024; // 300 KB untuk presensi, pengajuan, insiden, evaluasi
const MAX_BYTES_PUBLIC = 200 * 1024;  // 200 KB khusus saran_publik
const MAX_LIST_OBJECTS = 10000;       // Batas aman pagination list R2 per permintaan
const DELETE_BATCH_SIZE = 500;        // Batas aman batch delete R2

const { SUPABASE_URL: DEFAULT_SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY: DEFAULT_SUPABASE_ANON_KEY } = globalThis.HRIS_PUBLIC;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SAFE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}\/(presensi|pengajuan|insiden|evaluasi|saran_publik)\/\d{4}\/(0[1-9]|1[0-2])\/[a-f0-9][a-f0-9-]{7,63}\.(jpg|jpeg|png|webp)$/;
const MAX_UPLOAD_BODY = 600 * 1024;

function isPrivatePath(pathname) {
  try {
    const path = decodeURIComponent(pathname);
    return /[\\%\x00-\x1f\x7f]/.test(path) ||
      path.split('/').some(part => part.startsWith('.') || /^(sql|worker\.js|wrangler\.jsonc|_headers)$/i.test(part));
  } catch {
    return true;
  }
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Robots-Tag': 'noindex, nofollow',
      ...extraHeaders
    }
  });
}

function normalizeSlug(raw) {
  return typeof raw === 'string' && SAFE_SLUG_RE.test(raw.toLowerCase()) ? raw.toLowerCase() : '';
}

// Limit the actual body even when a streaming client omits Content-Length.
async function readLimited(request, limit) {
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new Response(new Blob(chunks), { headers: { 'Content-Type': request.headers.get('content-type') } });
}

function detectImageFormat(bytes) {
  if (!bytes || bytes.byteLength < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
    bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A
  ) {
    return { ext: 'png', contentType: 'image/png' };
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}

function decodeBase64ToBytes(rawInput) {
  const raw = String(rawInput || '');
  if (!raw) return null;
  const commaIdx = raw.indexOf(',');
  const b64 = (raw.startsWith('data:') && commaIdx !== -1) ? raw.slice(commaIdx + 1) : raw;
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return null;
  // Estimasi cepat sebelum decode agar tidak boros memori bila payload jauh melebihi batas
  const estBytes = Math.ceil((clean.length * 3) / 4);
  if (estBytes > MAX_BYTES_GENERAL + 64 * 1024) {
    return { oversized: true, byteLength: estBytes };
  }
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function getWibYearMonth() {
  const wib = new Date(Date.now() + 7 * 3600 * 1000);
  const yyyy = String(wib.getUTCFullYear());
  const mm = String(wib.getUTCMonth() + 1).padStart(2, '0');
  return { yyyy, mm };
}

function isValidPhotoKey(key) {
  if (!key || typeof key !== 'string') return false;
  if (key.includes('..') || /[\\\x00-\x1f\x7f]/.test(key)) return false;
  return SAFE_KEY_RE.test(key);
}

function guessContentTypeFromKey(key) {
  const lower = String(key || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

async function handleStorageHealth(env) {
  const bucketBound = Boolean(env && env.PHOTOS_BUCKET);
  return jsonResponse({
    ok: true,
    provider: 'cloudflare_r2',
    bucket_bound: bucketBound,
    r2_ready: bucketBound,
    status: bucketBound ? 'ready' : 'not_configured',
    timestamp: new Date().toISOString()
  });
}

// Semua RPC foto memakai kunci publik kecuali pembacaan konfigurasi server.
async function photoRpc(env, name, body, authorization = '') {
  const base = (env.SUPABASE_URL?.trim() || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const headers = { apikey: supabasePublicKey(env), 'Content-Type': 'application/json' };
  if (/^Bearer \S+$/i.test(authorization)) headers.Authorization = authorization;
  if (name === 'hr_drive_config') {
    const secret = env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!secret) return null;
    headers.apikey = secret;
    if (secret.startsWith('eyJ')) headers.Authorization = 'Bearer ' + secret;
  }
  const res = await fetch(base + '/rest/v1/rpc/' + name, {
    method: 'POST', headers, redirect: 'manual', body: JSON.stringify(body)
  });
  return res.ok ? res.json() : null;
}

async function issuePhotoCookie(request, env) {
  const data = await request.json().catch(() => null);
  let ticket = '';
  if (data?.logout !== true) {
    const bearer = request.headers.get('authorization');
    if (!bearer || !UUID_RE.test(data?.company_id)) return jsonResponse({ ok: false }, 401);
    ticket = await photoRpc(env, 'hr_photo_issue', { p_company_id: data.company_id }, bearer);
    if (!UUID_RE.test(ticket)) return jsonResponse({ ok: false }, 403);
  }
  return jsonResponse({ ok: true }, 200, {
    'Set-Cookie': '__Secure-hr-photo=' + ticket + '; Path=/api/photo; HttpOnly; Secure; SameSite=Strict; Max-Age=' + (ticket ? 300 : 0)
  });
}

async function uploadDrive(env, company, category, bytes, format, labels) {
  // Hanya operator server yang dapat mengubah URL tujuan dan rahasia sekaligus.
  const cfg = await photoRpc(env, 'hr_drive_config', { p_company_id: company });
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(cfg?.webhook)) return null;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const label = value => typeof value === 'string' ? value.slice(0, 100) : category;
  let result = await fetch(cfg.webhook, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ secret: cfg.secret, lokasi: label(labels?.lokasi), tipe: label(labels?.tipe),
      namaKaryawan: label(labels?.namaKaryawan), imageBase64: 'data:' + format.contentType + ';base64,' + btoa(binary) })
  });
  // Apps Script ContentService mengarahkan hasil ke GET tanpa isi POST.
  if ([302, 303].includes(result.status)) {
    const next = new URL(result.headers.get('location'));
    if (next.origin !== 'https://script.googleusercontent.com' || next.username || next.password) return null;
    result = await fetch(next.href, { redirect: 'manual' });
  }
  if (!result.ok) return null;
  const data = await result.json();
  if (data?.status !== 'success' || typeof data.url !== 'string' || !/^https:\/\//.test(data.url)) return null;
  return jsonResponse({ ok: true, url: data.url, provider: 'google_apps_script' });
}

async function filterArchivePage(env, request, auth, objects, filter) {
  const scope = auth.locations;
  if (scope === null && !filter) return objects;
  if (scope?.length === 0 || (filter && scope && !scope.includes(filter))) return [];
  const old = objects.filter(o => !o.customMetadata?.company_id).map(o => o.key);
  const legacy = old.length ? await photoRpc(env, 'hr_photo_legacy_map',
    { p_company_id: auth.company_id, p_keys: old }, request.headers.get('authorization')) : {};
  if (!legacy) throw new Error('Pemetaan lokasi tidak tersedia');
  const visible = [];
  for (const o of objects) {
    const site = o.customMetadata?.company_id ? o.customMetadata.location_id : legacy[o.key];
    if (UUID_RE.test(site) && (!filter || filter === site) && (scope === null || scope.includes(site))) {
      visible.push({ ...o, location_id: site });
    }
  }
  return visible;
}

async function handleUploadPhoto(request, env) {
  let proof, labels;
  const contentType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const declaredTypes = [];
  let companySlugRaw = '';
  let categoryRaw = '';
  let bytes = null;

  try {
    const payload = request;
    if (contentType === 'multipart/form-data') {
      const form = await payload.formData();
      companySlugRaw = form.get('company_slug') || form.get('slug') || '';
      proof = JSON.parse(form.get('proof') || '{}');
      categoryRaw = form.get('category') || '';
      const file = form.get('file') || form.get('photo');
      if (!file || typeof file.arrayBuffer !== 'function') {
        return jsonResponse({ ok: false, message: 'File foto wajib disertakan pada field "file".' }, 400);
      }
      declaredTypes.push(file.type);
      const ab = await file.arrayBuffer();
      bytes = new Uint8Array(ab);
    } else if (contentType === 'application/json') {
      const data = await payload.json();
      companySlugRaw = data.company_slug || data.slug || '';
      proof = data.proof;
      labels = data.labels;
      categoryRaw = data.category || '';
      const image = data.imageBase64 || data.image_base64 || data.dataUrl || '';
      for (const mime of [data.mimeType, data.mime_type, data.contentType, data.content_type]) {
        if (mime != null) declaredTypes.push(mime);
      }
      if (typeof image !== 'string') return jsonResponse({ ok: false, message: 'Data foto tidak valid.' }, 400);
      if (image.startsWith('data:')) {
        const match = /^data:(image\/(?:jpeg|png|webp));base64,/i.exec(image);
        if (!match) return jsonResponse({ ok: false, message: 'MIME foto tidak valid.' }, 415);
        declaredTypes.push(match[1]);
      }
      const decoded = decodeBase64ToBytes(image);
      if (decoded && decoded.oversized) {
        return jsonResponse({ ok: false, message: 'Ukuran foto terlalu besar.' }, 413);
      }
      bytes = decoded;
    } else {
      return jsonResponse({ ok: false, message: 'Gunakan multipart/form-data atau application/json.' }, 415);
    }
  } catch (err) {
    return jsonResponse({ ok: false, message: 'Gagal membaca data foto yang dikirim.' }, 400);
  }

  const category = typeof categoryRaw === 'string' ? categoryRaw.toLowerCase() : '';
  if (!ALLOWED_CATEGORIES.has(category)) {
    return jsonResponse({
      ok: false,
      message: 'Kategori tidak valid. Gunakan: presensi, pengajuan, insiden, evaluasi, atau saran_publik.'
    }, 400);
  }

  const companySlug = normalizeSlug(companySlugRaw);
  if (!companySlug) {
    return jsonResponse({ ok: false, message: 'company_slug tidak valid atau kosong.' }, 400);
  }

  if (!bytes || bytes.byteLength === 0) {
    return jsonResponse({ ok: false, message: 'Data foto kosong.' }, 400);
  }

  const maxBytes = category === 'saran_publik' ? MAX_BYTES_PUBLIC : MAX_BYTES_GENERAL;
  if (bytes.byteLength > maxBytes) {
    const maxKb = Math.round(maxBytes / 1024);
    return jsonResponse({
      ok: false,
      message: `Ukuran foto (${Math.ceil(bytes.byteLength / 1024)} KB) melebihi batas maksimal ${maxKb} KB untuk kategori ${category}.`
    }, 413);
  }

  const fmt = detectImageFormat(bytes);
  if (!fmt || declaredTypes.some(type => typeof type !== 'string' || type.toLowerCase() !== fmt.contentType)) {
    return jsonResponse({
      ok: false,
      message: 'Format file tidak didukung. Hanya gambar JPEG, PNG, atau WebP yang diperbolehkan.'
    }, 415);
  }

  if (!proof || typeof proof !== 'object' || Array.isArray(proof) || 'read_key' in proof) {
    return jsonResponse({ ok: false, message: 'Bukti akses diperlukan.' }, 401);
  }
  const identity = await photoRpc(env, 'hr_photo_context', {
    p_slug: companySlug, p_category: category, p_proof: proof
  }, category === 'insiden' ? request.headers.get('authorization') : '');
  if (!UUID_RE.test(identity?.company_id) || identity.read_only) {
    return jsonResponse({ ok: false, message: 'Akses foto ditolak.' }, 403);
  }
  const canDrive = category !== 'saran_publik' && !('token' in proof);
  const drive = () => uploadDrive(env, identity.company_id, category, bytes, fmt, labels).catch(() => null);
  if (canDrive && identity.provider === 'google_apps_script') {
    const result = await drive();
    if (result) return result;
  }

  const { yyyy, mm } = getWibYearMonth();
  const uuid = crypto.randomUUID();
  const key = `${companySlug}/${category}/${yyyy}/${mm}/${uuid}.${fmt.ext}`;

  if (!isValidPhotoKey(key)) return jsonResponse({ ok: false, message: 'Key foto tidak valid.' }, 400);

  try {
    await env.PHOTOS_BUCKET.put(key, bytes, {
      httpMetadata: {
        contentType: fmt.contentType,
        cacheControl: 'private, no-store'
      },
      customMetadata: {
        company_slug: companySlug,
        company_id: identity.company_id,
        location_id: identity.location_id || '',
        employee_id: identity.employee_id || '',
        category,
        uploaded_at: new Date().toISOString()
      }
    });
  } catch (err) {
    if (canDrive && identity.provider !== 'google_apps_script') {
      const result = await drive();
      if (result) return result;
    }
    return jsonResponse({ ok: false, message: 'Gagal menyimpan foto ke penyimpanan R2.' }, 500);
  }

  return jsonResponse({
    ok: true,
    key,
    url: `/api/photo?key=${encodeURIComponent(key)}`,
    size: bytes.byteLength,
    content_type: fmt.contentType
  }, 200);
}

async function handleGetPhoto(request, env, url) {
  if (!env || !env.PHOTOS_BUCKET) {
    return jsonResponse({ ok: false, message: 'Binding R2 PHOTOS_BUCKET belum terkonfigurasi.' }, 503);
  }

  const keys = url.searchParams.getAll('key');
  const key = keys.length === 1 ? keys[0] : null;
  if (!isValidPhotoKey(key)) {
    return jsonResponse({ ok: false, message: 'Parameter key foto tidak valid.' }, 400);
  }

  const [slug, category] = key.split('/');
  const ticket = /(?:^|; *)__Secure-hr-photo=([0-9a-f-]+)(?:;|$)/.exec(request.headers.get('cookie') || '')?.[1];
  const employee = request.method === 'POST';
  if (!employee && !UUID_RE.test(ticket)) return jsonResponse({ ok: false }, 401);
  const meta = (await env.PHOTOS_BUCKET.head(key))?.customMetadata || {};
  if (meta.company_slug && meta.company_slug !== slug) return jsonResponse({ ok: false }, 403);
  if (employee) {
    const data = await request.json().catch(() => null);
    if (!data?.nik || !(data?.session_token || data?.pin)) return jsonResponse({ ok: false }, 401);
    const identity = await photoRpc(env, 'hr_photo_context', {
      p_slug: slug, p_category: category, p_proof: { nik: data.nik, ...(data.session_token ? {session_token: data.session_token} : {pin: data.pin}), read_key: key }
    });
    if (!identity?.read_only || !(meta.company_id
        ? meta.company_id === identity.company_id && UUID_RE.test(meta.employee_id) && meta.employee_id === identity.employee_id
        : identity.legacy === true)) return jsonResponse({ ok: false }, 403);
  } else {
    const allowed = await photoRpc(env, 'hr_photo_check', {
      p_ticket: ticket, p_slug: slug, p_key: key, p_location: meta.location_id || null,
      p_legacy: !meta.company_id, p_company: meta.company_id || null
    });
    if (allowed !== true) return jsonResponse({ ok: false }, 403);
  }
  const object = await env.PHOTOS_BUCKET.get(key);
  if (!object) {
    return jsonResponse({ ok: false, message: 'Foto tidak ditemukan.' }, 404);
  }

  const headers = new Headers();
  const contentType = guessContentTypeFromKey(key);
  headers.set('Content-Type', contentType);
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  if (object.httpEtag) {
    headers.set('ETag', object.httpEtag);
    const ifNoneMatch = request.headers.get('if-none-match');
    if (ifNoneMatch && ifNoneMatch === object.httpEtag) {
      return new Response(null, { status: 304, headers });
    }
  }

  return new Response(object.body, { status: 200, headers });
}

function temporaryPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let password;
  do {
    password = '';
    while (password.length < 12) {
      for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
        if (byte >= 256 - (256 % alphabet.length)) continue;
        password += alphabet[byte % alphabet.length];
        if (password.length === 12) break;
      }
    }
  } while (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password));
  return password;
}

// Some Auth versions ignore filter. Always match exactly and follow pagination.
async function findAuthUser(email, fetchPage) {
  const size = 100;
  for (let page = 1; ; page++) {
    const query = new URLSearchParams({ filter: email, page, per_page: size });
    const response = await fetchPage(query);
    if (!response.ok) throw new Error('Auth lookup failed');
    const { users } = await response.json();
    if (!Array.isArray(users)) throw new Error('Invalid Auth response');
    const match = users.find(user => user.email?.toLowerCase() === email);
    if (match) return match;
    if (users.length < size && !response.headers.get('link')?.includes('rel="next"')) return null;
  }
}

function supabasePublicKey(env) {
  return env?.SUPABASE_PUBLISHABLE_KEY?.trim() || env?.SUPABASE_ANON_KEY?.trim() || DEFAULT_SUPABASE_ANON_KEY;
}

async function handleProvisionUser(request, env) {
  const fail = (status, message) => jsonResponse({ ok: false, message }, status);
  const authorization = request.headers.get('Authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization)) return fail(401, 'Token autentikasi admin diperlukan.');
  const secret = env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!secret) return fail(503, 'Layanan pembuatan akun otomatis belum dikonfigurasi (SUPABASE_SECRET_KEY atau SUPABASE_SERVICE_ROLE_KEY belum diatur di Cloudflare Worker).');
  const base = (env.SUPABASE_URL?.trim() || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const callerHeaders = {
    apikey: supabasePublicKey(env),
    Authorization: authorization, 'Content-Type': 'application/json'
  };
  const headers = { apikey: secret, 'Content-Type': 'application/json' };
  // Only legacy service_role keys are JWTs. Supabase handles sb_secret_ via apikey.
  if (secret.startsWith('eyJ')) headers.Authorization = 'Bearer ' + secret;

  // Keep diagnostics local to this request. Never forward upstream text or exceptions.
  let stage = 'auth_user';
  let status;
  async function upstream(step, url, options) {
    stage = step;
    status = 'network';
    const response = await fetch(url, { ...options, redirect: 'manual' });
    status = response.status;
    // Never forward caller or service credentials to a redirect target.
    if (status >= 300 && status < 400) throw new Error('Unexpected Supabase redirect');
    return response;
  }
  const unavailable = () => {
    console.error({ stage, status, message: 'Supabase user provisioning failed' });
    return fail(502, `Status akun belum terkonfirmasi. Ulangi dengan email yang sama. [${stage}:${status}]`);
  };
  try {
    const auth = await upstream('auth_user', base + '/auth/v1/user', { headers: callerHeaders });
    if (auth.status === 401 || auth.status === 403) return fail(401, `Sesi login admin tidak valid. [auth_user:${auth.status}]`);
    if (!auth.ok) return unavailable();
    const caller = await auth.json();
    if (!UUID_RE.test(caller?.id)) return fail(401, 'Sesi login admin tidak valid.');

    const body = await request.json().catch(() => null);
    const company = body?.company_id;
    if (typeof company !== 'string' || !UUID_RE.test(company)) return fail(400, 'Perusahaan tidak valid.');
    // The RPC scopes user_roles by auth.uid() and normalizes legacy permissions.
    const check = await upstream('check_admin', base + '/rest/v1/rpc/hr_admin_get_my_access', {
      method: 'POST', headers: callerHeaders, body: JSON.stringify({ p_company_id: company })
    });
    if (check.status === 401) return fail(401, 'Sesi login admin tidak valid. [check_admin:401]');
    if (check.status === 403) return fail(403, 'Akses admin ditolak. [check_admin:403]');
    if (!check.ok) return unavailable();
    const access = await check.json();
    const actions = access?.permissions?.actions;
    const scope = access?.permissions?.allowed_location_ids;
    if (access?.ok !== true || access.is_active !== true || access.user_id !== caller.id ||
        (access.company_id != null && access.company_id !== company) ||
        !Array.isArray(actions) || !actions.includes('manage_admins') ||
        !Array.isArray(access.permissions.menus) || !access.permissions.menus.includes('pengaturan') ||
        !(scope === null || (Array.isArray(scope) && scope.length > 0 && scope.every(id => UUID_RE.test(id))))) {
      return fail(403, 'Anda tidak memiliki izin mengelola admin perusahaan ini.');
    }

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const name = typeof body.display_name === 'string' ? body.display_name.trim() : '';
    const custom = body.custom_password ?? '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) return fail(400, 'Email tidak valid.');
    if (typeof custom !== 'string' || (custom && Array.from(custom).length < 8)) {
      return fail(400, 'Password awal minimal 8 karakter.');
    }

    // Tolak delegasi di luar cakupan sebelum membuat akun. RPC memeriksa ulang
    // dengan sesi pemanggil, termasuk kepemilikan lokasi oleh perusahaan.
    if (body.assignment !== undefined) {
      const { role, permissions, is_active } = body.assignment || {};
      const { menus, actions: grants, allowed_location_ids: locations } = permissions || {};
      if (typeof is_active !== 'boolean' || !['super_admin','hr_ops','bpjs_admin','pic_wilayah','custom'].includes(role) ||
          !Array.isArray(menus) || !menus.length || !Array.isArray(grants) ||
          !(locations === null || (Array.isArray(locations) && locations.every(id => typeof id === 'string' && UUID_RE.test(id))))) {
        return fail(400, 'Peran atau cakupan lokasi tidak valid.');
      }
      if ((access.is_super_admin !== true && role !== 'custom' && role !== access.role) ||
          menus.some(menu => !access.permissions.menus.includes(menu)) || grants.some(action => !actions.includes(action)) ||
          (scope !== null && (!locations || locations.some(id => !scope.includes(id)))) ||
          (role === 'super_admin' && (locations !== null || !menus.includes('pengaturan') || !grants.includes('manage_admins')))) {
        return fail(403, 'Peran, izin atau lokasi melebihi kewenangan Anda.');
      }
    }
    const url = base + '/auth/v1/admin/users';
    // Upsert menggunakan sesi pemanggil agar seluruh aturan delegasi SQL tetap berlaku.
    // Jika Auth berhasil tetapi RPC gagal, kirim kredensial sekali dan tawarkan retry peran saja.
    async function finish(user, password) {
      if (!UUID_RE.test(user?.id)) return unavailable();
      const account = { status: password ? 'created' : 'existing', user_id: user.id, email };
      if (password) account.temp_password = password;
      if (!body.assignment) return jsonResponse(account); // klien sebelum 1C
      const assignment = body.assignment;
      try {
        const result = await upstream('assign_role', base + '/rest/v1/rpc/hr_admin_finish_provision', {
          method: 'POST', headers: callerHeaders, body: JSON.stringify({
            p_company_id: company, p_user_id: user.id, p_email: email, p_display_name: name || null,
            p_role: assignment.role, p_permissions: assignment.permissions, p_is_active: assignment.is_active
          })
        });
        const role = result.ok && await result.json();
        if (role?.ok === true && role.user_id === user.id) return jsonResponse({ ...account, role_saved: true });
      } catch { /* Status belum pasti. Retry bersifat idempoten. */ }
      return jsonResponse({ ...account, role_saved: false, code: 'ROLE_PENDING',
        message: 'Akun tersedia. Simpan akses lagi dengan email yang sama tanpa membuat akun baru.' });
    }
    const existing = user => finish(user);
    const fetchPage = query => upstream('find_user', url + '?' + query, { headers });
    const found = await findAuthUser(email, fetchPage);
    if (found) return existing(found);
    const password = custom || temporaryPassword();
    const created = await upstream('create_user', url, {
      method: 'POST', headers,
      body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { full_name: name || email.split('@')[0] } })
    });
    if (!created.ok) {
      // A concurrent request may have created the same account.
      if ([409, 422].includes(created.status)) {
        const concurrent = await findAuthUser(email, fetchPage);
        if (concurrent) return existing(concurrent);
        return fail(400, `Akun gagal dibuat. Periksa email dan kebijakan password. [create_user:${created.status}]`);
      }
      return unavailable();
    }
    const user = await created.json();
    if (!user?.id || user.email?.toLowerCase() !== email) return unavailable();
    return finish(user, password);
  } catch {
    return unavailable();
  }
}

async function verifyAdminSession(request, env, companyIdRaw) {
  const authHeader = request.headers.get('authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) {
    return { ok: false, status: 401, message: 'Token autentikasi admin diperlukan.' };
  }

  const companyId = String(companyIdRaw || '').trim();
  if (!UUID_RE.test(companyId)) {
    return { ok: false, status: 400, message: 'Parameter company_id tidak valid.' };
  }

  const sbUrl = String((env && env.SUPABASE_URL) || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  const baseHeaders = {
    apikey: supabasePublicKey(env),
    Authorization: `Bearer ${token}`,
    Accept: 'application/json'
  };

  let accessData = null;
  try {
    const accResp = await fetch(`${sbUrl}/rest/v1/rpc/hr_admin_get_my_access`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...baseHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_company_id: companyId })
    });
    if (accResp.status === 401) {
      return { ok: false, status: 401, message: 'Sesi login admin sudah berakhir atau tidak valid.' };
    }
    if (!accResp.ok) {
      return { ok: false, status: 403, message: 'Gagal memverifikasi hak akses admin pada Supabase.' };
    }
    accessData = await accResp.json();
  } catch (err) {
    return { ok: false, status: 502, message: 'Gagal menghubungi server autentikasi Supabase.' };
  }

  if (!accessData || accessData.ok !== true || accessData.is_active !== true) {
    return {
      ok: false,
      status: 403,
      message: 'Akses admin ditolak. [ADMIN_ACCESS]'
    };
  }

  const permissions = accessData.permissions;
  const locations = permissions?.allowed_location_ids;
  if ((accessData.company_id && accessData.company_id !== companyId) ||
      (locations !== null && (!Array.isArray(locations) || !locations.every(id => UUID_RE.test(id)) || !locations.length)) ||
      !Array.isArray(permissions?.menus) || !permissions.menus.includes('pengaturan')) {
    return { ok: false, status: 403, message: 'Anda tidak memiliki akses ke pengaturan penyimpanan.' };
  }

  let verifiedSlug = '';
  try {
    const compResp = await fetch(
      `${sbUrl}/rest/v1/companies?id=eq.${encodeURIComponent(companyId)}&select=slug`,
      { method: 'GET', headers: baseHeaders, redirect: 'manual' }
    );
    if (!compResp.ok) {
      return { ok: false, status: 403, message: 'Gagal membaca identitas perusahaan dari Supabase.' };
    }
    const rows = await compResp.json();
    const rawSlug = (Array.isArray(rows) && rows[0] && rows[0].slug) ? rows[0].slug : '';
    verifiedSlug = normalizeSlug(rawSlug);
  } catch (err) {
    return { ok: false, status: 502, message: 'Gagal memverifikasi tenant perusahaan di Supabase.' };
  }

  if (!verifiedSlug) {
    return { ok: false, status: 403, message: 'Slug perusahaan tidak ditemukan atau tidak valid.' };
  }

  return {
    ok: true,
    company_id: companyId,
    company_slug: verifiedSlug, locations,
    // Object keys do not encode a location. Batch deletion requires company-wide scope.
    can_delete: accessData.is_super_admin === true && permissions.allowed_location_ids === null &&
      Array.isArray(permissions.actions) && permissions.actions.includes('manage_admins'),
    email: accessData.email || '',
    role: accessData.role || ''
  };
}

async function handleStorageList(request, env) {
  if (!env || !env.PHOTOS_BUCKET) {
    return jsonResponse({ ok: false, message: 'Binding R2 PHOTOS_BUCKET belum terkonfigurasi.' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch (err) {
    return jsonResponse({ ok: false, message: 'Payload JSON tidak valid.' }, 400);
  }

  const auth = await verifyAdminSession(request, env, body && body.company_id);
  if (!auth.ok) {
    return jsonResponse({ ok: false, message: auth.message }, auth.status);
  }

  const catRaw = typeof body.category === 'string' ? body.category.toLowerCase() : (body.category == null ? 'all' : '');
  if (catRaw !== 'all' && !ALLOWED_CATEGORIES.has(catRaw)) {
    return jsonResponse({ ok: false, message: 'Filter kategori tidak valid.' }, 400);
  }

  const yearRaw = typeof body.year === 'number' ? String(body.year) : (body.year ?? '');
  const monthRawInput = typeof body.month === 'number' ? String(body.month) : (body.month ?? '');
  if (typeof yearRaw !== 'string' || typeof monthRawInput !== 'string') {
    return jsonResponse({ ok: false, message: 'Filter tanggal tidak valid.' }, 400);
  }
  const monthRaw = monthRawInput ? monthRawInput.padStart(2, '0') : '';

  if (yearRaw && !/^\d{4}$/.test(yearRaw)) {
    return jsonResponse({ ok: false, message: 'Filter tahun harus berupa 4 digit (contoh: 2026).' }, 400);
  }
  if (monthRaw && !/^(0[1-9]|1[0-2])$/.test(monthRaw)) {
    return jsonResponse({ ok: false, message: 'Filter bulan harus 01 sampai 12.' }, 400);
  }

  const location = body.location_id ?? '';
  if (location !== '' && !UUID_RE.test(location)) return jsonResponse({ ok: false }, 400);
  if (location && auth.locations && !auth.locations.includes(location)) return jsonResponse({ ok: false }, 403);
  const categoriesToScan = catRaw === 'all' ? ALLOWED_CATEGORY_LIST : [catRaw];
  const slugPrefix = `${auth.company_slug}/`;

  const byCategory = {};
  for (const c of ALLOWED_CATEGORY_LIST) {
    byCategory[c] = { count: 0, bytes: 0 };
  }

  const files = [];
  let totalFiles = 0;
  let totalBytes = 0;
  let reachedLimit = false;

  try {
    for (const cat of categoriesToScan) {
      if (reachedLimit) break;
      let prefix = `${slugPrefix}${cat}/`;
      if (yearRaw && monthRaw) {
        prefix = `${slugPrefix}${cat}/${yearRaw}/${monthRaw}/`;
      } else if (yearRaw) {
        prefix = `${slugPrefix}${cat}/${yearRaw}/`;
      }

      let cursor;
      do {
        const listOpts = { prefix, limit: 1000, include: ['customMetadata'] };
        if (cursor) listOpts.cursor = cursor;
        const page = await env.PHOTOS_BUCKET.list(listOpts);
        const objects = (page && Array.isArray(page.objects)) ? page.objects : [];

        const candidates = objects.filter(o => isValidPhotoKey(o?.key) && o.key.startsWith(prefix) &&
          (!o.customMetadata?.company_id || o.customMetadata.company_id === auth.company_id));
        const visible = await filterArchivePage(env, request, auth, candidates, location);
        for (const obj of visible) {
          const key = obj && obj.key;
          if (!isValidPhotoKey(key) || !key.startsWith(prefix)) continue;

          const parts = key.split('/');
          const keyCat = parts[1] || cat;
          const keyMonth = parts[3] || '';

          if (monthRaw && !yearRaw && keyMonth !== monthRaw) continue;

          const size = Number(obj.size) || 0;
          totalFiles++;
          totalBytes += size;
          if (!byCategory[keyCat]) byCategory[keyCat] = { count: 0, bytes: 0 };
          byCategory[keyCat].count++;
          byCategory[keyCat].bytes += size;

          files.push({
            key,
            location_id: obj.location_id || obj.customMetadata?.location_id || null,
            size,
            uploaded: obj.uploaded ? new Date(obj.uploaded).toISOString() : null
          });

          if (files.length >= MAX_LIST_OBJECTS) {
            reachedLimit = true;
            break;
          }
        }

        cursor = (page && page.truncated && page.cursor && !reachedLimit) ? page.cursor : undefined;
      } while (cursor);
    }
  } catch (err) {
    return jsonResponse({ ok: false, message: 'Gagal membaca daftar objek dari Cloudflare R2.' }, 500);
  }

  return jsonResponse({
    ok: true,
    company_slug: auth.company_slug,
    total_files: totalFiles,
    total_bytes: totalBytes,
    truncated: reachedLimit,
    by_category: byCategory,
    files
  }, 200);
}

async function handleStorageDelete(request, env) {
  if (!env || !env.PHOTOS_BUCKET) {
    return jsonResponse({ ok: false, message: 'Binding R2 PHOTOS_BUCKET belum terkonfigurasi.' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch (err) {
    return jsonResponse({ ok: false, message: 'Payload JSON tidak valid.' }, 400);
  }

  const auth = await verifyAdminSession(request, env, body && body.company_id);
  if (!auth.ok) {
    return jsonResponse({ ok: false, message: auth.message }, auth.status);
  }

  if (!auth.can_delete) {
    return jsonResponse({
      ok: false,
      message: 'Akses ditolak: hanya Super Admin dengan cakupan seluruh lokasi yang diizinkan menghapus arsip R2.'
    }, 403);
  }

  const rawKeys = body && body.keys;
  if (!Array.isArray(rawKeys) || rawKeys.length === 0) {
    return jsonResponse({ ok: false, message: 'Daftar key arsip yang akan dihapus tidak boleh kosong.' }, 400);
  }
  if (rawKeys.length > MAX_LIST_OBJECTS) {
    return jsonResponse({ ok: false, message: `Maksimal ${MAX_LIST_OBJECTS} file per permintaan hapus.` }, 400);
  }

  const slugPrefix = `${auth.company_slug}/`;
  const uniqueKeys = [];
  const seen = new Set();

  for (const k of rawKeys) {
    if (!isValidPhotoKey(k)) {
      return jsonResponse({ ok: false, message: 'Terdapat key arsip tidak valid.' }, 400);
    }
    if (!k.startsWith(slugPrefix)) {
      return jsonResponse({
        ok: false,
        message: 'Akses ditolak: terdapat key arsip di luar folder perusahaan Anda.'
      }, 403);
    }
    if (!seen.has(k)) {
      seen.add(k);
      uniqueKeys.push(k);
    }
  }

  let deletedCount = 0;
  try {
    for (let i = 0; i < uniqueKeys.length; i += DELETE_BATCH_SIZE) {
      const batch = uniqueKeys.slice(i, i + DELETE_BATCH_SIZE);
      await env.PHOTOS_BUCKET.delete(batch);
      deletedCount += batch.length;
    }
  } catch (err) {
    return jsonResponse({ ok: false, message: 'Gagal menghapus sebagian atau seluruh arsip di Cloudflare R2.' }, 500);
  }

  return jsonResponse({
    ok: true,
    company_slug: auth.company_slug,
    deleted_count: deletedCount
  }, 200);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    let response;
    try {
      response = await route(request, env, url);
    } catch {
      response = jsonResponse({ ok: false, message: 'Gagal memproses permintaan.' }, 500);
    }
    const headers = new Headers(response.headers);
    headers.set('X-Content-Type-Options', 'nosniff');
    const api = url.pathname.startsWith('/api/');
    headers.set('X-Frame-Options', api ? 'DENY' : 'SAMEORIGIN');
    headers.set('Referrer-Policy', api ? 'no-referrer' : 'strict-origin-when-cross-origin');
    if (api) headers.set('Cache-Control', url.pathname === '/api/photo' ? 'private, no-store' : 'no-store');
    return new Response(request.method === 'HEAD' ? null : response.body, {
      status: response.status, statusText: response.statusText, headers
    });
  }
};

async function route(request, env, url) {
  const pathname = url.pathname;

  // Blokir akses publik langsung ke file konfigurasi/worker/SQL
  if (isPrivatePath(pathname)) {
    return new Response('Not Found', {
      status: 404,
      headers: { 'X-Robots-Tag': 'noindex, nofollow' }
    });
  }

  if (pathname.startsWith('/api/')) {
    const origin = request.headers.get('origin');
    const post = request.method === 'POST';
    if ((post && !origin) || (origin !== null && origin !== url.origin &&
        !/^https:\/\/(?:[a-z0-9-]+\.)*veropsa\.com$/.test(origin))) {
      return jsonResponse({ ok: false, message: 'Origin tidak diizinkan.' }, 403);
    }
    if (!post && request.body) return jsonResponse({ ok: false }, 400);
    if (post) {
      const upload = pathname === '/api/upload-photo';
      const limit = upload ? MAX_UPLOAD_BODY : pathname === '/api/storage-delete' ? 2 * 1024 * 1024 : 32 * 1024;
      if (Number(request.headers.get('content-length')) > limit) return jsonResponse({ ok: false }, 413);
      if (!request.body) return jsonResponse({ ok: false }, 400);
      if (!upload && !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) {
        return jsonResponse({ ok: false }, 415);
      }
      const payload = await readLimited(request, limit);
      if (!payload) return jsonResponse({ ok: false }, 413);
      request = new Request(request.url, { method: 'POST', headers: request.headers, body: await payload.arrayBuffer() });
    }
    if (pathname === '/api/photo-session') {
      return post ? issuePhotoCookie(request, env) : jsonResponse({ ok: false }, 405);
    }
  }

  // Routing API Cloudflare R2
  if (pathname === '/api/storage-health') {
    if (request.method === 'GET' || request.method === 'HEAD') {
      return handleStorageHealth(env);
    }
    return jsonResponse({ ok: false, message: 'Method Not Allowed' }, 405);
  }

  if (pathname === '/api/upload-photo') {
    if (request.method === 'POST') {
      return handleUploadPhoto(request, env);
    }
    return jsonResponse({ ok: false, message: 'Method Not Allowed' }, 405);
  }

  if (pathname === '/api/photo') {
    if (['GET','HEAD','POST'].includes(request.method)) {
      return handleGetPhoto(request, env, url);
    }
    return jsonResponse({ ok: false, message: 'Method Not Allowed' }, 405);
  }

  if (pathname === '/api/admin/provision-user') {
    if (request.method !== 'POST') return jsonResponse({ ok: false, message: 'Method Not Allowed' }, 405);
    return handleProvisionUser(request, env);
  }

  if (pathname === '/api/storage-list') {
    if (request.method === 'POST') {
      return handleStorageList(request, env);
    }
    return jsonResponse({ ok: false, message: 'Method Not Allowed' }, 405);
  }

  if (pathname === '/api/storage-delete') {
    if (request.method === 'POST') {
      return handleStorageDelete(request, env);
    }
    return jsonResponse({ ok: false, message: 'Method Not Allowed' }, 405);
  }

  if (pathname.startsWith('/api/')) {
    return jsonResponse({ ok: false, message: 'Endpoint API tidak ditemukan.' }, 404);
  }

  // Semua request selain /api/* diteruskan ke Static Assets
  if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
    if (pathname === '/penilaian' || pathname === '/penilaian/') {
      // Token tetap di URL browser. Assets dapat mengalihkan .html ke URL bersih.
      const asset = new URL('/quick-eval.html', url);
      const page = await env.ASSETS.fetch(new Request(asset, request));
      if (![301, 302, 307, 308].includes(page.status)) return page;
      return env.ASSETS.fetch(new Request(new URL('/quick-eval', url), request));
    }
    return env.ASSETS.fetch(request);
  }
  return new Response('Static assets binding (ASSETS) belum terkonfigurasi.', { status: 500 });
}
