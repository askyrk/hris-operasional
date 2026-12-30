var activeCompany = null;
var activeFeatures = {};
var currentAuthUser = null;
var hrCache = { employees: [], locations: [], allLocations: [], bpjs: [], attendance: [], requests: [], monthlyRaw: [], monthlySummary: [] };
var toastTimer = null;

var PAGE_FEATURE_MAP = {
  pres: 'people_presensi',
  req: 'people_pengajuan',
  bpjs: 'people_bpjs'
};

document.getElementById('hr-sso-login').href = 'https://account.veropsa.com/?next=' +
  encodeURIComponent(window.location.origin + '/admin');

window.onload = function() {
  let dark = false;
  try { dark = localStorage.getItem('hris_dark') === '1'; } catch { /* Storage diblokir. */ }
  if (dark) {
    document.documentElement.classList.remove('light');
    document.documentElement.classList.add('dark');
  }
  var today = getTodayWIB();
  document.getElementById('filter-date').value = today;
  document.getElementById('filter-month').value = today.slice(0, 7);
  if (!loginAttempt) checkHrSession();
};

function hasFeature(key) { return !!(activeFeatures && activeFeatures[key] === true); }

function applyFeatureVisibility() {
  document.querySelectorAll('[data-feature]').forEach(function(el) {
    el.classList.toggle('hidden', !hasFeature(el.getAttribute('data-feature')));
  });
  if (typeof window.hrApplyRbacToUI === 'function') window.hrApplyRbacToUI();
}

function getInitials(name) {
  if (typeof window._hrSettingsComputeInitials === 'function') return window._hrSettingsComputeInitials(name);
  var words = String(name || 'VP').trim().split(/\s+/);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return String(name || 'VP').slice(0, 2).toUpperCase();
}

function formatIndoDate(ymd) {
  if (!ymd) return '-';
  var d = new Date(ymd + 'T00:00:00');
  return isNaN(d.getTime()) ? '-' : d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
}

function toggleTheme() {
  if (typeof window.hrToggleTheme === 'function') {
    window.hrToggleTheme();
    return;
  }
  var html = document.documentElement;
  var toDark = !html.classList.contains('dark');
  html.classList.toggle('dark', toDark);
  html.classList.toggle('light', !toDark);
  try { localStorage.setItem('hris_dark', toDark ? '1' : '0'); } catch { showToast(adminSso.recovery, true); }
}

function toggleMobileSidebar() {
  document.getElementById('sidebar').classList.toggle('-translate-x-full');
  document.getElementById('sidebar-backdrop').classList.toggle('hidden');
}

function showToast(msg, isErr) {
  if (typeof window.hrToast === 'function') {
    window.hrToast(msg, isErr ? 'error' : 'success');
    return;
  }
  var el = document.getElementById('toast');
  if (!el) return;
  var dot = el.querySelector('span');
  document.getElementById('toast-msg').textContent = msg;
  if (dot) dot.className = 'w-2 h-2 rounded-full ' + (isErr ? 'bg-rose-500' : 'bg-emerald-400 dark:bg-emerald-600');
  el.classList.remove('translate-y-16', 'opacity-0');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function() { el.classList.add('translate-y-16', 'opacity-0'); }, 2800);
}

function hrConfirmAction(opts, onConfirmed) {
  if (typeof window.hrConfirm === 'function') {
    window.hrConfirm(opts).then(function(ok) {
      if (ok && typeof onConfirmed === 'function') onConfirmed();
    });
    return;
  }
  var msg = (typeof opts === 'string') ? opts : (opts && opts.message ? opts.message : 'Lanjutkan tindakan ini?');
  if (confirm(msg) && typeof onConfirmed === 'function') onConfirmed();
}

function openModal(html) {
  document.getElementById('modal-body').innerHTML = html;
  var bg = document.getElementById('modal-bg');
  bg.classList.remove('hidden');
  bg.classList.add('flex');
}

function closeModal() {
  var mbx = document.getElementById('modal-body');
  if (mbx?.querySelector('#adm-password, #adm-credentials, #change-password')) mbx.replaceChildren();
  if (mbx) { mbx.classList.remove('max-w-5xl'); mbx.classList.add('max-w-2xl'); }
  var bg = document.getElementById('modal-bg');
  bg.classList.add('hidden');
  bg.classList.remove('flex');
}

function showLoginErr(msg) {
  var el = document.getElementById('login-msg');
  el.textContent = msg;
  el.classList.remove('hidden');
}

function applyBranding(b, customWhiteLabel) {
  if (!b) return;
  var rawCol = String(b.primary_color || '').trim();
  var resolvedCol = (/^#[0-9a-fA-F]{6}$/.test(rawCol) && rawCol.toLowerCase() !== '#000000') ? rawCol.toUpperCase() : '#0F2942';
  document.documentElement.style.setProperty('--primary', resolvedCol);
  var compName = b.company_name || 'Veropsa People';
  var init = getInitials(compName);
  document.title = 'Portal HRIS — ' + compName;
  ['login-company', 'hr-company', 'hr-mobile-title'].forEach(function(id) { document.getElementById(id).textContent = compName; });
  document.getElementById('hr-brand-kicker').textContent = customWhiteLabel ? 'PORTAL HRIS' : 'VEROPSA PEOPLE';

  var logoUrl = (b.logo_url || '').trim();
  [['login-logo', 'login-initials'], ['hr-logo', 'hr-initials']].forEach(function(pair) {
    var img = document.getElementById(pair[0]);
    var box = document.getElementById(pair[1]);
    box.textContent = init;
    box.style.backgroundColor = resolvedCol;
    if (logoUrl) {
      img.src = logoUrl;
      img.classList.remove('hidden');
      box.classList.add('hidden');
    } else {
      img.classList.add('hidden');
      box.classList.remove('hidden');
    }
  });
}

var loginAttempt = 0;
var tenantReady;

function prepareTenant() {
  if (!tenantReady) {
    detectTenant();
    tenantReady = loadBranding().catch(function() {
      tenantReady = null;
      throw new Error('Gagal memuat identitas perusahaan.');
    });
  }
  return tenantReady;
}

async function loadBranding() {
  const { slug, domain } = tenantContext;
  if (!domain && !slug) return;
  // Pada domain tenant, parameter ?c tidak boleh menggantikan hasil resolusi domain.
  const { data, error } = await sb.rpc('hris_get_public_branding', {
    p_slug: domain ? null : slug, p_domain: domain
  });
  if (error) throw error;
  if (!data?.ok) return;
  const resolved = String(data.slug || '').trim().toLowerCase();
  if (resolved && slug && resolved !== slug) {
    tenantContext.conflict = true;
    return;
  }
  tenantContext.slug = resolved || slug;
  tenantContext.domainSlug = domain ? resolved : null;
  applyBranding(data, data.custom_whitelabel);
}

function selectHrCompany(companies, tenant) {
  if (tenant.conflict) return null;
  const matches = companies.filter(function(c) {
    const slug = String(c.slug || '').trim().toLowerCase();
    if (tenant.slug && slug !== tenant.slug) return false;
    if (!tenant.domain) return true;
    if (tenant.domainSlug) return slug === tenant.domainSlug;
    const domains = [c.domain].concat(Array.isArray(c.domains) ? c.domains : []);
    return domains.some(d => String(d || '').trim().toLowerCase() === tenant.domain);
  });
  return matches.length === 1 ? matches[0] : null;
}

function showTenantMismatch(message) {
  showLoginErr(message || 'Akun tidak memiliki akses aktif ke perusahaan di portal ini atau perusahaan belum dapat ditentukan. ');
  const link = document.createElement('a');
  link.href = 'https://account.veropsa.com/switcher';
  link.textContent = 'Pilih perusahaan di Veropsa Account';
  link.className = 'font-bold underline';
  document.getElementById('login-msg').appendChild(link);
}

async function checkHrSession() {
  const attempt = ++loginAttempt;
  try {
    adminSso.ensureAvailable();
    await prepareTenant();
    if (attempt !== loginAttempt) return;
    const { data, error } = await sb.auth.getSession();
    if (error) throw error;
    if (adminSso.failed) return showLoginErr(adminSso.recovery);
    if (!data.session) return;
    const result = await sb.auth.getUser(data.session.access_token);
    if (result.error || !result.data.user) throw result.error;
    if (attempt === loginAttempt) await openHrDashboard(result.data.user, attempt);
  } catch {
    if (attempt === loginAttempt) showLoginErr(adminSso.failed ? adminSso.recovery : 'Sesi atau perusahaan tidak dapat diverifikasi. Silakan coba lagi.');
  }
}

async function handleHrLogin(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-hr-login');
  if (btn.disabled) return;
  const attempt = ++loginAttempt;
  document.getElementById('login-msg').classList.add('hidden');
  btn.disabled = true; btn.textContent = 'Memeriksa...';
  try {
    adminSso.ensureAvailable();
    await prepareTenant();
    const res = await sb.auth.signInWithPassword({
      email: document.getElementById('hr-email').value.trim(),
      password: document.getElementById('hr-pass').value
    });
    if (attempt !== loginAttempt) return;
    if (res.error) return showLoginErr(adminSso.failed ? adminSso.recovery : 'Login gagal. Periksa email dan kata sandi.');
    await openHrDashboard(res.data.user, attempt);
  } catch {
    if (attempt === loginAttempt) showLoginErr(adminSso.failed ? adminSso.recovery : 'Login atau perusahaan tidak dapat diverifikasi. Silakan coba lagi.');
  } finally {
    btn.disabled = false; btn.textContent = 'MASUK';
  }
}

async function openHrDashboard(user, attempt) {
  const roles = await hrPages(() => hrSelect('user_roles','company_id,is_active').eq('user_id', user.id));
  if (attempt !== loginAttempt) return;
  if (roles.error) throw roles.error;
  const ids = roles.data.filter(r => r.company_id && r.is_active === true).map(r => r.company_id);
  if (!ids.length) return showTenantMismatch();
  const companies = await hrPages(() => hrSelect('companies','id,slug,domain,domains,features,branding,storage_provider:integrations->>storage_provider').in('id', ids));
  if (attempt !== loginAttempt) return;
  if (companies.error) throw companies.error;
  const picked = selectHrCompany(companies.data, tenantContext);
  if (!picked) return showTenantMismatch();
  currentAuthUser = user;
  document.getElementById('hr-user-email').textContent = user.email;
  return setActiveCompany(picked, attempt);
}

function setActiveCompany(comp, attempt) {
  activeCompany = comp;
  activeFeatures = comp.features || {};
  tenantContext.slug = comp.slug;
  applyBranding(comp.branding || {}, hasFeature('custom_whitelabel'));

  var accessP = (typeof window.hrLoadMyAccess === 'function')
    ? window.hrLoadMyAccess(comp.id, currentAuthUser)
    : Promise.resolve(null);

  return accessP.then(async function(acc) {
    if (attempt !== loginAttempt || activeCompany !== comp || (acc && window.HR_ACCESS !== acc)) return;
    if (!acc || !acc.is_active || !window.hrGetFirstAllowedPage()) {
      document.getElementById('view-hr').classList.add('hidden');
      document.getElementById('view-login').classList.remove('hidden');
      showTenantMismatch('Akses admin tidak dapat diverifikasi atau tidak ada menu yang diizinkan. Hubungi Super Admin. ');
      if (!adminSso.shared) sb.auth.signOut().catch(() => {});
      return;
    }
    await window.hrStartPhotos?.(comp.id);
    if (attempt !== loginAttempt || activeCompany !== comp || window.HR_ACCESS !== acc) return;
    document.getElementById('view-login').classList.add('hidden');
    document.getElementById('view-hr').classList.remove('hidden');
    applyFeatureVisibility();
    if (typeof window.hrSettingsInitCompany === 'function') window.hrSettingsInitCompany(comp);
    var firstPage = window.hrGetFirstAllowedPage();
    showHrPage(firstPage, document.getElementById('nav-' + firstPage), true);
    loadHrData();
  });
}

function showHrPage(id, btn, deferData) {
  var reqFlag = PAGE_FEATURE_MAP[id];
  var blockedByFeature = !!(reqFlag && !hasFeature(reqFlag));
  var blockedByRbac = !window.hrCanAccess(id);
  if (blockedByFeature || blockedByRbac) {
    showToast(blockedByRbac ? 'Anda tidak memiliki izin membuka menu ini.' : 'Modul ini belum aktif untuk perusahaan Anda.', true);
    id = window.hrGetFirstAllowedPage();
    if (!id) return;
    btn = document.getElementById('nav-' + id);
  }
  if (bpjsIdentityVisible && (id !== 'bpjs' || deferData)) {
    bpjsIdentityVisible = false;
    renderBpjs();
  }
  ['dash', 'pres', 'req', 'bpjs', 'eval', 'emp', 'loc', 'set'].forEach(function(p) {
    document.getElementById('page-' + p).classList.toggle('hidden', p !== id);
  });
  document.querySelectorAll('.nav-btn').forEach(function(b) { b.classList.remove('active'); });
  if (btn) btn.classList.add('active');
  document.getElementById('sidebar').classList.add('-translate-x-full');
  document.getElementById('sidebar-backdrop').classList.add('hidden');
  if (typeof window.hrUiSyncPage === 'function') window.hrUiSyncPage(id);
  if (!deferData && id === 'pres' && !document.getElementById('pres-bulanan').classList.contains('hidden')) loadMonthlyRecap();
  if (!deferData && id === 'dash' && typeof window.hrDashOnPageOpen === 'function') window.hrDashOnPageOpen();
  if (!deferData && id === 'eval' && typeof window.hrEvalOnPageOpen === 'function') window.hrEvalOnPageOpen();
  if (id === 'set' && typeof window.hrSettingsOnPageOpen === 'function') window.hrSettingsOnPageOpen();
}

function switchPresTab(tab) {
  if (tab === 'bulanan' && !hasFeature('people_rekap_bulanan')) {
    showToast('Fitur Rekap Bulanan belum aktif.', true);
    return;
  }
  var activeCls = ['bg-white', 'dark:bg-slate-900', 'text-slate-900', 'dark:text-white', 'shadow-sm', 'font-semibold'];
  var inactCls = ['text-slate-600', 'dark:text-slate-400', 'font-medium'];
  var th = document.getElementById('stab-harian');
  var tb = document.getElementById('stab-bulanan');

  if (tab === 'harian') {
    th.classList.add.apply(th.classList, activeCls); th.classList.remove.apply(th.classList, inactCls);
    tb.classList.remove.apply(tb.classList, activeCls); tb.classList.add.apply(tb.classList, inactCls);
  } else {
    tb.classList.add.apply(tb.classList, activeCls); tb.classList.remove.apply(tb.classList, inactCls);
    th.classList.remove.apply(th.classList, activeCls); th.classList.add.apply(th.classList, inactCls);
  }
  document.getElementById('pres-harian').classList.toggle('hidden', tab !== 'harian');
  document.getElementById('pres-bulanan').classList.toggle('hidden', tab !== 'bulanan');
  document.getElementById('pres-head-actions-harian').classList.toggle('hidden', tab !== 'harian');
  document.getElementById('pres-head-actions-bulanan').classList.toggle('hidden', tab !== 'bulanan');
  if (tab === 'bulanan') loadMonthlyRecap();
}

function changeAdminPassword() {
  if (!currentAuthUser) return;
  openModal('<h3 class="font-bold mb-3">Ganti kata sandi</h3>' +
    '<form id="change-password" class="space-y-3"><label>Kata sandi baru ' +
    '<input class="' + INP_CLS + '" type="password" name="next" required minlength="8" autocomplete="new-password"></label>' +
    '<label>Ulangi kata sandi <input class="' + INP_CLS + '" type="password" name="repeat" required autocomplete="new-password"></label>' +
    '<p role="alert"></p><button type="button" onclick="closeModal()">Batal</button>' +
    '<button class="ml-4 font-bold" type="submit">Simpan</button></form>');
  const form = document.getElementById('change-password');
  form.onsubmit = async event => {
    event.preventDefault();
    const alertBox = form.querySelector('p');
    const submit = form.querySelector('[type=submit]');
    const password = form.elements.next.value;
    if (password !== form.elements.repeat.value) {
      alertBox.textContent = 'Kata sandi tidak sama.';
      return;
    }
    submit.disabled = true;
    try {
      const res = await sb.auth.updateUser({ password });
      if (res.error) throw res.error;
      form.reset();
      if (form.isConnected) closeModal();
      showToast('Kata sandi berhasil diganti.');
    } catch {
      alertBox.textContent = 'Gagal menyimpan. Masuk kembali dan gunakan kata sandi yang kuat.';
    } finally { submit.disabled = false; }
  };
}

async function logoutHr() {
  window.hrStopPhotos?.();
  try {
    await sb.auth.signOut({ scope: 'global' });
  } finally {
    try {
      await adminSso.clearSession(SUPABASE_URL);
      location.reload();
    } catch {
      document.getElementById('view-hr').classList.add('hidden');
      document.getElementById('view-login').classList.remove('hidden');
      showLoginErr(adminSso.recovery);
    }
  }
}

// Kalender reguler admin. Rekap dan evaluasi SHIFT mengikuti jadwal dinamis.
function isWorkday(dateStr, pattern, holidays) {
  if (holidays && holidays[dateStr]) return false;
  var day = new Date(dateStr + 'T00:00:00Z').getUTCDay();
  return day >= 1 && day <= (pattern === '5_HARI' ? 5 : 6);
}

function isPeriodScoped(period) {
  return !!(period && Array.isArray(period.target_location_ids) && period.target_location_ids.length > 0);
}

function periodIncludesLocation(period, locationId) {
  if (!isPeriodScoped(period)) return true;
  return !!locationId && period.target_location_ids.indexOf(locationId) !== -1;
}

function checkedRows(result) {
  if (result?.error) throw result.error;
  if (!Array.isArray(result?.data)) throw new Error('Respons data tidak lengkap.');
  return result.data;
}

// Buat builder baru setiap halaman. Batas server bisa lebih kecil dari range.
function hrSelect(table, columns) {
  const fields = columns === '*' || /^id(?:,|$)/.test(columns) ? columns : 'id,' + columns;
  return sb.from(table).select(fields, { count: 'exact' });
}

async function hrPages(makeQuery) {
  const data = [], seen = new Set();
  const access = window.HR_ACCESS, company = activeCompany?.id;
  let count;
  do {
    const result = await makeQuery().order('id').range(data.length, data.length + 499);
    const page = checkedRows(result);
    if (access !== window.HR_ACCESS || company !== activeCompany?.id ||
        !Number.isSafeInteger(result.count) || (count !== undefined && count !== result.count) ||
        data.length + page.length > result.count || (!page.length && data.length < result.count)) {
      throw new Error('Jumlah data berubah atau tidak lengkap. Muat ulang.');
    }
    count = result.count;
    for (const row of page) {
      if (!row.id || seen.has(row.id)) throw new Error('Baris tidak valid atau berulang. Muat ulang.');
      seen.add(row.id);
      data.push(row);
    }
  } while (data.length < count);
  return { data, count };
}

// RLS tetap menjadi batas akhir. Kirim cakupan juga sebelum paginasi dan hitungan.
function hrScopeQuery(query, field = 'location_id') {
  const locations = window.hrGetAllowedLocationIds();
  if (locations === null) return query;
  if (!locations?.length) throw new Error('Tidak ada akses lokasi.');
  if (field === 'target_location_ids') {
    if (!locations.every(id => /^[a-f0-9-]{36}$/i.test(id))) throw new Error('Lokasi tidak valid.');
    return query.or('target_location_ids.is.null,target_location_ids.eq.{},target_location_ids.ov.{' + locations.join(',') + '}');
  }
  return field === 'location_ids' ? query.containedBy(field, locations) : query.in(field, locations);
}

// Tabel evaluasi tanpa location_id dibatasi melalui relasi karyawan di PostgREST.
function hrEvalList(table, columns, cid) {
  const fields = table === 'os_korlap_members' ? ['member_id', 'korlap_id'] :
    ['os_evaluations','os_eval_adjustments'].includes(table) ? ['employee_id'] : [];
  const joins = fields.map(key => 'scope_' + key + ':hris_employees!' + key + '!inner(location_id)');
  const restricted = window.hrGetAllowedLocationIds() !== null;
  const query = hrSelect(table, [columns, ...(restricted ? joins : [])].join(',')).eq('company_id', cid);
  if (fields.length) {
    for (const key of fields) hrScopeQuery(query, 'scope_' + key + '.location_id');
    return query;
  }
  return hrScopeQuery(query, table === 'os_eval_periods' ? 'target_location_ids' : 'location_id');
}

function hrEmployeeColumns() {
  const cols = ['id','company_id','nama_lengkap','status_kerja','location_id','jabatan','kategori','is_korlap',
    'is_shift_24h','work_pattern','target_shift_days','tanggal_masuk','tanggal_keluar','hris_locations(nama_lokasi,kota)'];
  if (window.hrCanAccess('emp')) {
    cols.push('face_rec_enabled');
    if (window.hrGetAllowedLocationIds() === null) cols.push('extra_location_ids','allow_all_locations');
    if (window.hrCanAction('export_sensitive')) cols.push('nik_ktp','no_kk','no_hp','nama_bank','no_rekening','tanggal_lahir','alamat');
  }
  if (window.hrCanAction('export_sensitive')) cols.push('nik_karyawan');
  return cols.join(',');
}

// Buat query baru tiap halaman. Kolom id memecah seri pada urutan tanggal/jam.
async function fetchAttendancePages(columns, filter, orderBy = 'tanggal', ascending = true) {
  const result = await hrPages(() => filter(hrScopeQuery(hrSelect('hris_attendance', columns))).order(orderBy, { ascending }));
  return result.data;
}

// Hari kerja mengikuti WIB saat masuk. Pengajuan tanpa jam memakai tanggal efektif.
function hrAttendanceDate(row) {
  return row.jam_masuk ? getDateWIB(row.jam_masuk) : row.tanggal;
}

function hrEmployment(e, start, end) {
  if (e.status_kerja !== 'AKTIF' && !e.tanggal_keluar) return null;
  const from = e.tanggal_masuk > start ? e.tanggal_masuk : start;
  const to = e.tanggal_keluar && e.tanggal_keluar < end ? e.tanggal_keluar : end;
  return from <= to ? { from, to } : null;
}

// Bobot kalender dihitung per bulan, baru dibulatkan sekali setelah dijumlahkan.
function hrShiftTarget(emp,start,end) {
  const monthly = Number(emp.target_shift_days);
  if (!Number.isInteger(monthly) || monthly < 1 || monthly > 31) return null;
  const range = hrEmployment(emp,start,end);
  if (!range) return 0;
  let days = 0;
  for (let date=range.from; date<=range.to;) {
    const [year,month,first] = date.split('-').map(Number);
    const length = new Date(Date.UTC(year,month,0)).getUTCDate();
    const last = date.slice(0,7) === range.to.slice(0,7) ? Number(range.to.slice(-2)) : length;
    days += monthly * (last-first+1) / length;
    if (last < length) break;
    date = addDaysStr(date,length-first+1);
  }
  return Math.max(1,Math.round(days));
}

const attendancePriority = { __proto__:null, DINAS_LUAR:8, HADIR:7, TERLAMBAT:6, SAKIT:5, IZIN:4, CUTI:3, OFF:2, LIBUR:2, ALPA:1, ALPHA:1 };

function hrAttendanceIndex(rows) {
  const index = new Map();
  for (const row of rows) {
    const date = hrAttendanceDate(row);
    if (!date) continue;
    if (!index.has(row.employee_id)) index.set(row.employee_id, new Map());
    const dates = index.get(row.employee_id);
    if (!dates.has(date)) dates.set(date, []);
    dates.get(date).push(row);
  }
  return index;
}

// Data sesi tetap utuh untuk rincian. Hanya SHIFT mendapat kredit per sesi.
function hrAttendanceSummary(emp, dates, start, end, holidays, today = getTodayWIB()) {
  const pattern = getEmployeeWorkPattern(emp), shift = pattern === 'SHIFT';
  const employment = hrEmployment(emp, start, end);
  const days = new Map();
  const totals = { hadir:0, dl:0, izin:0, sakit:0, cuti:0, alpa:0, alpaExplicit:0,
    terlambat:0, lupa:0, piketLembur:0, totalRecords:0, scheduled:0, neutral:0, workPattern:pattern };
  if (!employment) return { days, totals };
  for (let date = employment.from; date <= employment.to; date = addDaysStr(date, 1)) {
    const list = dates?.get(date) || [];
    const statusOf = a => String(a.status || '').trim().toUpperCase();
    const sessions = list.filter(a => ['HADIR','TERLAMBAT','DINAS_LUAR'].includes(statusOf(a)));
    let status = '';
    for (const row of list) {
      const st = statusOf(row);
      if (!status || (attendancePriority[st] || 0) > (attendancePriority[status] || 0)) status = st;
    }
    const required = !shift && isWorkday(date, pattern, holidays) && !['OFF','LIBUR'].includes(status);
    if (required) totals.scheduled++;
    const explicit = ['ALPA','ALPHA'].includes(status);
    if (explicit && !required) status = 'OFF';
    if (required && (explicit || (!list.length && date < today))) {
      status = 'ALPA';
      totals.alpa++;
      if (explicit) totals.alpaExplicit++;
    }
    totals.totalRecords += list.length;
    if (sessions.length) {
      const units = shift ? sessions.map(statusOf) : [status];
      for (const unit of units) {
        if (unit === 'DINAS_LUAR') totals.dl++;
        else totals.hadir++;
        if (!required && !shift) totals.piketLembur++;
        if (required && unit === 'TERLAMBAT') totals.terlambat++;
      }
      const missed = sessions.filter(a => isLupaPulang(a, emp.is_shift_24h)).length;
      totals.lupa += shift ? missed : Math.min(1, missed);
    } else if (['IZIN','CUTI','SAKIT'].includes(status)) {
      totals[status.toLowerCase()]++;
      if (required && status !== 'IZIN') totals.neutral++;
    }
    days.set(date, { status, list, required });
  }
  return { days, totals };
}

function hrMonthHolidays(ym, end, locationId) {
  const dates = [...(window.getEvalPeriodHolidaysForMonth?.(ym, locationId) || []),
    ...(window.hrGetCompanyNationalHolidays?.(ym + '-01', end) || [])];
  return Object.fromEntries(dates.map(date => [date,true]));
}

// Hanya dipakai selama satu render agar perubahan hari libur langsung terlihat.
function hrMonthCalendars(ym, end) {
  const calendars = new Map();
  return locationId => {
    if (!calendars.has(locationId)) calendars.set(locationId, hrMonthHolidays(ym, end, locationId));
    return calendars.get(locationId);
  };
}

function loadHrData(notify, skipDashboard) {
  if (!activeCompany) return Promise.resolve();
  var cid = activeCompany.id;
  const access = window.HR_ACCESS;
  const empty = {data: []};
  const personal = window.hrCanAction('export_sensitive');
  const needPeople = ['emp','pres','eval','dash','loc'].some(menu => window.hrCanAccess(menu));
  const bpjsCols = 'id,company_id,employee_id,status_jkn,status_kpj,faskes_tk1,jumlah_tanggungan,catatan_hr' +
    (personal ? ',no_jkn,no_kpj' : '') + ',hris_employees!inner(id,nama_lengkap,status_kerja,location_id' +
    (personal ? ',nik_karyawan,nik_ktp,no_kk' : '') + ')';
  const reqCols = 'id,company_id,employee_id,jenis,tanggal,tanggal_selesai,jam_koreksi,status,created_at,alasan,foto_bukti_url,' +
    'hris_employees!inner(nama_lengkap,location_id' + (personal ? ',nik_karyawan' : '') + ')';
  const locCols = 'id,company_id,kode_lokasi,nama_lokasi,kota,is_active' +
    (['loc','pres','dash'].some(menu => window.hrCanAccess(menu)) ? ',latitude,longitude,radius_meter' : '');
  if (window.hrGetAllowedLocationIds()?.length === 0) return Promise.resolve(false);
  return Promise.all([
    hrPages(() => hrScopeQuery(hrSelect('hris_locations', locCols).eq('company_id', cid), 'id').order('kota')),
    needPeople ? employeePages(cid) : empty,
    window.hrCanAccess('bpjs') ? hrPages(() => hrScopeQuery(hrSelect('hris_bpjs', bpjsCols).eq('company_id', cid), 'hris_employees.location_id')) : empty,
    window.hrCanAccess('req') ? hrPages(() => hrScopeQuery(hrSelect('hris_requests', reqCols).eq('company_id', cid), 'hris_employees.location_id').order('created_at', { ascending: false })) : empty
  ]).then(function(r) {
    r.forEach(checkedRows);
    if (activeCompany?.id !== cid || access !== window.HR_ACCESS) return false;
    var allLocs = r[0].data;
    var allEmps = r[1].data;
    var allBpjs = r[2].data;
    var allReqs = r[3].data;
    hrCache.allLocations = allLocs;

    var allowedLocs = window.hrGetAllowedLocationIds();
    if (allowedLocs) {
      hrCache.locations = allLocs.filter(function(l) { return allowedLocs.indexOf(l.id) !== -1; });
      hrCache.employees = allEmps.filter(function(e) { return !!(e.location_id && allowedLocs.indexOf(e.location_id) !== -1); });
      hrCache.bpjs = allBpjs.filter(function(b) { return !!(b.hris_employees && allowedLocs.indexOf(b.hris_employees.location_id) !== -1); });
      hrCache.requests = allReqs.filter(function(rq) { return !!(rq.hris_employees && allowedLocs.indexOf(rq.hris_employees.location_id) !== -1); });
    } else {
      hrCache.locations = allLocs;
      hrCache.employees = allEmps;
      hrCache.bpjs = allBpjs;
      hrCache.requests = allReqs;
    }

    syncEmpJabatanFilter();
    renderLocations(); renderEmployees(); renderBpjs(); renderRequests(); loadAttendance();
    invalidateMonthlyRecap();
    if (typeof window.hrApplyRbacToUI === 'function') window.hrApplyRbacToUI();
    if (!skipDashboard && typeof window.hrDashOnDataLoaded === 'function') window.hrDashOnDataLoaded(!!notify);
    if (typeof window.hrEvalOnDataLoaded === 'function') window.hrEvalOnDataLoaded();
    if (notify) showToast('Data utama diperbarui');
    return true;
  }).catch(function() {
    showToast('Data utama gagal dimuat. Coba muat ulang.', true);
    return false;
  });
}

// ===== BADGES & HELPER TAMPILAN =====
function badgeStatus(st) {
  var map = {
    AKTIF: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200/70 dark:border-emerald-500/20',
    HADIR: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200/70 dark:border-emerald-500/20',
    DISETUJUI: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200/70 dark:border-emerald-500/20',
    DINAS_LUAR: 'bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300 border-blue-200/70 dark:border-blue-500/20',
    CUTI: 'bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300 border-teal-200/70 dark:border-teal-500/20',
    IZIN: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border-amber-200/70 dark:border-amber-500/20',
    PROSES_DAFTAR: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border-amber-200/70 dark:border-amber-500/20',
    PENDING: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border-amber-200/70 dark:border-amber-500/20',
    SAKIT: 'bg-purple-50 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300 border-purple-200/70 dark:border-purple-500/20',
    PERLU_NONAKTIF: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200/70 dark:border-rose-500/20',
    BELUM_DAFTAR: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200/70 dark:border-rose-500/20',
    DITOLAK: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200/70 dark:border-rose-500/20'
  };
  var cls = map[st] || 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700';
  return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ' + cls + '">' + escapeHtml(String(st || '-').replace(/_/g, ' ')) + '</span>';
}

function badgeFace(st) {
  if (st === 'VERIFIED') return '<span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/30">COCOK</span>';
  if (st === 'ENROLLED') return '<span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300 border border-blue-200/70 dark:border-blue-500/30">TERDAFTAR</span>';
  if (st === 'MISMATCH') return '<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200 border border-rose-300 dark:border-rose-500/40">⚠ TIDAK COCOK</span>';
  if (st === 'NO_FACE') return '<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-900 dark:bg-amber-500/25 dark:text-amber-200 border border-amber-300 dark:border-amber-500/50">⚠ TANPA WAJAH</span>';
  if (st === 'TIMEOUT') return '<span class="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">CEK MANUAL</span>';
  return '<span class="text-slate-300 dark:text-slate-600">—</span>';
}

function isNoFaceAtt(a) {
  if (!a || isNonWorkStatus(a.status)) return false;
  var fm = a.face_status_masuk || a.face_status;
  var fp = a.face_status_pulang;
  return (fm === 'NO_FACE' || fp === 'NO_FACE');
}

function isFaceWarn(a) {
  if (isNonWorkStatus(a.status)) return false;
  var fm = a.face_status_masuk || a.face_status;
  var fp = a.face_status_pulang;
  return (fm === 'MISMATCH' || fm === 'NO_FACE' || fm === 'TIMEOUT' || fp === 'MISMATCH' || fp === 'NO_FACE' || fp === 'TIMEOUT');
}

function formatFaceCell(a) {
  if (isNonWorkStatus(a.status)) return '<span class="text-slate-300 dark:text-slate-600">—</span>';
  var fm = a.face_status_masuk || a.face_status;
  var fp = a.face_status_pulang;
  var lines = [];
  if (a.jam_masuk && fm && fm !== 'DISABLED') lines.push('<div class="mb-1"><span class="text-[10px] font-mono text-slate-400 mr-1">M:</span>' + badgeFace(fm) + '</div>');
  if (a.jam_pulang && fp && fp !== 'DISABLED') lines.push('<div><span class="text-[10px] font-mono text-slate-400 mr-1">P:</span>' + badgeFace(fp) + '</div>');
  return lines.length ? lines.join('') : '<span class="text-slate-300 dark:text-slate-600">—</span>';
}

function formatPulangCell(a, isShift24) {
  if (isNonWorkStatus(a.status)) return '<span class="text-slate-300 dark:text-slate-600">—</span>';
  if (a.jam_pulang) {
    if (!a.jam_masuk) return formatTimeWIB(a.jam_pulang);
    return formatTimeWIB(a.jam_pulang) + (getDateWIB(a.jam_pulang) !== getDateWIB(a.jam_masuk) ? ' <span class="text-[10px] text-amber-600">(+1 hr)</span>' : '');
  }
  if (isLupaPulang(a, isShift24)) return '<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">LUPA PULANG</span>';
  return '<span class="text-xs text-slate-400">Sedang kerja</span>';
}

function formatDistanceIndo(meters) {
  if (meters == null || meters === '' || isNaN(Number(meters))) return '';
  var m = Math.abs(Number(meters));
  if (m >= 1000) {
    return (m / 1000).toFixed(2).replace('.', ',') + ' km';
  }
  return Math.round(m) + ' m';
}

// ===== 02 / PRESENSI HARIAN & REKAP =====
var attendanceRequestVersion = 0;
let monthlyRequest = null;

function setPresExportEnabled(kind, enabled) {
  document.querySelectorAll('[data-pres-export="' + kind + '"]').forEach(function(button) {
    button.disabled = !enabled;
  });
}

function dailyNotice(message) {
  document.getElementById('absen-body').innerHTML = '<tr><td colspan="9" class="py-6 px-4 text-slate-500">' + escapeHtml(message) + '</td></tr>';
  document.getElementById('absen-gallery').textContent = message;
  document.getElementById('table-count-info').textContent = message;
  document.getElementById('belum-card').classList.add('hidden');
  ['hadir', 'dl', 'non', 'belum'].forEach(function(key) {
    document.getElementById('kpi-h-' + key).textContent = '—';
  });
}

async function loadAttendance() {
  if (!activeCompany || !window.hrCanAccess('pres')) return;
  const version = ++attendanceRequestVersion, cid = activeCompany.id;
  const dateEl = document.getElementById('filter-date');
  const tgl = dateEl.value || getTodayWIB();
  dateEl.value = tgl;
  const current = () => version === attendanceRequestVersion && activeCompany?.id === cid && dateEl.value === tgl;
  window.syncIndoDateDisplay?.('filter-date');
  document.getElementById('active-date-badge').textContent = formatIndoDate(tgl);
  setPresExportEnabled('daily', false);
  hrCache.attendanceLoadedDate = null;
  dailyNotice('Memuat presensi...');
  try {
    let rows = await fetchAttendancePages(
      'id,company_id,employee_id,location_id,tanggal,jam_masuk,jam_pulang,status,keterangan,foto_masuk_url,foto_pulang_url,' +
      'lat_masuk,lng_masuk,lat_pulang,lng_pulang,jarak_masuk_meter,jarak_pulang_meter,face_status,face_status_masuk,face_status_pulang,device_id,' +
      'hris_locations(nama_lokasi),hris_employees(nama_lengkap,jabatan,location_id,work_pattern,is_shift_24h,hris_locations(nama_lokasi)' +
      (window.hrCanAction('export_sensitive') ? ',nik_karyawan' : '') + ')',
      q => q.eq('company_id', cid).gte('tanggal', addDaysStr(tgl,-1)).lte('tanggal', addDaysStr(tgl,1)), 'created_at', false);
    if (!current()) return;
    if (window.hrGetAllowedLocationIds()) {
      rows = rows.filter(a => window.hrIsLocationAllowed(a.location_id || a.hris_employees?.location_id));
    }
    hrCache.attendance = rows.filter(a => hrAttendanceDate(a) === tgl).map(a => ({...a,tanggal:tgl}));
    hrCache.attendanceLoadedDate = tgl;
    renderAttendanceTable();
    setPresExportEnabled('daily', true);
  } catch (err) {
    if (!current()) return;
    hrCache.attendanceLoadedDate = null;
    dailyNotice('Presensi gagal dimuat. Pilih ulang tanggal untuk mencoba lagi.');
    showToast('Gagal memuat presensi harian.', true);
  }
}

function resolveAdminPhotoUrl(rawUrl) {
  var u = String(rawUrl || '').trim();
  if (!u) return '';
  if (typeof window.hrisResolvePhotoUrl === 'function') {
    return window.hrisResolvePhotoUrl(u);
  }
  return '';
}

function resetPresFilters() {
  var sEl = document.getElementById('search-pres');
  var lEl = document.getElementById('filter-pres-loc');
  var aEl = document.getElementById('filter-pres-anomali');
  if (sEl) sEl.value = '';
  if (lEl) lEl.value = '';
  if (aEl) aEl.value = 'ALL';
  renderAttendanceTable();
}

// Drawer, modal and export handlers recheck the current scope, including cached rows.
function canAccessRow(page, row) {
  if (!row || !window.hrCanAccess(page)) return false;
  if (row.company_id && row.company_id !== activeCompany.id) return false;
  var locationId = row.location_id || (row.hris_employees && row.hris_employees.location_id);
  return window.hrIsLocationAllowed(locationId);
}

function canAccessCachedRow(page, rows, id) {
  return canAccessRow(page, rows.find(function(row) { return row.id === id; }));
}

function openAttendanceDrawer(attId) {
  if (!window.hrDrawer) return;
  var a = hrCache.attendance.find(function(x) { return x.id === attId; });
  if (!canAccessRow('pres', a)) return;

  var emp = a.hris_employees || {};
  var isDinasLuar = a.status === 'DINAS_LUAR';
  var locMain = (emp.hris_locations && emp.hris_locations.nama_lokasi) ? emp.hris_locations.nama_lokasi : '-';
  var locPresensi = isDinasLuar
    ? 'Luar Radius / Dinas Luar'
    : ((a.hris_locations && a.hris_locations.nama_lokasi) ? a.hris_locations.nama_lokasi : locMain);
  var nik = emp.nik_ktp || emp.nik_karyawan || '-';
  var stDisplay = (a.status === 'TERLAMBAT') ? 'HADIR' : a.status;
  var isLate = a.status === 'TERLAMBAT' || (Number(a.terlambat_menit) > 0);
  var isShiftPattern = String(emp.work_pattern || '').toUpperCase() === 'SHIFT' || !!emp.is_shift_24h;
  var lupaPulang = isLupaPulang(a, !!emp.is_shift_24h);
  var hasNoFace = isNoFaceAtt(a);

  var lateBadge;
  if (isNonWorkStatus(a.status)) {
    lateBadge = '<span class="text-xs text-slate-500 dark:text-slate-400">Tidak berlaku (non-hadir)</span>';
  } else if (isDinasLuar) {
    lateBadge = '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">Fleksibel / Dinas Luar</span>';
  } else if (isShiftPattern) {
    lateBadge = '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">Jadwal Fleksibel (Shift)</span>';
  } else if (isLate) {
    lateBadge = '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">Terlambat' + (Number(a.terlambat_menit) > 0 ? (' (' + Number(a.terlambat_menit) + ' mnt)') : '') + '</span>';
  } else {
    lateBadge = '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">Tepat Waktu</span>';
  }

  // Koordinat GPS defensif (masuk & pulang)
  var latIn = a.lat_masuk != null ? a.lat_masuk : (a.latitude_masuk != null ? a.latitude_masuk : (a.lat != null ? a.lat : a.latitude));
  var lngIn = a.lng_masuk != null ? a.lng_masuk : (a.longitude_masuk != null ? a.longitude_masuk : (a.lng != null ? a.lng : a.longitude));
  var latOut = a.lat_pulang != null ? a.lat_pulang : a.latitude_pulang;
  var lngOut = a.lng_pulang != null ? a.lng_pulang : a.longitude_pulang;
  var jarakIn = a.jarak_masuk_meter != null ? a.jarak_masuk_meter : (a.jarak_meter != null ? a.jarak_meter : null);

  function buildGpsRow(label, lat, lng, dist) {
    var hasCoord = lat != null && lng != null && lat !== '' && lng !== '' && !isNaN(Number(lat)) && !isNaN(Number(lng));
    if (!hasCoord) {
      return '<div class="flex items-center justify-between gap-2 py-1.5">' +
        '<span class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(label) + '</span>' +
        '<span class="text-xs text-slate-400 dark:text-slate-500">Tidak tercatat</span>' +
      '</div>';
    }
    var latStr = Number(lat).toFixed(6);
    var lngStr = Number(lng).toFixed(6);
    var gmaps = 'https://www.google.com/maps?q=' + encodeURIComponent(latStr + ',' + lngStr);
    var distFmt = formatDistanceIndo(dist);
    var distHtml = distFmt
      ? ' <span class="text-[11px] font-semibold text-slate-600 dark:text-slate-300">(' + escapeHtml(distFmt) + ')</span>'
      : '';
    return '<div class="flex flex-wrap items-center justify-between gap-2 py-1.5">' +
      '<span class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(label) + '</span>' +
      '<div class="flex items-center gap-2">' +
        '<span class="font-mono tabular-nums text-xs text-[#0F2942] dark:text-slate-200">' + latStr + ', ' + lngStr + distHtml + '</span>' +
        '<a href="' + gmaps + '" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-bold bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:underline">Maps ↗</a>' +
      '</div>' +
    '</div>';
  }

  var fotoInUrl = resolveAdminPhotoUrl(a.foto_masuk_url);
  var fotoOutUrl = resolveAdminPhotoUrl(a.foto_pulang_url);
  var capIn = (isNonWorkStatus(stDisplay) ? 'Bukti ' : 'Foto Masuk — ') + (emp.nama_lengkap || '-') + ' (' + (a.tanggal || '') + ')';
  var capOut = 'Foto Pulang — ' + (emp.nama_lengkap || '-') + ' (' + (a.tanggal || '') + ')';

  function buildPhotoCard(title, url, caption, timeText) {
    if (!url) {
      return '<div class="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 bg-[#F7F9FC] dark:bg-slate-800/40 p-4 flex flex-col items-center justify-center text-center min-h-[170px]">' +
        '<svg class="w-6 h-6 text-slate-300 dark:text-slate-600 mb-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z"/></svg>' +
        '<p class="text-xs font-semibold text-slate-500 dark:text-slate-400">' + escapeHtml(title) + '</p>' +
        '<p class="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">Tidak ada foto</p>' +
      '</div>';
    }
    return '<div class="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/60 overflow-hidden flex flex-col">' +
      '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(url) + '\', \'' + escapeHandlerString(caption) + '\')" class="group relative block w-full h-40 bg-slate-100 dark:bg-slate-950 overflow-hidden text-left">' +
        '<img src="' + escapeHtml(url) + '" alt="' + escapeHtml(title) + '" loading="lazy" class="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-150" />' +
        '<span class="absolute bottom-2 right-2 px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#0F2942]/85 text-white">Perbesar ↗</span>' +
      '</button>' +
      '<div class="px-3 py-2 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-700/80">' +
        '<span class="text-xs font-bold text-[#0F2942] dark:text-slate-100">' + escapeHtml(title) + '</span>' +
        '<span class="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">' + escapeHtml(timeText || '—') + '</span>' +
      '</div>' +
    '</div>';
  }

  var dupMapDrawer = getDuplicateDeviceMap(hrCache.attendance);
  var dupInfoDrawer = (a.device_id && dupMapDrawer[a.device_id]) ? dupMapDrawer[a.device_id] : null;
  var dupBanner = dupInfoDrawer
    ? '<div class="rounded-xl p-3.5 bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-600/60 flex items-start gap-2.5">' +
        '<span class="text-rose-700 dark:text-rose-300 font-extrabold text-sm leading-none mt-0.5">⚠</span>' +
        '<div class="min-w-0">' +
          '<p class="text-xs font-bold text-rose-900 dark:text-rose-200">Indikasi Perangkat Ganda (' + dupInfoDrawer.count + ' NIK di Hari Sama)</p>' +
          '<p class="text-[11px] text-rose-800 dark:text-rose-300/90 mt-0.5">ID Perangkat <code class="font-mono font-bold">' + escapeHtml(formatCompactDeviceId(a.device_id)) + '</code> juga dipakai oleh: ' + escapeHtml(dupInfoDrawer.names.join(', ')) + '.</p>' +
        '</div>' +
      '</div>'
    : '';

  var noFaceBanner = hasNoFace
    ? '<div class="rounded-xl p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-600/60 flex items-start gap-2.5">' +
        '<span class="text-amber-700 dark:text-amber-300 font-extrabold text-sm leading-none mt-0.5">⚠</span>' +
        '<div class="min-w-0">' +
          '<p class="text-xs font-bold text-amber-900 dark:text-amber-200">Perlu Cek Manual — Verifikasi TANPA WAJAH</p>' +
          '<p class="text-[11px] text-amber-800 dark:text-amber-300/90 mt-0.5">Sistem tidak mendeteksi wajah pada foto selfie presensi ini. Periksa foto bukti di bawah sebelum menyetujui rekap.</p>' +
        '</div>' +
      '</div>'
    : '';

  var locPresensiHtml = isDinasLuar
    ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 text-[#0F2942] dark:bg-blue-500/15 dark:text-blue-200 border border-blue-200 dark:border-blue-500/30">Luar Radius / Dinas Luar</span>'
    : '<span class="text-xs font-semibold text-[#0F2942] dark:text-slate-200 text-right">' + escapeHtml(locPresensi) + '</span>';

  var deviceRowHtml = a.device_id
    ? '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">ID Perangkat</span><span class="font-mono tabular-nums text-[11px] font-semibold ' + (dupInfoDrawer ? 'text-rose-700 dark:text-rose-300' : 'text-[#0F2942] dark:text-slate-200') + '">' + escapeHtml(formatCompactDeviceId(a.device_id)) + (dupInfoDrawer ? ' (Ganda)' : '') + '</span></div>'
    : '';

  var bodyHtml =
    dupBanner +
    noFaceBanner +
    '<div class="grid grid-cols-2 gap-3">' +
      '<div class="rounded-xl p-3.5 bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">' +
        '<p class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Jam Masuk</p>' +
        '<p class="mt-1 text-xl font-extrabold font-mono tabular-nums text-[#0F2942] dark:text-white">' + (a.jam_masuk ? formatTimeWIB(a.jam_masuk) : '—') + '</p>' +
      '</div>' +
      '<div class="rounded-xl p-3.5 bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">' +
        '<p class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Jam Pulang</p>' +
        '<p class="mt-1 text-xl font-extrabold font-mono tabular-nums text-[#0F2942] dark:text-white">' + (a.jam_pulang ? formatTimeWIB(a.jam_pulang) : (lupaPulang ? '<span class="text-sm text-rose-600 dark:text-rose-400">Lupa Pulang</span>' : '—')) + '</p>' +
      '</div>' +
    '</div>' +

    '<div class="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">NIK KTP / Karyawan</span><span class="font-mono tabular-nums text-xs font-bold text-[#0F2942] dark:text-white">' + escapeHtml(nik) + '</span></div>' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Jabatan</span><span class="text-xs font-semibold text-[#0F2942] dark:text-slate-200">' + escapeHtml(emp.jabatan || '-') + '</span></div>' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Penempatan Utama</span><span class="text-xs font-semibold text-[#0F2942] dark:text-slate-200 text-right">' + escapeHtml(locMain) + '</span></div>' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Lokasi Presensi</span>' + locPresensiHtml + '</div>' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Status Keterlambatan</span><span>' + lateBadge + '</span></div>' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Verifikasi Wajah</span><div class="text-right">' + formatFaceCell(a) + '</div></div>' +
      deviceRowHtml +
    '</div>' +

    '<div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1">' +
      '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">Koordinat GPS</p>' +
      buildGpsRow('GPS Masuk', latIn, lngIn, jarakIn) +
      buildGpsRow('GPS Pulang', latOut, lngOut, null) +
    '</div>' +

    (a.keterangan
      ? '<div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4">' +
          '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">Keterangan</p>' +
          '<p class="text-sm text-[#0F2942] dark:text-slate-200 whitespace-pre-line leading-relaxed">' + escapeHtml(a.keterangan) + '</p>' +
        '</div>'
      : '') +

    '<div>' +
      '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5">Foto Selfie Presensi (Klik untuk Perbesar)</p>' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        buildPhotoCard(isNonWorkStatus(stDisplay) ? 'Foto Bukti' : 'Selfie Masuk', fotoInUrl, capIn, a.jam_masuk ? formatTimeWIB(a.jam_masuk) : '—') +
        buildPhotoCard('Selfie Pulang', fotoOutUrl, capOut, a.jam_pulang ? formatTimeWIB(a.jam_pulang) : '—') +
      '</div>' +
    '</div>';

  var footerHtml =
    '<button type="button" onclick="window.hrDrawer.close()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Tutup</button>' +
    '<button type="button" onclick="window.hrDrawer.close(); openAttModal(\'' + escapeHandlerString(a.id) + '\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors shadow-sm">Koreksi Presensi</button>';

  window.hrDrawer.open({
    title: emp.nama_lengkap || 'Detail Presensi',
    subtitle: formatIndoDate(a.tanggal) + ' • ' + locPresensi,
    badgeHtml: badgeStatus(stDisplay),
    bodyHtml: bodyHtml,
    footerHtml: footerHtml,
    widthClass: 'max-w-xl'
  });
}

function formatCompactDeviceId(devId) {
  var s = String(devId || '').trim();
  if (!s) return '—';
  return s.length > 22 ? (s.slice(0, 14) + '…' + s.slice(-6)) : s;
}

function getDuplicateDeviceMap(rows) {
  var byDev = {};
  (rows || []).forEach(function(a) {
    var dev = String(a.device_id || '').trim();
    if (!dev || !a.employee_id) return;
    if (!byDev[dev]) byDev[dev] = { empIds: {}, names: [] };
    if (!byDev[dev].empIds[a.employee_id]) {
      byDev[dev].empIds[a.employee_id] = true;
      var nm = (a.hris_employees && a.hris_employees.nama_lengkap) ? a.hris_employees.nama_lengkap : 'Karyawan';
      byDev[dev].names.push(nm);
    }
  });
  var dupMap = {};
  Object.keys(byDev).forEach(function(dev) {
    var cnt = byDev[dev].names.length;
    if (cnt >= 2) dupMap[dev] = { count: cnt, names: byDev[dev].names };
  });
  return dupMap;
}

var presViewMode = 'table';
function setPresView(mode) {
  presViewMode = (mode === 'gallery') ? 'gallery' : 'table';
  var on = 'px-3 h-8 rounded-lg text-xs font-bold bg-white dark:bg-slate-900 text-[#0F2942] dark:text-white shadow-sm';
  var off = 'px-3 h-8 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300';
  var bt = document.getElementById('pres-view-table'), bg = document.getElementById('pres-view-gallery');
  if (bt) bt.className = presViewMode === 'table' ? on : off;
  if (bg) bg.className = presViewMode === 'gallery' ? on : off;
  renderAttendanceTable();
}

function renderAttendanceGallery(rows, dupDevMap) {
  var g = document.getElementById('absen-gallery');
  var tw = document.getElementById('absen-table-wrap');
  if (!g || !tw) return;
  if (presViewMode !== 'gallery') { g.classList.add('hidden'); tw.classList.remove('hidden'); return; }
  tw.classList.add('hidden'); g.classList.remove('hidden');
  if (!rows.length) {
    g.innerHTML = '<div class="py-10 text-center text-sm text-slate-400">Tidak ada data presensi sesuai filter.</div>';
    return;
  }
  var camOff = '<svg class="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M3 9a2 2 0 012-2h1.5l1-2h7l1 2H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"/><circle cx="12" cy="13" r="3.5" stroke-width="1.5"/></svg>';
  var out = '<div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3">';
  rows.forEach(function(a) {
    var emp = a.hris_employees || {};
    var isDL = a.status === 'DINAS_LUAR';
    var locMain = (emp.hris_locations && emp.hris_locations.nama_lokasi) ? emp.hris_locations.nama_lokasi : '-';
    var loc = isDL ? 'Dinas Luar' : ((a.hris_locations && a.hris_locations.nama_lokasi) ? a.hris_locations.nama_lokasi : locMain);
    var inUrl = resolveAdminPhotoUrl(a.foto_masuk_url);
    var outUrl = resolveAdminPhotoUrl(a.foto_pulang_url);
    var cap = (emp.nama_lengkap || '-') + ' • Masuk • ' + (a.tanggal || '');
    var capOut = (emp.nama_lengkap || '-') + ' • Pulang • ' + (a.tanggal || '');
    var badges = [];
    if (isDL) badges.push(['bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30', 'Dinas Luar']);
    else if (isNonWorkStatus(a.status)) badges.push(['bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30', String(a.status || '').replace(/_/g, ' ')]);
    else if (a.status === 'TERLAMBAT') badges.push(['bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30', 'Terlambat']);
    else badges.push(['bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30', 'Tepat Waktu']);
    if (isNoFaceAtt(a)) badges.push(['bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-500/20 dark:text-rose-200 dark:border-rose-500/40', 'TANPA WAJAH']);
    if (a.device_id && dupDevMap && dupDevMap[a.device_id]) badges.push(['bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-500/20 dark:text-rose-200 dark:border-rose-500/40', 'Perangkat Ganda']);
    var bHtml = badges.map(function(b) { return '<span class="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border whitespace-nowrap ' + b[0] + '">' + escapeHtml(b[1]) + '</span>'; }).join('');
    var img = inUrl
      ? '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(inUrl) + '\', \'' + escapeHandlerString(cap) + '\')" class="block w-full h-full" aria-label="Lihat foto masuk"><img src="' + escapeHtml(inUrl) + '" alt="" loading="lazy" class="w-full h-full object-cover" onerror="this.outerHTML=&quot;<span class=&#39;flex items-center justify-center w-full h-full text-[11px] font-semibold text-slate-400&#39;>Foto tidak tersedia</span>&quot;" /></button>'
      : '<div class="w-full h-full flex flex-col items-center justify-center gap-1 text-slate-400 dark:text-slate-500">' + camOff + '<span class="text-[11px] font-semibold">Tanpa foto</span></div>';
    var outThumb = outUrl
      ? '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(outUrl) + '\', \'' + escapeHandlerString(capOut) + '\')" title="Foto Pulang" class="absolute bottom-1.5 right-1.5 w-12 h-12 rounded-lg overflow-hidden border-2 border-white dark:border-slate-900 shadow bg-slate-200"><img src="' + escapeHtml(outUrl) + '" alt="" loading="lazy" class="w-full h-full object-cover" /><span class="absolute inset-x-0 bottom-0 bg-[#0F2942] text-white text-[9px] font-bold text-center leading-tight py-0.5">Pulang</span></button>'
      : '';
    out += '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">' +
      '<div class="relative aspect-square bg-slate-100 dark:bg-slate-950">' + img + outThumb + '</div>' +
      '<div class="p-2.5 space-y-1.5 min-w-0">' +
        '<button type="button" onclick="openAttendanceDrawer(\'' + escapeHandlerString(a.id) + '\')" class="block max-w-full text-left text-sm font-bold text-[#0F2942] dark:text-white hover:underline truncate">' + escapeHtml(emp.nama_lengkap || '-') + '</button>' +
        '<p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">' + escapeHtml(loc) + '</p>' +
        '<div class="flex items-center justify-between gap-2"><span class="font-mono text-xs font-semibold tabular-nums text-[#0F2942] dark:text-slate-100">' + (a.jam_masuk ? formatTimeWIB(a.jam_masuk) : '—') + '</span>' +
        '<button type="button" onclick="openAttendanceDrawer(\'' + escapeHandlerString(a.id) + '\')" class="px-2 py-0.5 rounded-lg text-[11px] font-semibold bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700">Detail</button></div>' +
        '<div class="flex flex-wrap gap-1">' + bHtml + '</div>' +
      '</div></div>';
  });
  out += '</div>';
  g.innerHTML = out;
}

function renderAttendanceTable() {
  var tgl = document.getElementById('filter-date').value || getTodayWIB();
  if (hrCache.attendanceLoadedDate !== tgl) return;
  if (typeof window.syncIndoDateDisplay === 'function') window.syncIndoDateDisplay('filter-date');
  var q = (document.getElementById('search-pres').value || '').toLowerCase();
  var locId = document.getElementById('filter-pres-loc').value;
  var anomali = document.getElementById('filter-pres-anomali').value;
  var dash = '<span class="text-slate-300 dark:text-slate-600">—</span>';

  document.getElementById('active-date-badge').textContent = formatIndoDate(tgl);

  var locRows = hrCache.attendance.filter(function(a) {
    var emp = a.hris_employees || {};
    var actualLocId = a.location_id || emp.location_id;
    return !locId || actualLocId === locId;
  });

  var dupDevMap = getDuplicateDeviceMap(hrCache.attendance);

  var kHadir = 0, kDl = 0, kNon = 0;
  const people = new Map(hrCache.employees.map(e => [e.id,e]));
  for (const [id, dates] of hrAttendanceIndex(locRows)) {
    const e = people.get(id);
    if (!e) continue;
    const m = hrAttendanceSummary(e, dates, tgl, tgl, {}).totals;
    kHadir += m.hadir;
    kDl += m.dl;
    kNon += m.cuti + m.sakit + m.izin;
  }
  document.getElementById('kpi-h-hadir').textContent = kHadir;
  document.getElementById('kpi-h-dl').textContent = kDl;
  document.getElementById('kpi-h-non').textContent = kNon;

  var rows = locRows.filter(function(a) {
    var emp = a.hris_employees || {};
    var matchQ = !q || (emp.nama_lengkap || '').toLowerCase().indexOf(q) !== -1 || (emp.nik_ktp || emp.nik_karyawan || '').indexOf(q) !== -1;
    if (!matchQ) return false;
    if (anomali === 'LUPA_PULANG') return isLupaPulang(a, !!emp.is_shift_24h);
    if (anomali === 'FACE_WARN') return isFaceWarn(a);
    if (anomali === 'DINAS_LUAR') return a.status === 'DINAS_LUAR';
    if (anomali === 'NON_HADIR') return isNonWorkStatus(a.status);
    return true;
  });

  var html = '';
  rows.forEach(function(a) {
    var emp = a.hris_employees || {};
    var isDinasLuar = a.status === 'DINAS_LUAR';
    var isDupDev = !!(a.device_id && dupDevMap[a.device_id]);
    var locMain = (emp.hris_locations && emp.hris_locations.nama_lokasi) ? emp.hris_locations.nama_lokasi : '-';
    var locPresensi = isDinasLuar
      ? 'Luar Radius / Dinas Luar'
      : ((a.hris_locations && a.hris_locations.nama_lokasi) ? a.hris_locations.nama_lokasi : locMain);
    var locCellHtml = isDinasLuar
      ? '<div class="font-semibold text-xs text-[#0F2942] dark:text-blue-300 whitespace-nowrap">Luar Radius / Dinas Luar</div><div class="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">Utama: ' + escapeHtml(locMain) + '</div>'
      : '<span class="text-slate-600 dark:text-slate-300 whitespace-nowrap">' + escapeHtml(locPresensi) + '</span>';

    var st = (a.status === 'TERLAMBAT') ? 'HADIR' : a.status;
    var fotoInUrl = resolveAdminPhotoUrl(a.foto_masuk_url);
    var fotoOutUrl = resolveAdminPhotoUrl(a.foto_pulang_url);
    var capIn = (isNonWorkStatus(st) ? 'Bukti — ' : 'Masuk — ') + (emp.nama_lengkap || '-') + ' (' + tgl + ')';
    var capOut = 'Pulang — ' + (emp.nama_lengkap || '-') + ' (' + tgl + ')';
    var camSvg = '<svg class="w-3.5 h-3.5 shrink-0 opacity-80" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9" d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z"/><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.9" d="M15 13a3 3 0 11-6 0 3 3 0 016 0z"/></svg>';
    var fotoBtns = [];
    if (fotoInUrl) {
      fotoBtns.push('<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(fotoInUrl) + '\', \'' + escapeHandlerString(capIn) + '\')" class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-[#0F2942] hover:text-white hover:border-[#0F2942] dark:hover:bg-slate-700 transition-colors">' + camSvg + '<span>' + (isNonWorkStatus(st) ? 'Bukti' : 'Masuk') + '</span></button>');
    }
    if (fotoOutUrl) {
      fotoBtns.push('<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(fotoOutUrl) + '\', \'' + escapeHandlerString(capOut) + '\')" class="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold bg-teal-50 text-[#0D9488] dark:bg-teal-500/15 dark:text-teal-300 border border-teal-200/80 dark:border-teal-500/30 hover:bg-[#0D9488] hover:text-white hover:border-[#0D9488] transition-colors">' + camSvg + '<span>Pulang</span></button>');
    }
    var foto = fotoBtns.length ? ('<div class="inline-flex items-center gap-1.5">' + fotoBtns.join('') + '</div>') : '';
    var dupDevBadge = isDupDev
      ? '<span title="ID Perangkat dipakai oleh ' + dupDevMap[a.device_id].count + ' karyawan di hari sama" class="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300 dark:bg-rose-500/20 dark:text-rose-200 dark:border-rose-500/40 whitespace-nowrap">⚠ Perangkat Ganda</span>'
      : '';
    var rowWarnCls = isDupDev
      ? 'bg-rose-50/60 dark:bg-rose-950/20 hover:bg-rose-100/60 dark:hover:bg-rose-950/35 transition-colors'
      : (isNoFaceAtt(a)
          ? 'bg-amber-50/70 dark:bg-amber-950/25 hover:bg-amber-100/70 dark:hover:bg-amber-950/40 transition-colors'
          : 'hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors');

    html += '<tr class="' + rowWarnCls + '">' +
      '<td class="py-3 px-4"><div class="flex items-center gap-3">' +
        '<div class="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-semibold text-xs flex items-center justify-center shrink-0 border border-slate-200/70 dark:border-slate-700">' + escapeHtml(getInitials(emp.nama_lengkap)) + '</div>' +
        '<div class="min-w-0"><button type="button" onclick="openAttendanceDrawer(\'' + escapeHandlerString(a.id) + '\')" class="text-left font-semibold leading-snug text-[#0F2942] dark:text-white hover:underline">' + escapeHtml(emp.nama_lengkap || '-') + '</button><p class="text-xs text-slate-500 dark:text-slate-400 truncate">' + escapeHtml(emp.jabatan || emp.nik_ktp || emp.nik_karyawan || '-') + '</p>' + dupDevBadge + '</div>' +
      '</div></td>' +
      '<td class="py-3 px-4">' + locCellHtml + '</td>' +
      '<td class="py-3 px-4 font-mono text-xs tabular-nums">' + (a.jam_masuk ? formatTimeWIB(a.jam_masuk) : dash) + '</td>' +
      '<td class="py-3 px-4 font-mono text-xs tabular-nums">' + formatPulangCell(a, !!emp.is_shift_24h) + '</td>' +
      '<td class="py-3 px-4 whitespace-nowrap">' + badgeStatus(st) + '</td>' +
      '<td class="py-3 px-4 whitespace-nowrap">' + formatFaceCell(a) + '</td>' +
      '<td class="py-3 px-4 text-xs text-slate-600 dark:text-slate-400 max-w-xs truncate">' + (a.keterangan ? escapeHtml(a.keterangan) : dash) + '</td>' +
      '<td class="py-3 px-4 whitespace-nowrap">' + (foto || dash) + '</td>' +
      '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' +
        '<button type="button" onclick="openAttendanceDrawer(\'' + escapeHandlerString(a.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-700 transition-colors">Detail</button>' +
        '<button type="button" onclick="openAttModal(\'' + escapeHandlerString(a.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Koreksi</button>' +
        '<button type="button" onclick="deleteAttendance(\'' + escapeHandlerString(a.id) + '\')" title="Hapus" class="px-2 py-1 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">✕</button>' +
      '</div></td></tr>';
  });

  var hasFilter = !!(q || locId || (anomali && anomali !== 'ALL'));
  var emptyHtml = (typeof window.hrEmptyStateHtml === 'function')
    ? window.hrEmptyStateHtml({
        colspan: 9,
        title: hasFilter ? 'Tidak ada data presensi sesuai filter' : 'Belum ada presensi pada tanggal ini',
        description: hasFilter ? 'Coba ubah kata kunci pencarian, lokasi, atau kondisi anomali.' : 'Pilih tanggal lain atau gunakan tombol + Input Manual untuk mencatat presensi.',
        resetOnclick: hasFilter ? 'resetPresFilters()' : ''
      })
    : '<tr><td colspan="9" class="py-8 px-4 text-center text-sm text-slate-400">Tidak ada data presensi sesuai filter.</td></tr>';

  renderAttendanceGallery(rows, dupDevMap);
  document.getElementById('absen-body').innerHTML = html || emptyHtml;
  document.getElementById('table-count-info').textContent = 'Menampilkan ' + rows.length + ' dari ' + locRows.length + ' catatan presensi';
  renderMissingAttendance();
}

function formatWaPhone(phone) {
  var digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.charAt(0) === '0') return '62' + digits.slice(1);
  return digits;
}
window.formatWaPhone = formatWaPhone;

var lastMissingRecapCtx = { tglLabel: '-', locLabel: 'Semua Lokasi', items: [] };

function renderMissingAttendance() {
  var tgl = document.getElementById('filter-date').value || getTodayWIB();
  var tglLabel = formatIndoDate(tgl);
  var locEl = document.getElementById('filter-pres-loc');
  var locId = locEl ? locEl.value : '';
  var locLabel = 'Semua Lokasi';
  if (locId && locEl && locEl.selectedOptions && locEl.selectedOptions[0]) {
    locLabel = locEl.selectedOptions[0].textContent || 'Lokasi Terpilih';
  }

  var presentMap = {};
  hrCache.attendance.forEach(function(a) { presentMap[a.employee_id] = true; });

  var missing = hrCache.employees.filter(function(e) {
    return hrEmployment(e, tgl, tgl) && !presentMap[e.id] && (!locId || e.location_id === locId);
  });

  lastMissingRecapCtx = { tglLabel: tglLabel, locLabel: locLabel, items: missing };

  document.getElementById('kpi-h-belum').textContent = missing.length;
  document.getElementById('kpi-h-belum-dot').className = 'w-2 h-2 rounded-full ' + (missing.length > 0 ? 'bg-amber-500' : 'bg-emerald-500');
  document.getElementById('belum-date-zero').textContent = tglLabel;
  document.getElementById('belum-date-active').textContent = tglLabel;

  var card = document.getElementById('belum-card');
  if (missing.length === 0) {
    document.getElementById('belum-state-zero').classList.remove('hidden');
    document.getElementById('belum-state-active').classList.add('hidden');
    card.className = 'rounded-2xl border transition-all overflow-hidden bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200/80 dark:border-emerald-800/50';
    return;
  }

  document.getElementById('belum-state-zero').classList.add('hidden');
  document.getElementById('belum-state-active').classList.remove('hidden');
  card.className = 'rounded-2xl border transition-all overflow-hidden bg-amber-50/50 dark:bg-amber-950/20 border-amber-200/80 dark:border-amber-800/50';
  document.getElementById('belum-count-badge').textContent = missing.length + ' orang';

  var waIconSvg = '<svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.52 3.48A11.86 11.86 0 0012.06 0C5.47 0 .11 5.36.11 11.95c0 2.1.55 4.16 1.6 5.97L0 24l6.26-1.64a11.9 11.9 0 005.8 1.48h.01c6.59 0 11.95-5.36 11.95-11.95 0-3.19-1.24-6.19-3.5-8.41zM12.07 21.8h-.01a9.9 9.9 0 01-5.05-1.38l-.36-.22-3.71.97.99-3.62-.24-.37a9.87 9.87 0 01-1.52-5.23c0-5.46 4.44-9.9 9.9-9.9 2.64 0 5.13 1.03 7 2.9a9.83 9.83 0 012.9 7c0 5.46-4.44 9.85-9.9 9.85zm5.43-7.4c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.61-.92-2.21-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.22 3.08c.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.69.25-1.29.17-1.41-.07-.12-.27-.2-.57-.35z"/></svg>';

  var html = '';
  missing.forEach(function(e) {
    var locNameOnly = (e.hris_locations && e.hris_locations.nama_lokasi) ? e.hris_locations.nama_lokasi : 'lokasi penempatan';
    var locDisplay = e.hris_locations ? (e.hris_locations.nama_lokasi + (e.hris_locations.kota ? ' (' + e.hris_locations.kota + ')' : '')) : '-';
    var wa = formatWaPhone(e.no_hp);
    var waMsg = 'Halo ' + (e.nama_lengkap || '-') + ', tercatat belum melakukan presensi hari ini (' + tglLabel + ') di lokasi ' + locNameOnly + '. Mohon segera melakukan presensi atau konfirmasi kendala ke HR/Korlap. Terima kasih.';
    var waBtn = wa.length >= 9
      ? '<a href="https://wa.me/' + wa + '?text=' + encodeURIComponent(waMsg) + '" target="_blank" rel="noopener noreferrer" title="Kirim Pengingat WA ke ' + escapeHtml(e.nama_lengkap) + '" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200/80 dark:text-emerald-300 dark:bg-emerald-500/15 dark:border-emerald-500/30 dark:hover:bg-emerald-500/25 transition-colors mr-1.5">' + waIconSvg + '<span>WA</span></a>'
      : '<button type="button" disabled title="No. HP belum diisi" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-400 bg-slate-100 border border-slate-200 dark:text-slate-500 dark:bg-slate-800 dark:border-slate-700 cursor-not-allowed opacity-70 mr-1.5">' + waIconSvg + '<span>WA</span></button>';
    html += '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
      '<td class="py-3 px-4 font-semibold text-[#0F2942] dark:text-white">' + escapeHtml(e.nama_lengkap) + '</td>' +
      '<td class="py-3 px-4 text-slate-600 dark:text-slate-400">' + escapeHtml(e.jabatan || '-') + '</td>' +
      '<td class="py-3 px-4 text-slate-600 dark:text-slate-400">' + escapeHtml(locDisplay) + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(e.no_hp || '-') + '</td>' +
      '<td class="py-3 px-4 text-right whitespace-nowrap">' + waBtn +
        '<button type="button" onclick="openManualAttModal(\'' + escapeHandlerString(e.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">+ Input Manual</button>' +
      '</td></tr>';
  });
  document.getElementById('missing-body').innerHTML = html;
}

function buildKorlapRecapText() {
  var ctx = lastMissingRecapCtx || { tglLabel: '-', locLabel: 'Semua Lokasi', items: [] };
  var items = ctx.items || [];
  var lines = [
    '*REKAP BELUM PRESENSI HARIAN*',
    'Tanggal: ' + ctx.tglLabel,
    'Lokasi: ' + ctx.locLabel,
    'Total Belum Presensi: ' + items.length + ' personel',
    ''
  ];
  items.forEach(function(e, idx) {
    var locNm = (e.hris_locations && e.hris_locations.nama_lokasi) ? e.hris_locations.nama_lokasi : '-';
    var hp = e.no_hp ? e.no_hp : 'No. HP kosong';
    lines.push((idx + 1) + '. ' + (e.nama_lengkap || '-') + ' — ' + locNm + ' (' + hp + ')');
  });
  lines.push('');
  lines.push('Mohon bantuan Korlap untuk menindaklanjuti & konfirmasi kehadiran personel di atas. Terima kasih.');
  return lines.join('\n');
}

function openKorlapRecapModal() {
  var ctx = lastMissingRecapCtx || { tglLabel: '-', locLabel: 'Semua Lokasi', items: [] };
  if (!ctx.items || !ctx.items.length) {
    if (typeof window.hrToast === 'function') window.hrToast('Tidak ada karyawan yang belum presensi untuk direkap.', 'info');
    return;
  }
  var text = buildKorlapRecapText();
  var waHref = 'https://wa.me/?text=' + encodeURIComponent(text);
  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
      '<div>' +
        '<h3 class="text-base font-bold text-[#0F2942] dark:text-white">Rekap Harian Belum Presensi (Korlap)</h3>' +
        '<p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">' + escapeHtml(ctx.tglLabel) + ' • ' + escapeHtml(ctx.locLabel) + ' • <span class="font-mono tabular-nums font-semibold">' + ctx.items.length + ' personel</span></p>' +
      '</div>' +
      '<button type="button" onclick="closeModal()" class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">✕</button>' +
    '</div>' +
    '<div class="space-y-4">' +
      '<textarea id="korlap-recap-textarea" readonly rows="10" class="w-full p-3 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs font-mono text-[#0F2942] dark:text-slate-100 leading-relaxed focus:outline-none">' + escapeHtml(text) + '</textarea>' +
      '<div class="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" onclick="closeModal()" class="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">Tutup</button>' +
        '<button type="button" onclick="copyKorlapRecapText()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-[#0F2942] dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Salin Teks Rekap</button>' +
        '<a href="' + waHref + '" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors shadow-sm">Buka di WhatsApp ↗</a>' +
      '</div>' +
    '</div>'
  );
}

function copyKorlapRecapText() {
  var ta = document.getElementById('korlap-recap-textarea');
  var text = ta ? ta.value : buildKorlapRecapText();
  var onSuccess = function() {
    if (typeof window.hrToast === 'function') window.hrToast('Teks rekap Korlap disalin ke clipboard', 'success');
    else showToast('Teks rekap disalin');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(onSuccess).catch(function() {
      if (ta) { ta.select(); document.execCommand('copy'); onSuccess(); }
    });
  } else if (ta) {
    ta.select();
    document.execCommand('copy');
    onSuccess();
  }
}

// ===== INPUT MANUAL & KOREKSI PRESENSI =====
var INP_CLS = 'w-full px-3 py-2 text-sm rounded-xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#1D5BD6]';
var LBL_CLS = 'block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1';

function openManualAttModal(preEmpId) {
  if (!window.hrCanAccess('pres')) return;
  var tgl = document.getElementById('filter-date').value || getTodayWIB();
  var activeEmps = hrCache.employees.filter(function(e) { return canAccessRow('pres', e) && e.status_kerja === 'AKTIF'; });
  if (!activeEmps.length) { showToast('Belum ada karyawan aktif.', true); return; }

  var empOpts = activeEmps.map(function(e) {
    var loc = e.hris_locations ? (' — ' + e.hris_locations.nama_lokasi) : '';
    return '<option value="' + escapeHtml(e.id) + '" ' + (preEmpId === e.id ? 'selected' : '') + '>' + escapeHtml(e.nama_lengkap) + escapeHtml(loc) + '</option>';
  }).join('');
  var locOpts = '<option value="">-- Sesuai Penempatan Utama --</option>' + activeLocations().map(function(l) {
    return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
  }).join('');

  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800"><h3 class="text-base font-bold">+ Input Presensi Manual</h3><button onclick="closeModal()" class="p-1 text-slate-400 hover:text-slate-600">✕</button></div>' +
    '<form onsubmit="saveManualAttModal(event)" class="space-y-4">' +
      '<div><label class="' + LBL_CLS + '">Pilih Karyawan</label><select id="mn-emp" required class="' + INP_CLS + '">' + empOpts + '</select></div>' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div><label class="' + LBL_CLS + '">Status Kehadiran</label><select id="mn-st" onchange="onManualStChange()" class="' + INP_CLS + '"><option value="HADIR">HADIR</option><option value="DINAS_LUAR">DINAS LUAR</option><option value="IZIN">IZIN</option><option value="CUTI">CUTI</option><option value="SAKIT">SAKIT</option></select></div>' +
        '<div><label class="' + LBL_CLS + '">Lokasi Aktual</label><select id="mn-loc" class="' + INP_CLS + '">' + locOpts + '</select></div>' +
        '<div><label id="mn-tgl-lbl" class="' + LBL_CLS + '">Tanggal</label><input type="date" id="mn-tgl" value="' + escapeHtml(tgl) + '" onchange="syncManualEndDate()" required class="' + INP_CLS + '" /></div>' +
        '<div id="mn-tgl-end-wrap" class="hidden"><label class="' + LBL_CLS + '">Sampai Tanggal (Multi-Hari)</label><input type="date" id="mn-tgl-end" value="' + escapeHtml(tgl) + '" class="' + INP_CLS + '" /></div>' +
      '</div>' +
      '<div id="mn-time-wrap" class="space-y-3">' +
        '<div class="grid grid-cols-2 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Jam Masuk (WIB)</label><input type="time" id="mn-in" value="07:00" class="' + INP_CLS + ' font-mono" /></div>' +
          '<div><label class="' + LBL_CLS + '">Jam Pulang (WIB)</label><input type="time" id="mn-out" value="16:00" class="' + INP_CLS + ' font-mono" /></div>' +
        '</div>' +
        '<label class="inline-flex items-center gap-2 text-xs font-medium cursor-pointer"><input type="checkbox" id="mn-nextday" /> Jam pulang lewat tengah malam (+1 hari / shift 24 jam)</label>' +
      '</div>' +
      '<div><label class="' + LBL_CLS + '">Keterangan</label><input id="mn-ket" placeholder="Contoh: Input manual HR / Izin via WA" class="' + INP_CLS + '" /></div>' +
      '<div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button><button type="submit" id="btn-mn-save" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Presensi</button></div>' +
    '</form>'
  );
}

function onManualStChange() {
  var nonWork = isNonWorkStatus(document.getElementById('mn-st').value);
  document.getElementById('mn-time-wrap').classList.toggle('hidden', nonWork);
  document.getElementById('mn-tgl-end-wrap').classList.toggle('hidden', !nonWork);
  document.getElementById('mn-tgl-lbl').textContent = nonWork ? 'Dari Tanggal' : 'Tanggal';
}

function syncManualEndDate() {
  var s = document.getElementById('mn-tgl').value;
  var eEl = document.getElementById('mn-tgl-end');
  if (s && (!eEl.value || eEl.value < s)) eEl.value = s;
}

function saveManualAttModal(ev) {
  ev.preventDefault();
  var empId = document.getElementById('mn-emp').value;
  var emp = hrCache.employees.find(function(x) { return x.id === empId; });
  var st = document.getElementById('mn-st').value;
  var locId = document.getElementById('mn-loc').value || (emp ? emp.location_id : null);
  if (!canAccessRow('pres', emp) || !window.hrIsLocationAllowed(locId)) return;
  var tglStart = document.getElementById('mn-tgl').value;
  var tglEnd = isNonWorkStatus(st) ? (document.getElementById('mn-tgl-end').value || tglStart) : tglStart;
  if (tglEnd < tglStart) { showToast('Tanggal selesai tidak boleh lebih awal.', true); return; }
  if (countDaysInclusive(tglStart, tglEnd) > 31) { showToast('Maksimal input sekaligus 31 hari.', true); return; }

  var jamIn = document.getElementById('mn-in').value;
  var jamOut = document.getElementById('mn-out').value;
  var nextDay = document.getElementById('mn-nextday').checked;
  var ket = document.getElementById('mn-ket').value.trim() || ('[INPUT HR] ' + st);

  var rows = [], d = tglStart;
  while (d <= tglEnd) {
    rows.push({
      company_id: activeCompany.id, employee_id: empId, location_id: locId, tanggal: d, status: st,
      jam_masuk: (isNonWorkStatus(st) || !jamIn) ? null : (d + 'T' + jamIn + ':00+07:00'),
      jam_pulang: (isNonWorkStatus(st) || !jamOut) ? null : ((nextDay ? addDaysStr(d, 1) : d) + 'T' + jamOut + ':00+07:00'),
      keterangan: ket, face_status: 'DISABLED', face_status_masuk: 'DISABLED'
    });
    d = addDaysStr(d, 1);
  }

  var btn = document.getElementById('btn-mn-save');
  btn.disabled = true; btn.textContent = 'Menyimpan...';
  sb.from('hris_attendance').insert(rows).then(function(r) {
    btn.disabled = false; btn.textContent = 'Simpan Presensi';
    if (r.error) showToast('Gagal: ' + r.error.message, true);
    else { closeModal(); refreshAfterAttendanceChange(); showToast('Presensi manual disimpan'); }
  });
}

function refreshAfterAttendanceChange() {
  invalidateMonthlyRecap();
  loadAttendance();
  window.hrDashOnDataLoaded?.(true);
}

function openAttModal(attId) {
  var a = hrCache.attendance.find(function(x) { return x.id === attId; });
  if (!canAccessRow('pres', a)) return;
  var emp = a.hris_employees || {};
  var st = a.status;
  var isNextDay = !!(a.jam_pulang && a.tanggal && getDateWIB(a.jam_pulang) > a.tanggal);
  var locOpts = '<option value="">-- Sesuai Penempatan Utama --</option>' + hrCache.locations.filter(l => l.is_active !== false || a.location_id === l.id).map(function(l) {
    return '<option value="' + escapeHtml(l.id) + '" ' + (a.location_id === l.id ? 'selected' : '') + '>' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
  }).join('');
  var choices = ['HADIR', 'TERLAMBAT', 'DINAS_LUAR', 'IZIN', 'CUTI', 'SAKIT'];
  if (st && !choices.includes(st)) choices.push(st);
  var stOpts = choices.map(function(o) {
    return '<option value="' + escapeHtml(o) + '" ' + (st === o ? 'selected' : '') + '>' + escapeHtml(o.replace('_', ' ')) + '</option>';
  }).join('');

  openModal(
    '<div class="flex items-center justify-between pb-3 mb-3 border-b border-slate-100 dark:border-slate-800"><h3 class="text-base font-bold">Koreksi Presensi — ' + escapeHtml(emp.nama_lengkap || '-') + '</h3><button onclick="closeModal()" class="p-1 text-slate-400">✕</button></div>' +
    '<p class="text-xs text-slate-500 mb-4">Tanggal: <strong class="font-mono">' + escapeHtml(a.tanggal) + '</strong></p>' +
    '<form onsubmit="saveAttModal(event,\'' + escapeHandlerString(a.id) + '\',\'' + escapeHandlerString(a.tanggal) + '\')" class="space-y-4">' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div><label class="' + LBL_CLS + '">Status</label><select id="ma-st" class="' + INP_CLS + '">' + stOpts + '</select></div>' +
        '<div><label class="' + LBL_CLS + '">Lokasi Aktual</label><select id="ma-loc" class="' + INP_CLS + '">' + locOpts + '</select></div>' +
        '<div><label class="' + LBL_CLS + '">Jam Masuk (WIB)</label><input type="time" id="ma-in" value="' + getHHMMWIB(a.jam_masuk) + '" class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Jam Pulang (WIB)</label><input type="time" id="ma-out" value="' + getHHMMWIB(a.jam_pulang) + '" class="' + INP_CLS + ' font-mono" /></div>' +
      '</div>' +
      '<label class="inline-flex items-center gap-2 text-xs font-medium cursor-pointer"><input type="checkbox" id="ma-nextday" ' + (isNextDay ? 'checked' : '') + ' /> Jam pulang lewat tengah malam (+1 hari / shift 24 jam)</label>' +
      '<div><label class="' + LBL_CLS + '">Keterangan</label><input id="ma-ket" value="' + escapeHtml(a.keterangan || '') + '" class="' + INP_CLS + '" /></div>' +
      '<div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button><button type="submit" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Koreksi</button></div>' +
    '</form>'
  );
}

function saveAttModal(ev, id, tgl) {
  ev.preventDefault();
  var current = hrCache.attendance.find(function(a) { return a.id === id; });
  if (!canAccessRow('pres', current)) return;
  var nextLoc = document.getElementById('ma-loc').value || (current.hris_employees && current.hris_employees.location_id);
  if (!window.hrIsLocationAllowed(nextLoc)) return;
  var st = document.getElementById('ma-st').value;
  var jamIn = document.getElementById('ma-in').value;
  var jamOut = document.getElementById('ma-out').value;
  var nextDay = document.getElementById('ma-nextday').checked;
  sb.from('hris_attendance').update({
    status: st,
    location_id: document.getElementById('ma-loc').value || null,
    jam_masuk: (isNonWorkStatus(st) || !jamIn) ? null : (tgl + 'T' + jamIn + ':00+07:00'),
    jam_pulang: (isNonWorkStatus(st) || !jamOut) ? null : ((nextDay ? addDaysStr(tgl, 1) : tgl) + 'T' + jamOut + ':00+07:00'),
    keterangan: document.getElementById('ma-ket').value.trim()
  }).eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
    if (r.error) showToast('Gagal: ' + r.error.message, true);
    else { closeModal(); refreshAfterAttendanceChange(); showToast('Presensi dikoreksi'); }
  });
}

function deleteAttendance(id) {
  if (!canAccessCachedRow('pres', hrCache.attendance, id)) return;
  var a = hrCache.attendance.find(function(x) { return x.id === id; });
  var empName = (a && a.hris_employees && a.hris_employees.nama_lengkap) ? a.hris_employees.nama_lengkap : 'karyawan ini';
  var tglStr = (a && a.tanggal) ? (' tanggal ' + a.tanggal) : '';
  hrConfirmAction({
    title: 'Hapus Catatan Presensi',
    message: 'Hapus permanen data presensi ' + empName + tglStr + '? Tindakan ini tidak dapat dibatalkan.',
    confirmText: 'Hapus',
    danger: true
  }, function() {
    sb.from('hris_attendance').delete().eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal hapus: ' + r.error.message, true);
      else { refreshAfterAttendanceChange(); showToast('Catatan presensi dihapus'); }
    });
  });
}

// ===== REKAP BULANAN & EXPORT MATRIKS EXCEL (.XLSX) =====
function monthlyScope() {
  return JSON.stringify([activeCompany?.id, currentAuthUser?.id, window.hrGetAllowedLocationIds(),
    window.hrCanAccess('pres'), hasFeature('people_rekap_bulanan')]);
}

function monthlyReady(ym) {
  return hrCache.monthlyLoadedYm === ym && monthlyRequest?.access === window.HR_ACCESS &&
    monthlyRequest?.scope === monthlyScope();
}

function setMonthlyLoading(loading) {
  const button = document.getElementById('recap-refresh');
  button.disabled = loading;
  button.textContent = loading ? 'Memuat...' : 'Muat Rekap';
  document.getElementById('recap-body').setAttribute('aria-busy', String(loading));
}

function invalidateMonthlyRecap() {
  if (!monthlyRequest) return;
  monthlyRequest = null;
  hrCache.monthlyLoadedYm = null;
  hrCache.monthlyRaw = [];
  hrCache.monthlySummary = [];
  setPresExportEnabled('monthly', false);
  setMonthlyLoading(false);
  document.getElementById('recap-body').textContent = '';
  if (!document.getElementById('pres-bulanan').classList.contains('hidden') &&
      !document.getElementById('page-pres').classList.contains('hidden')) loadMonthlyRecap();
}

// Satu bulan di memori halaman. Filter lokasi hanya mengubah tampilan.
function loadMonthlyRecap(force = false) {
  if (!activeCompany || !window.hrCanAccess('pres') || !hasFeature('people_rekap_bulanan')) return;
  const input = document.getElementById('filter-month');
  const ym = input.value || getTodayWIB().slice(0, 7);
  input.value = ym;
  const scope = monthlyScope(), access = window.HR_ACCESS;
  if (monthlyRequest?.ym === ym && monthlyRequest.scope === scope && monthlyRequest.access === access) {
    if (monthlyRequest.pending) return monthlyRequest.pending;
    if (!force && monthlyReady(ym) && Date.now() - monthlyRequest.loadedAt < 60_000) {
      renderMonthlyRecap();
      return;
    }
  }
  const request = { ym, scope, access };
  monthlyRequest = request;
  request.pending = fetchMonthlyRecap(request, activeCompany.id, input).finally(() => {
    request.pending = null;
    if (monthlyRequest === request) setMonthlyLoading(false);
  });
  return request.pending;
}

async function fetchMonthlyRecap(request, cid, input) {
  const { ym, scope, access } = request;
  const current = () => request === monthlyRequest && access === window.HR_ACCESS &&
    scope === monthlyScope() && input.value === ym;
  const [year, month] = ym.split('-').map(Number);
  const prevDate = addDaysStr(ym + '-01', -1);
  const endDate = ym + '-' + new Date(year, month, 0).getDate();
  const body = document.getElementById('recap-body');
  hrCache.monthlyLoadedYm = null;
  hrCache.monthlyRaw = [];
  hrCache.monthlySummary = [];
  setMonthlyLoading(true);
  setPresExportEnabled('monthly', false);
  body.innerHTML = '<tr><td colspan="11" class="py-6 px-4 text-slate-400">Menghitung rekap bulan ' + escapeHtml(ym) + '...</td></tr>';
  try {
    let rows = await fetchAttendancePages(
      'employee_id, location_id, tanggal, jam_masuk, jam_pulang, status, foto_masuk_url, foto_pulang_url',
      q => q.eq('company_id', cid).gte('tanggal', prevDate).lte('tanggal', addDaysStr(endDate,1)), 'jam_masuk');
    if (!current()) return;
    if (window.hrGetAllowedLocationIds()) {
      const allowed = new Set(hrCache.employees.filter(e => canAccessRow('pres', e)).map(e => e.id));
      rows = rows.filter(a => allowed.has(a.employee_id) && (!a.location_id || window.hrIsLocationAllowed(a.location_id)));
    }
    hrCache.monthlyRaw = rows;
    hrCache.monthlyLoadedYm = ym;
    renderMonthlyRecap();
    request.loadedAt = Date.now();
  } catch (err) {
    if (!current()) return;
    hrCache.monthlyLoadedYm = null;
    body.innerHTML = '<tr><td colspan="11" class="py-6 px-4 text-rose-600">Rekap gagal dimuat. Silakan muat ulang.</td></tr>';
    showToast('Gagal memuat rekap bulanan.', true);
  }
}

function renderMonthlyRecap() {
  var ym = document.getElementById('filter-month').value || getTodayWIB().slice(0, 7);
  var locId = document.getElementById('filter-recap-loc').value;
  if (!monthlyReady(ym)) return;
  const [year, month] = ym.split('-').map(Number);
  const end = ym + '-' + new Date(Date.UTC(year,month,0)).getUTCDate();
  const byEmployee = hrAttendanceIndex(hrCache.monthlyRaw);
  const holidaysFor = hrMonthCalendars(ym, end);
  var list = hrCache.employees.filter(e => canAccessRow('pres', e) && hrEmployment(e, ym+'-01',end) && (!locId || e.location_id === locId));
  hrCache.monthlySummary = [];
  var html = '';
  list.forEach(function(e) {
    const m = hrAttendanceSummary(e,byEmployee.get(e.id),ym+'-01',end,holidaysFor(e.location_id)).totals;
    var total = m.hadir + m.dl;
    var loc = e.hris_locations ? e.hris_locations.nama_lokasi : '-';
    hrCache.monthlySummary.push({ location_id: e.location_id, nik: e.nik_ktp || e.nik_karyawan, nama: e.nama_lengkap, loc: loc, hadir: m.hadir, dl: m.dl, izin: m.izin, cuti: m.cuti, sakit: m.sakit, alpa: m.alpa, lupa: m.lupa, total: total });
    html += '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs font-semibold text-[#0F2942] dark:text-slate-200">' + escapeHtml(e.nik_ktp || e.nik_karyawan) + '</td>' +
      '<td class="py-3 px-4 font-semibold text-[#0F2942] dark:text-white">' + escapeHtml(e.nama_lengkap) + '</td>' +
      '<td class="py-3 px-4 text-slate-600 dark:text-slate-300">' + escapeHtml(loc) + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-right">' + m.hadir + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-right">' + m.dl + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-right">' + m.izin + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-right">' + m.cuti + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-right">' + m.sakit + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-right">' + m.alpa + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-right">' + (m.lupa > 0 ? '<span class="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 font-bold">' + m.lupa + '</span>' : '0') + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs font-bold text-right text-[#0F2942] dark:text-white">' + total + '</td></tr>';
  });
  var emptyRecapHtml = (typeof window.hrEmptyStateHtml === 'function')
    ? window.hrEmptyStateHtml({
        colspan: 11,
        title: 'Tidak ada karyawan dalam periode ini',
        description: locId ? 'Coba pilih "Semua Lokasi" untuk melihat seluruh rekap periode ini.' : 'Belum ada karyawan aktif yang terdaftar.',
        resetOnclick: locId ? 'document.getElementById(\'filter-recap-loc\').value=\'\'; renderMonthlyRecap();' : ''
      })
    : '<tr><td colspan="11" class="py-6 px-4 text-center text-slate-400">Tidak ada karyawan dalam periode ini.</td></tr>';
  document.getElementById('recap-body').innerHTML = html || emptyRecapHtml;
  setPresExportEnabled('monthly', list.length > 0);
}

// ===== MODEL MATRIKS PRESENSI BULANAN BERSAMA (CETAK 2 MODE & EXCEL 2 SHEET) =====
function formatIndoMonthYear(ym) {
  if (!ym || ym.indexOf('-') === -1) return ym || '-';
  var parts = ym.split('-');
  var y = parseInt(parts[0], 10), m = parseInt(parts[1], 10);
  var months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  if (!y || !m || m < 1 || m > 12) return ym;
  return months[m - 1] + ' ' + y;
}

function cleanKopSubtitle(b) {
  var compName = String((b && b.company_name) || '').trim();
  var rawSub = String((b && b.app_subtitle) || '').trim();
  if (!rawSub) return '';
  if (rawSub.toLowerCase() === compName.toLowerCase()) return '';
  if (/^[.\-_—–\s]+$/.test(rawSub)) return '';
  return rawSub;
}

function getEmployeeWorkPattern(emp) {
  var wp = (emp && emp.work_pattern) ? String(emp.work_pattern).toUpperCase() : '5_HARI';
  if (wp === '5_HARI' || wp === '6_HARI' || wp === 'SHIFT') return wp;
  return '5_HARI';
}

function buildMonthlyMatrixModel() {
  var ym = document.getElementById('filter-month').value || getTodayWIB().slice(0, 7);
  var locId = document.getElementById('filter-recap-loc').value;
  var locObj = hrCache.locations.find(function(l) { return l.id === locId; });
  var locTag = locObj ? locObj.kode_lokasi : 'SEMUA_LOKASI';
  var locLabel = locObj ? (locObj.nama_lokasi + (locObj.kota ? ' (' + locObj.kota + ')' : '')) : 'Semua Lokasi Penempatan';
  var periodLabel = formatIndoMonthYear(ym);

  var parts = ym.split('-');
  var year = parseInt(parts[0], 10), month = parseInt(parts[1], 10);
  var lastDay = new Date(year, month, 0).getDate();
  var mm = String(month).padStart(2, '0');
  var todayWIB = getTodayWIB();

  const monthEnd = ym + '-' + lastDay;
  var emps = hrCache.employees.filter(function(e) {
    return canAccessRow('pres', e) && hrEmployment(e,ym+'-01',monthEnd) && (!locId || e.location_id === locId);
  }).slice().sort(function(a, b) {
    var la = (a.hris_locations && a.hris_locations.nama_lokasi) ? a.hris_locations.nama_lokasi : '';
    var lb = (b.hris_locations && b.hris_locations.nama_lokasi) ? b.hris_locations.nama_lokasi : '';
    if (la !== lb) return la.localeCompare(lb);
    return String(a.nama_lengkap || '').localeCompare(String(b.nama_lengkap || ''));
  });
  if (!emps.length) return { ok: false, error: 'Tidak ada karyawan pada periode dan lokasi ini.' };

  const holidaysFor = hrMonthCalendars(ym, monthEnd);
  const holMap = holidaysFor();
  const recMap = hrAttendanceIndex(hrCache.monthlyRaw || []);

  var dayMeta = [];
  for (var d = 1; d <= lastDay; d++) {
    var dd = String(d).padStart(2, '0');
    var ymd = ym + '-' + dd;
    var dow = new Date(Date.UTC(year, month - 1, d)).getUTCDay();
    dayMeta.push({ d: d, dd: dd, ymd: ymd, dow: dow, isHoliday: !!holMap[ymd] });
  }

  var grand = { H: 0, T: 0, I: 0, S: 0, A: 0 };

  var rows = emps.map(function(e, idx) {
    var wp = getEmployeeWorkPattern(e);
    const daily = hrAttendanceSummary(e,recMap.get(e.id),ym+'-01',monthEnd,holidaysFor(e.location_id),todayWIB);
    const m = daily.totals;
    const cnt = { H:m.hadir + m.dl - m.terlambat, T:m.terlambat, I:m.izin + m.cuti, S:m.sakit, A:m.alpa };
    var days = [];
    for (const dm of dayMeta) {
      const day = daily.days.get(dm.ymd);
      if (!day || (!day.list.length && dm.ymd > todayWIB)) {
        days.push({ d:dm.d, ymd:dm.ymd, sumCode:'', sumCls:'', detTop:'', detBot:'', detText:'', detCls:'', photoUrl:'' });
        continue;
      }
      const {list, status:st} = day;
      if (list.length || st === 'ALPA') {
        var inTimes = [], outTimes = [], firstPhoto = '', photoIn = '', photoOut = '';
        var inPlain = [], outPlain = [];
        list.forEach(function(item) {
          if (!photoIn && item.foto_masuk_url) photoIn = item.foto_masuk_url;
          if (!photoOut && item.foto_pulang_url) photoOut = item.foto_pulang_url;
          if (item.jam_masuk) {
            var tIn = getHHMMWIB(item.jam_masuk);
            if (tIn) { inTimes.push(tIn); inPlain.push(tIn); }
          }
          if (item.jam_pulang) {
            var tOut = getHHMMWIB(item.jam_pulang);
            if (tOut) {
              var outDate = getDateWIB(item.jam_pulang);
              var isNextDay = !!(outDate && dm.ymd && outDate > dm.ymd);
              outTimes.push(isNextDay ? (tOut + '+1') : tOut);
              outPlain.push(tOut);
            }
          }
          if (!firstPhoto && item.foto_masuk_url) firstPhoto = item.foto_masuk_url;
          if (!firstPhoto && item.foto_pulang_url) firstPhoto = item.foto_pulang_url;
        });

        var inStr = inTimes.join('/');
        var outStr = outTimes.join('/');
        var sumCode = 'H', sumCls = 'c-h';
        var detTop = '', detBot = '', detText = '', detCls = 'd-work';

        if (st === 'DINAS_LUAR') {
          sumCode = 'DL'; sumCls = 'c-dl';
          if (inStr || outStr) {
            detTop = 'DL ' + (inStr || '-');
            detBot = outStr || '-';
            detText = detTop + '\n' + detBot;
          } else {
            detTop = 'DL'; detBot = ''; detText = 'DL';
          }
          detCls = 'd-work';
        } else if (st === 'SAKIT') {
          sumCode = 'S'; sumCls = 'c-s';
          detTop = 'SAKIT'; detText = 'SAKIT'; detCls = 'd-leave';
        } else if (st === 'IZIN') {
          sumCode = 'I'; sumCls = 'c-i';
          detTop = 'IZIN'; detText = 'IZIN'; detCls = 'd-leave';
        } else if (st === 'CUTI') {
          sumCode = 'C'; sumCls = 'c-i';
          detTop = 'CUTI'; detText = 'CUTI'; detCls = 'd-leave';
        } else if (st === 'ALPA' || st === 'ALPHA') {
          sumCode = 'A'; sumCls = 'c-a';
          detTop = 'ALPA'; detText = 'ALPA'; detCls = 'd-alpa';
        } else if (st === 'TERLAMBAT' && day.required) {
          sumCode = 'T'; sumCls = 'c-t';
          detTop = inStr || 'HADIR';
          detBot = outStr || '-';
          detText = inStr ? (detTop + '\n' + detBot) : 'HADIR';
          detCls = 'd-work';
        } else if (st === 'HADIR' || st === 'TERLAMBAT') {
          // HADIR (atau TERLAMBAT pada pola SHIFT yang tidak dihitung terlambat)
          sumCode = 'H'; sumCls = 'c-h';
          detTop = inStr || 'HADIR';
          detBot = outStr || '-';
          detText = inStr ? (detTop + '\n' + detBot) : 'HADIR';
          detCls = 'd-work';
        } else {
          sumCode = '-'; sumCls = 'off'; detCls = 'd-off';
          detTop = st || '-'; detText = detTop;
        }

        days.push({
          d: dm.d, ymd: dm.ymd,
          sumCode: sumCode, sumCls: sumCls,
          detTop: detTop, detBot: detBot, detText: detText, detCls: detCls,
          photoUrl: firstPhoto,
          status: st,
          inPlain: inPlain.join('/'), outPlain: outPlain.join('/'),
          photoIn: photoIn, photoOut: photoOut
        });
      } else if (!day.required) {
        const label = wp === 'SHIFT' ? 'OFF' : '-';
        days.push({d:dm.d,ymd:dm.ymd,sumCode:'-',sumCls:'off',detTop:label,detBot:'',detText:label,detCls:'d-off',photoUrl:''});
      } else {
        // Hari ini berjalan belum presensi: biarkan kosong
        days.push({ d: dm.d, ymd: dm.ymd, sumCode: '', sumCls: '', detTop: '', detBot: '', detText: '', detCls: '', photoUrl: '' });
      }
    }

    grand.H += cnt.H; grand.T += cnt.T; grand.I += cnt.I; grand.S += cnt.S; grand.A += cnt.A;

    var jab = String(e.jabatan || '').trim();
    var locNm = (e.hris_locations && e.hris_locations.nama_lokasi) ? e.hris_locations.nama_lokasi : '';
    var jabLoc = locId
      ? (jab || '-')
      : (jab && locNm ? (jab + ' / ' + locNm) : (jab || locNm || '-'));
    var wpShort = wp === '5_HARI' ? '5 Hari' : (wp === '6_HARI' ? '6 Hari' : 'Shift');

    return {
      no: idx + 1,
      emp: e,
      nama: e.nama_lengkap || '-',
      jabLoc: jabLoc,
      workPattern: wp,
      wpShort: wpShort,
      days: days,
      cnt: cnt
    };
  });

  return {
    ok: true,
    ym: ym,
    year: year,
    month: month,
    mm: mm,
    lastDay: lastDay,
    todayWIB: todayWIB,
    locId: locId,
    locObj: locObj,
    locTag: locTag,
    locLabel: locLabel,
    periodLabel: periodLabel,
    dayMeta: dayMeta,
    rows: rows,
    grand: grand
  };
}

// ===== EXPORT MATRIKS EXCEL (.XLSX) 2 SHEET (DETAIL MASUK-PULANG BERSIH + REKAP RINGKAS) =====
// Teks singkat untuk kolom "Masuk" pada Sheet 1 (pengajuan disetujui / non-kerja)
var XLSX_LEAVE_TEXT = { SAKIT: 'Sakit', IZIN: 'Izin', CUTI: 'Cuti', DINAS_LUAR: 'DL', ALPA: 'Alpa', ALPHA: 'Alpa' };

function buildDetailMasukPulangCells(cell) {
  // Mengembalikan { masuk, pulang, linkIn, linkOut } untuk 1 tanggal — sel kosong bila libur / tanpa catatan
  var out = { masuk: '', pulang: '', linkIn: '', linkOut: '' };
  if (!cell || !cell.status) return out;
  var st = cell.status;
  var inT = cell.inPlain || '', outT = cell.outPlain || '';
  if (st === 'SAKIT' || st === 'IZIN' || st === 'CUTI' || st === 'ALPA' || st === 'ALPHA') {
    out.masuk = XLSX_LEAVE_TEXT[st];
    return out;
  }
  if (st === 'DINAS_LUAR' && !inT && !outT) {
    out.masuk = 'DL';
    return out;
  }
  out.masuk = inT;
  out.pulang = outT;
  if (inT && cell.photoIn) out.linkIn = cell.photoIn;
  if (outT && cell.photoOut) out.linkOut = cell.photoOut;
  return out;
}

function buildMonthlyExcelWorkbook(model) {
  var b = (activeCompany && activeCompany.branding) || {};
  var compName = String(b.company_name || 'PERUSAHAAN').trim().toUpperCase();
  var yy = String(model.year).slice(-2);

  // --- SHEET 1: DETAIL MASUK-PULANG (FORMAT BERSIH SIAP EDIT) ---
  var r1 = [''], r2 = ['Nama Karyawan'], merges = [];
  for (var d = 1; d <= model.lastDay; d++) {
    var c0 = 1 + (d - 1) * 2;
    r1.push(String(d).padStart(2, '0') + '/' + model.mm + '/' + yy, '');
    r2.push('Masuk', 'Pulang');
    merges.push({ s: { r: 0, c: c0 }, e: { r: 0, c: c0 + 1 } });
  }
  var s1Aoa = [r1, r2];
  var links = [];
  var maxName = 'Nama Karyawan'.length;
  var maxTime = 6;
  model.rows.forEach(function(r, rIdx) {
    var row = [r.nama];
    if (String(r.nama).length > maxName) maxName = String(r.nama).length;
    r.days.forEach(function(cell, cIdx) {
      var dc = buildDetailMasukPulangCells(cell);
      var cIn = 1 + cIdx * 2;
      row.push(dc.masuk, dc.pulang);
      if (dc.masuk.length > maxTime) maxTime = dc.masuk.length;
      if (dc.pulang.length > maxTime) maxTime = dc.pulang.length;
      if (dc.linkIn) links.push({ r: 2 + rIdx, c: cIn, url: dc.linkIn });
      if (dc.linkOut) links.push({ r: 2 + rIdx, c: cIn + 1, url: dc.linkOut });
    });
    s1Aoa.push(row);
  });

  var ws1 = XLSX.utils.aoa_to_sheet(s1Aoa);
  ws1['!merges'] = merges;
  links.forEach(function(lk) {
    var addr = XLSX.utils.encode_cell({ r: lk.r, c: lk.c });
    if (ws1[addr]) ws1[addr].l = { Target: lk.url, Tooltip: 'Buka Foto Presensi' };
  });
  var s1Cols = [{ wch: Math.min(Math.max(maxName + 2, 16), 40) }];
  var tW = Math.min(Math.max(maxTime + 2, 8), 14);
  for (var d1 = 1; d1 <= model.lastDay; d1++) s1Cols.push({ wch: tW }, { wch: tW });
  ws1['!cols'] = s1Cols;
  ws1['!freeze'] = { xSplit: 1, ySplit: 2 };

  // --- SHEET 2: REKAP RINGKAS (1-31 + H/T/I/S/A) ---
  var s2Head = ['No', 'Nama Karyawan', model.locId ? 'Jabatan' : 'Jabatan / Lokasi', 'Pola'];
  for (var d2 = 1; d2 <= model.lastDay; d2++) s2Head.push(String(d2));
  s2Head.push('H', 'T', 'I', 'S', 'A');

  var s2Aoa = [
    [compName],
    ['MATRIKS REKAPITULASI PRESENSI BULANAN — ' + model.periodLabel.toUpperCase()],
    ['Lokasi: ' + model.locLabel + ' | Total Personel: ' + model.rows.length + ' Orang'],
    [],
    s2Head
  ];
  model.rows.forEach(function(r) {
    var row = [r.no, r.nama, r.jabLoc, r.wpShort];
    r.days.forEach(function(cell) { row.push(cell.sumCode); });
    row.push(r.cnt.H, r.cnt.T, r.cnt.I, r.cnt.S, r.cnt.A);
    s2Aoa.push(row);
  });
  var s2Tot = ['', 'TOTAL KESELURUHAN', '', ''];
  for (var d3 = 1; d3 <= model.lastDay; d3++) s2Tot.push('');
  s2Tot.push(model.grand.H, model.grand.T, model.grand.I, model.grand.S, model.grand.A);
  s2Aoa.push(s2Tot);
  s2Aoa.push([]);
  s2Aoa.push(['Keterangan: H = Hadir, T = Terlambat, DL = Dinas Luar (terhitung H), I = Izin, C = Cuti (terhitung I), S = Sakit, A = Alpa, - = Libur / Off.']);

  var ws2 = XLSX.utils.aoa_to_sheet(s2Aoa);
  var s2Cols = [{ wch: 5 }, { wch: Math.min(Math.max(maxName + 2, 20), 40) }, { wch: 22 }, { wch: 8 }];
  for (var d4 = 1; d4 <= model.lastDay; d4++) s2Cols.push({ wch: 4.5 });
  s2Cols.push({ wch: 5.5 }, { wch: 5.5 }, { wch: 5.5 }, { wch: 5.5 }, { wch: 5.5 });
  ws2['!cols'] = s2Cols;

  var wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws1, 'Detail Masuk-Pulang');
  XLSX.utils.book_append_sheet(wb, ws2, 'Rekap Ringkas');
  return wb;
}

function exportMonthlyMatrixXLSX() {
  if (!window.hrCanAccess('pres', 'export_sensitive')) { showToast('Anda tidak memiliki izin export data sensitif.', true); return; }
  if (typeof XLSX === 'undefined') { showToast('Library Excel belum termuat.', true); return; }
  var ym = document.getElementById('filter-month').value || getTodayWIB().slice(0, 7);
  if (!monthlyReady(ym)) return showToast('Tunggu rekap selesai dimuat.', true);
  var model = buildMonthlyMatrixModel();
  if (!model.ok) { showToast(model.error || 'Tidak ada karyawan aktif untuk diekspor.', true); return; }
  var wb = buildMonthlyExcelWorkbook(model);
  XLSX.writeFile(wb, 'Matriks_Presensi_' + model.locTag + '_' + model.ym + '.xlsx');
  if (typeof window.hrLogAudit === 'function') window.hrLogAudit('PRESENSI', 'EXPORT_MATRIX_XLSX', model.locLabel + ' (' + model.ym + ')', { rows: model.rows.length });
  showToast('Excel 2 Sheet (Detail Masuk-Pulang + Rekap Ringkas) berhasil diunduh');
}

// ===== CETAK MATRIKS PRESENSI BULANAN (2 MODE: REKAP RINGKAS & DETAIL JAM — A4 / F4 LANDSCAPE) =====
function openPrintMatrixModal() {
  var ym = document.getElementById('filter-month').value || getTodayWIB().slice(0, 7);
  if (!monthlyReady(ym)) return showToast('Tunggu rekap selesai dimuat.', true);
  var locId = document.getElementById('filter-recap-loc').value;
  var locObj = hrCache.locations.find(function(l) { return l.id === locId; });
  var locLabel = locObj ? (locObj.nama_lokasi + (locObj.kota ? ' (' + locObj.kota + ')' : '')) : 'Semua Lokasi Penempatan';
  var emps = hrCache.employees.filter(function(e) { return canAccessRow('pres', e) && e.status_kerja === 'AKTIF' && (!locId || e.location_id === locId); });
  if (!emps.length) { showToast('Tidak ada karyawan aktif untuk dicetak pada filter ini.', true); return; }

  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
      '<div><h3 class="text-base font-bold text-[#0F2942] dark:text-white">🖨 Cetak Matriks Presensi Bulanan</h3><p class="text-xs text-slate-500 mt-0.5">Format tata naskah resmi Landscape siap lampiran instansi atau simpan PDF.</p></div>' +
      '<button onclick="closeModal()" class="p-1 text-slate-400 hover:text-slate-600">✕</button>' +
    '</div>' +
    '<div class="space-y-4">' +
      '<div class="rounded-xl bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 p-3 text-xs space-y-1">' +
        '<div class="flex justify-between gap-2"><span class="text-slate-500">Periode Bulan</span><strong class="text-[#0F2942] dark:text-white">' + escapeHtml(formatIndoMonthYear(ym)) + '</strong></div>' +
        '<div class="flex justify-between gap-2"><span class="text-slate-500">Cakupan Lokasi</span><strong class="text-[#0F2942] dark:text-white text-right">' + escapeHtml(locLabel) + '</strong></div>' +
        '<div class="flex justify-between gap-2"><span class="text-slate-500">Jumlah Personel</span><strong class="text-[#0F2942] dark:text-white">' + emps.length + ' orang aktif</strong></div>' +
      '</div>' +
      '<div>' +
        '<label class="' + LBL_CLS + '">1. Pilih Mode Cetak</label>' +
        '<div class="space-y-2">' +
          '<label class="flex items-start gap-2.5 p-3 rounded-xl border-2 border-[#1D5BD6] bg-blue-50/50 dark:bg-blue-950/20 cursor-pointer" id="lbl-mode-SUMMARY">' +
            '<input type="radio" name="matrix-print-mode" value="SUMMARY" checked onchange="onMatrixModeChange(\'SUMMARY\')" class="mt-0.5 accent-[#1D5BD6]" />' +
            '<div><div class="text-sm font-bold text-[#0F2942] dark:text-white">Mode A — Rekap Ringkas 1 Halaman (Kode H / T / I / S / A)</div><div class="text-[11px] text-slate-500">Tanggal 1–31 + Ringkasan dalam 1 lembar Landscape yang ringkas dan padat.</div></div>' +
          '</label>' +
          '<label class="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 cursor-pointer" id="lbl-mode-DETAIL">' +
            '<input type="radio" name="matrix-print-mode" value="DETAIL" onchange="onMatrixModeChange(\'DETAIL\')" class="mt-0.5 accent-[#1D5BD6]" />' +
            '<div><div class="text-sm font-bold text-[#0F2942] dark:text-white">Mode B — Lampiran Detail Jam Masuk &amp; Pulang (2 Bagian: 1–15 &amp; 16–31)</div><div class="text-[11px] text-slate-500">Jam masuk/pulang riil ditumpuk 2 baris (+1 untuk shift malam/24 jam), font lebih besar &amp; bersih.</div></div>' +
          '</label>' +
        '</div>' +
      '</div>' +
      '<div>' +
        '<label class="' + LBL_CLS + '">2. Pilih Ukuran Kertas (Landscape)</label>' +
        '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">' +
          '<label class="flex items-start gap-2.5 p-3 rounded-xl border-2 border-[#1D5BD6] bg-blue-50/50 dark:bg-blue-950/20 cursor-pointer" id="lbl-paper-A4">' +
            '<input type="radio" name="matrix-paper-size" value="A4" checked onchange="onMatrixPaperChange(\'A4\')" class="mt-0.5 accent-[#1D5BD6]" />' +
            '<div><div class="text-sm font-bold text-[#0F2942] dark:text-white">A4 Landscape</div><div class="text-[11px] text-slate-500 font-mono">297 × 210 mm • Standar PDF</div></div>' +
          '</label>' +
          '<label class="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 cursor-pointer" id="lbl-paper-F4">' +
            '<input type="radio" name="matrix-paper-size" value="F4" onchange="onMatrixPaperChange(\'F4\')" class="mt-0.5 accent-[#1D5BD6]" />' +
            '<div><div class="text-sm font-bold text-[#0F2942] dark:text-white">F4 / Folio Landscape</div><div class="text-[11px] text-slate-500 font-mono">330 × 215 mm • Lebih lega</div></div>' +
          '</label>' +
        '</div>' +
      '</div>' +
      '<p class="text-[11px] text-slate-500 leading-relaxed">Tips: Di dialog Print browser, pastikan orientasi <b>Landscape</b> dan ukuran kertas sesuai pilihan. Pola 5 Hari (Sabtu–Minggu libur), 6 Hari, dan Shift otomatis dihormati.</p>' +
      '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Batal</button>' +
        '<button type="button" onclick="confirmPrintMatrixModal()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">🖨 Buka Pratinjau Cetak</button>' +
      '</div>' +
    '</div>'
  );
}

function onMatrixModeChange(mode) {
  var sEl = document.getElementById('lbl-mode-SUMMARY');
  var dEl = document.getElementById('lbl-mode-DETAIL');
  if (!sEl || !dEl) return;
  var activeCls = 'flex items-start gap-2.5 p-3 rounded-xl border-2 border-[#1D5BD6] bg-blue-50/50 dark:bg-blue-950/20 cursor-pointer';
  var idleCls = 'flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 cursor-pointer';
  sEl.className = mode === 'SUMMARY' ? activeCls : idleCls;
  dEl.className = mode === 'DETAIL' ? activeCls : idleCls;
}

function onMatrixPaperChange(size) {
  var a4 = document.getElementById('lbl-paper-A4');
  var f4 = document.getElementById('lbl-paper-F4');
  if (!a4 || !f4) return;
  var activeCls = 'flex items-start gap-2.5 p-3 rounded-xl border-2 border-[#1D5BD6] bg-blue-50/50 dark:bg-blue-950/20 cursor-pointer';
  var idleCls = 'flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 cursor-pointer';
  a4.className = size === 'A4' ? activeCls : idleCls;
  f4.className = size === 'F4' ? activeCls : idleCls;
}

function confirmPrintMatrixModal() {
  if (!monthlyReady(document.getElementById('filter-month').value)) {
    return showToast('Tunggu rekap selesai dimuat.', true);
  }
  var paperEl = document.querySelector('input[name="matrix-paper-size"]:checked');
  var modeEl = document.querySelector('input[name="matrix-print-mode"]:checked');
  var paper = paperEl ? paperEl.value : 'A4';
  var mode = modeEl ? modeEl.value : 'SUMMARY';
  closeModal();
  printMonthlyMatrix(paper, mode);
}

function buildMatrixKopAndSig(model) {
  var b = (activeCompany && activeCompany.branding) || {};
  var compName = String(b.company_name || 'PERUSAHAAN').trim();
  var subLine = cleanKopSubtitle(b);
  var addrLine = String(b.office_address || '').trim();
  var subHtml = (subLine ? ('<div class="kop-sub">' + escapeHtml(subLine) + '</div>') : '') +
    (addrLine ? ('<div class="kop-sub">' + escapeHtml(addrLine) + '</div>') : '');

  var kopHtml = b.logo_url
    ? '<div class="kop kop-with-logo"><div class="kop-logo"><img src="' + escapeHtml(b.logo_url) + '" alt="Logo" /></div><div><div class="kop-company">' + escapeHtml(compName.toUpperCase()) + '</div>' + subHtml + '</div></div>'
    : '<div class="kop kop-center"><div class="kop-company">' + escapeHtml(compName.toUpperCase()) + '</div>' + subHtml + '</div>';

  var hrSigTitle = String(b.hr_signatory_title || '').trim() || 'HRD / Operasional';
  var hrSigName = String(b.hr_signatory_name || '').trim();
  var hrSigNameHtml = hrSigName
    ? '<div class="sig-name">' + escapeHtml(hrSigName) + '</div>'
    : '<div class="sig-blank">( ............................ )</div>';
  var printCity = (model.locObj && model.locObj.kota) ? model.locObj.kota : '';
  var dateLine = printCity ? (escapeHtml(printCity) + ', ' + formatIndoDate(model.todayWIB)) : ('Dicetak tanggal: ' + formatIndoDate(model.todayWIB));
  var leftRole = model.locObj ? 'Pejabat / Penanggung Jawab Lokasi' : 'Pimpinan Operasional';

  var sigHtml =
    '<div class="sig-wrap">' +
      '<div class="sig-grid">' +
        '<div class="sig-cell">' +
          '<div class="sig-date">&nbsp;</div>' +
          '<div class="sig-role">Mengetahui,<br>' + escapeHtml(leftRole) + '</div>' +
          '<div class="sig-space"></div>' +
          '<div class="sig-blank">( ............................ )</div>' +
        '</div>' +
        '<div class="sig-cell">' +
          '<div class="sig-date">' + dateLine + '</div>' +
          '<div class="sig-role">Dibuat oleh,<br>' + escapeHtml(hrSigTitle) + '</div>' +
          '<div class="sig-space"></div>' +
          hrSigNameHtml +
        '</div>' +
      '</div>' +
    '</div>';

  return { kopHtml: kopHtml, sigHtml: sigHtml };
}

function buildMonthlyMatrixPrintHtml(paperSize, printMode) {
  var model = buildMonthlyMatrixModel();
  if (!model.ok) return model;

  var isF4 = String(paperSize || 'A4').toUpperCase() === 'F4';
  var isDetail = String(printMode || 'SUMMARY').toUpperCase() === 'DETAIL';
  var pageSizeCss = isF4 ? '330mm 215mm' : '297mm 210mm';
  var sheetW = isF4 ? '330mm' : '297mm';
  var sheetH = isF4 ? '215mm' : '210mm';
  var paperLabel = isF4 ? 'F4 / Folio Landscape (330 × 215 mm)' : 'A4 Landscape (297 × 210 mm)';
  var modeLabel = isDetail ? 'Mode B: Detail Jam Masuk & Pulang' : 'Mode A: Rekap Ringkas';

  var chrome = buildMatrixKopAndSig(model);
  var title = (isDetail ? 'Detail Jam Presensi Bulanan — ' : 'Matriks Presensi Bulanan — ') + model.periodLabel + ' — ' + model.locLabel;
  var sheetsHtml = '';

  if (!isDetail) {
    // ===== MODE A: REKAP RINGKAS 1 HALAMAN (TANGGAL 1-31 + H/T/I/S/A) =====
    var dayPct = (62.5 / model.lastDay).toFixed(3);
    var colgroup = '<colgroup><col style="width:2.4%;" /><col style="width:13.2%;" /><col style="width:9.4%;" />';
    var dayHeadCells = '';
    model.dayMeta.forEach(function(dm) {
      colgroup += '<col style="width:' + dayPct + '%;" />';
      dayHeadCells += '<th class="dc' + (dm.dow === 0 || dm.isHoliday ? ' sun' : '') + '">' + dm.d + '</th>';
    });
    colgroup += '<col style="width:2.5%;" /><col style="width:2.5%;" /><col style="width:2.5%;" /><col style="width:2.5%;" /><col style="width:2.5%;" /></colgroup>';

    var bodyRows = model.rows.map(function(r) {
      var cells = r.days.map(function(c) {
        return '<td class="dc' + (c.sumCls ? (' ' + c.sumCls) : '') + '">' + escapeHtml(c.sumCode) + '</td>';
      }).join('');
      return '<tr>' +
        '<td class="num tc">' + r.no + '</td>' +
        '<td class="nm">' + escapeHtml(r.nama) + '</td>' +
        '<td class="jb">' + escapeHtml(r.jabLoc) + '</td>' +
        cells +
        '<td class="num sc">' + r.cnt.H + '</td>' +
        '<td class="num sc">' + r.cnt.T + '</td>' +
        '<td class="num sc">' + r.cnt.I + '</td>' +
        '<td class="num sc">' + r.cnt.S + '</td>' +
        '<td class="num sc' + (r.cnt.A > 0 ? ' c-a' : '') + '">' + r.cnt.A + '</td>' +
      '</tr>';
    }).join('');

    bodyRows += '<tr class="tot-row">' +
      '<td colspan="' + (3 + model.lastDay) + '" style="text-align:right;font-weight:700;padding-right:6px;">TOTAL KESELURUHAN (' + model.rows.length + ' PERSONEL)</td>' +
      '<td class="num sc">' + model.grand.H + '</td>' +
      '<td class="num sc">' + model.grand.T + '</td>' +
      '<td class="num sc">' + model.grand.I + '</td>' +
      '<td class="num sc">' + model.grand.S + '</td>' +
      '<td class="num sc">' + model.grand.A + '</td>' +
    '</tr>';

    sheetsHtml =
      '<div class="sheet">' +
        chrome.kopHtml +
        '<div class="doc-head">' +
          '<div class="doc-title">Matriks Rekapitulasi Presensi Bulanan</div>' +
          '<div class="doc-sub">Periode: <b>' + escapeHtml(model.periodLabel) + '</b> &nbsp;|&nbsp; Lokasi: <b>' + escapeHtml(model.locLabel) + '</b> &nbsp;|&nbsp; Total Personel: <b>' + model.rows.length + ' Orang</b></div>' +
        '</div>' +
        '<table class="mx mx-sum">' +
          colgroup +
          '<thead>' +
            '<tr>' +
              '<th rowspan="2">No</th>' +
              '<th rowspan="2" class="tl">Nama Karyawan</th>' +
              '<th rowspan="2" class="tl">' + (model.locId ? 'Jabatan' : 'Jabatan / Lokasi') + '</th>' +
              '<th colspan="' + model.lastDay + '">Tanggal (' + escapeHtml(model.periodLabel) + ')</th>' +
              '<th colspan="5">Ringkasan</th>' +
            '</tr>' +
            '<tr>' + dayHeadCells + '<th>H</th><th>T</th><th>I</th><th>S</th><th>A</th></tr>' +
          '</thead>' +
          '<tbody>' + bodyRows + '</tbody>' +
        '</table>' +
        '<div class="legend"><b>Keterangan:</b> <b>H</b> = Hadir &nbsp;•&nbsp; <b>T</b> = Terlambat &nbsp;•&nbsp; <b>DL</b> = Dinas Luar (terhitung H) &nbsp;•&nbsp; <b>I</b> = Izin, <b>C</b> = Cuti (terhitung I) &nbsp;•&nbsp; <b>S</b> = Sakit &nbsp;•&nbsp; <b>A</b> = Alpa &nbsp;•&nbsp; <b>-</b> = Libur / Di Luar Jadwal (sesuai pola 5 Hari, 6 Hari, atau Shift).</div>' +
        chrome.sigHtml +
      '</div>';
  } else {
    // ===== MODE B: DETAIL JAM MASUK & PULANG (2 HALAMAN: TGL 1-15 & 16-31) =====
    function buildDetailPartTable(startDay, endDay, includeSummary) {
      var count = endDay - startDay + 1;
      var colgroup = includeSummary
        ? '<colgroup><col style="width:2.4%;" /><col style="width:13.6%;" /><col style="width:9.0%;" />'
        : '<colgroup><col style="width:2.6%;" /><col style="width:15.0%;" /><col style="width:10.4%;" />';
      var daySpace = includeSummary ? 61.0 : 72.0;
      var dPct = (daySpace / count).toFixed(3);
      var headDays = '';
      for (var d = startDay; d <= endDay; d++) {
        var dm = model.dayMeta[d - 1];
        colgroup += '<col style="width:' + dPct + '%;" />';
        headDays += '<th class="dc' + (dm.dow === 0 || dm.isHoliday ? ' sun' : '') + '">' + String(d).padStart(2, '0') + '/' + model.mm + '</th>';
      }
      if (includeSummary) {
        colgroup += '<col style="width:2.8%;" /><col style="width:2.8%;" /><col style="width:2.8%;" /><col style="width:2.8%;" /><col style="width:2.8%;" />';
      }
      colgroup += '</colgroup>';

      var rowsHtml = model.rows.map(function(r) {
        var cells = '';
        for (var d = startDay; d <= endDay; d++) {
          var c = r.days[d - 1];
          var inner = c.detBot
            ? ('<div class="t-in">' + escapeHtml(c.detTop) + '</div><div class="t-out">' + escapeHtml(c.detBot) + '</div>')
            : ('<div class="t-lbl">' + escapeHtml(c.detTop) + '</div>');
          cells += '<td class="dc ' + (c.detCls || '') + '">' + inner + '</td>';
        }
        var sumCells = includeSummary
          ? ('<td class="num sc">' + r.cnt.H + '</td><td class="num sc">' + r.cnt.T + '</td><td class="num sc">' + r.cnt.I + '</td><td class="num sc">' + r.cnt.S + '</td><td class="num sc' + (r.cnt.A > 0 ? ' d-alpa' : '') + '">' + r.cnt.A + '</td>')
          : '';
        return '<tr>' +
          '<td class="num tc">' + r.no + '</td>' +
          '<td class="nm">' + escapeHtml(r.nama) + '</td>' +
          '<td class="jb">' + escapeHtml(r.jabLoc) + '</td>' +
          cells + sumCells +
        '</tr>';
      }).join('');

      if (includeSummary) {
        rowsHtml += '<tr class="tot-row">' +
          '<td colspan="' + (3 + count) + '" style="text-align:right;font-weight:700;padding-right:6px;">TOTAL KESELURUHAN (' + model.rows.length + ' PERSONEL)</td>' +
          '<td class="num sc">' + model.grand.H + '</td>' +
          '<td class="num sc">' + model.grand.T + '</td>' +
          '<td class="num sc">' + model.grand.I + '</td>' +
          '<td class="num sc">' + model.grand.S + '</td>' +
          '<td class="num sc">' + model.grand.A + '</td>' +
        '</tr>';
      }

      return '<table class="mx mx-det">' +
        colgroup +
        '<thead>' +
          '<tr>' +
            '<th rowspan="2">No</th>' +
            '<th rowspan="2" class="tl">Nama Karyawan</th>' +
            '<th rowspan="2" class="tl">' + (model.locId ? 'Jabatan' : 'Jabatan / Lokasi') + '</th>' +
            '<th colspan="' + count + '">Tanggal ' + startDay + ' – ' + endDay + ' ' + escapeHtml(model.periodLabel) + ' (Baris Atas: Masuk / Baris Bawah: Pulang)</th>' +
            (includeSummary ? '<th colspan="5">Ringkasan</th>' : '') +
          '</tr>' +
          '<tr>' + headDays + (includeSummary ? '<th>H</th><th>T</th><th>I</th><th>S</th><th>A</th>' : '') + '</tr>' +
        '</thead>' +
        '<tbody>' + rowsHtml + '</tbody>' +
      '</table>';
    }

    var part1End = Math.min(15, model.lastDay);
    sheetsHtml =
      '<div class="sheet page-break">' +
        chrome.kopHtml +
        '<div class="doc-head">' +
          '<div class="doc-title">Lampiran Detail Presensi Bulanan (Bagian 1: Tanggal 1 – ' + part1End + ')</div>' +
          '<div class="doc-sub">Periode: <b>' + escapeHtml(model.periodLabel) + '</b> &nbsp;|&nbsp; Lokasi: <b>' + escapeHtml(model.locLabel) + '</b> &nbsp;|&nbsp; Total Personel: <b>' + model.rows.length + ' Orang</b></div>' +
        '</div>' +
        buildDetailPartTable(1, part1End, false) +
        '<div class="legend"><b>Panduan Baca:</b> Baris atas = Jam Masuk (WIB), Baris bawah = Jam Pulang (WIB). Penanda <b>+1</b> berarti pulang di hari berikutnya (shift malam / 24 jam). Lanjutan tanggal 16–' + model.lastDay + ' &amp; Ringkasan ada pada halaman berikutnya.</div>' +
      '</div>' +
      '<div class="sheet">' +
        chrome.kopHtml +
        '<div class="doc-head">' +
          '<div class="doc-title">Lampiran Detail Presensi Bulanan (Bagian 2: Tanggal 16 – ' + model.lastDay + ')</div>' +
          '<div class="doc-sub">Periode: <b>' + escapeHtml(model.periodLabel) + '</b> &nbsp;|&nbsp; Lokasi: <b>' + escapeHtml(model.locLabel) + '</b> &nbsp;|&nbsp; Total Personel: <b>' + model.rows.length + ' Orang</b></div>' +
        '</div>' +
        buildDetailPartTable(16, model.lastDay, true) +
        '<div class="legend"><b>Keterangan:</b> Baris atas = Masuk, Baris bawah = Pulang (<b>+1</b> = pulang besoknya) &nbsp;•&nbsp; <b>DL</b> = Dinas Luar &nbsp;•&nbsp; <b>SAKIT / IZIN / CUTI</b> = Pengajuan Disetujui &nbsp;•&nbsp; <b>OFF / -</b> = Libur / Di Luar Jadwal &nbsp;•&nbsp; <b>ALPA</b> = Tanpa Keterangan.</div>' +
        chrome.sigHtml +
      '</div>';
  }

  var sumFont = isF4 ? '8pt' : '7.5pt';
  var detFont = isF4 ? '8pt' : '7.4pt';
  var html = '<!DOCTYPE html><html lang="id"><head><meta name="robots" content="noindex, nofollow" /><meta charset="UTF-8" /><title>' + escapeHtml(title) + '</title>' +
    '<style>' +
      '@page{size:' + pageSizeCss + ';margin:10mm;}' +
      '*{box-sizing:border-box;font-family:Arial,Helvetica,sans-serif;}' +
      'body{margin:0;color:#0F172A;background:#E2E8F0;font-size:8.5pt;line-height:1.35;}' +
      '.num{font-variant-numeric:tabular-nums;}' +
      '.toolbar{background:#0F2942;color:#FFFFFF;padding:10px 18px;display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #1D5BD6;font-size:12px;}' +
      '.toolbar button{background:#1D5BD6;color:#FFFFFF;border:none;padding:7px 16px;font-weight:700;cursor:pointer;font-size:12px;}' +
      '.sheet{width:' + sheetW + ';min-height:' + sheetH + ';margin:14px auto;background:#FFFFFF;padding:10mm;border:1px solid #94A3B8;}' +
      '.page-break{page-break-after:always;break-after:page;}' +
      '.kop{border-bottom:3px double #0F172A;padding-bottom:6px;margin-bottom:10px;}' +
      '.kop-with-logo{display:flex;align-items:center;gap:12px;}' +
      '.kop-logo img{max-height:40px;max-width:110px;object-fit:contain;display:block;}' +
      '.kop-center{text-align:center;}' +
      '.kop-company{font-size:12.5pt;font-weight:700;color:#0F172A;letter-spacing:0.04em;line-height:1.2;}' +
      '.kop-sub{font-size:8.5pt;color:#334155;margin-top:2px;}' +
      '.doc-head{text-align:center;margin:0 0 8px;}' +
      '.doc-title{font-size:11pt;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#0F172A;margin:0;}' +
      '.doc-sub{font-size:8.5pt;color:#334155;margin-top:2px;}' +
      'table.mx{width:100%;border-collapse:collapse;table-layout:fixed;}' +
      'table.mx-sum{font-size:' + sumFont + ';}' +
      'table.mx-det{font-size:' + detFont + ';}' +
      'table.mx thead{display:table-header-group;}' +
      'table.mx tr{break-inside:avoid;page-break-inside:avoid;}' +
      'table.mx th,table.mx td{border:1px solid #334155;padding:3px 2px;vertical-align:middle;overflow:hidden;text-overflow:ellipsis;}' +
      'table.mx th{background:#F1F5F9;font-weight:700;text-align:center;color:#0F172A;font-size:7.2pt;}' +
      'table.mx th.tl{text-align:left;padding-left:4px;}' +
      'table.mx td.tc{text-align:center;}' +
      'table.mx td.nm{padding:3px 4px;font-weight:700;white-space:nowrap;}' +
      'table.mx td.jb{padding:3px 4px;color:#334155;white-space:nowrap;font-size:7pt;}' +
      'table.mx td.dc{text-align:center;padding:2px 1px;}' +
      'table.mx-sum td.dc{font-weight:700;}' +
      'table.mx td.sc{text-align:center;font-weight:700;background:#F8FAFC;}' +
      'table.mx .sun,table.mx .off{background:#F1F5F9;color:#64748B;font-weight:400;}' +
      'table.mx-sum .c-h{color:#0F172A;}' +
      'table.mx-sum .c-dl{color:#1E3A8A;font-size:6.8pt;}' +
      'table.mx-sum .c-t{color:#854D0E;background:#FEFCE8;}' +
      'table.mx-sum .c-i,table.mx-sum .c-s{color:#854D0E;background:#FEFCE8;}' +
      'table.mx-sum .c-a{color:#991B1B;background:#FEF2F2;}' +
      /* Mode B anti-pelangi: maksimal 3 warna latar sangat tipis */
      'table.mx-det td.d-work{background:#FFFFFF;color:#0F172A;}' +
      'table.mx-det td.d-off{background:#F1F5F9;color:#64748B;}' +
      'table.mx-det td.d-leave{background:#FEFCE8;color:#854D0E;font-weight:700;}' +
      'table.mx-det td.d-alpa{background:#FEF2F2;color:#991B1B;font-weight:700;}' +
      '.t-in{font-weight:700;line-height:1.18;font-variant-numeric:tabular-nums;white-space:nowrap;}' +
      '.t-out{color:#334155;line-height:1.18;font-variant-numeric:tabular-nums;white-space:nowrap;border-top:1px dotted #CBD5E1;margin-top:1px;padding-top:1px;}' +
      '.t-lbl{font-size:6.9pt;line-height:1.2;letter-spacing:0.01em;white-space:nowrap;}' +
      'table.mx tr.tot-row td{background:#F1F5F9;font-weight:700;padding:4px 2px;}' +
      '.legend{margin-top:7px;font-size:7.8pt;color:#334155;border:1px solid #CBD5E1;background:#F8FAFC;padding:5px 8px;}' +
      '.sig-wrap{margin-top:16px;break-inside:avoid;page-break-inside:avoid;}' +
      '.sig-grid{display:table;width:100%;table-layout:fixed;}' +
      '.sig-cell{display:table-cell;width:50%;text-align:center;vertical-align:top;padding:0 16px;font-size:8.5pt;color:#0F172A;}' +
      '.sig-date{font-size:8.5pt;margin-bottom:3px;}' +
      '.sig-role{min-height:24px;line-height:1.3;}' +
      '.sig-space{height:52px;}' +
      '.sig-name{font-weight:700;text-decoration:underline;color:#0F172A;}' +
      '.sig-blank{color:#334155;letter-spacing:0.04em;}' +
      '@media print{body{background:#FFFFFF !important;color:#0F172A !important;-webkit-print-color-adjust:exact;print-color-adjust:exact;}.toolbar{display:none !important;}.sheet{width:auto;min-height:auto;margin:0;padding:0;border:none;}}' +
    '</style></head><body>' +
    '<div class="toolbar"><span>Pratinjau Cetak — ' + escapeHtml(modeLabel) + ' • ' + escapeHtml(paperLabel) + '</span><button onclick="window.print()">🖨 Cetak / Simpan PDF</button></div>' +
    sheetsHtml +
    '</body></html>';

  return { ok: true, title: title, html: html };
}

function printMonthlyMatrix(paperSize, printMode) {
  var built = buildMonthlyMatrixPrintHtml(paperSize, printMode);
  if (!built.ok) { showToast(built.error || 'Gagal menyiapkan dokumen cetak.', true); return; }
  var w = window.open('', '_blank', 'width=1180,height=780');
  if (!w) { showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak PDF.', true); return; }
  w.document.open();
  w.document.write(built.html);
  w.document.close();
}

// ===== 03 / PENGAJUAN & IZIN =====
function openRequestDrawer(reqId) {
  if (!window.hrDrawer) return;
  var r = hrCache.requests.find(function(x) { return x.id === reqId; });
  if (!canAccessRow('req', r)) return;

  var emp = r.hris_employees || {};
  var empFull = hrCache.employees.find(function(e) { return e.id === r.employee_id; }) || emp;
  var locName = (empFull.hris_locations && empFull.hris_locations.nama_lokasi) ? empFull.hris_locations.nama_lokasi : '-';
  var nik = empFull.nik_ktp || empFull.nik_karyawan || emp.nik_karyawan || '-';
  var buktiUrl = resolveAdminPhotoUrl(r.foto_bukti_url);
  var capBukti = 'Bukti ' + (r.jenis || 'Pengajuan') + ' — ' + (emp.nama_lengkap || '-') + ' (' + formatDateRange(r.tanggal, r.tanggal_selesai) + ')';

  var canApprove = r.status === 'PENDING';

  var bodyHtml =
    '<div class="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Jenis Pengajuan</span><span>' + badgeStatus(r.jenis) + '</span></div>' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Rentang Tanggal</span><span class="font-mono tabular-nums text-xs font-bold text-[#0F2942] dark:text-white">' + escapeHtml(formatDateRange(r.tanggal, r.tanggal_selesai)) + '</span></div>' +
      (r.jam_koreksi ? '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Jam Koreksi</span><span class="font-mono tabular-nums text-xs font-bold text-[#0F2942] dark:text-white">' + escapeHtml(r.jam_koreksi.slice(0, 5)) + ' WIB</span></div>' : '') +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">NIK Karyawan</span><span class="font-mono tabular-nums text-xs text-[#0F2942] dark:text-slate-200">' + escapeHtml(nik) + '</span></div>' +
      '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Lokasi Penempatan</span><span class="text-xs font-semibold text-[#0F2942] dark:text-slate-200 text-right">' + escapeHtml(locName) + '</span></div>' +
      (r.created_at ? '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Diajukan Pada</span><span class="font-mono tabular-nums text-xs text-slate-600 dark:text-slate-300">' + escapeHtml(getDateWIB(r.created_at) + ' ' + formatTimeWIB(r.created_at)) + '</span></div>' : '') +
    '</div>' +

    '<div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4">' +
      '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">Keterangan / Alasan Lengkap</p>' +
      '<p class="text-sm text-[#0F2942] dark:text-slate-200 whitespace-pre-line leading-relaxed">' + (r.alasan ? escapeHtml(r.alasan) : '<span class="italic text-slate-400">(Tidak ada keterangan tambahan)</span>') + '</p>' +
    '</div>' +

    '<div>' +
      '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">Lampiran Bukti Foto</p>' +
      (buktiUrl
        ? '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(buktiUrl) + '\', \'' + escapeHandlerString(capBukti) + '\')" class="group relative block w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 text-left">' +
            '<img src="' + escapeHtml(buktiUrl) + '" alt="Bukti pengajuan" loading="lazy" class="w-full max-h-64 object-cover group-hover:scale-[1.01] transition-transform duration-150" />' +
            '<span class="absolute bottom-2.5 right-2.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#0F2942]/85 text-white">Klik untuk Zoom ↗</span>' +
          '</button>'
        : '<div class="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 bg-[#F7F9FC] dark:bg-slate-800/40 p-5 text-center text-xs text-slate-500 dark:text-slate-400">Tidak ada lampiran bukti foto pada pengajuan ini.</div>') +
    '</div>';

  var footerHtml = '<button type="button" onclick="window.hrDrawer.close()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Tutup</button>';
  if (canApprove) {
    footerHtml +=
      '<button type="button" onclick="decideReq(\'' + escapeHandlerString(r.id) + '\',\'DITOLAK\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-rose-600 hover:bg-rose-700 text-white transition-colors shadow-sm">✕ Tolak</button>' +
      '<button type="button" onclick="decideReq(\'' + escapeHandlerString(r.id) + '\',\'DISETUJUI\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors shadow-sm">✓ Setujui</button>';
  }

  window.hrDrawer.open({
    title: emp.nama_lengkap || 'Detail Pengajuan',
    subtitle: (r.jenis || 'PENGAJUAN') + ' • ' + formatDateRange(r.tanggal, r.tanggal_selesai),
    badgeHtml: badgeStatus(r.status),
    bodyHtml: bodyHtml,
    footerHtml: footerHtml,
    widthClass: 'max-w-xl'
  });
}

function renderRequests() {
  var mode = document.getElementById('filter-req').value;
  var pendingCount = hrCache.requests.filter(function(x) { return x.status === 'PENDING'; }).length;
  var kReqEl = document.getElementById('k-req');
  if (kReqEl) kReqEl.textContent = pendingCount;
  var nb = document.getElementById('nav-req-badge');
  nb.textContent = pendingCount; nb.classList.toggle('hidden', pendingCount === 0);

  var list = mode === 'PENDING' ? hrCache.requests.filter(function(x) { return x.status === 'PENDING'; }) : hrCache.requests;
  var html = '';
  list.forEach(function(r) {
    var emp = r.hris_employees || {};
    var aksi = r.status === 'PENDING'
      ? '<button type="button" onclick="decideReq(\'' + escapeHandlerString(r.id) + '\',\'DISETUJUI\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700">✓ Setujui</button><button type="button" onclick="decideReq(\'' + escapeHandlerString(r.id) + '\',\'DITOLAK\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700">✕ Tolak</button>'
      : badgeStatus(r.status);
    var buktiUrl = resolveAdminPhotoUrl(r.foto_bukti_url);
    var capBukti = 'Bukti ' + (r.jenis || 'Pengajuan') + ' — ' + (emp.nama_lengkap || '-');
    var bukti = buktiUrl
      ? '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(buktiUrl) + '\', \'' + escapeHandlerString(capBukti) + '\')" class="text-xs font-semibold text-[#1D5BD6] dark:text-blue-400 hover:underline">Lihat Foto</button>'
      : '<span class="text-slate-300 dark:text-slate-600">—</span>';
    html += '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
      '<td class="py-3 px-4"><button type="button" onclick="openRequestDrawer(\'' + escapeHandlerString(r.id) + '\')" class="text-left font-semibold text-[#0F2942] dark:text-white hover:text-[#1D5BD6] dark:hover:text-blue-400 hover:underline">' + escapeHtml(emp.nama_lengkap || '-') + '</button></td>' +
      '<td class="py-3 px-4 whitespace-nowrap">' + badgeStatus(r.jenis) + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs whitespace-nowrap">' + escapeHtml(formatDateRange(r.tanggal, r.tanggal_selesai)) + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs">' + escapeHtml(r.jam_koreksi ? r.jam_koreksi.slice(0, 5) : '—') + '</td>' +
      '<td class="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 max-w-xs truncate">' + escapeHtml(r.alasan || '—') + '</td>' +
      '<td class="py-3 px-4 whitespace-nowrap">' + bukti + '</td>' +
      '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' +
        '<button type="button" onclick="openRequestDrawer(\'' + escapeHandlerString(r.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/15 dark:text-blue-300 border border-blue-200/80 dark:border-blue-500/30 hover:bg-blue-100 dark:hover:bg-blue-500/25 transition-colors">Detail</button>' +
        aksi +
        '<button type="button" onclick="deleteRequest(\'' + escapeHandlerString(r.id) + '\')" title="Hapus" class="px-2 py-1 rounded-lg text-xs text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">✕</button>' +
      '</div></td></tr>';
  });
  var emptyReqHtml = (typeof window.hrEmptyStateHtml === 'function')
    ? window.hrEmptyStateHtml({
        colspan: 7,
        title: mode === 'PENDING' ? 'Tidak ada pengajuan menunggu persetujuan' : 'Belum ada riwayat pengajuan',
        description: mode === 'PENDING' ? 'Semua pengajuan izin, cuti, sakit, dan koreksi sudah ditindaklanjuti.' : 'Pengajuan dari karyawan akan tampil otomatis di sini.',
        resetOnclick: mode === 'PENDING' ? 'document.getElementById(\'filter-req\').value=\'ALL\'; renderRequests();' : '',
        resetLabel: 'Lihat Semua Riwayat'
      })
    : '<tr><td colspan="7" class="py-8 px-4 text-center text-slate-400">Tidak ada pengajuan.</td></tr>';
  document.getElementById('req-body').innerHTML = html || emptyReqHtml;
}

function decideReq(id, decision) {
  const selected = hrCache.requests.find(r => r.id === id);
  if (!canAccessRow('req', selected)) return;
  var isReject = decision === 'DITOLAK';
  hrConfirmAction({
    title: isReject ? 'Tolak Pengajuan' : 'Setujui Pengajuan',
    message: 'Yakin ' + decision + ' pengajuan ini?',
    confirmText: isReject ? 'Ya, Tolak' : 'Ya, Setujui',
    danger: isReject
  }, function() {
    var reqObj = hrCache.requests.find(function(x) { return x.id === id && x.employee_id === selected.employee_id; });
    if (!canAccessRow('req', reqObj) || reqObj.status !== 'PENDING') return;
    sb.rpc('hris_hr_decide_request', { p_req_id: id, p_decision: decision }).then(function(res) {
      if (res.error || !res.data || !res.data.ok) showToast(res.data ? res.data.message : 'Gagal memproses.', true);
      else {
        if (window.hrDrawer && window.hrDrawer.isOpen()) window.hrDrawer.close();
        loadHrData();
        showToast('Pengajuan ' + decision.toLowerCase());
      }
    });
  });
}

function deleteRequest(id) {
  if (!canAccessCachedRow('req', hrCache.requests, id)) return;
  hrConfirmAction({
    title: 'Hapus Pengajuan',
    message: 'Hapus permanen data pengajuan ini?',
    confirmText: 'Ya, Hapus',
    danger: true
  }, function() {
    sb.from('hris_requests').delete().eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal hapus: ' + r.error.message, true);
      else { loadHrData(); showToast('Pengajuan dihapus'); }
    });
  });
}

// ===== 04 / KONTROL BPJS =====
var bpjsIdentityVisible = false;

function toggleBpjsMode(mode) {
  var select = document.getElementById('filter-bpjs-mode');
  select.value = select.value === mode ? 'ALL' : mode;
  renderBpjs();
}

function toggleBpjsIdentity() {
  bpjsIdentityVisible = window.hrCanAccess('bpjs', 'export_sensitive') && !bpjsIdentityVisible;
  renderBpjs();
}

function bpjsIdentityHtml(value) {
  if (!value) return '-';
  var digits = String(value).trim();
  if (bpjsIdentityVisible && window.hrCanAccess('bpjs', 'export_sensitive')) return escapeHtml(digits);
  return escapeHtml(/^\d{16}$/.test(digits) ? digits.slice(0, 4) + '••••••••' + digits.slice(-4) : '••••');
}

function resetBpjsFilters() {
  var qEl = document.getElementById('search-bpjs');
  var mEl = document.getElementById('filter-bpjs-mode');
  var lEl = document.getElementById('filter-bpjs-loc');
  if (qEl) qEl.value = '';
  if (mEl) mEl.value = 'ALL';
  if (lEl) lEl.value = '';
  renderBpjs();
}

function renderBpjs() {
  var q = ((document.getElementById('search-bpjs') || {}).value || '').trim().toLowerCase();
  var mode = document.getElementById('filter-bpjs-mode').value;
  var locId = document.getElementById('filter-bpjs-loc').value;
  var alertCount = 0, dashHtml = '', bodyHtml = '';

  var counts = { ALL: 0, AKTIF: 0, BELUM_DAFTAR: 0, CEK: 0 };
  var canReveal = window.hrCanAccess('bpjs', 'export_sensitive');
  if (!canReveal) bpjsIdentityVisible = false;
  var eye = document.getElementById('bpjs-reveal');
  eye.classList.toggle('hidden', !canReveal);
  eye.title = (bpjsIdentityVisible ? 'Sembunyikan' : 'Tampilkan') + ' NIK dan No. KK';
  eye.setAttribute('aria-label', eye.title);
  document.getElementById('bpjs-eye-slash').classList.toggle('hidden', !bpjsIdentityVisible);

  hrCache.bpjs.forEach(function(b) {
    if (!canAccessRow('bpjs', b)) return;
    var emp = b.hris_employees || {};
    var isAlert = (b.status_jkn === 'BELUM_DAFTAR' || b.status_jkn === 'PERLU_NONAKTIF' || b.status_kpj === 'BELUM_DAFTAR' || b.status_kpj === 'PERLU_NONAKTIF');
    if (isAlert) {
      alertCount++;
      dashHtml += '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors"><td class="py-3 px-4 font-mono tabular-nums text-xs font-semibold">' + bpjsIdentityHtml(emp.nik_ktp || emp.nik_karyawan) + '</td><td class="py-3 px-4 font-medium">' + escapeHtml(emp.nama_lengkap || '-') + '</td><td class="py-3 px-4 text-xs">' + escapeHtml(emp.status_kerja || '-') + '</td><td class="py-3 px-4">' + badgeStatus(b.status_jkn) + '</td><td class="py-3 px-4">' + badgeStatus(b.status_kpj) + '</td></tr>';
    }
    if (locId && emp.location_id !== locId) return;
    if (q) {
      var hay = [
        emp.nama_lengkap, emp.nik_ktp, emp.nik_karyawan, emp.no_kk,
        b.no_jkn, b.no_kpj, b.faskes_tk1
      ].join(' ').toLowerCase();
      if (hay.indexOf(q) === -1) return;
    }

    // Hitung setelah pencarian dan lokasi, sebelum filter cepat.
    var active = b.status_jkn === 'AKTIF' && b.status_kpj === 'AKTIF';
    var unregistered = b.status_jkn === 'BELUM_DAFTAR' || b.status_kpj === 'BELUM_DAFTAR';
    var needsCheck = [b.status_jkn, b.status_kpj].some(function(status) {
      return status !== 'AKTIF' && status !== 'BELUM_DAFTAR';
    });
    counts.ALL++;
    if (active) counts.AKTIF++;
    if (unregistered) counts.BELUM_DAFTAR++;
    if (needsCheck) counts.CEK++;
    if (mode === 'ALERT' && !isAlert) return;
    if (mode === 'AKTIF' && !active) return;
    if (mode === 'BELUM_DAFTAR' && !unregistered) return;
    if (mode === 'CEK' && !needsCheck) return;

    bodyHtml += '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
      '<td class="py-3 px-4 font-semibold text-[#0F2942] dark:text-white">' + escapeHtml(emp.nama_lengkap || '-') + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs">' + bpjsIdentityHtml(emp.nik_ktp) + '<div class="text-[11px] text-slate-400">KK: ' + bpjsIdentityHtml(emp.no_kk) + '</div></td>' +
      '<td class="py-3 px-4 whitespace-nowrap">' + badgeStatus(emp.status_kerja || '-') + '</td>' +
      '<td class="py-3 px-4">' + badgeStatus(b.status_jkn) + '<div class="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">' + escapeHtml(b.no_jkn || '-') + (b.faskes_tk1 ? ' • ' + escapeHtml(b.faskes_tk1) : '') + '</div></td>' +
      '<td class="py-3 px-4">' + badgeStatus(b.status_kpj) + '<div class="text-[11px] text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">' + escapeHtml(b.no_kpj || '-') + '</div></td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs">' + escapeHtml(b.jumlah_tanggungan || 0) + ' org</td>' +
      '<td class="py-3 px-4 text-right whitespace-nowrap"><button type="button" onclick="openBpjsModal(\'' + escapeHandlerString(b.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Update</button></td></tr>';
  });
  document.querySelectorAll('[data-bpjs-mode]').forEach(function(card) {
    var key = card.dataset.bpjsMode;
    card.setAttribute('aria-pressed', String(key === mode));
    card.lastElementChild.textContent = counts[key];
  });
  var kBpjsEl = document.getElementById('k-bpjs');
  if (kBpjsEl) kBpjsEl.textContent = alertCount;
  var dashBpjsEl = document.getElementById('dash-bpjs-body');
  if (dashBpjsEl) dashBpjsEl.innerHTML = dashHtml || '<tr><td colspan="5" class="py-6 px-4 text-emerald-600 dark:text-emerald-400 font-medium">Semua BPJS aman.</td></tr>';

  var hasFilter = !!(q || locId || (mode && mode !== 'ALL'));
  var emptyBpjsHtml = (typeof window.hrEmptyStateHtml === 'function')
    ? window.hrEmptyStateHtml({
        colspan: 7,
        title: hasFilter ? 'Tidak ada data BPJS sesuai filter' : 'Belum ada data kepesertaan BPJS',
        description: hasFilter ? 'Coba ubah kata kunci pencarian, mode tampilan, atau pilih lokasi penempatan lain.' : 'Data BPJS karyawan akan muncul otomatis setelah karyawan ditambahkan.',
        resetOnclick: hasFilter ? 'resetBpjsFilters()' : ''
      })
    : '<tr><td colspan="7" class="py-8 px-4 text-center text-slate-400">Tidak ada data BPJS sesuai filter.</td></tr>';
  document.getElementById('bpjs-body').innerHTML = bodyHtml || emptyBpjsHtml;
}

async function reconcileBpjs(btn) {
  if (!window.hrCanAccess('bpjs') || btn.disabled) return;
  const cid = activeCompany.id;
  btn.disabled = true;
  try {
    const {data,error} = await sb.rpc('hr_reconcile_bpjs',{p_company_id:cid});
    if (cid !== activeCompany?.id || !window.hrCanAccess('bpjs')) return;
    if (error || !data?.ok) throw new Error();
    if (await loadHrData()) showToast('Rekonsiliasi selesai. ' + data.changed + ' data BPJS diselaraskan.');
  } catch {
    showToast('Rekonsiliasi BPJS belum terkonfirmasi. Muat ulang dan coba lagi.',true);
  } finally { btn.disabled = false; }
}

function openBpjsModal(bpjsId) {
  var b = hrCache.bpjs.find(function(x) { return x.id === bpjsId; });
  if (!canAccessRow('bpjs', b)) return;
  var emp = b.hris_employees || {};
  var opts = ['BELUM_DAFTAR', 'PROSES_DAFTAR', 'AKTIF', 'PERLU_NONAKTIF', 'NONAKTIF'];
  function mkOpt(cur) { return opts.map(function(o) { return '<option value="' + o + '" ' + (cur === o ? 'selected' : '') + '>' + o + '</option>'; }).join(''); }
  openModal(
    '<div class="flex items-center justify-between pb-3 mb-3 border-b border-slate-100 dark:border-slate-800"><h3 class="text-base font-bold">Kontrol BPJS — ' + escapeHtml(emp.nama_lengkap || '') + '</h3><button onclick="closeModal()" class="p-1 text-slate-400">✕</button></div>' +
    '<p class="text-xs text-slate-500 mb-4 font-mono">NIK: <b>' + escapeHtml(emp.nik_ktp || '-') + '</b> | KK: <b>' + escapeHtml(emp.no_kk || '-') + '</b></p>' +
    '<form onsubmit="saveBpjsModal(event,\'' + escapeHandlerString(b.id) + '\')" class="space-y-4">' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div><label class="' + LBL_CLS + '">Status JKN (Kesehatan)</label><select id="mb-jkn-st" class="' + INP_CLS + '">' + mkOpt(b.status_jkn) + '</select></div>' +
        '<div><label class="' + LBL_CLS + '">Nomor JKN</label><input id="mb-jkn-no" value="' + escapeHtml(b.no_jkn || '') + '" class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Faskes Tk. 1</label><input id="mb-faskes" value="' + escapeHtml(b.faskes_tk1 || '') + '" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Jumlah Tanggungan</label><input type="number" id="mb-tangg" value="' + escapeHtml(b.jumlah_tanggungan || 0) + '" min="0" class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Status KPJ (Ketenagakerjaan)</label><select id="mb-kpj-st" class="' + INP_CLS + '">' + mkOpt(b.status_kpj) + '</select></div>' +
        '<div><label class="' + LBL_CLS + '">Nomor KPJ</label><input id="mb-kpj-no" value="' + escapeHtml(b.no_kpj || '') + '" class="' + INP_CLS + ' font-mono" /></div>' +
      '</div>' +
      '<div><label class="' + LBL_CLS + '">Catatan HR</label><input id="mb-cat" value="' + escapeHtml(b.catatan_hr || '') + '" class="' + INP_CLS + '" /></div>' +
      '<div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button><button type="submit" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan BPJS</button></div>' +
    '</form>'
  );
  if (!window.hrCanAction('export_sensitive')) {
    document.getElementById('mb-jkn-no').disabled = document.getElementById('mb-kpj-no').disabled = true;
  }
}

function saveBpjsModal(ev, id) {
  ev.preventDefault();
  if (!canAccessCachedRow('bpjs', hrCache.bpjs, id)) return;
  const patch = {
    status_jkn: document.getElementById('mb-jkn-st').value,
    no_jkn: document.getElementById('mb-jkn-no').value.trim(),
    faskes_tk1: document.getElementById('mb-faskes').value.trim(),
    jumlah_tanggungan: parseInt(document.getElementById('mb-tangg').value, 10) || 0,
    status_kpj: document.getElementById('mb-kpj-st').value,
    no_kpj: document.getElementById('mb-kpj-no').value.trim(),
    catatan_hr: document.getElementById('mb-cat').value.trim(),
    updated_at: new Date().toISOString()
  };
  if (!window.hrCanAction('export_sensitive') || document.getElementById('mb-jkn-no').disabled) {
    delete patch.no_jkn;
    delete patch.no_kpj;
  }
  sb.from('hris_bpjs').update(patch).eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
    if (r.error) showToast(r.error.message, true);
    else { closeModal(); loadHrData(); showToast('Data BPJS diperbarui'); }
  });
}

// ===== 05 / MASTER KARYAWAN =====
var STANDARD_BANKS = ['BRI', 'BNI', 'Mandiri', 'BCA', 'Bank Jatim', 'BSI', 'BTN'];
var empSelectedIds = new Set();
var empVisibleIds = [];

function formatWorkPatternBadge(wp, targetShift) {
  var v = wp || '5_HARI';
  if (v === '5_HARI') return ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300 whitespace-nowrap">5 Hari</span>';
  if (v === 'SHIFT') {
    var ts = (targetShift && Number(targetShift) > 0) ? (' • ' + Number(targetShift) + '/bln') : '';
    return ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 whitespace-nowrap">Shift' + ts + '</span>';
  }
  return ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 whitespace-nowrap">6 Hari</span>';
}

function buildBankFieldHtml(prefix, currentVal) {
  var raw = String(currentVal || '').trim();
  var matched = '';
  if (raw) {
    for (var i = 0; i < STANDARD_BANKS.length; i++) {
      if (STANDARD_BANKS[i].toLowerCase() === raw.toLowerCase()) { matched = STANDARD_BANKS[i]; break; }
    }
  }
  var isOther = !!(raw && !matched);
  var selVal = matched || (isOther ? '__LAINNYA__' : '');
  var opts = '<option value="">-- Pilih Bank --</option>' +
    STANDARD_BANKS.map(function(b) {
      return '<option value="' + escapeHtml(b) + '" ' + (selVal === b ? 'selected' : '') + '>' + escapeHtml(b) + '</option>';
    }).join('') +
    '<option value="__LAINNYA__" ' + (selVal === '__LAINNYA__' ? 'selected' : '') + '>Lainnya</option>';
  return '<select id="' + prefix + '-bank" onchange="onBankSelectChange(\'' + prefix + '\')" class="' + INP_CLS + '">' + opts + '</select>' +
    '<input id="' + prefix + '-bank-other" value="' + escapeHtml(isOther ? raw : '') + '" placeholder="Tulis nama bank..." class="' + INP_CLS + ' mt-1.5 ' + (isOther ? '' : 'hidden') + '" />';
}

function onBankSelectChange(prefix) {
  var sel = document.getElementById(prefix + '-bank');
  var other = document.getElementById(prefix + '-bank-other');
  if (!sel || !other) return;
  var show = sel.value === '__LAINNYA__';
  other.classList.toggle('hidden', !show);
  if (show) other.focus();
}

function readBankFieldValue(prefix) {
  var sel = document.getElementById(prefix + '-bank');
  if (!sel) return '';
  if (sel.value === '__LAINNYA__') {
    var other = document.getElementById(prefix + '-bank-other');
    return other ? other.value.trim() : '';
  }
  return sel.value.trim();
}

function checkNikLengthWarning(inputId, warnId) {
  var inp = document.getElementById(inputId);
  var warn = document.getElementById(warnId);
  if (!inp || !warn) return;
  var digits = String(inp.value || '').replace(/\D/g, '');
  if (digits.length > 0 && digits.length !== 16) {
    warn.textContent = '⚠ NIK berisi ' + digits.length + ' digit (standar KTP 16 digit) — tetap dapat disimpan.';
    warn.classList.remove('hidden');
  } else {
    warn.textContent = '';
    warn.classList.add('hidden');
  }
}

function onAddWorkPatternChange() {
  var wpEl = document.getElementById('f-work-pattern');
  var wrap = document.getElementById('f-target-shift-wrap');
  if (!wpEl || !wrap) return;
  wrap.classList.toggle('hidden', wpEl.value !== 'SHIFT');
}

function onEditWorkPatternChange() {
  var wpEl = document.getElementById('me-work-pattern');
  var wrap = document.getElementById('me-target-shift-wrap');
  if (!wpEl || !wrap) return;
  wrap.classList.toggle('hidden', wpEl.value !== 'SHIFT');
}

function syncEmpBulkBar() {
  var bar = document.getElementById('emp-bulk-bar');
  var cntEl = document.getElementById('emp-bulk-count');
  var allChk = document.getElementById('emp-select-all');
  if (cntEl) cntEl.textContent = String(empSelectedIds.size);
  if (bar) bar.classList.toggle('hidden', empSelectedIds.size === 0);
  if (allChk) {
    var visSel = 0;
    empVisibleIds.forEach(function(id) { if (empSelectedIds.has(id)) visSel++; });
    allChk.checked = empVisibleIds.length > 0 && visSel === empVisibleIds.length;
    allChk.indeterminate = visSel > 0 && visSel < empVisibleIds.length;
  }
}

function toggleEmpSelect(empId, checked) {
  if (checked) empSelectedIds.add(empId);
  else empSelectedIds.delete(empId);
  syncEmpBulkBar();
}

function toggleSelectAllVisibleEmployees(checked) {
  empVisibleIds.forEach(function(id) {
    if (checked) empSelectedIds.add(id);
    else empSelectedIds.delete(id);
  });
  document.querySelectorAll('.emp-row-chk').forEach(function(cb) {
    if (empVisibleIds.indexOf(cb.value) !== -1) cb.checked = checked;
  });
  syncEmpBulkBar();
}

function clearEmpSelection() {
  empSelectedIds.clear();
  document.querySelectorAll('.emp-row-chk').forEach(function(cb) { cb.checked = false; });
  syncEmpBulkBar();
}

function resetEmpFilters() {
  var sEl = document.getElementById('search-emp');
  var stEl = document.getElementById('filter-emp-status');
  var lEl = document.getElementById('filter-emp-loc');
  var pEl = document.getElementById('filter-emp-pattern');
  if (sEl) sEl.value = '';
  if (stEl) stEl.value = 'AKTIF';
  if (lEl) lEl.value = '';
  if (pEl) pEl.value = '';
  var jabatanEl = document.getElementById('filter-emp-jabatan');
  if (jabatanEl) jabatanEl.value = '';
  renderEmployees();
}

// ===== PROFIL 360° (lazy, paralel, hanya saat drawer dibuka) =====
var emp360State = { empId: null };

function emp360SwitchTab(name) {
  ['ringkasan', 'hadir', 'eval', 'jejak'].forEach(function(t) {
    var p = document.getElementById('emp360-pane-' + t);
    if (p) p.classList.toggle('hidden', t !== name);
  });
  document.querySelectorAll('#emp360-tabs [data-emp360-tab]').forEach(function(b) {
    var on = b.getAttribute('data-emp360-tab') === name;
    b.className = 'px-3 py-1.5 rounded-lg text-xs ' + (on ? 'font-bold bg-white dark:bg-slate-900 text-[#0F2942] dark:text-white shadow-sm' : 'font-semibold text-slate-600 dark:text-slate-300');
  });
}

function emp360Section(title, inner) {
  return '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">' + title + '</p>' + inner;
}

function emp360Empty(msg) {
  return '<div class="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 p-4 text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(msg) + '</div>';
}

function emp360Requests(empId) {
  if (!window.hrCanAccess('req')) return new Map();
  return new Map(hrCache.requests.filter(r => r.id && r.employee_id === empId &&
    canAccessRow('req',r)).map(r => [r.id,r]));
}

async function emp360AuditHistory(cid,empId) {
  const audit = module => hrSelect('hris_audit_logs','created_at,action,target_label,details')
    .eq('company_id',cid).eq('module',module).order('created_at',{ascending:false});
  const {data} = await hrPages(() => audit('KARYAWAN').eq('details->>employee_id',empId));
  // Versi 1B mencatat ID pengajuan, tanpa ID karyawan.
  const ids = Array.from(emp360Requests(empId).keys());
  for (let i=0; i<ids.length; i+=80) {
    const logs = await hrPages(() => audit('PENGAJUAN').in('details->>request_id',ids.slice(i,i+80)));
    data.push(...logs.data);
  }
  return {data};
}

function emp360Load(e) {
  emp360State.empId = e.id;
  var cid = activeCompany.id;
  var now = new Date(getTodayWIB() + 'T00:00:00');
  var startY = now.getFullYear(), startM = now.getMonth() - 5;
  var startD = new Date(startY, startM, 1);
  var startStr = startD.getFullYear() + '-' + String(startD.getMonth() + 1).padStart(2, '0') + '-01';

  var pAtt = !window.hrCanAccess('pres') ? null : fetchAttendancePages('employee_id, tanggal, jam_masuk, jam_pulang, status, location_id, hris_locations(nama_lokasi)',
    q => q.eq('company_id', cid).eq('employee_id', e.id).gte('tanggal', addDaysStr(startStr,-1)), 'jam_masuk')
    .then(rows => ({data:rows.filter(r => hrAttendanceDate(r) >= startStr)}), error => ({ error }));
  var pEval = !window.hrCanAccess('eval') ? null : hrPages(() => hrEvalList('os_evaluations', 'avg_score, evaluator_type, submitted_at, os_eval_periods(nama_periode)', cid).eq('employee_id', e.id).order('submitted_at', { ascending: false }))
    .then(function(r) { return r; }, function(err) { return { error: err }; });
  var pInc = !window.hrCanAccess('eval') ? null : hrPages(() => hrEvalList('os_incidents', 'id, location_id, incident_date, category, severity, title', cid).eq('employee_id', e.id).order('incident_date', { ascending: false }))
    .then(function(r) { return r; }, function(err) { return { error: err }; });
  var pAud = !window.hrCanAccess('pres','export_sensitive') || window.hrGetAllowedLocationIds() !== null ? null :
    emp360AuditHistory(cid,e.id).catch(error => ({ error }));

  Promise.all([pAtt, pEval, pInc, pAud]).then(function(res) {
    if (emp360State.empId !== e.id || cid !== activeCompany.id || !canAccessRow('emp', e)) return;
    var set = function(id, html) { var el = document.getElementById('emp360-pane-' + id); if (el) el.innerHTML = html; };
    if (res[0] && window.hrCanAccess('pres')) {
      res[0].data = (res[0].data || []).filter(function(a) { return window.hrIsLocationAllowed(a.location_id || e.location_id); });
      set('hadir', emp360RenderAttendance(res[0],e));
      set('jejak', emp360RenderTrail(res[0], res[3], e));
    }
    if (res[2] && window.hrCanAccess('eval')) {
      res[2].data = (res[2].data || []).filter(function(inc) { return canAccessRow('eval', inc); });
      set('eval', emp360RenderEval(res[1], res[2]));
    }
  });
}

function emp360RenderAttendance(r, emp) {
  if (!r || r.error) return emp360Empty('Data kehadiran tidak dapat dimuat.');
  var rows = r.data || [];
  var now = new Date(getTodayWIB() + 'T00:00:00');
  var months = [];
  for (var i = 5; i >= 0; i--) {
    var d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push({ key: d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'), label: d.toLocaleDateString('id-ID', { month: 'short' }), hadir: 0 });
  }
  var tot = { hadir: 0, telat: 0, dl: 0, izin: 0 };
  const dates = hrAttendanceIndex(rows).get(emp.id);
  for (const month of months) {
    const [year, n] = month.key.split('-').map(Number);
    const end = month.key + '-' + new Date(Date.UTC(year,n,0)).getUTCDate();
    const m = hrAttendanceSummary(emp,dates,month.key+'-01',end,hrMonthHolidays(month.key,end,emp.location_id)).totals;
    month.hadir = m.hadir + m.dl;
    tot.hadir += m.hadir; tot.telat += m.terlambat; tot.dl += m.dl; tot.izin += m.izin + m.cuti + m.sakit;
  }
  var max = Math.max.apply(null, months.map(function(m) { return m.hadir; }).concat([1]));
  var kpi = [['Total Hadir', tot.hadir], ['Terlambat', tot.telat], ['Dinas Luar', tot.dl], ['Izin/Sakit', tot.izin]].map(function(k) {
    return '<div class="rounded-xl p-3 bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80"><p class="text-[11px] text-slate-500 dark:text-slate-400">' + k[0] + '</p><p class="text-xl font-extrabold tabular-nums text-[#0F2942] dark:text-white">' + k[1] + '</p></div>';
  }).join('');
  var bars = months.map(function(m) {
    var h = Math.round((m.hadir / max) * 100);
    return '<div class="flex-1 flex flex-col items-center justify-end gap-1 min-w-0"><span class="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-300">' + m.hadir + '</span>' +
      '<div class="w-full max-w-[34px] rounded-t-md bg-[#0F2942] dark:bg-[#4A7DB8]" style="height:' + Math.max(h, m.hadir ? 4 : 1) + '%"></div>' +
      '<span class="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase">' + escapeHtml(m.label) + '</span></div>';
  }).join('');
  return emp360Section('Tren Kehadiran 6 Bulan Terakhir',
    '<div class="grid grid-cols-2 gap-2.5 mb-3">' + kpi + '</div>' +
    '<div class="rounded-xl border border-slate-200 dark:border-slate-800 p-3"><div class="flex items-end gap-2 h-36">' + bars + '</div><p class="text-[10px] text-slate-400 mt-2">Jumlah hari hadir (termasuk dinas luar) per bulan</p></div>');
}

function emp360RenderEval(rEval, rInc) {
  var html = '';
  if (!rEval || rEval.error) html += emp360Section('Skor Evaluasi OS', emp360Empty('Data evaluasi tidak dapat dimuat.'));
  else {
    var rows = rEval.data || [];
    if (!rows.length) html += emp360Section('Skor Evaluasi OS', emp360Empty('Belum ada penilaian untuk karyawan ini.'));
    else {
      var by = {}, all = [];
      rows.forEach(function(x) {
        var v = parseFloat(x.avg_score);
        if (isNaN(v)) return;
        all.push(v);
        (by[x.evaluator_type] = by[x.evaluator_type] || []).push(v);
      });
      var avg = function(a) { return a.length ? (a.reduce(function(s, v) { return s + v; }, 0) / a.length) : null; };
      var fmt = function(v) { return v == null ? '—' : v.toFixed(2).replace('.', ','); };
      var cells = [['Rata-rata', avg(all)], ['Korlap', avg(by.KORLAP || [])], ['Pejabat', avg(by.PEJABAT || [])], ['HRD', avg(by.HRD || [])]].map(function(c) {
        return '<div class="rounded-xl p-3 bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80"><p class="text-[11px] text-slate-500 dark:text-slate-400">' + c[0] + '</p><p class="text-xl font-extrabold tabular-nums text-[#0F2942] dark:text-white">' + fmt(c[1]) + '<span class="text-xs font-semibold text-slate-400"> /5</span></p></div>';
      }).join('');
      html += emp360Section('Skor Evaluasi OS', '<div class="grid grid-cols-2 gap-2.5">' + cells + '</div><p class="text-[10px] text-slate-400 mt-1.5">Dari ' + all.length + ' penilaian terbaru</p>');
    }
  }
  var inc = '';
  if (!rInc || rInc.error) inc = emp360Empty('Log insiden tidak dapat dimuat.');
  else if (!(rInc.data || []).length) inc = emp360Empty('Tidak ada catatan insiden.');
  else {
    inc = '<div class="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">' + rInc.data.map(function(x) {
      var pos = x.severity === 'POSITIF' || x.category === 'APRESIASI';
      var cls = pos ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
        : (x.severity === 'TINGGI' ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30' : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30');
      return '<div class="px-3.5 py-2.5"><div class="flex items-center justify-between gap-2"><span class="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border ' + cls + '">' + escapeHtml(String(x.category || '').replace(/_/g, ' ')) + '</span><span class="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">' + escapeHtml(x.incident_date ? formatIndoDate(x.incident_date) : '-') + '</span></div><p class="text-xs font-semibold text-[#0F2942] dark:text-slate-100 mt-1">' + escapeHtml(x.title || '-') + '</p></div>';
    }).join('') + '</div>';
  }
  html += '<div class="mt-5">' + emp360Section('Log Insiden Terbaru', inc) + '</div>';
  return html;
}

function emp360RenderTrail(rAtt, rAud, e) {
  var items = [];
  // 1) Urutan lokasi presensi unik berurutan dari hris_attendance (6 bulan)
  if (rAtt && !rAtt.error) {
    var last = null;
    (rAtt.data || []).forEach(function(a) {
      if (a.employee_id !== e.id || !a.location_id || a.status === 'DINAS_LUAR') return;
      if (a.location_id !== last) {
        items.push({ date: hrAttendanceDate(a), text: 'Presensi di ' + ((a.hris_locations && a.hris_locations.nama_lokasi) || 'lokasi lain'), kind: 'ATT' });
        last = a.location_id;
      }
    });
  }
  // Pengajuan diindeks dengan ID, tanpa mencocokkan nama atau menampilkan alasan.
  const requests = emp360Requests(e.id);
  for (const r of requests.values()) {
    items.push({date:r.tanggal || getDateWIB(r.created_at), kind:'REQ',
      text:'Pengajuan ' + r.jenis + ' · ' + r.status});
  }
  // Catatan audit terkait perpindahan lokasi
  if (rAtt?.error || rAud?.error) return emp360Empty('Riwayat tidak lengkap. Muat ulang data.');
  if (rAud && window.hrCanAccess('pres','export_sensitive') && window.hrGetAllowedLocationIds() === null) {
    (rAud.data || []).forEach(function(x) {
      const req = requests.get(x.details?.request_id);
      if (req && (!x.details.employee_id || x.details.employee_id === e.id)) {
        items.push({date:getDateWIB(x.created_at),kind:'AUD',text:'Keputusan ' + req.jenis + ' · ' + x.details.decision});
        return;
      }
      var act = String(x.action || '').toUpperCase();
      if (x.details?.employee_id === e.id && /(?:^|_)(?:LOKASI|LOCATION|MUTASI|PINDAH)(?:_|$)/.test(act)) {
        items.push({ date: getDateWIB(x.created_at), text: 'Audit: ' + act.replace(/_/g, ' ') + (x.target_label ? ' — ' + x.target_label : ''), kind: 'AUD' });
      }
    });
  }
  items.sort(function(a, b) { return String(a.date).localeCompare(String(b.date)); });
  var attLocs = items.filter(function(i) { return i.kind === 'ATT'; });
  var body;
  if (!items.length || (attLocs.length <= 1 && items.length === attLocs.length)) {
    body = emp360Empty('Belum ada riwayat mutasi lokasi. Karyawan tercatat konsisten di penempatan saat ini.');
    if (attLocs.length === 1) body += '<p class="text-[11px] text-slate-500 dark:text-slate-400 mt-2">Lokasi presensi 6 bulan terakhir: ' + escapeHtml(attLocs[0].text.replace('Presensi di ', '')) + '</p>';
  } else {
    body = '<ol class="relative border-l-2 border-slate-200 dark:border-slate-700 ml-2 space-y-3">' + items.map(function(i) {
      return '<li class="pl-4 relative"><span class="absolute -left-[7px] top-1 w-3 h-3 rounded-full ' + (i.kind === 'AUD' ? 'bg-amber-500' : 'bg-[#0F2942] dark:bg-[#4A7DB8]') + ' border-2 border-white dark:border-slate-900"></span>' +
        '<p class="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">' + escapeHtml(i.date ? formatIndoDate(i.date) : '-') + '</p><p class="text-xs font-semibold text-[#0F2942] dark:text-slate-100">' + escapeHtml(i.text) + '</p></li>';
    }).join('') + '</ol>';
  }
  return emp360Section(window.hrCanAccess('req') ? 'Jejak Lokasi, Mutasi & Pengajuan' : 'Jejak Lokasi / Mutasi', body);
}

function openEmployeeDrawer(empId) {
  if (!window.hrDrawer) return;
  var e = hrCache.employees.find(function(x) { return x.id === empId; });
  if (!canAccessRow('emp', e)) return;

  var locMain = e.hris_locations ? (e.hris_locations.nama_lokasi + (e.hris_locations.kota ? (' (' + e.hris_locations.kota + ')') : '')) : '-';
  var bpjs = hrCache.bpjs.find(function(b) { return b.employee_id === e.id && canAccessRow('bpjs', b); });
  var korlapNames = (window.hrEmployeeKorlaps?.(e.id) || []).map(k => k.nama_lengkap).join(', ');
  var nik = e.nik_ktp || e.nik_karyawan || '-';
  var empPattern = e.work_pattern || '5_HARI';
  var patternLabels = { '5_HARI': '5 Hari Kerja (Sen–Jum)', '6_HARI': '6 Hari Kerja (Sen–Sab)', 'SHIFT': 'Shift / Security' };
  var patternText = patternLabels[empPattern] || empPattern;
  if (empPattern === 'SHIFT' && e.target_shift_days) patternText += ' • Target ' + e.target_shift_days + ' shift/bln';
  if (e.is_shift_24h) patternText += ' • Shift 24 Jam';

  var waNum = formatWaNumber(e.no_hp);
  var phoneHtml = e.no_hp
    ? '<div class="flex items-center gap-2"><span class="font-mono tabular-nums text-xs font-semibold text-[#0F2942] dark:text-slate-200">' + escapeHtml(e.no_hp) + '</span>' +
        (waNum.length >= 9 ? '<a href="https://wa.me/' + waNum + '" target="_blank" rel="noopener noreferrer" class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 hover:underline">WA ↗</a>' : '') +
      '</div>'
    : '<span class="text-xs text-slate-400">—</span>';

  var bpjsHtml = bpjs
    ? '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div class="rounded-xl p-3 bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">' +
          '<div class="flex items-center justify-between gap-2 mb-1"><span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">BPJS Kesehatan (JKN)</span>' + badgeStatus(bpjs.status_jkn) + '</div>' +
          '<p class="font-mono tabular-nums text-xs font-semibold text-[#0F2942] dark:text-slate-200">' + escapeHtml(bpjs.no_jkn || 'Belum ada nomor') + '</p>' +
          (bpjs.faskes_tk1 ? '<p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Faskes: ' + escapeHtml(bpjs.faskes_tk1) + '</p>' : '') +
        '</div>' +
        '<div class="rounded-xl p-3 bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">' +
          '<div class="flex items-center justify-between gap-2 mb-1"><span class="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">BPJS Ketenagakerjaan</span>' + badgeStatus(bpjs.status_kpj) + '</div>' +
          '<p class="font-mono tabular-nums text-xs font-semibold text-[#0F2942] dark:text-slate-200">' + escapeHtml(bpjs.no_kpj || 'Belum ada nomor') + '</p>' +
          '<p class="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">Tanggungan: ' + escapeHtml(bpjs.jumlah_tanggungan || 0) + ' org</p>' +
        '</div>' +
      '</div>'
    : '<div class="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 p-3.5 text-xs text-slate-500 dark:text-slate-400">Data kepesertaan BPJS belum tercatat.</div>';

  var multiLocBadge = '';
  if (hasFeature('people_multi_lokasi')) {
    if (e.allow_all_locations) multiLocBadge = ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">SEMUA LOKASI</span>';
    else if (e.extra_location_ids && e.extra_location_ids.length) multiLocBadge = ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">+' + e.extra_location_ids.length + ' lokasi</span>';
  }

  var bodyHtml =
    '<div class="flex items-center gap-3.5 p-4 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">' +
      '<div class="w-12 h-12 rounded-xl bg-[#0F2942] dark:bg-[#1D5BD6] text-white font-extrabold text-base flex items-center justify-center shrink-0">' + escapeHtml(getInitials(e.nama_lengkap)) + '</div>' +
      '<div class="min-w-0 flex-1">' +
        '<div class="flex items-center gap-2 flex-wrap">' +
          '<span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-200">' + escapeHtml(e.kategori || 'OS') + '</span>' +
          (e.is_korlap ? '<span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-teal-50 text-[#0D9488] dark:bg-teal-500/15 dark:text-teal-300 border border-teal-200 dark:border-teal-500/30">KORLAP</span>' : '') +
        '</div>' +
        '<p class="text-sm font-bold text-[#0F2942] dark:text-white mt-1 truncate">' + escapeHtml(e.jabatan || 'Karyawan') + '</p>' +
        '<p class="text-xs text-slate-500 dark:text-slate-400 truncate">' + escapeHtml(locMain) + multiLocBadge + '</p>' +
      '</div>' +
    '</div>' +

    '<div>' +
      '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">Identitas &amp; Penempatan</p>' +
      '<div class="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">NIK KTP</span><span class="font-mono tabular-nums text-xs font-bold text-[#0F2942] dark:text-white">' + escapeHtml(nik) + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">No. KK</span><span class="font-mono tabular-nums text-xs text-[#0F2942] dark:text-slate-200">' + escapeHtml(e.no_kk || '—') + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Tanggal Lahir</span><span class="font-mono tabular-nums text-xs text-[#0F2942] dark:text-slate-200">' + (e.tanggal_lahir ? formatIndoDate(e.tanggal_lahir) : '—') + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">No. HP / WA</span>' + phoneHtml + '</div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Pola Kerja</span><span class="text-xs font-semibold text-[#0F2942] dark:text-slate-200 text-right">' + escapeHtml(patternText) + '</span></div>' +
        (korlapNames ? '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Korlap Penilai</span><span class="text-xs font-semibold text-[#0D9488] dark:text-teal-300 text-right">' + escapeHtml(korlapNames) + '</span></div>' : '') +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Bank / Rekening</span><span class="text-xs text-right text-[#0F2942] dark:text-slate-200">' + ((e.nama_bank || e.no_rekening) ? (escapeHtml(e.nama_bank || '-') + ' • <span class="font-mono tabular-nums">' + escapeHtml(e.no_rekening || '-') + '</span>') : '—') + '</span></div>' +
        (e.alamat ? '<div class="px-4 py-2.5"><span class="block text-xs text-slate-500 dark:text-slate-400 mb-0.5">Alamat</span><span class="text-xs text-[#0F2942] dark:text-slate-200 leading-relaxed">' + escapeHtml(e.alamat) + '</span></div>' : '') +
      '</div>' +
    '</div>' +

    (window.hrCanAccess('bpjs') ? '<div>' +
      '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">Status BPJS Singkat</p>' +
      bpjsHtml +
    '</div>' : '');

  var footerHtml =
    '<button type="button" onclick="window.hrDrawer.close()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Tutup</button>' +
    (bpjs
      ? '<button type="button" onclick="window.hrDrawer.close(); openBpjsModal(\'' + escapeHandlerString(bpjs.id) + '\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-[#0D9488] dark:text-teal-300 border border-teal-300 dark:border-teal-700 hover:bg-teal-50 dark:hover:bg-teal-950/40 transition-colors">Update BPJS</button>'
      : '') +
    '<button type="button" onclick="window.hrDrawer.close(); openEmpModal(\'' + escapeHandlerString(e.id) + '\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors shadow-sm">Edit Data</button>';

  var tabDefs = [['ringkasan', 'Ringkasan'], ['hadir', 'Kehadiran 6 Bln'], ['eval', 'Evaluasi & Insiden'], ['jejak', 'Jejak Lokasi']];
  tabDefs = tabDefs.filter(function(t) {
    return t[0] === 'ringkasan' || window.hrCanAccess(t[0] === 'eval' ? 'eval' : 'pres');
  });
  var tabBar = '<div id="emp360-tabs" class="flex flex-wrap gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 border border-slate-200/60 dark:border-slate-700/60">' +
    tabDefs.map(function(t, i) {
      return '<button type="button" data-emp360-tab="' + t[0] + '" onclick="emp360SwitchTab(\'' + t[0] + '\')" class="px-3 py-1.5 rounded-lg text-xs ' + (i === 0 ? 'font-bold bg-white dark:bg-slate-900 text-[#0F2942] dark:text-white shadow-sm' : 'font-semibold text-slate-600 dark:text-slate-300') + '">' + t[1] + '</button>';
    }).join('') + '</div>';
  var loadingPane = '<div class="py-8 text-center text-xs text-slate-500 dark:text-slate-400">Memuat data...</div>';
  bodyHtml = tabBar +
    '<div id="emp360-pane-ringkasan" class="space-y-5 mt-4">' + bodyHtml + '</div>' +
    '<div id="emp360-pane-hadir" class="hidden mt-4">' + loadingPane + '</div>' +
    '<div id="emp360-pane-eval" class="hidden mt-4">' + loadingPane + '</div>' +
    '<div id="emp360-pane-jejak" class="hidden mt-4">' + loadingPane + '</div>';

  window.hrDrawer.open({
    title: e.nama_lengkap || 'Profil Karyawan',
    subtitle: 'NIK ' + nik,
    badgeHtml: badgeStatus(e.status_kerja),
    bodyHtml: bodyHtml,
    footerHtml: footerHtml,
    widthClass: 'max-w-xl'
  });
  emp360Load(e);
}

function empJabatanKey(label) {
  return label ? 'jabatan:' + label.toLowerCase() : 'empty';
}

function syncEmpJabatanFilter() {
  const select = document.getElementById('filter-emp-jabatan');
  if (!select) return;
  const previous = select.value;
  const labels = new Map();
  for (const employee of hrCache.employees) {
    if (!canAccessRow('emp', employee)) continue;
    const label = (employee.jabatan || '').trim();
    const key = empJabatanKey(label);
    if (label && !labels.has(key)) labels.set(key, label);
  }

  const options = Array.from(labels)
    .sort((a, b) => a[1].localeCompare(b[1], 'id', { sensitivity: 'base' }))
    .map(([key, label]) => '<option value="' + escapeHtml(key) + '">' + escapeHtml(label) + '</option>');
  // Pertahankan dua opsi bawaan dari admin.html.
  select.length = 2;
  select.insertAdjacentHTML('beforeend', options.join(''));
  select.value = previous === 'empty' || labels.has(previous) ? previous : '';
}

function renderEmployees() {
  var searchEl = document.getElementById('search-emp');
  var statusEl = document.getElementById('filter-emp-status');
  var locEl = document.getElementById('filter-emp-loc');
  var patFilterEl = document.getElementById('filter-emp-pattern');
  var q = searchEl ? (searchEl.value || '').toLowerCase() : '';
  var stFilter = statusEl ? statusEl.value : 'AKTIF';
  var locId = locEl ? locEl.value : '';
  var patFilter = patFilterEl ? patFilterEl.value : '';

  var jabatanFilter = document.getElementById('filter-emp-jabatan')?.value || '';

  empVisibleIds = [];
  var aktif = 0, html = '';
  hrCache.employees.forEach(function(e) {
    var isAktif = e.status_kerja === 'AKTIF';
    if (isAktif) aktif++;
    if (!canAccessRow('emp', e)) return;
    if (stFilter === 'AKTIF' && !isAktif) return;
    if (stFilter === 'NONAKTIF' && isAktif) return;
    if (locId && e.location_id !== locId) return;
    var empPattern = e.work_pattern || '5_HARI';
    if (patFilter && empPattern !== patFilter) return;
    if (jabatanFilter && empJabatanKey((e.jabatan || '').trim()) !== jabatanFilter) return;
    var match = !q || (e.nama_lengkap || '').toLowerCase().indexOf(q) !== -1 || (e.nik_ktp || '').indexOf(q) !== -1 || (e.no_hp || '').indexOf(q) !== -1;
    if (!match) return;

    empVisibleIds.push(e.id);
    var isSel = empSelectedIds.has(e.id);
    var loc = e.hris_locations ? (escapeHtml(e.hris_locations.nama_lokasi) + ' (' + escapeHtml(e.hris_locations.kota) + ')') : '-';
    if (hasFeature('people_multi_lokasi')) {
      if (e.allow_all_locations) loc += ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">SEMUA</span>';
      else if (e.extra_location_ids && e.extra_location_ids.length) loc += ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">+' + e.extra_location_ids.length + '</span>';
    }
    var wpTag = formatWorkPatternBadge(empPattern, e.target_shift_days);
    var shiftTag = e.is_shift_24h ? ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300 whitespace-nowrap">24J</span>' : '';
    var faceTag = (hasFeature('people_face_rec') && e.face_rec_enabled === false) ? ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-500 dark:bg-slate-800 whitespace-nowrap">Face OFF</span>' : '';
    var korlapTag = (typeof window.getEmpKorlapBadgeHtml === 'function') ? window.getEmpKorlapBadgeHtml(e) : '';
    var korlapActionBtn = (isAktif && e.is_korlap && typeof window.openKorlapMembersModal === 'function')
      ? '<button type="button" onclick="window.openKorlapMembersModal(\'' + escapeHandlerString(e.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-teal-50 text-[#0D9488] dark:bg-teal-500/20 dark:text-teal-300 border border-teal-200 dark:border-teal-500/30 hover:opacity-90 mr-1.5">Anggota</button>'
      : '';
    var canDeact = window.hrCanAccess('emp', 'deactivate_emp');
    var statusToggleBtn = !canDeact ? '' : (isAktif
      ? '<button type="button" onclick="toggleEmployeeActiveStatus(\'' + escapeHandlerString(e.id) + '\', false)" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 hover:opacity-90 ml-1.5">Nonaktifkan</button>'
      : '<button type="button" onclick="toggleEmployeeActiveStatus(\'' + escapeHandlerString(e.id) + '\', true)" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 hover:opacity-90 ml-1.5">Aktifkan Kembali</button>');
    var bankInfo = (e.nama_bank || e.no_rekening) ? (escapeHtml(e.nama_bank || '-') + '<div class="text-[11px] font-mono tabular-nums text-slate-400">' + escapeHtml(e.no_rekening || '-') + '</div>') : '—';
    html += '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors' + (isSel ? ' bg-blue-50/50 dark:bg-blue-950/20' : '') + '">' +
      '<td class="py-3 pl-4 pr-2 w-10"><input type="checkbox" class="emp-row-chk rounded border-slate-300 cursor-pointer" value="' + escapeHtml(e.id) + '" ' + (isSel ? 'checked' : '') + ' onchange="toggleEmpSelect(\'' + escapeHandlerString(e.id) + '\', this.checked)" /></td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs font-semibold text-[#0F2942] dark:text-slate-200">' + escapeHtml(e.nik_ktp || e.nik_karyawan) + '</td>' +
      '<td class="py-3 px-4"><div class="font-semibold"><button type="button" onclick="openEmployeeDrawer(\'' + escapeHandlerString(e.id) + '\')" class="text-left text-[#0F2942] dark:text-white hover:text-[#1D5BD6] dark:hover:text-blue-400 hover:underline">' + escapeHtml(e.nama_lengkap) + '</button>' + korlapTag + wpTag + shiftTag + faceTag + '</div><div class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(e.kategori) + (e.jabatan ? ' • ' + escapeHtml(e.jabatan) : '') + '</div></td>' +
      '<td class="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">' + loc + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs text-slate-600 dark:text-slate-400">' + escapeHtml(e.no_hp || '—') + '</td>' +
      '<td class="py-3 px-4 text-xs">' + bankInfo + '</td>' +
      '<td class="py-3 px-4 whitespace-nowrap">' + badgeStatus(e.status_kerja) + '</td>' +
      '<td class="py-3 px-4 text-right whitespace-nowrap">' + korlapActionBtn + '<button type="button" onclick="openEmpModal(\'' + escapeHandlerString(e.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Detail / Edit</button>' + statusToggleBtn + '</td></tr>';
  });
  var kEmpEl = document.getElementById('k-emp');
  if (kEmpEl) kEmpEl.textContent = aktif;

  // Aksi massal hanya berlaku untuk pilihan yang masih terlihat.
  var visibleIds = new Set(empVisibleIds);
  empSelectedIds.forEach(function(id) { if (!visibleIds.has(id)) empSelectedIds.delete(id); });

  var hasFilter = !!(q || locId || patFilter || jabatanFilter || stFilter !== 'AKTIF');
  var emptyEmpHtml = (typeof window.hrEmptyStateHtml === 'function')
    ? window.hrEmptyStateHtml({
        colspan: 8,
        title: hasFilter ? 'Tidak ada karyawan sesuai filter' : 'Belum ada data karyawan aktif',
        description: hasFilter ? 'Coba ubah kata kunci pencarian, status kerja, lokasi, pola kerja, atau jabatan.' : 'Klik tombol + Tambah Karyawan atau Import CSV untuk menambahkan data.',
        resetOnclick: hasFilter ? 'resetEmpFilters()' : ''
      })
    : '<tr><td colspan="8" class="py-8 px-4 text-center text-slate-400">Tidak ada data karyawan untuk filter ini.</td></tr>';
  document.getElementById('emp-body').innerHTML = html || emptyEmpHtml;
  syncEmpBulkBar();
}

const initialPinGuide = 'PIN awal karyawan baru otomatis memakai 6 digit terakhir NIK KTP dan wajib diganti saat pertama masuk. Jika NIK kosong atau kurang dari 6 digit, pilih Reset PIN di profil.';

function openAddEmpModal() {
  if (!window.hrCanAccess('emp')) return;
  var locOpts = '<option value="">-- Pilih Lokasi --</option>' + activeLocations().map(function(l) {
    return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
  }).join('');
  var korlaps = hrCache.employees.filter(function(e) { return e.status_kerja === 'AKTIF' && !!e.is_korlap; });
  var korlapOpts = '<option value="">-- Belum Ada / Opsional --</option>' + korlaps.map(function(k) {
    var ln = (k.hris_locations && k.hris_locations.nama_lokasi) ? k.hris_locations.nama_lokasi : '-';
    return '<option value="' + escapeHtml(k.id) + '">' + escapeHtml(k.nama_lengkap) + ' (' + escapeHtml(ln) + ')</option>';
  }).join('');

  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
      '<div><h3 class="text-base font-bold text-[#0F2942] dark:text-white">+ Tambah Karyawan Baru</h3><p class="text-xs text-slate-500 mt-0.5">Data langsung tersinkron dengan akun presensi &amp; BPJS.</p></div>' +
      '<button type="button" onclick="closeModal()" class="p-1 text-slate-400 hover:text-slate-600">✕</button>' +
    '</div>' +
    '<form onsubmit="addEmployee(event)" class="space-y-4">' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div>' +
          '<label class="' + LBL_CLS + '">NIK KTP (Login) <span class="text-rose-600">*</span></label>' +
          '<input id="f-ktp" placeholder="16 digit NIK KTP" oninput="checkNikLengthWarning(\'f-ktp\',\'f-ktp-warn\')" required class="' + INP_CLS + ' font-mono" />' +
          '<div id="f-ktp-warn" class="hidden mt-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300"></div>' +
        '</div>' +
        '<div><label class="' + LBL_CLS + '">No. KK</label><input id="f-kk" placeholder="3515..." class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Nama Lengkap <span class="text-rose-600">*</span></label><input id="f-nama" placeholder="Nama sesuai KTP" required class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Tanggal Masuk</label><input type="date" id="f-masuk" value="' + getTodayWIB() + '" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Tanggal Lahir</label><input type="date" id="f-lahir" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Kategori</label><select id="f-kat" class="' + INP_CLS + '"><option value="OS">OS</option><option value="INTERNAL">INTERNAL</option></select></div>' +
        '<div><label class="' + LBL_CLS + '">Jabatan</label><input id="f-jab" list="dl-jabatan" placeholder="Pilih atau ketik jabatan..." class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Penempatan Utama</label><select id="f-loc" class="' + INP_CLS + '">' + locOpts + '</select></div>' +
        (window.hrCanAccess('eval') ? '<div><label class="' + LBL_CLS + '">Korlap Penilai (Opsional)</label><select id="f-korlap" class="' + INP_CLS + '">' + korlapOpts + '</select></div>' : '') +
        '<div><label class="' + LBL_CLS + '">No. HP / WA</label><input id="f-hp" placeholder="08..." class="' + INP_CLS + ' font-mono" /></div>' +
        '<p class="text-xs text-slate-500">' + initialPinGuide + '</p>' +
        '<div><label class="' + LBL_CLS + '">Nama Bank</label>' + buildBankFieldHtml('f', '') + '</div>' +
        '<div><label class="' + LBL_CLS + '">No. Rekening</label><input id="f-rek" placeholder="Nomor rekening gaji" class="' + INP_CLS + ' font-mono" /></div>' +
        '<div class="sm:col-span-2"><label class="' + LBL_CLS + '">Alamat Lengkap</label><input id="f-alamat" placeholder="Alamat domisili / KTP" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Pola Kerja</label><select id="f-work-pattern" onchange="onAddWorkPatternChange()" class="' + INP_CLS + '"><option value="5_HARI" selected>5 Hari Kerja (Senin–Jumat)</option><option value="6_HARI">6 Hari Kerja (Senin–Sabtu)</option><option value="SHIFT">Shift / Security (Jadwal Dinamis / 24 Jam)</option></select></div>' +
        '<div id="f-target-shift-wrap" class="hidden"><label class="' + LBL_CLS + '">Target Shift / Bulan (Opsional)</label><input type="number" id="f-target-shift" min="1" max="31" placeholder="Kosong = fleksibel (misal: 15)" class="' + INP_CLS + ' font-mono" /></div>' +
      '</div>' +
      '<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700">' +
        '<label class="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer"><input type="checkbox" id="f-24h" class="rounded" /> Shift 24 Jam (Jaga / Security — batas shift aktif 28 jam)</label>' +
      '</div>' +
      '<div class="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">Batal</button>' +
        '<button type="submit" class="px-5 py-2 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Karyawan</button>' +
      '</div>' +
    '</form>'
  );
}

// Ambil semua halaman agar preview dan daftar master tidak terpotong batas PostgREST.
async function employeePages(company, locationId, fields) {
  const columns = fields || (locationId ? 'nama_lengkap' : hrEmployeeColumns());
  return hrPages(() => {
    const query = hrScopeQuery(hrSelect('hris_employees', columns).eq('company_id', company));
    if (locationId) query.eq('location_id', locationId);
    return query.order('nama_lengkap');
  });
}

function parsePasteNames(text, employees, skip) {
  const clean = value => (value || '').trim().replace(/\s+/g, ' ');
  const existing = new Set(employees.map(e => clean(e.nama_lengkap).toLowerCase()));
  const seen = new Set();
  const rows = [], ready = [];
  let repeated = 0, known = 0;
  for (const line of text.split(/\r\n?|\n/)) {
    const name = clean(line.trim().replace(/^(?:\d+[.)]|[-•])\s*/, ''));
    if (!name) continue;
    const key = name.toLowerCase();
    const reasons = [];
    if (seen.has(key)) { repeated++; reasons.push('berulang'); }
    if (existing.has(key)) { known++; reasons.push('sudah ada di lokasi'); }
    seen.add(key);
    if (!skip || !reasons.length) ready.push(name);
    rows.push({name, warning:reasons.join(', ')});
  }
  return {rows, ready, repeated, known};
}

function openPasteNames() {
  const access = window.HR_ACCESS;
  const company = activeCompany?.id;
  const allowed = () => company && company === activeCompany?.id && access === window.HR_ACCESS &&
    access?.loaded && window.hrCanAccess('emp');
  if (!allowed()) return;
  const dialog = document.getElementById('paste-names');
  const form = dialog.querySelector('form');
  const {placement, names, job, skip} = form.elements;
  const save = form.querySelector('[type=submit]');
  const summary = document.getElementById('paste-summary');
  const list = document.getElementById('paste-preview');
  const locations = activeLocations().filter(l => l.company_id === company && window.hrIsLocationAllowed(l.id));
  const valid = () => allowed() && locations.some(l => l.id === placement.value) &&
    window.hrIsLocationAllowed(placement.value);
  form.reset();
  placement.replaceChildren(new Option('Pilih lokasi', ''));
  for (const l of locations) placement.add(new Option(l.nama_lokasi, l.id));
  let busy = false, hasNames = false;
  function preview(employees) {
    const result = parsePasteNames(names.value, employees, skip.checked);
    summary.textContent = result.ready.length + ' nama siap ditambah · ' + result.repeated +
      ' baris berulang · ' + result.known + ' sudah ada di lokasi';
    list.innerHTML = result.rows.map(r => '<li>' + escapeHtml(r.name) + (r.warning ?
      ' <span class="text-amber-700 dark:text-amber-300">(' + escapeHtml(r.warning) +
      (skip.checked ? ' · dilewati' : '') + ')</span>' : '') + '</li>').join('');
    hasNames = result.ready.length > 0;
    save.disabled = busy || !valid() || !hasNames;
    return result.ready;
  }
  form.oninput = () => preview(hrCache.employees.filter(e => e.location_id === placement.value));
  dialog.oncancel = event => { if (busy) event.preventDefault(); };
  dialog.onclose = () => { form.reset(); list.replaceChildren(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !valid() || !hasNames) return;
    const locationId = placement.value;
    busy = true;
    form.querySelector('fieldset').disabled = save.disabled = form.querySelector('[type=button]').disabled = true;
    summary.textContent = 'Memeriksa nama di lokasi…';
    try {
      const existing = await employeePages(company, locationId);
      if (!valid() || !dialog.open || placement.value !== locationId) return dialog.close();
      const ready = preview(existing.data);
      if (!ready.length) return;
      const rows = ready.map(nama_lengkap => {
        return {
          company_id:company, location_id:locationId, nama_lengkap, jabatan:job.value.trim(),
          status_kerja:'AKTIF', kategori:'OS', work_pattern:'5_HARI', is_shift_24h:false,
          nik_karyawan:'OS-' + crypto.randomUUID().replace(/-/g, '').slice(0,13).toUpperCase(),
          nik_ktp:null, no_kk:null, no_rekening:null
        };
      });
      summary.textContent = 'Menyimpan ' + rows.length + ' karyawan…';
      // Satu INSERT atomik agar kegagalan tidak menyisakan sebagian nama.
      const {error} = await sb.from('hris_employees').insert(rows);
      if (error) throw error;
      dialog.close();
      if (allowed()) {
        showToast(rows.length + ' karyawan tanpa NIK KTP ditambahkan. Lengkapi NIK KTP atau pilih Reset PIN di profil.');
        loadHrData();
      }
    } catch {
      summary.textContent = 'Gagal memeriksa atau menyimpan karyawan. Periksa koneksi dan hak akses.';
    } finally {
      busy = false;
      form.querySelector('fieldset').disabled = form.querySelector('[type=button]').disabled = false;
      save.disabled = !valid() || !hasNames;
    }
  };
  form.oninput();
  dialog.showModal();
}

function openImportCsvModal() {
  if (csvImportState.importing || !employeeWriteAllowed(window.HR_ACCESS)) return;
  csvImportState.access = window.HR_ACCESS;
  csvImportState.update = true;
  csvImportState.index = null;
  if (!hasFeature('people_import_csv')) { showToast('Fitur Import CSV belum aktif.', true); return; }
  var mb = document.getElementById('modal-body');
  if (mb) { mb.classList.remove('max-w-2xl'); mb.classList.add('max-w-5xl'); }
  csvImportState.rows = [];
  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
      '<div><h3 class="text-base font-bold text-[#0F2942] dark:text-white">Import Massal Karyawan (CSV)</h3><p class="text-xs text-slate-500 mt-0.5">CSV memerlukan NIK, nama dan lokasi untuk karyawan baru. ' + initialPinGuide + '</p></div>' +
      '<button type="button" onclick="closeModal()" class="p-1 text-slate-400 hover:text-slate-600">✕</button>' +
    '</div>' +
    '<div class="space-y-4">' +
      '<div class="p-3.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">' +
        '<div class="text-xs text-slate-600 dark:text-slate-300">Untuk pembaruan, cukup gunakan NIK dan kolom yang ingin diubah, misalnya Jabatan.</div>' +
        '<button type="button" onclick="downloadEmpTemplate()" class="shrink-0 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">⬇ Download Template CSV</button>' +
      '</div>' +
      '<label class="block text-sm font-semibold text-[#0F2942] dark:text-slate-100"><input id="csv-update" type="checkbox" checked onchange="csvImportState.update=this.checked;csvRenderPreview()" /> Perbarui data karyawan jika NIK sudah terdaftar (Mode Update)' +
        '<span class="block text-xs font-normal text-slate-600 dark:text-slate-300">Kolom kosong di CSV tidak akan menghapus data lama.</span></label>' +
      '<div>' +
        '<label class="' + LBL_CLS + '">Pilih File CSV</label>' +
        '<input type="file" id="csv-file" accept=".csv" onchange="importEmpCSV()" class="w-full text-xs text-slate-600 dark:text-slate-300 rounded-xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-blue-50 file:text-[#1D5BD6] dark:file:bg-blue-500/20 dark:file:text-blue-300 hover:file:bg-blue-100 cursor-pointer" />' +
      '</div>' +
      '<div id="import-status" class="text-xs font-semibold"></div>' +
      '<div id="import-preview"></div>' +
      '<div class="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">Tutup</button>' +
      '</div>' +
    '</div>'
  );
}

function addEmployee(e) {
  e.preventDefault();
  if (!window.hrCanAccess('emp') || !window.hrIsLocationAllowed(document.getElementById('f-loc').value)) return;
  var ktp = document.getElementById('f-ktp').value.replace(/\D/g, '');
  var wpEl = document.getElementById('f-work-pattern');
  var workPattern = (wpEl && wpEl.value) ? wpEl.value : '5_HARI';
  var tsEl = document.getElementById('f-target-shift');
  var parsedTs = tsEl ? parseInt(tsEl.value, 10) : NaN;
  var targetShiftDays = (workPattern === 'SHIFT' && !isNaN(parsedTs) && parsedTs > 0 && parsedTs <= 31) ? parsedTs : null;
  sb.from('hris_employees').insert([{
    company_id: activeCompany.id, nik_karyawan: ktp, nik_ktp: ktp, no_kk: document.getElementById('f-kk').value.trim(),
    tanggal_masuk: document.getElementById('f-masuk').value || getTodayWIB(),
    nama_lengkap: document.getElementById('f-nama').value.trim(), tanggal_lahir: document.getElementById('f-lahir').value || null,
    kategori: document.getElementById('f-kat').value, jabatan: document.getElementById('f-jab').value.trim(),
    location_id: document.getElementById('f-loc').value || null, no_hp: document.getElementById('f-hp').value.trim(),
    nama_bank: readBankFieldValue('f'), no_rekening: document.getElementById('f-rek').value.trim(),
    alamat: document.getElementById('f-alamat').value.trim(), is_shift_24h: document.getElementById('f-24h').checked,
    work_pattern: workPattern,
    target_shift_days: targetShiftDays
  }]).select('id').single().then(function(r) {
    if (r.error) { showToast(r.error.message, true); return; }
    const assignment = window.onHrEmployeeAdded?.(r.data.id) || Promise.resolve();
    assignment.then(() => showToast('Karyawan ditambahkan. ' + initialPinGuide))
      .catch(() => showToast('Karyawan dan BPJS tersimpan. Periksa kembali penugasan Korlap.',true))
      .finally(() => { closeModal(); loadHrData(); });
  });
}

function openEmpModal(empId) {
  var e = hrCache.employees.find(function(x) { return x.id === empId; });
  if (!canAccessRow('emp', e)) return;
  var curPattern = e.work_pattern || '5_HARI';
  var isAktif = e.status_kerja === 'AKTIF';
  var extraArr = e.extra_location_ids || [];
  var locOpts = '<option value="">-- Belum Diatur --</option>' + hrCache.locations.filter(l => l.is_active !== false || e.location_id === l.id).map(function(l) {
    return '<option value="' + escapeHtml(l.id) + '" ' + (e.location_id === l.id ? 'selected' : '') + '>' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
  }).join('');
  var extraChks = hrCache.locations.filter(l => l.is_active !== false || extraArr.includes(l.id)).map(function(l) {
    var checked = extraArr.indexOf(l.id) !== -1 ? 'checked' : '';
    return '<label class="flex items-center gap-2 text-xs py-0.5 cursor-pointer"><input type="checkbox" class="me-extra-loc" value="' + escapeHtml(l.id) + '" ' + checked + ' /> ' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</label>';
  }).join('');
  var faceHtml = hasFeature('people_face_rec') ? (
    '<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 space-y-2">' +
      '<label class="flex items-center gap-2 text-xs font-medium cursor-pointer"><input type="checkbox" id="me-face-on" ' + (e.face_rec_enabled !== false ? 'checked' : '') + ' /> Aktifkan verifikasi wajah (Matikan jika HP jadul/lemot)</label>' +
      '<div class="flex items-center justify-between text-xs text-slate-500"><span>Data wajah</span>' +
      ('<button type="button" onclick="resetEmpFace(\'' + escapeHandlerString(e.id) + '\')" class="px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-medium">↻ Reset Wajah</button>') + '</div></div>'
  ) : '';

  var multiLocHtml = !window.hrGetAllowedLocationIds() && hasFeature('people_multi_lokasi') ? (
    '<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 space-y-2">' +
      '<label class="flex items-center gap-2 text-xs font-semibold text-blue-600 dark:text-blue-400 cursor-pointer"><input type="checkbox" id="me-all-loc" ' + (e.allow_all_locations ? 'checked' : '') + ' /> Boleh presensi di SEMUA lokasi (Rolling)</label>' +
      '<div class="max-h-28 overflow-y-auto pt-1">' + (extraChks || '<span class="text-xs text-slate-400">Belum ada lokasi.</span>') + '</div></div>'
  ) : '';

  var korlapHtml = (typeof window.getEmpModalKorlapHtml === 'function') ? window.getEmpModalKorlapHtml(e) : '';

  var canDeactModal = window.hrCanAccess('emp', 'deactivate_emp');
  var toggleStatusBtn = !canDeactModal ? '' : (isAktif
    ? '<button type="button" onclick="toggleEmployeeActiveStatus(\'' + escapeHandlerString(e.id) + '\', false)" class="px-3 py-1.5 rounded-xl text-xs font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 hover:opacity-90">Nonaktifkan</button>'
    : '<button type="button" onclick="toggleEmployeeActiveStatus(\'' + escapeHandlerString(e.id) + '\', true)" class="px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700">Aktifkan Kembali</button>');
  var deleteBtnHtml = canDeactModal && e.status_kerja === 'NONAKTIF' && canPermanentlyDelete()
    ? '<button type="button" onclick="deleteEmployee(\'' + escapeHandlerString(e.id) + '\')" class="px-2.5 py-1.5 rounded-xl text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10" title="Hanya untuk karyawan nonaktif tanpa riwayat">Hapus Permanen</button>'
    : '';

  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800"><h3 class="text-base font-bold">Biodata &amp; Pengaturan Karyawan</h3><button type="button" onclick="closeModal()" class="p-1 text-slate-400">✕</button></div>' +
    '<form onsubmit="saveEmpModal(event,\'' + escapeHandlerString(e.id) + '\')" class="space-y-4">' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div>' +
          '<label class="' + LBL_CLS + '">NIK KTP (Login)</label>' +
          '<input id="me-ktp" value="' + escapeHtml(e.nik_ktp || '') + '" oninput="checkNikLengthWarning(\'me-ktp\',\'me-ktp-warn\')" required class="' + INP_CLS + ' font-mono" />' +
          '<div id="me-ktp-warn" class="hidden mt-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300"></div>' +
        '</div>' +
        '<div><label class="' + LBL_CLS + '">No. KK</label><input id="me-kk" value="' + escapeHtml(e.no_kk || '') + '" class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Nama Lengkap</label><input id="me-nama" value="' + escapeHtml(e.nama_lengkap || '') + '" required class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">No. HP / WA</label><input id="me-hp" value="' + escapeHtml(e.no_hp || '') + '" class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Kategori</label><select id="me-kat" class="' + INP_CLS + '"><option value="OS" ' + (e.kategori === 'OS' ? 'selected' : '') + '>OS</option><option value="INTERNAL" ' + (e.kategori === 'INTERNAL' ? 'selected' : '') + '>INTERNAL</option></select></div>' +
        '<div><label class="' + LBL_CLS + '">Jabatan</label><input id="me-jab" list="dl-jabatan" value="' + escapeHtml(e.jabatan || '') + '" placeholder="Pilih atau ketik jabatan..." class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Penempatan Utama</label><select id="me-loc" class="' + INP_CLS + '">' + locOpts + '</select></div>' +
        '<div><label class="' + LBL_CLS + '">Pola Kerja</label><select id="me-work-pattern" onchange="onEditWorkPatternChange()" class="' + INP_CLS + '"><option value="5_HARI" ' + (curPattern === '5_HARI' ? 'selected' : '') + '>5 Hari Kerja (Senin–Jumat)</option><option value="6_HARI" ' + (curPattern === '6_HARI' ? 'selected' : '') + '>6 Hari Kerja (Senin–Sabtu)</option><option value="SHIFT" ' + (curPattern === 'SHIFT' ? 'selected' : '') + '>Shift / Security (Jadwal Dinamis / 24 Jam)</option></select></div>' +
        '<div id="me-target-shift-wrap" class="' + (curPattern === 'SHIFT' ? '' : 'hidden') + ' sm:col-span-2 p-3 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/40">' +
          '<label class="' + LBL_CLS + '">Target Shift / Bulan (Opsional — khusus Pola Shift)</label>' +
          '<input type="number" id="me-target-shift" min="1" max="31" value="' + escapeHtml(e.target_shift_days || '') + '" placeholder="Kosong = fleksibel (skor mulai 5.00 dikurangi lupa pulang)" class="' + INP_CLS + ' font-mono" />' +
        '</div>' +
        '<div><label class="' + LBL_CLS + '">Tanggal Masuk</label><input type="date" id="me-masuk" value="' + escapeHtml(e.tanggal_masuk || '') + '" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Status Kerja</label><select id="me-st" ' + (canDeactModal ? '' : 'disabled') + ' class="' + INP_CLS + '"><option value="AKTIF" ' + (e.status_kerja === 'AKTIF' ? 'selected' : '') + '>AKTIF</option><option value="NONAKTIF" ' + (e.status_kerja === 'NONAKTIF' ? 'selected' : '') + '>NONAKTIF</option><option value="RESIGN" ' + (e.status_kerja === 'RESIGN' ? 'selected' : '') + '>RESIGN</option><option value="HABIS_KONTRAK" ' + (e.status_kerja === 'HABIS_KONTRAK' ? 'selected' : '') + '>HABIS_KONTRAK</option></select></div>' +
        '<div><label class="' + LBL_CLS + '">Nama Bank</label>' + buildBankFieldHtml('me', e.nama_bank || '') + '</div>' +
        '<div><label class="' + LBL_CLS + '">No. Rekening</label><input id="me-rek" value="' + escapeHtml(e.no_rekening || '') + '" class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Tanggal Lahir</label><input type="date" id="me-lahir" value="' + escapeHtml(e.tanggal_lahir || '') + '" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Alamat Lengkap</label><input id="me-alamat" value="' + escapeHtml(e.alamat || '') + '" class="' + INP_CLS + '" /></div>' +
      '</div>' +
      '<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700"><label class="flex items-center gap-2 text-xs font-medium cursor-pointer"><input type="checkbox" id="me-24h" ' + (e.is_shift_24h ? 'checked' : '') + ' /> Shift 24 Jam (Jaga / Security — batas shift aktif 28 jam)</label></div>' +
      korlapHtml + faceHtml + multiLocHtml +
      '<div class="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">' +
        '<div class="flex flex-wrap items-center gap-2">' +
          '<button type="button" onclick="resetEmpPin(\'' + escapeHandlerString(e.id) + '\')" class="px-3 py-1.5 rounded-xl text-xs font-medium border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">↻ Reset PIN</button>' +
          toggleStatusBtn +
          deleteBtnHtml +
        '</div>' +
        '<button type="submit" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Perubahan</button>' +
      '</div>' +
    '</form>'
  );
  if (!window.hrCanAction('export_sensitive')) {
    for (const id of ['ktp','kk','hp','bank','bank-other','rek','lahir','alamat']) {
      document.getElementById('me-' + id).disabled = true;
    }
  } else checkNikLengthWarning('me-ktp', 'me-ktp-warn');
}

function saveEmpModal(ev, id) {
  ev.preventDefault();
  var prevEmp = hrCache.employees.find(function(x) { return x.id === id; });
  var wasKorlap = !!(prevEmp && prevEmp.is_korlap);
  var isKorlapEl = document.getElementById('me-is-korlap');
  var stBaru = document.getElementById('me-st').value;
  var mainLoc = document.getElementById('me-loc').value || null;
  if (!canAccessRow('emp', prevEmp) || !window.hrIsLocationAllowed(mainLoc)) return;
  if (stBaru !== prevEmp.status_kerja && !window.hrCanAction('deactivate_emp')) return;
  var wpEl = document.getElementById('me-work-pattern');
  var wpVal = (wpEl && wpEl.value) ? wpEl.value : '5_HARI';
  var tsEl = document.getElementById('me-target-shift');
  var parsedTs = tsEl ? parseInt(tsEl.value, 10) : NaN;
  var targetShiftVal = (wpVal === 'SHIFT' && !isNaN(parsedTs) && parsedTs > 0 && parsedTs <= 31) ? parsedTs : null;
  var payload = {
    nik_ktp: document.getElementById('me-ktp').value.replace(/\D/g, ''),
    no_kk: document.getElementById('me-kk').value.trim(),
    nama_lengkap: document.getElementById('me-nama').value.trim(),
    no_hp: document.getElementById('me-hp').value.trim(),
    kategori: document.getElementById('me-kat').value,
    jabatan: document.getElementById('me-jab').value.trim(),
    location_id: mainLoc,
    work_pattern: wpVal,
    target_shift_days: targetShiftVal,
    tanggal_masuk: document.getElementById('me-masuk').value || null,
    nama_bank: readBankFieldValue('me'),
    no_rekening: document.getElementById('me-rek').value.trim(),
    tanggal_lahir: document.getElementById('me-lahir').value || null,
    alamat: document.getElementById('me-alamat').value.trim(),
    status_kerja: stBaru,
    is_shift_24h: document.getElementById('me-24h').checked
  };
  if (!window.hrCanAction('export_sensitive') || document.getElementById('me-ktp').disabled) {
    for (const field of ['nik_ktp','no_kk','no_hp','nama_bank','no_rekening','tanggal_lahir','alamat']) delete payload[field];
  }
  if (isKorlapEl) payload.is_korlap = isKorlapEl.checked;
  if (hasFeature('people_face_rec')) payload.face_rec_enabled = document.getElementById('me-face-on').checked;
  if (hasFeature('people_multi_lokasi') && !window.hrGetAllowedLocationIds()) {
    var extraIds = [];
    document.querySelectorAll('.me-extra-loc:checked').forEach(function(cb) { if (cb.value && cb.value !== mainLoc) extraIds.push(cb.value); });
    payload.allow_all_locations = document.getElementById('me-all-loc').checked;
    payload.extra_location_ids = extraIds;
  }
  if (stBaru === 'AKTIF' && hasInactiveAssignment(mainLoc, payload.extra_location_ids || prevEmp.extra_location_ids)) {
    return showToast('Pilih lokasi aktif sebelum mengaktifkan karyawan.', true);
  }
  sb.from('hris_employees').update(payload).eq('id', id).eq('company_id', activeCompany.id).select('id').single().then(function(r) {
    if (r.error) { showToast(r.error.message, true); return; }
    if (prevEmp && isKorlapEl) prevEmp.is_korlap = isKorlapEl.checked;
    const assignment = window.onHrEmployeeSaved?.(id,wasKorlap,!!isKorlapEl?.checked) || Promise.resolve();
    assignment.then(() => showToast('Biodata dan status BPJS diperbarui.'))
      .catch(() => showToast('Biodata tersimpan. Periksa kembali penugasan Korlap.',true))
      .finally(() => { closeModal(); loadHrData(); });
  });
}

function toggleEmployeeActiveStatus(id, activate) {
  if (!canAccessCachedRow('emp', hrCache.employees, id)) return;
  if (!window.hrCanAccess('emp', 'deactivate_emp')) { showToast('Anda tidak memiliki izin mengubah status aktif/nonaktif karyawan.', true); return; }
  var e = hrCache.employees.find(function(x) { return x.id === id; });
  var nm = e ? e.nama_lengkap : 'karyawan ini';
  if (activate && hasInactiveAssignment(e.location_id, e.extra_location_ids)) {
    return showToast('Pilih lokasi aktif pada biodata sebelum mengaktifkan karyawan.', true);
  }
  var msg = activate
    ? ('Aktifkan kembali "' + nm + '"?')
    : ('Nonaktifkan "' + nm + '"?\nData presensi & riwayat evaluasi tetap tersimpan aman (tidak dihapus permanen).');
  hrConfirmAction({
    title: activate ? 'Aktifkan Karyawan' : 'Nonaktifkan Karyawan',
    message: msg,
    confirmText: activate ? 'Ya, Aktifkan' : 'Ya, Nonaktifkan',
    danger: !activate
  }, function() {
    var payload = { status_kerja: activate ? 'AKTIF' : 'NONAKTIF' };
    sb.from('hris_employees').update(payload).eq('id', id).eq('company_id', activeCompany.id).select('id').single().then(function(r) {
      if (r.error) { showToast(r.error.message, true); return; }
      empSelectedIds.delete(id);
      if (typeof window.hrLogAudit === 'function') {
        window.hrLogAudit('KARYAWAN', activate ? 'ACTIVATE_EMP' : 'DEACTIVATE_EMP', nm, { employee_id: id, status_kerja: payload.status_kerja });
      }
      closeModal();
      loadHrData();
      showToast(activate ? (nm + ' diaktifkan kembali') : (nm + ' dinonaktifkan'));
    });
  });
}

// ===== BULK ACTION MASTER KARYAWAN =====
function openBulkKorlapModal() {
  if (!window.hrCanAccess('eval')) return showToast('Akses evaluasi diperlukan untuk mengatur Korlap.',true);
  var ids = Array.from(empSelectedIds);
  if (!ids.length) return;
  var korlaps = hrCache.employees.filter(function(e) { return e.status_kerja === 'AKTIF' && !!e.is_korlap; });
  var opts1 = '<option value="">-- Kosongkan / Hapus Semua Korlap --</option>' + korlaps.map(function(k) {
    var ln = (k.hris_locations && k.hris_locations.nama_lokasi) ? k.hris_locations.nama_lokasi : '-';
    return '<option value="' + escapeHtml(k.id) + '">' + escapeHtml(k.nama_lengkap) + ' (' + escapeHtml(ln) + ')</option>';
  }).join('');
  var opts2 = '<option value="">-- Tidak Ada --</option>' + korlaps.map(function(k) {
    var ln = (k.hris_locations && k.hris_locations.nama_lokasi) ? k.hris_locations.nama_lokasi : '-';
    return '<option value="' + escapeHtml(k.id) + '">' + escapeHtml(k.nama_lengkap) + ' (' + escapeHtml(ln) + ')</option>';
  }).join('');
  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
      '<h3 class="text-base font-bold text-[#0F2942] dark:text-white">Atur / Pindah Korlap Massal</h3>' +
      '<button type="button" onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
    '</div>' +
    '<form onsubmit="applyBulkKorlap(event)" class="space-y-4">' +
      '<p class="text-xs text-slate-600 dark:text-slate-300">Berlaku untuk <b>' + ids.length + ' karyawan</b> terpilih. Pengaturan ini mengganti daftar Korlap penilai mereka (maksimal 2 Korlap; penugasan ke diri sendiri dilewati otomatis).</p>' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div><label class="' + LBL_CLS + '">Korlap Penilai 1</label><select id="bk-korlap-1" class="' + INP_CLS + '">' + opts1 + '</select></div>' +
        '<div><label class="' + LBL_CLS + '">Korlap Penilai 2 (Opsional)</label><select id="bk-korlap-2" class="' + INP_CLS + '">' + opts2 + '</select></div>' +
      '</div>' +
      '<div class="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-semibold border border-slate-200 dark:border-slate-700">Batal</button>' +
        '<button type="submit" class="px-5 py-2 rounded-xl text-sm font-bold bg-[#0D9488] hover:bg-teal-700 text-white">Simpan Korlap</button>' +
      '</div>' +
    '</form>'
  );
}

function applyBulkKorlap(ev) {
  ev.preventDefault();
  var ids = Array.from(empSelectedIds);
  if (!ids.length) return;
  var k1 = (document.getElementById('bk-korlap-1') || {}).value || '';
  var k2 = (document.getElementById('bk-korlap-2') || {}).value || '';
  var desired = [];
  if (k1) desired.push(k1);
  if (k2 && desired.indexOf(k2) === -1) desired.push(k2);

  var cid = activeCompany.id;
  if (!window.hrCanAccess('eval') || !ids.every(id => canAccessCachedRow('emp',hrCache.employees,id))) return;
  const changes = ids.map(member_id => ({ member_id,korlap_ids:desired,
    expected:window.hrEmployeeKorlaps(member_id).map(k => k.id) }));
  return window.hrReplaceKorlaps(changes).then(() => {
    if (cid !== activeCompany?.id) return;
    window.hrLogAudit?.('KARYAWAN','BULK_SET_KORLAP',ids.length + ' karyawan',{count:ids.length,korlap_count:desired.length});
    clearEmpSelection();
    closeModal();
    loadHrData();
    showToast('Korlap diperbarui untuk ' + ids.length + ' karyawan.');
  }).catch(() => showToast('Korlap belum terkonfirmasi. Periksa hak akses dan muat ulang.',true));
}

function employeeWriteAllowed(access) {
  return access && access === window.HR_ACCESS && access.loaded && access.is_active === true &&
    access.company_id === activeCompany?.id && window.hrCanAccess('emp');
}

function openBulkJabatanModal() {
  const access = window.HR_ACCESS;
  const ids = Array.from(empSelectedIds);
  if (!ids.length || !employeeWriteAllowed(access)) return;
  openModal(
    '<form id="bulk-jabatan" class="space-y-4">' +
      '<h3 class="font-bold text-[#0F2942] dark:text-white">Ubah Jabatan · <span class="tabular-nums">' + ids.length + '</span> karyawan</h3>' +
      '<label class="' + LBL_CLS + '">Jabatan baru<input name="jabatan" required list="dl-jabatan" placeholder="Pilih atau ketik jabatan" class="' + INP_CLS + '" /></label>' +
      '<div class="flex justify-end gap-3"><button type="button" onclick="closeModal()">Batal</button>' +
      '<button type="submit" class="rounded-xl px-4 py-2 text-sm font-bold bg-[#0F2942] dark:bg-[#1E3A5F] text-white disabled:opacity-50">Terapkan</button></div>' +
    '</form>'
  );
  const form = document.getElementById('bulk-jabatan');
  const button = form.querySelector('[type=submit]');
  form.onsubmit = async function(ev) {
    ev.preventDefault();
    const jabatan = form.elements.jabatan.value.trim();
    if (button.disabled || !employeeWriteAllowed(access)) return;
    if (!jabatan) return showToast('Jabatan wajib diisi.', true);
    const allowed = new Set(hrCache.employees.filter(e => canAccessRow('emp', e)).map(e => e.id));
    if (ids.some(id => !allowed.has(id))) return showToast('Pilihan di luar akses lokasi.', true);
    button.disabled = true;
    let saved = 0;
    try {
      for (let i = 0; i < ids.length; i += 100) {
        if (!employeeWriteAllowed(access)) throw new Error('Akses berubah.');
        const chunk = ids.slice(i, i + 100);
        const query = sb.from('hris_employees').update({ jabatan }).eq('company_id', access.company_id).in('id', chunk);
        const locations = window.hrGetAllowedLocationIds();
        if (locations) query.in('location_id', locations);
        const rows = checkedRows(await query.select('id'));
        saved += rows.length;
        if (rows.length !== chunk.length) throw new Error('Periksa kembali akses lokasi.');
      }
    } catch (err) {
      showToast('Tersimpan ' + saved + '/' + ids.length + '. ' + err.message, true);
    } finally {
      if (employeeWriteAllowed(access)) {
        if (saved) {
          window.hrLogAudit?.('KARYAWAN', 'BULK_SET_JABATAN', saved + ' karyawan', { count: saved });
          clearEmpSelection();
          if (form.isConnected) closeModal();
          if (saved === ids.length) showToast('Jabatan ' + saved + ' karyawan diperbarui.');
          await loadHrData();
        }
        button.disabled = false;
      }
    }
  };
}

function openBulkPatternModal() {
  var ids = Array.from(empSelectedIds);
  if (!ids.length) return;
  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
      '<h3 class="text-base font-bold text-[#0F2942] dark:text-white">Ubah Pola Kerja Massal</h3>' +
      '<button type="button" onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
    '</div>' +
    '<form onsubmit="applyBulkPattern(event)" class="space-y-4">' +
      '<p class="text-xs text-slate-600 dark:text-slate-300">Terapkan pola kerja baru ke <b>' + ids.length + ' karyawan</b> terpilih.</p>' +
      '<div><label class="' + LBL_CLS + '">Pola Kerja Baru</label><select id="bp-pattern" onchange="onBulkPatternChange()" class="' + INP_CLS + '"><option value="5_HARI">5 Hari Kerja (Senin–Jumat)</option><option value="6_HARI">6 Hari Kerja (Senin–Sabtu)</option><option value="SHIFT">Shift / Security (Jadwal Dinamis / 24 Jam)</option></select></div>' +
      '<div id="bp-shift-wrap" class="hidden space-y-3 p-3 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/40">' +
        '<div><label class="' + LBL_CLS + '">Target Shift / Bulan (Opsional)</label><input type="number" id="bp-target-shift" min="1" max="31" placeholder="Kosong = fleksibel (misal: 15)" class="' + INP_CLS + ' font-mono" /></div>' +
        '<label class="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"><input type="checkbox" id="bp-24h" class="rounded" /> Sekaligus aktifkan mode Shift 24 Jam</label>' +
      '</div>' +
      '<div class="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-semibold border border-slate-200 dark:border-slate-700">Batal</button>' +
        '<button type="submit" class="px-5 py-2 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white">Terapkan Pola</button>' +
      '</div>' +
    '</form>'
  );
}

function onBulkPatternChange() {
  var p = document.getElementById('bp-pattern');
  var w = document.getElementById('bp-shift-wrap');
  if (p && w) w.classList.toggle('hidden', p.value !== 'SHIFT');
}

function applyBulkPattern(ev) {
  ev.preventDefault();
  var ids = Array.from(empSelectedIds);
  if (!ids.length) return;
  var wp = document.getElementById('bp-pattern').value;
  var payload = { work_pattern: wp, target_shift_days: null };
  if (wp === 'SHIFT') {
    var ts = parseInt((document.getElementById('bp-target-shift') || {}).value, 10);
    if (!isNaN(ts) && ts > 0 && ts <= 31) payload.target_shift_days = ts;
    var chk24 = document.getElementById('bp-24h');
    if (chk24 && chk24.checked) payload.is_shift_24h = true;
  }
  sb.from('hris_employees').update(payload).in('id', ids).eq('company_id', activeCompany.id).then(function(r) {
    if (r.error) { showToast(r.error.message, true); return; }
    if (typeof window.hrLogAudit === 'function') {
      window.hrLogAudit('KARYAWAN', 'BULK_SET_PATTERN', ids.length + ' karyawan -> ' + wp, { count: ids.length, work_pattern: wp, target_shift_days: payload.target_shift_days });
    }
    clearEmpSelection();
    closeModal();
    loadHrData();
    showToast('Pola kerja ' + ids.length + ' karyawan berhasil diperbarui');
  });
}

function openBulkLocationModal() {
  var ids = Array.from(empSelectedIds);
  if (!ids.length) return;
  var opts = '<option value="">-- Pilih Lokasi Tujuan --</option>' + activeLocations().map(function(l) {
    return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
  }).join('');
  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
      '<h3 class="text-base font-bold text-[#0F2942] dark:text-white">Pindah Lokasi Penempatan Massal</h3>' +
      '<button type="button" onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
    '</div>' +
    '<form onsubmit="applyBulkLocation(event)" class="space-y-4">' +
      '<p class="text-xs text-slate-600 dark:text-slate-300">Pindahkan penempatan utama untuk <b>' + ids.length + ' karyawan</b> terpilih.</p>' +
      '<div><label class="' + LBL_CLS + '">Lokasi Penempatan Baru <span class="text-rose-600">*</span></label><select id="bl-loc" required class="' + INP_CLS + '">' + opts + '</select></div>' +
      '<div class="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-semibold border border-slate-200 dark:border-slate-700">Batal</button>' +
        '<button type="submit" class="px-5 py-2 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white">Pindahkan Lokasi</button>' +
      '</div>' +
    '</form>'
  );
}

function applyBulkLocation(ev) {
  ev.preventDefault();
  var ids = Array.from(empSelectedIds);
  if (!ids.length) return;
  var locId = document.getElementById('bl-loc').value;
  if (!locId) { showToast('Pilih lokasi penempatan terlebih dahulu.', true); return; }
  var locObj = activeLocations().find(function(l) { return l.id === locId; });
  if (!locObj || !window.hrIsLocationAllowed(locId)) return;
  sb.from('hris_employees').update({ location_id: locId }).in('id', ids).eq('company_id', activeCompany.id).then(function(r) {
    if (r.error) { showToast(r.error.message, true); return; }
    if (typeof window.hrLogAudit === 'function') {
      window.hrLogAudit('KARYAWAN', 'BULK_MOVE_LOCATION', ids.length + ' karyawan -> ' + (locObj ? locObj.nama_lokasi : locId), { count: ids.length, location_id: locId });
    }
    clearEmpSelection();
    closeModal();
    loadHrData();
    showToast('Lokasi penempatan ' + ids.length + ' karyawan diperbarui');
  });
}

function bulkDeactivateEmployees() {
  if (!window.hrCanAccess('emp', 'deactivate_emp')) { showToast('Anda tidak memiliki izin menonaktifkan karyawan.', true); return; }
  var ids = Array.from(empSelectedIds);
  if (!ids.length || !ids.every(function(id) { return canAccessCachedRow('emp', hrCache.employees, id); })) return;
  hrConfirmAction({
    title: 'Nonaktifkan Massal Karyawan',
    message: 'Nonaktifkan ' + ids.length + ' karyawan terpilih?\nData presensi & riwayat evaluasi mereka tetap tersimpan aman (tidak dihapus permanen).',
    confirmText: 'Ya, Nonaktifkan',
    danger: true
  }, function() {
    var cid = activeCompany.id;
    sb.from('hris_employees').update({ status_kerja: 'NONAKTIF' }).in('id', ids).eq('company_id', cid).then(function(r) {
      if (r.error) { showToast(r.error.message, true); return; }
      if (typeof window.hrLogAudit === 'function') {
        window.hrLogAudit('KARYAWAN', 'BULK_DEACTIVATE', ids.length + ' karyawan', { count: ids.length });
      }
      clearEmpSelection();
      loadHrData();
      showToast(ids.length + ' karyawan berhasil dinonaktifkan');
    });
  });
}

function resetEmpFace(id) {
  if (!canAccessCachedRow('emp', hrCache.employees, id)) return;
  hrConfirmAction({
    title: 'Reset Data Wajah',
    message: 'Hapus data wajah tersimpan agar terekam ulang saat selfie berikutnya?',
    confirmText: 'Ya, Reset Wajah',
    danger: true
  }, function() {
    sb.from('hris_employees').update({ face_descriptor: null }).eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast(r.error.message, true);
      else { closeModal(); loadHrData(); showToast('Data wajah berhasil direset'); }
    });
  });
}

function resetEmpPin(id) {
  if (!canAccessCachedRow('emp', hrCache.employees, id)) return;
  const company = activeCompany.id;
  const employee = hrCache.employees.find(row => row.id === id);
  hrConfirmAction({
    title: 'Terbitkan PIN sementara',
    message: 'Semua sesi ' + employee.nama_lengkap + ' akan dicabut. Karyawan wajib mengganti PIN setelah masuk.',
    confirmText: 'Reset PIN',
    danger: true
  }, async function() {
    if (company !== activeCompany?.id || !canAccessCachedRow('emp', hrCache.employees, id)) return;
    try {
      const result = await sb.rpc('hris_hr_reset_employee_pin', { p_company_id: company, p_employee_id: id });
      if (result.error || !result.data?.ok || !/^[0-9]{6}$/.test(result.data.temporary_pin)) {
        return showToast('PIN tidak dapat diterbitkan. Periksa status dan lokasi karyawan.', true);
      }
      if (company !== activeCompany?.id || !canAccessCachedRow('emp', hrCache.employees, id)) return;
      closeModal();
      alert('PIN sementara untuk ' + employee.nama_lengkap + ': ' + result.data.temporary_pin +
        '\nPIN hanya ditampilkan sekali. Berikan langsung kepada karyawan yang bersangkutan.');
    } catch {
      showToast('Reset belum terkonfirmasi. Terbitkan PIN baru jika diperlukan.', true);
    }
  });
}

function canPermanentlyDelete() {
  const acc = window.HR_ACCESS;
  return acc?.is_super_admin === true && !acc.is_legacy_full &&
    window.hrCanAction('manage_admins') && window.hrGetAllowedLocationIds() === null;
}

function confirmMasterAction(kind, row, action) {
  const companyId = activeCompany.id;
  const employee = kind === 'employee';
  const permanent = action === 'delete';
  const title = permanent ? 'Hapus permanen' : action === 'activate' ? 'Aktifkan lokasi' : 'Nonaktifkan lokasi';
  const label = employee ? row.nama_lengkap : row.nama_lokasi;
  hrConfirmAction({
    title: title,
    message: title + ' “' + label + '”? ' + (permanent
      ? 'Hanya data nonaktif tanpa riwayat atau referensi terkait yang dapat dihapus. Tindakan ini tidak dapat dibatalkan.'
      : 'Riwayat penempatan dan presensi tetap tersimpan.'),
    confirmText: title,
    danger: permanent
  }, async function() {
    if (activeCompany?.id !== companyId || (permanent && !canPermanentlyDelete())) return;
    if (employee ? !window.hrCanAccess('emp', 'deactivate_emp') : !canManageLocations(row.id)) return;
    try {
      const { data, error } = await sb.rpc('hr_admin_manage_master', {
        p_company_id: companyId, p_kind: kind, p_id: row.id, p_action: action
      });
      if (activeCompany?.id !== companyId) return;
      if (error) throw error;
      if (!data?.ok) return showToast(data?.message || 'Perubahan ditolak.', true);
      if (employee) {
        empSelectedIds.delete(row.id);
        closeModal();
      }
      if (!await loadHrData()) return;
      showToast(permanent ? 'Data tanpa riwayat berhasil dihapus.' : 'Status lokasi diperbarui.');
    } catch {
      showToast('Perubahan belum terkonfirmasi. Muat ulang dan periksa kembali.', true);
    }
  });
}

function deleteEmployee(id) {
  const row = hrCache.employees.find(e => e.id === id);
  if (!canAccessRow('emp', row) || !window.hrCanAction('deactivate_emp') || !canPermanentlyDelete()) return;
  if (row.status_kerja !== 'NONAKTIF') return showToast('Nonaktifkan karyawan terlebih dahulu.', true);
  confirmMasterAction('employee', row, 'delete');
}

// ===== CSV IMPORT / TEMPLATE =====
function downloadEmpTemplate() {
  var sampleKode = activeLocations()[0]?.kode_lokasi || 'LOC-01';
  var rows = [
    ['nik_ktp', 'no_kk', 'nama_lengkap', 'tanggal_lahir', 'kategori', 'jabatan', 'kode_lokasi', 'no_hp', 'alamat', 'nama_bank', 'no_rekening', 'shift_24_jam', 'no_jkn', 'faskes_tk1', 'no_kpj'],
    ['3515012345670001', '3515019999990001', 'Budi Santoso', '1995-08-17', 'OS', 'Security', sampleKode, '081234567890', 'Jl. Merdeka No 1', 'BRI', '123401000123501', 'YA', '', '', ''],
    ['3515012345670002', '3515019999990002', 'Siti Aminah', '1998-03-25', 'INTERNAL', 'Admin', sampleKode, '081298765432', 'Perum Indah Blok A', 'Mandiri', '1420012345678', 'TIDAK', '0001234567890', 'Puskesmas Setempat', '19001234567']
  ];
  downloadCSV('template_import_karyawan_lengkap.csv', rows);
}

function parseCsvDate(raw) {
  const value = String(raw || '').trim();
  const ymd = value.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
  const dmy = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!ymd && !dmy) return null;
  const [year, month, day] = ymd ? ymd.slice(1) : dmy.slice(1).reverse();
  const iso = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  const date = new Date(iso + 'T00:00:00Z');
  return year !== '0000' && !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

// Pemisah pertama di luar kutipan menentukan format file.
function parseEmployeeCSV(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const rows = [];
  let delim = '', cells = [], field = '', quoted = false, closed = false;
  let line = 1, start = 1;
  for (let i = 0; i <= text.length; i++) {
    const ch = i === text.length ? '\n' : text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else { field += ch; if (ch === '\n') line++; }
      continue;
    }
    if (!delim && (ch === ',' || ch === ';')) delim = ch;
    if (ch === delim || ch === '\n') {
      cells.push(field.trim());
      field = '';
      closed = false;
      if (ch === '\n') {
        if (cells.some(Boolean)) rows.push({ line: start, cells });
        cells = [];
        start = ++line;
      }
    } else if (closed) {
      if (ch.trim()) throw new Error('Karakter setelah kutipan pada baris ' + line);
    } else if (ch === '"') {
      if (field.trim()) throw new Error('Kutipan tidak sesuai pada baris ' + line);
      field = '';
      quoted = true;
    } else {
      field += ch;
    }
  }
  if (quoted) throw new Error('Kutipan belum ditutup pada baris ' + start);
  if (rows.length < 2) throw new Error('File CSV kosong atau tidak berisi data.');
  return rows;
}

function csvEmployeeKey(row) {
  return String(row.x?.id_karyawan || '').trim().toUpperCase() || row.nik;
}

var csvImportState = { rows: [], onlyBad: false, uid: 0, importing: false };

function csvAllowedLocations() {
  return activeLocations().filter(function(l) {
    return l.company_id === activeCompany.id && window.hrIsLocationAllowed(l.id);
  });
}

function csvNormPhone(raw) {
  var d = String(raw || '').replace(/[^\d+]/g, '').replace(/\+/g, '');
  if (!d) return '';
  if (d.indexOf('62') === 0) d = '0' + d.slice(2);
  else if (d.charAt(0) === '8') d = '0' + d;
  return d;
}

const csvLabels = {
  nama_lengkap: 'Nama', jabatan: 'Jabatan', location_id: 'Lokasi', no_hp: 'No. HP',
  no_kk: 'No. KK', nama_bank: 'Nama Bank', no_rekening: 'No. Rekening', alamat: 'Alamat',
  tanggal_lahir: 'Tanggal Lahir', tanggal_masuk: 'Tanggal Masuk', kategori: 'Kategori',
  work_pattern: 'Pola Kerja', status_kerja: 'Status', is_shift_24h: 'Shift 24 Jam'
};

function csvHeader(raw) {
  const key = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  const aliases = {
    nik: 'nik_ktp', nama: 'nama_lengkap', lokasi: 'location_id', kodelokasi: 'location_id',
    penempatan: 'location_id', penempatanutama: 'location_id', tgllahir: 'tanggal_lahir',
    tglmasuk: 'tanggal_masuk', polakerja: 'work_pattern', status: 'status_kerja', shift24jam: 'is_shift_24h'
  };
  if (Object.hasOwn(aliases, key)) return aliases[key];
  return [...Object.keys(csvLabels), 'record_id', 'nik_ktp', 'id_karyawan', 'no_jkn', 'no_kpj', 'faskes_tk1']
    .find(field => field.replaceAll('_', '') === key);
}

function csvNik(value) {
  return String(value || '').trim().replace(/^'/, '').replace(/\s/g, '');
}

// Cache tampilan sudah difilter lokasi. Periksa juga konflik identitas di perusahaan aktif.
async function csvIdentityIndex(access) {
  if (!window.hrCanAccess('emp','export_sensitive')) throw new Error('Impor NIK memerlukan izin data sensitif.');
  const { data } = await employeePages(access.company_id);
  if (!employeeWriteAllowed(access)) throw new Error('Akses berubah.');
  const niks = new Map(), keys = new Set(), records = new Map();
  for (const e of data) {
    if (e.company_id !== access.company_id) continue;
    if (canAccessRow('emp',e)) records.set(e.id,e);
    keys.add(String(e.nik_karyawan || '').trim().toUpperCase());
    const nik = csvNik(e.nik_ktp);
    if (!nik) continue;
    niks.set(nik, niks.has(nik) ? 'NIK tidak unik di database' :
      canAccessRow('emp', e) ? e : 'Di luar akses lokasi');
  }
  return { byId: id => records.get(id), byNik: nik => niks.get(nik), hasKey: key => keys.has(key) };
}

const csvOptions = {
  kategori: ['OS', 'INTERNAL'], work_pattern: ['5_HARI', '6_HARI', 'SHIFT'],
  status_kerja: ['AKTIF', 'NONAKTIF', 'RESIGN', 'HABIS_KONTRAK']
};

function csvPatch(r, errors) {
  const patch = {};
  const values = { ...r.x, nama_lengkap: r.nama.trim(), no_hp: csvNormPhone(r.hp), location_id: r.locId };
  for (const field of Object.keys(csvLabels)) {
    if (!Object.hasOwn(r.x, field) || !values[field]) continue;
    let v = values[field];
    // Master yang diekspor ulang tidak perlu menulis ulang nilai yang sama.
    if (r.x.record_id && r.employee) {
      const old = r.employee[field];
      if (field === 'no_hp' && csvNormPhone(old) === v) continue;
      if (field === 'is_shift_24h' && (old ? 'YA' : 'TIDAK') === v) continue;
      if (old != null && String(old).replace(/\r\n?/g, '\n').trim() === String(v).trim()) continue;
    }
    if (field === 'tanggal_lahir' || field === 'tanggal_masuk') v = parseCsvDate(v);
    if (field === 'no_kk') v = v.replace(/^'/, '').replace(/\s/g, '');
    if (field === 'is_shift_24h') {
      if (/^(YA|YES|TRUE|1|24)$/i.test(v)) v = true;
      else if (/^(TIDAK|NO|FALSE|0)$/i.test(v)) v = false;
      else v = null;
    }
    if (csvOptions[field]) {
      v = v.toUpperCase().replace(/[ -]+/g, '_');
      if (!csvOptions[field].includes(v)) v = null;
    }
    if (field === 'status_kerja' && !window.hrCanAccess('emp', 'deactivate_emp')) errors.push('Tidak ada izin mengubah status');
    if (v == null || v === '' || (field === 'no_kk' && !/^\d+$/.test(v))) errors.push(csvLabels[field] + ' tidak valid');
    else patch[field] = v;
  }
  return patch;
}

function csvValidateAll() {
  const { byNik, hasKey } = csvImportState.index;
  const nikCount = new Map(), keyCount = new Map(), recordCount = new Map();
  for (const r of csvImportState.rows) {
    const key = csvEmployeeKey(r);
    if (r.x.record_id) recordCount.set(r.x.record_id, (recordCount.get(r.x.record_id) || 0) + 1);
    nikCount.set(r.nik, (nikCount.get(r.nik) || 0) + 1);
    keyCount.set(key, (keyCount.get(key) || 0) + 1);
  }
  const locs = new Set(csvAllowedLocations().map(l => l.id));
  for (const r of csvImportState.rows) {
    const er = r.errs = { nama: [], nik: [], hp: [], loc: [] };
    r.warns = { hp: [] };
    const key = csvEmployeeKey(r);
    const record = r.x.record_id && csvImportState.index.byId(r.x.record_id);
    const match = Object.hasOwn(r.x,'record_id') ? record || 'ID ekspor tidak ditemukan' : byNik(r.nik);
    if (recordCount.get(r.x.record_id) > 1) er.nik.push('ID ekspor duplikat');
    if (record && csvNik(record.nik_ktp) !== r.nik) er.nik.push('NIK tidak sesuai dengan ID ekspor');
    r.employee = typeof match === 'object' ? match : null;
    r.patch = csvPatch(r, er.nama);
    if (!record && !/^\d{16}$/.test(r.nik)) er.nik.push('NIK harus 16 digit');
    if (r.nik && nikCount.get(r.nik) > 1) er.nik.push('NIK duplikat di dalam file');
    if (key && keyCount.get(key) > 1) er.nik.push('ID karyawan duplikat');
    if (typeof match === 'string') er.nik.push(match);
    else if (r.employee) {
      if (!canAccessRow('emp', match)) er.nik.push('Di luar akses lokasi');
      if (!csvImportState.update) er.nik.push('NIK sudah terdaftar');
      if (r.x.id_karyawan && key !== String(match.nik_karyawan).trim().toUpperCase()) er.nik.push('ID karyawan tidak sesuai');
      if (!record && !Object.keys(r.patch).length) er.nama.push('Tidak ada kolom yang dapat diperbarui');
    } else {
      if (hasKey(key)) er.nik.push('ID karyawan sudah terdaftar');
      if (!r.patch.nama_lengkap || !r.patch.location_id) {
        if (csvImportState.update) er.nik.push('NIK tidak ditemukan untuk update');
        if (!r.patch.nama_lengkap) er.nama.push('Nama wajib untuk karyawan baru');
        if (!r.locRaw && !r.locId) er.loc.push('Lokasi wajib untuk karyawan baru');
      }
    }
    if (r.locRaw && !r.locId) er.loc.push('Lokasi "' + r.locRaw + '" tidak ditemukan, ambigu, atau di luar akses');
    if (r.locId && !locs.has(r.locId)) er.loc.push('Di luar akses lokasi');
    if ((!record || r.patch.no_hp) && (r.hp || r.hpFixedFrom) && !/^08\d{8,11}$/.test(csvNormPhone(r.hp))) er.hp.push('Format HP tidak valid (10–13 digit)');
    if (r.hpFixedFrom) r.warns.hp.push('Diformat otomatis dari "' + r.hpFixedFrom + '"');
    r.valid = !Object.values(er).some(list => list.length);
  }
}

function csvAction(r) {
  if (!r.valid) return 'Dilewati';
  if (r.employee && !Object.keys(r.patch).length) return 'Tidak berubah';
  const action = r.employee ? 'Perbarui · ' + Object.keys(r.patch).map(k => csvLabels[k]).join(', ') : 'Karyawan Baru';
  return escapeHtml(action) + (r.patch.jabatan ? '<div class="font-normal">' + escapeHtml(r.patch.jabatan) + '</div>' : '');
}

function csvCellBadges(r, f) {
  var out = '';
  (r.errs[f] || []).forEach(function(m) { out += '<span class="block mt-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200 border border-rose-300 dark:border-rose-500/40">' + escapeHtml(m) + '</span>'; });
  if (!(r.errs[f] || []).length) (r.warns[f] || []).forEach(function(m) { out += '<span class="block mt-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200 border border-amber-200 dark:border-amber-500/30">' + escapeHtml(m) + '</span>'; });
  return out;
}

function csvSummaryHtml() {
  var rows = csvImportState.rows;
  var ok = rows.filter(function(r) { return r.valid; }).length;
  var bad = rows.length - ok;
  const updates = rows.filter(r => r.valid && r.employee).length;
  var chip = function(label, n, cls) { return '<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border ' + cls + '">' + label + ' <span class="font-mono tabular-nums">' + n + '</span></span>'; };
  return chip('Total Baris', rows.length, 'bg-slate-100 text-[#0F2942] border-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-700') +
    chip('Akan Diperbarui', updates, 'bg-blue-50 text-blue-800 border-blue-200 dark:bg-blue-500/15 dark:text-blue-200 dark:border-blue-500/30') +
    chip('Karyawan Baru', ok - updates, 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30') +
    chip('Dilewati / Error', bad, 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30');
}

function csvRowHtml(r) {
  var inp = 'w-full min-w-[110px] px-2 py-1.5 text-xs rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#0F2942]';
  var locOpts = !Object.hasOwn(r.x, 'location_id') ? '<option value="">—</option>' :
    '<option value="">-- Pilih lokasi --</option>' + csvAllowedLocations().map(function(l) {
    return '<option value="' + escapeHtml(l.id) + '"' + (r.locId === l.id ? ' selected' : '') + '>' + escapeHtml(l.nama_lokasi) + (l.kode_lokasi ? ' (' + escapeHtml(l.kode_lokasi) + ')' : '') + '</option>';
  }).join('');
  var u = Number(r.uid);
  return '<td class="py-2 px-2 align-top font-mono tabular-nums text-[11px] text-slate-500">' + escapeHtml(r.line) + '</td>' +
    '<td data-csv-action class="py-2 px-2 align-top text-xs font-semibold min-w-[140px]">' + csvAction(r) + '</td>' +
    '<td class="py-2 px-2 align-top"><input ' + (Object.hasOwn(r.x, 'nama_lengkap') ? '' : 'disabled placeholder="—" ') + 'value="' + escapeHtml(r.nama) + '" oninput="csvEdit(' + u + ',\'nama\',this.value)" class="' + inp + '" /><div data-csv-b="nama">' + csvCellBadges(r, 'nama') + '</div></td>' +
    '<td class="py-2 px-2 align-top"><input value="' + escapeHtml(r.nik) + '" inputmode="numeric" oninput="csvEdit(' + u + ',\'nik\',this.value)" class="' + inp + ' font-mono tabular-nums" /><div data-csv-b="nik">' + csvCellBadges(r, 'nik') + '</div></td>' +
    '<td class="py-2 px-2 align-top"><input ' + (Object.hasOwn(r.x, 'no_hp') ? '' : 'disabled placeholder="—" ') + 'value="' + escapeHtml(r.hp) + '" inputmode="tel" oninput="csvEdit(' + u + ',\'hp\',this.value)" onchange="csvEditCommit(' + u + ',\'hp\',this)" class="' + inp + ' font-mono tabular-nums" /><div data-csv-b="hp">' + csvCellBadges(r, 'hp') + '</div></td>' +
    '<td class="py-2 px-2 align-top"><select ' + (Object.hasOwn(r.x, 'location_id') ? '' : 'disabled placeholder="—" ') + 'onchange="csvEdit(' + u + ',\'locId\',this.value)" class="' + inp + '">' + locOpts + '</select><div data-csv-b="loc">' + csvCellBadges(r, 'loc') + '</div></td>' +
    '<td class="py-2 px-2 align-top text-right"><button type="button" onclick="csvDelRow(' + u + ')" title="Hapus baris" class="px-2 py-1 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">✕</button></td>';
}

function csvRowClass(r) {
  return r.valid ? '' : 'bg-rose-50/70 dark:bg-rose-950/25';
}

function csvRenderPreview() {
  var box = document.getElementById('import-preview');
  if (!box) return;
  var rows = csvImportState.rows;
  if (!rows.length) { box.innerHTML = ''; return; }
  csvValidateAll();
  var shown = rows.filter(function(r) { return !csvImportState.onlyBad || !r.valid; });
  var body = shown.map(function(r) { return '<tr id="csv-row-' + escapeHtml(r.uid) + '" class="' + csvRowClass(r) + '">' + csvRowHtml(r) + '</tr>'; }).join('');
  if (!shown.length) body = '<tr><td colspan="7" class="py-6 text-center text-xs text-slate-500">Tidak ada baris bermasalah. 🎉</td></tr>';
  var ok = rows.filter(function(r) { return r.valid; }).length;
  box.innerHTML =
    '<div class="space-y-3">' +
      '<div class="flex flex-wrap items-center justify-between gap-2.5">' +
        '<div id="csv-summary" class="flex flex-wrap items-center gap-2">' + csvSummaryHtml() + '</div>' +
        '<label class="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer text-[#0F2942] dark:text-slate-200"><input type="checkbox" ' + (csvImportState.onlyBad ? 'checked' : '') + ' onchange="csvToggleBad(this.checked)" class="rounded border-slate-300" /> Tampilkan Hanya yang Bermasalah</label>' +
      '</div>' +
      '<div class="rounded-xl border border-slate-200 dark:border-slate-800 overflow-auto max-h-[46vh]">' +
        '<table class="w-full text-left border-collapse text-sm"><thead class="sticky top-0 z-10"><tr class="bg-[#F7F9FC] dark:bg-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300"><th class="py-2.5 px-2 w-10">#</th><th class="py-2.5 px-2">Aksi / Kolom</th><th class="py-2.5 px-2">Nama Lengkap</th><th class="py-2.5 px-2">NIK (16 digit)</th><th class="py-2.5 px-2">No. HP</th><th class="py-2.5 px-2">Lokasi</th><th class="py-2.5 px-2"></th></tr></thead>' +
        '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' + body + '</tbody></table>' +
      '</div>' +
      '<div class="flex items-center justify-end gap-2 pt-1">' +
        '<button type="button" id="btn-import-csv" onclick="csvCommit()" ' + (ok ? '' : 'disabled ') + 'class="px-5 py-2 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed">Import ' + ok + ' Data Valid</button>' +
      '</div>' +
    '</div>';
}

function csvRefreshStatus() {
  csvValidateAll();
  csvImportState.rows.forEach(function(r) {
    var tr = document.getElementById('csv-row-' + r.uid);
    if (!tr) return;
    tr.className = csvRowClass(r);
    tr.querySelector('[data-csv-action]').innerHTML = csvAction(r);
    ['nama', 'nik', 'hp', 'loc'].forEach(function(f) {
      var d = tr.querySelector('[data-csv-b="' + f + '"]');
      if (d) d.innerHTML = csvCellBadges(r, f);
    });
  });
  var sum = document.getElementById('csv-summary');
  if (sum) sum.innerHTML = csvSummaryHtml();
  var ok = csvImportState.rows.filter(function(r) { return r.valid; }).length;
  var btn = document.getElementById('btn-import-csv');
  if (btn && !csvImportState.importing) { btn.textContent = 'Import ' + ok + ' Data Valid'; btn.disabled = !ok; }
}

function csvFindRow(uid) {
  return csvImportState.rows.filter(function(r) { return r.uid === uid; })[0];
}

function csvEdit(uid, field, val) {
  var r = csvFindRow(uid);
  if (!r) return;
  if (field === 'nik') r.nik = csvNik(val);
  else if (field === 'hp') { r.hp = String(val || '').trim(); r.hpFixedFrom = ''; }
  else if (field === 'locId') { r.locId = val || ''; r.locRaw = ''; }
  else r.nama = val;
  csvRefreshStatus();
  if (field === 'locId' && csvImportState.onlyBad) csvRenderPreview();
}

function csvEditCommit(uid, field, el) {
  var r = csvFindRow(uid);
  if (!r) return;
  if (field === 'hp') {
    var n = csvNormPhone(r.hp);
    if (n !== r.hp) { r.hpFixedFrom = r.hp; r.hp = n; if (el) el.value = n; }
  }
  csvRefreshStatus();
  if (csvImportState.onlyBad) csvRenderPreview();
}

function csvDelRow(uid) {
  csvImportState.rows = csvImportState.rows.filter(function(r) { return r.uid !== uid; });
  csvRenderPreview();
}

function csvToggleBad(on) {
  csvImportState.onlyBad = !!on;
  csvRenderPreview();
}

function importEmpCSV() {
  const access = csvImportState.access;
  if (!employeeWriteAllowed(access)) return;
  if (csvImportState.importing) return;
  if (!hasFeature('people_import_csv')) { showToast('Fitur Import CSV belum aktif.', true); return; }
  var fileEl = document.getElementById('csv-file');
  var file = fileEl && fileEl.files[0];
  var st = document.getElementById('import-status');
  csvImportState.rows = [];
  csvRenderPreview();
  if (!file) { st.className = 'text-xs font-semibold mt-2 text-rose-600'; st.textContent = 'Pilih file CSV terlebih dahulu.'; return; }
  st.className = 'text-xs font-semibold mt-2 text-blue-600'; st.textContent = 'Membaca & memvalidasi file CSV...';

  var reader = new FileReader();
  function failed(message) {
    if (!fileEl.isConnected || fileEl.files[0] !== file) return;
    st.className = 'text-xs font-semibold mt-2 text-rose-600';
    st.textContent = message;
  }
  reader.onerror = reader.onabort = () => failed('File CSV tidak dapat dibaca.');
  reader.onload = async function(e) {
    if (!fileEl.isConnected || fileEl.files[0] !== file || !employeeWriteAllowed(access)) return;
    let rows;
    try {
      rows = csvReadRows(e.target.result);
      const index = await csvIdentityIndex(access);
      if (!fileEl.isConnected || fileEl.files[0] !== file) return;
      csvImportState.index = index;
    } catch (err) {
      failed(err.message);
      return;
    }
    csvImportState.rows = rows;
    csvImportState.onlyBad = false;
    st.className = 'text-xs font-semibold mt-2 text-slate-600 dark:text-slate-300';
    st.textContent = 'Periksa hasil validasi di bawah. Perbaiki sel yang bermasalah langsung di tabel, lalu klik Import.';
    csvRenderPreview();
  };
  reader.readAsText(file);
}

function csvReadRows(text) {
  const [head, ...lines] = parseEmployeeCSV(text);
  const headers = head.cells.map(csvHeader);
  const known = headers.filter(Boolean);
  if (!known.includes('nik_ktp') || !known.some(h => Object.hasOwn(csvLabels, h))) {
    throw new Error('Sertakan NIK dan minimal satu kolom biodata, misalnya Jabatan.');
  }
  if (new Set(known).size !== known.length) throw new Error('Ada kolom CSV yang berulang.');
  const locations = new Map();
  for (const loc of csvAllowedLocations()) {
    for (const value of [loc.kode_lokasi, loc.nama_lokasi]) {
      if (!value) continue;
      const key = value.trim().toUpperCase();
      locations.set(key, locations.has(key) && locations.get(key) !== loc.id ? '' : loc.id);
    }
  }
  return lines.map(({ line, cells }) => {
    if (cells.length > headers.length) throw new Error('Kolom berlebih pada baris ' + line);
    const x = {};
    headers.forEach((h,i) => {
      if (h) x[h] = (cells[i] || '').replace(/^'(?=[\s\u0000-\u001f]*[\d=+@'-]|[\t\r\n])/,'');
    });
    const locRaw = x.location_id || '';
    const hp = csvNormPhone(x.no_hp);
    return {
      uid: ++csvImportState.uid, line, x, nik: csvNik(x.nik_ktp), nama: x.nama_lengkap || '',
      hp, hpFixedFrom: hp !== x.no_hp ? x.no_hp || '' : '',
      locRaw, locId: locations.get(locRaw.toUpperCase()) || ''
    };
  });
}

function csvPlan() {
  return JSON.stringify(csvImportState.rows.map(r => r.valid ? [r.employee?.id, r.nik, r.patch] : null));
}

async function csvCommit() {
  const state = csvImportState, access = state.access;
  const allowed = () => employeeWriteAllowed(access) && hasFeature('people_import_csv');
  if (state.importing || !allowed() || !state.rows.length) return;
  const file = document.getElementById('csv-file');
  const st = document.getElementById('import-status');
  const btn = document.getElementById('btn-import-csv');
  const controls = document.querySelectorAll('#csv-file, #csv-update, #import-preview :enabled');
  const plan = csvPlan();
  const valid = state.rows.filter(r => r.valid && (!r.employee || Object.keys(r.patch).length));
  if (!valid.length) return showToast('Tidak ada perubahan yang perlu disimpan.');
  state.importing = true;
  controls.forEach(el => el.disabled = true);
  let updated = 0, inserted = 0, bpjsOk = 0, failure = '';
  const skipped = state.rows.length - valid.length;
  try {
    state.index = await csvIdentityIndex(access);
    csvValidateAll();
    if (plan !== csvPlan()) throw new Error('Data berubah. Periksa kembali pratinjau sebelum menyimpan.');
    const updates = valid.filter(r => r.employee);
    const additions = valid.filter(r => !r.employee);
    const progress = () => {
      if (!allowed()) throw new Error('Akses berubah.');
      btn.textContent = 'Menyimpan ' + (updated + inserted) + '/' + valid.length + ' karyawan…';
    };
    // PATCH terpisah agar kolom yang tidak ada tidak pernah dikirim sebagai null.
    for (let i = 0; i < updates.length; i += 6) {
      progress();
      const results = await Promise.allSettled(updates.slice(i, i + 6).map(async r => {
        const e = r.employee;
        if (!canAccessRow('emp', e) || (r.patch.location_id && !window.hrIsLocationAllowed(r.patch.location_id)) ||
            (r.patch.status_kerja && !window.hrCanAccess('emp', 'deactivate_emp'))) throw new Error('Akses berubah.');
        const query = sb.from('hris_employees').update(r.patch).eq('company_id', access.company_id)
          .eq('id', e.id);
        if (e.nik_ktp == null) query.is('nik_ktp',null);
        else query.eq('nik_ktp',e.nik_ktp);
        if (e.location_id) query.eq('location_id', e.location_id);
        else query.is('location_id', null);
        if (checkedRows(await query.select('id')).length !== 1) throw new Error('Data berubah pada baris ' + r.line);
        updated++;
      }));
      const error = results.find(result => result.status === 'rejected');
      if (error) throw error.reason;
    }
    // Batasi waktu per permintaan karena server menjalankan bcrypt untuk setiap karyawan baru.
    const insertBatchSize = 25;
    for (let i = 0; i < additions.length; i += insertBatchSize) {
      progress();
      const chunk = additions.slice(i, i + insertBatchSize);
      const payload = chunk.map(r => {
        if (!window.hrIsLocationAllowed(r.locId) || (r.patch.status_kerja && !window.hrCanAccess('emp','deactivate_emp'))) {
          throw new Error('Akses berubah.');
        }
        return { company_id:access.company_id, nik_karyawan:csvEmployeeKey(r), nik_ktp:r.nik,
          no_jkn:r.x.no_jkn || null, no_kpj:r.x.no_kpj || null, faskes_tk1:r.x.faskes_tk1 || null,
          kategori:'OS', is_shift_24h:false, ...r.patch };
      });
      const {data,error} = await sb.rpc('hr_import_employees',{p_company_id:access.company_id,p_rows:payload});
      if (error || !data?.ok || data.count !== chunk.length) throw new Error('Impor karyawan dan BPJS belum terkonfirmasi. Muat ulang sebelum mengulang.');
      inserted += data.count;
      bpjsOk += data.count;
      progress();
    }
  } catch (err) {
    failure = err.message || 'Koneksi terganggu';
  } finally {
    if (allowed() && (updated || inserted)) {
      window.hrLogAudit?.('KARYAWAN', 'IMPORT_CSV', 'Import CSV', { updated, inserted, bpjsOk, skipped });
      if (!await loadHrData()) failure += ' Muat ulang daftar karyawan.';
    }
    state.importing = false;
    controls.forEach(el => el.disabled = false);
  }
  if (!allowed()) return;
  const summary = 'Diperbarui ' + updated + ' • Baru ' + inserted + ' • BPJS baru ' + bpjsOk +
    ' • Dilewati ' + skipped + ' • Belum tersimpan ' + (valid.length - updated - inserted);
  showToast(summary + (failure ? '. ' + failure : '') + (inserted ? '. ' + initialPinGuide : ''), !!failure);
  if (!file.isConnected) { state.index = null; state.rows = []; return; }
  if (failure) {
    st.className = 'text-xs font-semibold mt-2 text-rose-600';
    st.textContent = summary + '. ' + failure;
    if (inserted || updated) {
      state.index = null;
      state.rows = [];
      file.value = '';
    }
    csvRenderPreview();
    return;
  }
  state.index = null;
  state.rows = [];
  closeModal();
}

// ===== 06 / LOKASI PENEMPATAN =====
function canManageLocations(id) {
  return window.hrCanAccess('loc') && window.hrGetAllowedLocationIds() === null &&
    (id === undefined || hrCache.locations.some(l => l.id === id && l.company_id === activeCompany.id));
}

function locationActions(l) {
  if (!canManageLocations() || l.company_id !== activeCompany.id) return '';
  const id = escapeHandlerString(l.id);
  const inactive = l.is_active === false;
  const cls = 'px-2 py-1 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800';
  const edit = '<button type="button" onclick="openLocModal(\'' + id + '\')" class="' + cls + '">Edit</button>';
  const toggle = '<button type="button" onclick="toggleLocationActive(\'' + id + '\')" class="' + cls + '">' +
    (inactive ? 'Aktifkan kembali' : 'Nonaktifkan') + '</button>';
  const remove = inactive && canPermanentlyDelete()
    ? '<button type="button" onclick="deleteLocation(\'' + id + '\')" class="' + cls + ' text-rose-700 dark:text-rose-300">Hapus permanen</button>' : '';
  return edit + ' ' + toggle + ' ' + remove;
}

function hasInactiveAssignment(main, extra) {
  return hrCache.locations.some(l => l.is_active === false &&
    (main === l.id || (Array.isArray(extra) && extra.includes(l.id))));
}

function activeLocations() {
  return hrCache.locations.filter(l => l.is_active !== false);
}

function locationGeometry(lat, lng, radius) {
  const decimal = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
  if (![lat, lng, radius].every(v => decimal.test(String(v).trim()))) return null;
  const latitude = Number(lat), longitude = Number(lng), radius_meter = Number(radius);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180 ||
      !Number.isInteger(radius_meter) || radius_meter < 10 || radius_meter > 50000) return null;
  return { latitude, longitude, radius_meter };
}

function readLocationForm(prefix) {
  const field = name => document.getElementById(prefix + name).value.trim();
  const geometry = locationGeometry(field('lat'), field('lng'), field('rad'));
  if (!geometry) {
    showToast('Latitude harus −90 hingga 90, longitude −180 hingga 180, dan radius 10–50.000 meter bulat.', true);
    return null;
  }
  if (!field('kode') || !field('nama') || !field('kota')) {
    showToast('Lengkapi kode, nama dan kota lokasi.', true);
    return null;
  }
  return { kode_lokasi: field('kode').toUpperCase(), nama_lokasi: field('nama'), kota: field('kota'), ...geometry };
}

function renderLocations() {
  const option = l => '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
  const fLoc = document.getElementById('f-loc');
  if (fLoc) fLoc.innerHTML = '<option value="">-- Pilih Lokasi --</option>' + activeLocations().map(option).join('');
  // Lokasi lama tetap dapat dipakai untuk menelusuri riwayat.
  const opts = hrCache.locations.map(option).join('');
  ['filter-pres-loc', 'filter-recap-loc', 'filter-bpjs-loc', 'filter-emp-loc'].forEach(function(id) {
    var el = document.getElementById(id);
    if (!el) return;
    var cur = el.value;
    el.innerHTML = '<option value="">Semua Lokasi</option>' + opts;
    el.value = cur;
  });
  var html = '';
  hrCache.locations.forEach(function(l) {
    var hasCoord = l.latitude != null && l.longitude != null;
    var coordHtml = hasCoord
      ? '<a href="https://www.google.com/maps?q=' + encodeURIComponent(l.latitude + ',' + l.longitude) + '" target="_blank" rel="noopener noreferrer" class="font-mono tabular-nums text-xs text-slate-600 dark:text-slate-300 hover:text-[#1D5BD6] dark:hover:text-blue-400 hover:underline">' + escapeHtml(l.latitude) + ', ' + escapeHtml(l.longitude) + ' ↗</a>'
      : '<span class="text-slate-400">—</span>';
    html += '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs font-bold text-[#0F2942] dark:text-white">' + escapeHtml(l.kode_lokasi) + '</td>' +
      '<td class="py-3 px-4 font-semibold text-[#0F2942] dark:text-white">' + escapeHtml(l.nama_lokasi) +
        (l.is_active === false ? ' <span class="text-xs text-slate-500 dark:text-slate-400">(Nonaktif)</span>' : '') + '</td>' +
      '<td class="py-3 px-4 text-slate-600 dark:text-slate-300">' + escapeHtml(l.kota) + '</td>' +
      '<td class="py-3 px-4 whitespace-nowrap">' + coordHtml + '</td>' +
      '<td class="py-3 px-4 font-mono tabular-nums text-xs">' + escapeHtml(l.radius_meter) + ' m</td>' +
      '<td class="py-3 px-4 text-right whitespace-nowrap">' + locationActions(l) + '</td></tr>';
  });
  var emptyLocHtml = (typeof window.hrEmptyStateHtml === 'function')
    ? window.hrEmptyStateHtml({
        colspan: 6,
        title: 'Belum ada lokasi penempatan',
        description: 'Klik tombol "+ Tambah Lokasi" di kanan atas untuk mendaftarkan titik koordinat geofencing.'
      })
    : '<tr><td colspan="6" class="py-8 px-4 text-center text-slate-400">Belum ada lokasi.</td></tr>';
  document.getElementById('loc-body').innerHTML = html || emptyLocHtml;
}

function openAddLocModal() {
  if (!canManageLocations()) return;
  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
      '<div>' +
        '<h3 class="text-base font-bold text-[#0F2942] dark:text-white">Tambah Lokasi Penempatan</h3>' +
        '<p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Daftarkan titik koordinat &amp; radius geofencing untuk presensi karyawan.</p>' +
      '</div>' +
      '<button type="button" onclick="closeModal()" class="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">✕</button>' +
    '</div>' +
    '<form onsubmit="addLocation(event)" class="space-y-4">' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div><label class="' + LBL_CLS + '">Kode Lokasi</label><input id="l-kode" required placeholder="Contoh: SBY-01" class="' + INP_CLS + ' font-mono uppercase" /></div>' +
        '<div><label class="' + LBL_CLS + '">Nama Lokasi</label><input id="l-nama" required placeholder="Contoh: Kantor Pusat" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Kota</label><input id="l-kota" required placeholder="Contoh: Surabaya" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Radius (Meter)</label><input id="l-rad" type="number" min="10" max="50000" value="100" required class="' + INP_CLS + ' font-mono tabular-nums" /></div>' +
        '<div><label class="' + LBL_CLS + '">Latitude</label><input id="l-lat" type="number" min="-90" max="90" step="any" required placeholder="-7.257472" class="' + INP_CLS + ' font-mono tabular-nums" /></div>' +
        '<div><label class="' + LBL_CLS + '">Longitude</label><input id="l-lng" type="number" min="-180" max="180" step="any" required placeholder="112.752088" class="' + INP_CLS + ' font-mono tabular-nums" /></div>' +
      '</div>' +
      '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">Batal</button>' +
        '<button type="submit" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Lokasi</button>' +
      '</div>' +
    '</form>'
  );
}

function addLocation(e) {
  e.preventDefault();
  if (!canManageLocations()) return;
  const fields = readLocationForm('l-');
  if (!fields) return;
  sb.from('hris_locations').insert([{ company_id: activeCompany.id, ...fields }]).then(function(r) {
    if (r.error) showToast(r.error.message, true);
    else { e.target.reset(); closeModal(); loadHrData(); showToast('Lokasi ditambahkan'); }
  });
}

function openLocModal(locId) {
  if (!canManageLocations(locId)) return;
  var l = hrCache.locations.find(function(x) { return x.id === locId; });
  if (!l) return;
  openModal(
    '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800"><h3 class="text-base font-bold">Edit Lokasi Penempatan</h3><button onclick="closeModal()" class="p-1 text-slate-400">✕</button></div>' +
    '<form onsubmit="saveLocModal(event,\'' + escapeHandlerString(l.id) + '\')" class="space-y-4">' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div><label class="' + LBL_CLS + '">Kode Lokasi</label><input id="ml-kode" value="' + escapeHtml(l.kode_lokasi || '') + '" required class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Nama Lokasi</label><input id="ml-nama" value="' + escapeHtml(l.nama_lokasi || '') + '" required class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Kota</label><input id="ml-kota" value="' + escapeHtml(l.kota || '') + '" required class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Radius (Meter)</label><input id="ml-rad" type="number" min="10" max="50000" value="' + escapeHtml(l.radius_meter || 100) + '" required class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Latitude</label><input id="ml-lat" type="number" min="-90" max="90" step="any" value="' + escapeHtml(l.latitude) + '" required class="' + INP_CLS + ' font-mono" /></div>' +
        '<div><label class="' + LBL_CLS + '">Longitude</label><input id="ml-lng" type="number" min="-180" max="180" step="any" value="' + escapeHtml(l.longitude) + '" required class="' + INP_CLS + ' font-mono" /></div>' +
      '</div>' +
      '<div class="flex justify-end gap-2 pt-2"><button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button><button type="submit" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Lokasi</button></div>' +
    '</form>'
  );
}

function saveLocModal(ev, id) {
  ev.preventDefault();
  if (!canManageLocations(id)) return;
  const fields = readLocationForm('ml-');
  if (!fields) return;
  sb.from('hris_locations').update(fields).eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
    if (r.error) showToast(r.error.message, true);
    else { closeModal(); loadHrData(); showToast('Lokasi diperbarui'); }
  });
}

function toggleLocationActive(id) {
  if (!canManageLocations(id)) return;
  const row = hrCache.locations.find(l => l.id === id);
  confirmMasterAction('location', row, row.is_active === false ? 'activate' : 'deactivate');
}

function deleteLocation(id) {
  if (!canManageLocations(id) || !canPermanentlyDelete()) return;
  const row = hrCache.locations.find(l => l.id === id);
  if (row.is_active !== false) return showToast('Nonaktifkan lokasi terlebih dahulu.', true);
  confirmMasterAction('location', row, 'delete');
}

// ===== 07 / PENGATURAN & EXPORTS =====
function exportAttendanceCSV() {
  if (!window.hrCanAccess('pres', 'export_sensitive')) { showToast('Anda tidak memiliki izin export data sensitif.', true); return; }
  var tgl = document.getElementById('filter-date').value, locId = document.getElementById('filter-pres-loc').value;
  if (hrCache.attendanceLoadedDate !== tgl) return showToast('Tunggu presensi selesai dimuat.', true);
  var rows = [['Tanggal', 'NIK', 'Nama', 'Lokasi Aktual', 'Masuk', 'Pulang', 'Status', 'Wajah Masuk', 'Wajah Pulang', 'Keterangan', 'Foto Masuk', 'Foto Pulang']];
  hrCache.attendance.filter(function(a) { var al = a.location_id || (a.hris_employees && a.hris_employees.location_id); return canAccessRow('pres', a) && (!locId || al === locId); }).forEach(function(a) {
    var e = a.hris_employees || {}, l = (a.hris_locations && a.hris_locations.nama_lokasi) ? a.hris_locations.nama_lokasi : (e.hris_locations ? e.hris_locations.nama_lokasi : '-');
    rows.push([tgl, e.nik_karyawan, e.nama_lengkap, l, formatTimeWIB(a.jam_masuk), formatTimeWIB(a.jam_pulang), a.status, a.face_status_masuk || a.face_status || '-', a.face_status_pulang || '-', a.keterangan || '', a.foto_masuk_url, a.foto_pulang_url]);
  });
  downloadCSV('presensi_harian_' + tgl + '.csv', rows);
  if (typeof window.hrLogAudit === 'function') window.hrLogAudit('PRESENSI', 'EXPORT_DAILY_CSV', 'Tanggal ' + tgl, { rows: rows.length - 1 });
  showToast('CSV Harian diunduh');
}

function exportMonthlyCSV() {
  if (!window.hrCanAccess('pres', 'export_sensitive')) { showToast('Anda tidak memiliki izin export data sensitif.', true); return; }
  var ym = document.getElementById('filter-month').value;
  if (!monthlyReady(ym)) return showToast('Tunggu rekap selesai dimuat.', true);
  var rows = [['Bulan', 'NIK KTP', 'Nama Karyawan', 'Lokasi Utama', 'Hadir', 'Dinas Luar', 'Izin', 'Cuti', 'Sakit', 'Alpa', 'Lupa Pulang', 'Total Masuk']];
  hrCache.monthlySummary.filter(row => canAccessRow('pres', row)).forEach(function(r) { rows.push([ym, r.nik, r.nama, r.loc, r.hadir, r.dl, r.izin, r.cuti, r.sakit, r.alpa, r.lupa, r.total]); });
  downloadCSV('rekap_presensi_' + ym + '.csv', rows);
  if (typeof window.hrLogAudit === 'function') window.hrLogAudit('PRESENSI', 'EXPORT_MONTHLY_CSV', 'Periode ' + ym, { rows: rows.length - 1 });
  showToast('Ringkasan CSV diunduh');
}

function exportBpjsCSV() {
  if (!window.hrCanAccess('bpjs', 'export_sensitive')) { showToast('Anda tidak memiliki izin export data sensitif.', true); return; }
  var rows = [['NIK KTP', 'No KK', 'Nama', 'Status Kerja', 'No JKN', 'Faskes Tk1', 'Status JKN', 'No KPJ', 'Status KPJ', 'Tanggungan', 'Catatan HR']];
  hrCache.bpjs.filter(function(row) { return canAccessRow('bpjs', row); }).forEach(function(b) { var e = b.hris_employees || {}; rows.push([e.nik_ktp, e.no_kk, e.nama_lengkap, e.status_kerja, b.no_jkn, b.faskes_tk1, b.status_jkn, b.no_kpj, b.status_kpj, b.jumlah_tanggungan, b.catatan_hr]); });
  downloadCSV('kontrol_bpjs_' + getTodayWIB() + '.csv', rows);
  if (typeof window.hrLogAudit === 'function') window.hrLogAudit('KARYAWAN', 'EXPORT_BPJS_CSV', 'Data BPJS', { rows: rows.length - 1 });
  showToast('CSV BPJS diunduh');
}

function exportMasterEmpCSV() {
  if (!window.hrCanAccess('emp', 'export_sensitive')) { showToast('Anda tidak memiliki izin export data sensitif.', true); return; }
  const locations = new Map(hrCache.locations.map(l=>[l.id,l]));
  const rows = [['record_id','id_karyawan','nik_ktp','no_kk','nama_lengkap','tanggal_lahir','kategori',
    'jabatan','kode_lokasi','shift_24_jam','no_hp','alamat','nama_bank','no_rekening','tanggal_masuk','status_kerja','work_pattern']];
  for (const e of hrCache.employees.filter(row=>canAccessRow('emp',row))) {
    const loc = locations.get(e.location_id);
    rows.push([e.id,e.nik_karyawan,e.nik_ktp,e.no_kk,e.nama_lengkap,e.tanggal_lahir,e.kategori,e.jabatan,
      loc?.kode_lokasi || loc?.nama_lokasi,e.is_shift_24h ? 'YA' : 'TIDAK',e.no_hp,e.alamat,e.nama_bank,
      e.no_rekening,e.tanggal_masuk,e.status_kerja,e.work_pattern]);
  }
  downloadCSV('master_karyawan_' + getTodayWIB() + '.csv', rows);
  if (typeof window.hrLogAudit === 'function') window.hrLogAudit('KARYAWAN', 'EXPORT_MASTER_CSV', 'Master Biodata Karyawan', { rows: rows.length - 1 });
  showToast('Biodata CSV diunduh');
}

// =============================================================================
// MANAJEMEN LINK MONITORING KEHADIRAN LIVE (os_monitoring_links)
// =============================================================================
var _monLinksCache = [];
var _monKorlaps = new Map();
var _monEditingId = null;

function getMonitorBaseUrl() {
  return window.location.origin;
}

function buildMonitorPublicUrl(token) {
  return getMonitorBaseUrl() + '/monitor?token=' + encodeURIComponent(token || '');
}

function canManageMonitoring() {
  return window.hrCanAccess('pres', 'export_sensitive');
}

function getScopedMonitorLocations() {
  if (!canManageMonitoring()) return [];
  return hrCache.locations.filter(function(loc) {
    return loc.company_id === activeCompany.id && window.hrIsLocationAllowed(loc.id);
  });
}

function canManageMonitorLink(link) {
  if (!canManageMonitoring() || !link || link.company_id !== activeCompany.id) return false;
  if (link.scope_type === 'korlap') {
    return !window.hrGetAllowedLocationIds() && Array.isArray(link.korlap_ids) && link.korlap_ids.length > 0;
  }
  var ids = link.location_ids;
  var allowed = new Set(getScopedMonitorLocations().map(function(loc) { return loc.id; }));
  return Array.isArray(ids) && ids.length > 0 && ids.every(function(id) { return allowed.has(id); });
}

function monitorLinkById(id) {
  return _monLinksCache.find(function(link) { return link.id === id && canManageMonitorLink(link); });
}

function notifyMonitorError(msg) {
  var text = msg || 'Terjadi kesalahan saat memproses Link Monitoring.';
  if (typeof window.hrToast === 'function') {
    window.hrToast(text, 'error');
  } else if (typeof showToast === 'function') {
    showToast(text, true);
  }
}

function openMonitoringLinksModal() {
  try {
    if (!canManageMonitoring()) {
      notifyMonitorError('Anda tidak memiliki izin membagikan data presensi.');
      return;
    }
    _monLinksCache = [];
    _monKorlaps.clear();
    _monEditingId = null;
    // Buka modal segera dengan state loading sebelum memanggil query Supabase
    renderMonitoringLinksModalShell();

    if (!activeCompany || !activeCompany.id) {
      var errMsg = 'Perusahaan aktif belum dimuat. Mohon tunggu sebentar atau muat ulang halaman.';
      var el = document.getElementById('mon-link-list');
      if (el) {
        el.innerHTML = '<div class="p-4 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-xs font-semibold text-amber-800 dark:text-amber-200">' + escapeHtml(errMsg) + '</div>';
      }
      notifyMonitorError(errMsg);
      return;
    }

    loadMonitoringLinksList();
  } catch (err) {
    notifyMonitorError('Gagal membuka modal Link Monitoring: ' + (err && err.message ? err.message : String(err)));
  }
}

function renderMonitoringLinksModalShell() {
  var html =
    '<div class="space-y-5">' +
      '<div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">' +
        '<div>' +
          '<div class="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 mb-1">' +
            '<span class="w-2 h-2 rounded-full bg-emerald-500"></span>' +
            '<span>Monitoring Kehadiran Mandiri</span>' +
          '</div>' +
          '<h3 class="text-lg font-extrabold tracking-tight text-[#0F2942] dark:text-white">Kelola Link Monitoring Live</h3>' +
          '<p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Buat tautan khusus (tanpa login) untuk Korlap atau Pejabat Lokasi memantau kehadiran tim OS lintas satu atau banyak lokasi.</p>' +
        '</div>' +
        '<button type="button" onclick="closeModal()" aria-label="Tutup modal" class="w-8 h-8 rounded-xl inline-flex items-center justify-center text-slate-500 hover:text-[#0F2942] dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0 font-bold text-lg">×</button>' +
      '</div>' +
      '<div id="mon-link-form-wrap"></div>' +
      '<div class="space-y-2.5">' +
        '<div class="flex items-center justify-between gap-2">' +
          '<h4 class="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">Daftar Link Monitoring</h4>' +
          '<button type="button" id="mon-create" disabled onclick="window.openMonitorLinkForm(null)" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">+ Buat Link Baru</button>' +
        '</div>' +
        '<div id="mon-link-list" class="space-y-2.5">' +
          '<div class="p-6 text-center text-xs text-slate-500 dark:text-slate-400 bg-[#F7F9FC] dark:bg-slate-800/50 rounded-xl border border-slate-200 dark:border-slate-800">' +
            '<div class="w-6 h-6 mx-auto mb-2 rounded-full border-2 border-slate-300 dark:border-slate-700 border-t-[#0F2942] animate-spin"></div>' +
            '<span>Memuat daftar link monitoring...</span>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';
  openModal(html);
}

function loadMonitoringLinksList() {
  if (!canManageMonitoring()) return;
  try {
    var cid = activeCompany.id;
    Promise.all([
      hrPages(() => hrScopeQuery(hrSelect('os_monitoring_links', 'id,company_id,label,role_type,location_ids,token,is_active,expires_at,created_at,scope_type,korlap_ids').eq('company_id', cid), 'location_ids').order('created_at', { ascending: false })),
      window.hrGetAllowedLocationIds() ? null : hrPages(() => sb.rpc('os_monitor_korlap_options', { p_company_id: cid }, {count:'exact'}))
    ]).then(function(results) {
        if (activeCompany.id !== cid || !canManageMonitoring()) return;
        var res = results[0];
        var options = results[1];
        _monKorlaps = new Map(((options && options.data) || []).map(function(k) { return [k.id, k]; }));
        if (options && options.error) notifyMonitorError('Gagal memuat Korlap. Periksa migrasi monitoring Per Korlap.');
        var create = document.getElementById('mon-create');
        if (create) create.disabled = false;
        if (res && res.error) {
          var errMsg = res.error.message || 'Gagal memuat tabel os_monitoring_links.';
          var elErr = document.getElementById('mon-link-list');
          if (elErr) {
            elErr.innerHTML = '<div class="p-4 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs font-semibold text-rose-700 dark:text-rose-300">' +
              'Gagal memuat data: ' + escapeHtml(errMsg) +
              '<div class="mt-1 font-normal opacity-85">Pastikan migrasi <code>sql/standalone_monitoring_links.sql</code> sudah dijalankan di Supabase.</div>' +
            '</div>';
          }
          notifyMonitorError('Gagal memuat Link Monitoring: ' + errMsg);
          return;
        }
        var rows = (res && res.data) || [];
        _monLinksCache = rows.filter(canManageMonitorLink);
        renderMonitoringLinksList();
      })
      .catch(function(err) {
        var errMsg = (err && err.message) ? err.message : 'Koneksi ke Supabase bermasalah.';
        var elErr = document.getElementById('mon-link-list');
        if (elErr) {
          elErr.innerHTML = '<div class="p-4 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs font-semibold text-rose-700 dark:text-rose-300">' +
            'Gagal memuat data: ' + escapeHtml(errMsg) +
          '</div>';
        }
        notifyMonitorError('Gagal memuat Link Monitoring: ' + errMsg);
      });
  } catch (err) {
    var errMsg = (err && err.message) ? err.message : String(err);
    var elErr = document.getElementById('mon-link-list');
    if (elErr) {
      elErr.innerHTML = '<div class="p-4 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs font-semibold text-rose-700 dark:text-rose-300">' +
        'Gagal memuat data: ' + escapeHtml(errMsg) +
      '</div>';
    }
    notifyMonitorError('Gagal memuat Link Monitoring: ' + errMsg);
  }
}

function renderMonitoringLinksList() {
  if (!canManageMonitoring()) return;
  var wrap = document.getElementById('mon-link-list');
  if (!wrap) return;

  if (!_monLinksCache.length) {
    wrap.innerHTML =
      '<div class="p-6 text-center rounded-xl bg-[#F7F9FC] dark:bg-slate-800/50 border border-dashed border-slate-300 dark:border-slate-700">' +
        '<p class="text-sm font-bold text-[#0F2942] dark:text-white">Belum ada link monitoring</p>' +
        '<p class="text-xs text-slate-500 dark:text-slate-400 mt-1">Klik tombol <b>+ Buat Link Baru</b> untuk membuat tautan monitoring kehadiran untuk Korlap atau Pejabat.</p>' +
      '</div>';
    return;
  }

  var allLocs = getScopedMonitorLocations();
  var locMap = {};
  allLocs.forEach(function(l) { locMap[l.id] = l.nama_lokasi + (l.kota ? (' (' + l.kota + ')') : ''); });

  var nowMs = Date.now();
  wrap.innerHTML = _monLinksCache.filter(canManageMonitorLink).map(function(item) {
    var roleLabel = item.role_type === 'pejabat' ? 'Pejabat Lokasi' : 'Korlap';
    var roleCls = item.role_type === 'pejabat'
      ? 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/30'
      : 'bg-blue-50 text-[#0F2942] border-blue-200 dark:bg-blue-500/15 dark:text-blue-200 dark:border-blue-500/30';

    var byKorlap = item.scope_type === 'korlap';
    var scopeBadges = (byKorlap ? item.korlap_ids : item.location_ids).map(function(id) {
      var leader = _monKorlaps.get(id);
      var name = byKorlap ? 'Korlap · ' + (leader ? leader.nama_lengkap : 'Tidak tersedia') : 'Lokasi · ' + locMap[id];
      return '<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[#F7F9FC] dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">' + escapeHtml(name) + '</span>';
    }).join('');

    var isExpired = !!(item.expires_at && new Date(item.expires_at).getTime() < nowMs);
    var expText = item.expires_at
      ? ('Kedaluwarsa: ' + formatIndoDate(String(item.expires_at).slice(0, 10)) + (isExpired ? ' (Lewat)' : ''))
      : 'Aktif terus (tanpa batas waktu)';

    var isActive = !!item.is_active;
    var url = buildMonitorPublicUrl(item.token);

    return '<div class="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-3">' +
      '<div class="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5">' +
        '<div class="min-w-0">' +
          '<div class="flex items-center gap-2 flex-wrap">' +
            '<span class="font-bold text-sm text-[#0F2942] dark:text-white">' + escapeHtml(item.label) + '</span>' +
            '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ' + roleCls + '">' + escapeHtml(roleLabel) + '</span>' +
            (isExpired ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">Kedaluwarsa</span>' : '') +
          '</div>' +
          '<p class="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">' + escapeHtml(expText) + '</p>' +
        '</div>' +
        '<div class="flex items-center gap-2 shrink-0">' +
          '<button type="button" onclick="toggleMonitorLinkActive(\'' + escapeHandlerString(item.id) + '\', ' + (!isActive) + ')" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-colors ' +
            (isActive
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
              : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700') + '">' +
            '<span class="w-2 h-2 rounded-full ' + (isActive ? 'bg-emerald-500' : 'bg-slate-400') + '"></span>' +
            '<span>' + (isActive ? 'Aktif' : 'Nonaktif') + '</span>' +
          '</button>' +
        '</div>' +
      '</div>' +
      '<div class="flex flex-wrap gap-1.5">' + scopeBadges + '</div>' +
      '<div class="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 flex-wrap">' +
        '<span class="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate max-w-[260px] sm:max-w-[320px]" title="' + escapeHtml(url) + '">' + escapeHtml(url) + '</span>' +
        '<div class="inline-flex items-center gap-1.5 shrink-0">' +
          '<button type="button" onclick="copyMonitorLinkUrl(\'' + escapeHandlerString(item.id) + '\')" class="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Salin Link</button>' +
          '<button type="button" onclick="openMonitorLinkForm(\'' + escapeHandlerString(item.id) + '\')" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-slate-800 text-[#0F2942] dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Edit</button>' +
          '<button type="button" onclick="deleteMonitorLink(\'' + escapeHandlerString(item.id) + '\')" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10">Hapus</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }).join('');
}

function openMonitorLinkForm(editId) {
  if (!canManageMonitoring()) return;
  var wrap = document.getElementById('mon-link-form-wrap');
  if (!wrap) return;

  var existing = editId ? monitorLinkById(editId) : null;
  if (editId && !existing) return;
  _monEditingId = editId || null;

  var locs = getScopedMonitorLocations();
  var selectedSet = {};
  if (existing && Array.isArray(existing.location_ids)) {
    existing.location_ids.forEach(function(id) { selectedSet[id] = true; });
  }

  var expVal = (existing && existing.expires_at) ? String(existing.expires_at).slice(0, 10) : '';
  var roleVal = (existing && existing.role_type) ? existing.role_type : 'korlap';

  var byKorlap = existing && existing.scope_type === 'korlap';
  var selectedKorlaps = new Set(byKorlap ? existing.korlap_ids : []);
  var korlapCheckboxes = Array.from(_monKorlaps.values()).map(function(k) {
    return '<label class="flex items-center gap-2 p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 cursor-pointer text-xs text-[#0F2942] dark:text-slate-200">' +
      '<input type="checkbox" name="mon-korlap-cb" value="' + escapeHtml(k.id) + '"' + (selectedKorlaps.has(k.id) ? ' checked' : '') + ' class="w-4 h-4 accent-[#0F2942]">' +
      '<span class="font-semibold">' + escapeHtml(k.nama_lengkap) + '</span>' +
      '<span class="ml-auto whitespace-nowrap text-slate-500 dark:text-slate-400">' + escapeHtml(String(k.member_count)) + ' anggota</span></label>';
  }).join('');

  var locCheckboxes = locs.length
    ? locs.map(function(l) {
        var checked = selectedSet[l.id] ? ' checked' : '';
        return '<label class="flex items-center gap-2 p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-[#0F2942] dark:hover:border-slate-500 cursor-pointer text-xs">' +
          '<input type="checkbox" name="mon-loc-cb" value="' + escapeHtml(l.id) + '"' + checked + ' class="w-4 h-4 rounded accent-[#0F2942]" />' +
          '<span class="font-semibold text-[#0F2942] dark:text-slate-200 truncate">' + escapeHtml(l.nama_lokasi) + (l.kota ? (' <span class="font-normal text-slate-500">(' + escapeHtml(l.kota) + ')</span>') : '') + '</span>' +
        '</label>';
      }).join('')
    : '<p class="text-xs text-rose-600 dark:text-rose-400">Tidak ada lokasi penempatan yang tersedia dalam hak akses Anda.</p>';

  wrap.innerHTML =
    '<form onsubmit="saveMonitorLink(event)" class="p-4 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-3.5">' +
      '<div class="flex items-center justify-between gap-2">' +
        '<h4 class="text-sm font-extrabold text-[#0F2942] dark:text-white">' + (existing ? 'Edit Link Monitoring' : 'Buat Link Monitoring Baru') + '</h4>' +
        '<button type="button" onclick="closeMonitorLinkForm()" class="text-xs font-semibold text-slate-500 hover:text-[#0F2942] dark:hover:text-white">Batal</button>' +
      '</div>' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
        '<div>' +
          '<label class="block text-xs font-bold text-[#0F2942] dark:text-slate-200 mb-1">Label Link <span class="text-rose-600">*</span></label>' +
          '<input id="mon-f-label" type="text" required value="' + escapeHtml(existing ? existing.label : '') + '" placeholder="Misal: Korlap Wilayah Blitar–Tulungagung" class="w-full h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-white focus:outline-none focus:border-[#0F2942]" />' +
        '</div>' +
        '<div>' +
          '<label class="block text-xs font-bold text-[#0F2942] dark:text-slate-200 mb-1">Peran Penerima</label>' +
          '<select id="mon-f-role" class="w-full h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-white focus:outline-none focus:border-[#0F2942]">' +
            '<option value="korlap"' + (roleVal === 'korlap' ? ' selected' : '') + '>Korlap</option>' +
            '<option value="pejabat"' + (roleVal === 'pejabat' ? ' selected' : '') + '>Pejabat Lokasi</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      '<label class="block text-xs font-bold text-[#0F2942] dark:text-slate-200">Mode Cakupan' +
        '<select id="mon-f-scope" onchange="setMonitorScope(this.value)" class="block w-full mt-1 h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">' +
          '<option value="location">Per Lokasi</option>' +
          '<option value="korlap"' + (byKorlap ? ' selected' : '') + (window.hrGetAllowedLocationIds() ? ' disabled' : '') + '>Per Korlap</option>' +
        '</select>' +
      '</label>' +
      '<div id="mon-korlaps"' + (byKorlap ? '' : ' hidden') + '>' +
        '<p class="mb-2 text-xs text-slate-600 dark:text-slate-300">Pilih Korlap untuk memantau seluruh anggota aktifnya di semua lokasi. Anggota yang sama dihitung sekali.</p>' +
        '<div class="grid sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto">' + (korlapCheckboxes || '<p class="text-xs text-slate-500 dark:text-slate-400">Tidak ada Korlap aktif yang tersedia.</p>') + '</div>' +
      '</div>' +
      '<div id="mon-locations"' + (byKorlap ? ' hidden' : '') + '>' +
        '<div class="flex items-center justify-between gap-2 mb-1.5">' +
          '<label class="text-xs font-bold text-[#0F2942] dark:text-slate-200">Lokasi Penempatan Dipantau <span class="text-rose-600">*</span></label>' +
          '<button type="button" onclick="toggleAllMonitorLocCheckboxes()" class="text-[11px] font-bold text-[#0F2942] dark:text-blue-400 hover:underline">Pilih Semua</button>' +
        '</div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto pr-1">' + locCheckboxes + '</div>' +
      '</div>' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">' +
        '<div>' +
          '<label class="block text-xs font-bold text-[#0F2942] dark:text-slate-200 mb-1">Tanggal Kedaluwarsa (Opsional)</label>' +
          '<input id="mon-f-exp" type="date" value="' + escapeHtml(expVal) + '" class="w-full h-10 px-3 text-sm font-mono tabular-nums rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-white focus:outline-none focus:border-[#0F2942]" />' +
          '<p class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Kosongkan agar link aktif terus.</p>' +
        '</div>' +
        '<div class="flex items-center justify-end gap-2">' +
          '<button type="button" onclick="closeMonitorLinkForm()" class="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">Batal</button>' +
          '<button id="mon-f-submit" type="submit" class="px-4 py-2 rounded-xl text-xs font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">' + (existing ? 'Simpan Perubahan' : 'Buat & Salin Link') + '</button>' +
        '</div>' +
      '</div>' +
    '</form>';
}

function closeMonitorLinkForm() {
  _monEditingId = null;
  var wrap = document.getElementById('mon-link-form-wrap');
  if (wrap) wrap.innerHTML = '';
}

window.setMonitorScope = function(scope) {
  document.getElementById('mon-locations').hidden = scope === 'korlap';
  document.getElementById('mon-korlaps').hidden = scope !== 'korlap';
};

function toggleAllMonitorLocCheckboxes() {
  var cbs = document.querySelectorAll('input[name="mon-loc-cb"]');
  if (!cbs.length) return;
  var allChecked = true;
  cbs.forEach(function(cb) { if (!cb.checked) allChecked = false; });
  cbs.forEach(function(cb) { cb.checked = !allChecked; });
}

function saveMonitorLink(ev) {
  ev.preventDefault();
  if (!canManageMonitoring()) return;

  var label = String((document.getElementById('mon-f-label') || {}).value || '').trim();
  var roleType = String((document.getElementById('mon-f-role') || {}).value || 'korlap');
  var expDate = String((document.getElementById('mon-f-exp') || {}).value || '').trim();

  var scope = document.getElementById('mon-f-scope').value;
  var byKorlap = scope === 'korlap';
  var selector = byKorlap ? 'input[name="mon-korlap-cb"]:checked' : 'input[name="mon-loc-cb"]:checked';
  var ids = Array.from(document.querySelectorAll(selector), function(cb) { return cb.value; });
  if (!label || !ids.length) {
    showToast(!label ? 'Label link wajib diisi.' : (byKorlap ? 'Pilih minimal 1 Korlap.' : 'Pilih minimal 1 lokasi penempatan.'), true);
    return;
  }

  var payload = {
    company_id: activeCompany.id,
    label: label,
    role_type: roleType,
    scope_type: scope,
    location_ids: byKorlap ? [] : ids,
    korlap_ids: byKorlap ? ids : []
  };
  if ((_monEditingId && !monitorLinkById(_monEditingId)) || !canManageMonitorLink(payload) ||
      (byKorlap && ids.some(function(id) { return !_monKorlaps.has(id); }))) {
    notifyMonitorError('Cakupan yang dipilih berada di luar hak akses Anda.');
    return;
  }

  payload.expires_at = expDate ? (expDate + 'T23:59:59+07:00') : null;
  var btn = document.getElementById('mon-f-submit');
  if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }

  if (_monEditingId) {
    sb.from('os_monitoring_links')
      .update(payload)
      .eq('id', _monEditingId)
      .eq('company_id', activeCompany.id)
      .then(function(res) {
        if (res.error) {
          if (btn) { btn.disabled = false; btn.textContent = 'Simpan Perubahan'; }
          showToast('Gagal memperbarui link: ' + res.error.message, true);
          return;
        }
        closeMonitorLinkForm();
        loadMonitoringLinksList();
        showToast('Link monitoring berhasil diperbarui');
      })
      .catch(function(err) {
        if (btn) { btn.disabled = false; btn.textContent = 'Simpan Perubahan'; }
        notifyMonitorError('Gagal memperbarui link: ' + (err && err.message ? err.message : String(err)));
      });
  } else {
    // PostgreSQL generates the token with gen_random_bytes.
    sb.from('os_monitoring_links')
      .insert([payload]).select('token').single()
      .then(function(res) {
        if (res.error) {
          if (btn) { btn.disabled = false; btn.textContent = 'Buat & Salin Link'; }
          notifyMonitorError('Gagal membuat link: ' + res.error.message);
          return;
        }
        var url = buildMonitorPublicUrl(res.data.token);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(url).catch(function() {});
        }
        closeMonitorLinkForm();
        loadMonitoringLinksList();
        showToast('Link monitoring dibuat & disalin ke clipboard');
      })
      .catch(function(err) {
        if (btn) { btn.disabled = false; btn.textContent = 'Buat & Salin Link'; }
        notifyMonitorError('Gagal membuat link: ' + (err && err.message ? err.message : String(err)));
      });
  }
}

function toggleMonitorLinkActive(id, nextActive) {
  if (!monitorLinkById(id)) return;
  try {
    sb.from('os_monitoring_links')
      .update({ is_active: !!nextActive })
      .eq('id', id)
      .eq('company_id', activeCompany.id)
      .then(function(res) {
        if (res.error) {
          notifyMonitorError('Gagal mengubah status link: ' + res.error.message);
          return;
        }
        loadMonitoringLinksList();
        showToast(nextActive ? 'Link monitoring diaktifkan' : 'Link monitoring dinonaktifkan');
      })
      .catch(function(err) {
        notifyMonitorError('Gagal mengubah status link: ' + (err && err.message ? err.message : String(err)));
      });
  } catch (err) {
    notifyMonitorError('Gagal mengubah status link: ' + (err && err.message ? err.message : String(err)));
  }
}

function copyMonitorLinkUrl(id) {
  var item = monitorLinkById(id);
  if (!item) return;
  var url = buildMonitorPublicUrl(item.token);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(function() {
      showToast('Link monitoring disalin ke clipboard');
    }).catch(function() {
      prompt('Salin link monitoring:', url);
    });
  } else {
    prompt('Salin link monitoring:', url);
  }
}

function deleteMonitorLink(id) {
  var item = monitorLinkById(id);
  if (!item || !activeCompany || !activeCompany.id) return;
  hrConfirmAction({
    title: 'Hapus Link Monitoring?',
    message: 'Tautan "' + item.label + '" akan dihapus permanen dan tidak bisa lagi diakses oleh penerima.',
    confirmText: 'Ya, Hapus',
    danger: true
  }, function() {
    if (!monitorLinkById(id)) return;
    try {
      sb.from('os_monitoring_links')
        .delete()
        .eq('id', id)
        .eq('company_id', activeCompany.id)
        .then(function(res) {
          if (res.error) {
            notifyMonitorError('Gagal menghapus link: ' + res.error.message);
            return;
          }
          if (_monEditingId === id) closeMonitorLinkForm();
          loadMonitoringLinksList();
          showToast('Link monitoring dihapus');
        })
        .catch(function(err) {
          notifyMonitorError('Gagal menghapus link: ' + (err && err.message ? err.message : String(err)));
        });
    } catch (err) {
      notifyMonitorError('Gagal menghapus link: ' + (err && err.message ? err.message : String(err)));
    }
  });
}

// Ekspos eksplisit ke window agar handler onclick selalu tersedia lintas scope
window.openMonitoringLinksModal = openMonitoringLinksModal;
window.openMonitorLinkForm = openMonitorLinkForm;
window.closeMonitorLinkForm = closeMonitorLinkForm;
window.toggleAllMonitorLocCheckboxes = toggleAllMonitorLocCheckboxes;
window.saveMonitorLink = saveMonitorLink;
window.toggleMonitorLinkActive = toggleMonitorLinkActive;
window.copyMonitorLinkUrl = copyMonitorLinkUrl;
window.deleteMonitorLink = deleteMonitorLink;


