// ===== MODUL 08: PENGATURAN ENTERPRISE, RBAC GRANULAR & AUDIT TRAIL =====
(function() {
  var ALL_MENUS = [
    { key: 'dashboard',  pageId: 'dash', navId: 'nav-dash', num: '01', label: 'Dashboard' },
    { key: 'presensi',   pageId: 'pres', navId: 'nav-pres', num: '02', label: 'Presensi & Rekap' },
    { key: 'pengajuan',  pageId: 'req',  navId: 'nav-req',  num: '03', label: 'Pengajuan & Izin' },
    { key: 'bpjs',       pageId: 'bpjs', navId: 'nav-bpjs', num: '04', label: 'Kontrol BPJS' },
    { key: 'evaluasi',   pageId: 'eval', navId: 'nav-eval', num: '05', label: 'Penilaian OS' },
    { key: 'karyawan',   pageId: 'emp',  navId: 'nav-emp',  num: '06', label: 'Master Karyawan' },
    { key: 'lokasi',     pageId: 'loc',  navId: 'nav-loc',  num: '07', label: 'Lokasi Penempatan' },
    { key: 'pengaturan', pageId: 'set',  navId: 'nav-set',  num: '08', label: 'Pengaturan' }
  ];

  var ALL_ACTIONS = [
    { key: 'finalize_eval',    label: 'Finalisasi Periode Evaluasi' },
    { key: 'deactivate_emp',   label: 'Nonaktifkan / Hapus Karyawan' },
    { key: 'export_sensitive', label: 'Export Data Sensitif (CSV / Excel)' },
    { key: 'manage_admins',    label: 'Kelola Admin & Pengaturan' }
  ];

  var PAGE_TO_MENU = {};
  ALL_MENUS.forEach(function(m) { PAGE_TO_MENU[m.pageId] = m.key; });

  var ROLE_PRESETS = {
    super_admin: {
      label: 'Super Admin',
      badgeCls: 'bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/20 dark:text-blue-300 border-blue-200 dark:border-blue-500/30',
      menus: ['dashboard', 'presensi', 'pengajuan', 'bpjs', 'evaluasi', 'karyawan', 'lokasi', 'pengaturan'],
      actions: ['finalize_eval', 'deactivate_emp', 'export_sensitive', 'manage_admins'],
      scopeAll: true
    },
    hr_ops: {
      label: 'HR Operasional',
      badgeCls: 'bg-teal-50 text-[#0D9488] dark:bg-teal-500/20 dark:text-teal-300 border-teal-200 dark:border-teal-500/30',
      menus: ['dashboard', 'presensi', 'pengajuan', 'evaluasi', 'karyawan', 'lokasi'],
      actions: ['finalize_eval', 'deactivate_emp', 'export_sensitive'],
      scopeAll: true
    },
    bpjs_admin: {
      label: 'Admin BPJS',
      badgeCls: 'bg-purple-50 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300 border-purple-200 dark:border-purple-500/30',
      menus: ['dashboard', 'bpjs', 'karyawan'],
      actions: ['export_sensitive'],
      scopeAll: true
    },
    pic_wilayah: {
      label: 'PIC Wilayah / Site',
      badgeCls: 'bg-amber-50 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border-amber-200 dark:border-amber-500/30',
      menus: ['dashboard', 'presensi', 'pengajuan', 'evaluasi'],
      actions: [],
      scopeAll: false
    }
  };

  var COLOR_PRESETS = [
    { hex: '#1D5BD6', label: 'Biru Veropsa' },
    { hex: '#0F2942', label: 'Deep Navy' },
    { hex: '#0D9488', label: 'Teal' },
    { hex: '#059669', label: 'Emerald' }
  ];

  var ENTITY_PREFIX_RE = /^(pt|cv|ud|yayasan|koperasi)\.?$/i;

  function noAccess() {
    return {
      loaded: false, is_active: false, is_super_admin: false,
      permissions: { menus: [], actions: [], allowed_location_ids: [] }
    };
  }

  window.HR_ACCESS = noAccess();
  window.HR_MENUS = ALL_MENUS;
  window.HR_ACTIONS = ALL_ACTIONS;
  window.HR_ROLE_PRESETS = ROLE_PRESETS;

  function getDefaultWibYearMonth() {
    try {
      var d = (typeof getTodayWIB === 'function')
        ? getTodayWIB()
        : new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10);
      return { year: d.slice(0, 4), month: d.slice(5, 7) };
    } catch (e) {
      var now = new Date();
      return {
        year: String(now.getFullYear()),
        month: String(now.getMonth() + 1).padStart(2, '0')
      };
    }
  }
  var defaultYm = getDefaultWibYearMonth();

  var ARCHIVE_MONTHS = [
    { val: '', label: 'Semua Bulan' },
    { val: '01', label: 'Januari' },
    { val: '02', label: 'Februari' },
    { val: '03', label: 'Maret' },
    { val: '04', label: 'April' },
    { val: '05', label: 'Mei' },
    { val: '06', label: 'Juni' },
    { val: '07', label: 'Juli' },
    { val: '08', label: 'Agustus' },
    { val: '09', label: 'September' },
    { val: '10', label: 'Oktober' },
    { val: '11', label: 'November' },
    { val: '12', label: 'Desember' }
  ];

  var ARCHIVE_CATEGORIES = [
    { val: 'all', label: 'Semua Kategori' },
    { val: 'presensi', label: 'Presensi' },
    { val: 'pengajuan', label: 'Pengajuan' },
    { val: 'insiden', label: 'Insiden' },
    { val: 'evaluasi', label: 'Evaluasi' },
    { val: 'saran_publik', label: 'Saran Publik' }
  ];

  var ARCHIVE_LAYOUTS = [
    { val: 'lokasi_kategori', label: 'Per Lokasi → Kategori' },
    { val: 'lokasi_tanggal',  label: 'Per Lokasi → Tanggal' },
    { val: 'kategori_lokasi', label: 'Per Kategori → Lokasi' }
  ];

  var jsZipLoaderPromise = null;
  var activeZipControllers = [];
  var ZIP_PART_BYTES = 100 * 1024 * 1024;

  var setState = {
    activeTab: 'profil',
    admins: [],
    adminsLoading: false,
    adminsError: '',
    auditLogs: [],
    auditLoading: false,
    auditModule: 'ALL',
    auditSearch: '',
    holidaysDraft: [],
    storageProviderDraft: null, // 'cloudflare_r2' | 'google_apps_script'
    r2Status: null,             // { ok: boolean, text: string }
    webhookStatus: null,        // { ok: boolean, text: string }
    archive: {
      month: defaultYm.month,
      year: defaultYm.year,
      category: 'all',
      locationId: '',
      layout: 'lokasi_kategori',
      loading: false,
      error: '',
      rawResult: null,
      metadataMap: null,
      result: null,
      resultFilter: null,
      zipping: false,
      zipCancelRequested: false,
      zipDone: 0,
      zipTotal: 0,
      zipFailed: 0,
      zipPart: 1,
      zipBytes: 0,
      zipEstimate: 0,
      zipPhase: '',
      deleting: false
    }
  };

  // ===== HELPER UMUM =====
  function cleanSubtitleValue(raw, compName) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (/^[.\-_—–\s]+$/.test(s)) return '';
    if (compName && s.toLowerCase() === String(compName).trim().toLowerCase()) return '';
    return s;
  }

  function computeBrandInitials(name) {
    var raw = String(name || '').trim();
    if (!raw) return 'HR';
    var words = raw.split(/\s+/).filter(Boolean);
    var idx = 0;
    while (idx < words.length && ENTITY_PREFIX_RE.test(words[idx])) idx++;
    var clean = words.slice(idx).map(function(w) { return w.replace(/[^A-Za-z0-9]/g, ''); }).filter(Boolean);
    if (clean.length >= 2) return (clean[0].charAt(0) + clean[1].charAt(0)).toUpperCase();
    if (clean.length === 1) return clean[0].slice(0, 2).toUpperCase();
    var fb = raw.replace(/[^A-Za-z0-9]/g, '');
    return (fb.slice(0, 2) || 'HR').toUpperCase();
  }
  window._hrSettingsComputeInitials = computeBrandInitials;

  function formatDateTimeWIB(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
    } catch (e) {
      return d.toISOString().slice(0, 16).replace('T', ' ');
    }
  }

  function getRoleMeta(role) {
    var r = String(role || 'custom').toLowerCase();
    if (ROLE_PRESETS[r]) return ROLE_PRESETS[r];
    if (r === 'owner' || r === 'admin') return ROLE_PRESETS.super_admin;
    return {
      label: r === 'custom' ? 'Custom' : r.toUpperCase(),
      badgeCls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700'
    };
  }

  // ===== GLOBAL RBAC HELPERS =====
  function activePermissions() {
    var acc = window.HR_ACCESS;
    if (!acc || !acc.loaded || acc.is_active !== true) return null;
    if (!activeCompany || acc.company_id !== activeCompany.id) return null;
    return acc.permissions;
  }

  window.hrCanMenu = function(pageOrMenuKey) {
    var perms = activePermissions();
    var menuKey = PAGE_TO_MENU[pageOrMenuKey] || pageOrMenuKey;
    return !!perms && perms.menus.includes(menuKey);
  };

  window.hrCanAction = function(actionKey) {
    var perms = activePermissions();
    return !!perms && perms.actions.includes(actionKey);
  };

  window.hrGetAllowedLocationIds = function() {
    var perms = activePermissions();
    return perms ? perms.allowed_location_ids : [];
  };

  window.hrCanAccess = function(page, action) {
    var feature = PAGE_FEATURE_MAP[page];
    var locations = window.hrGetAllowedLocationIds();
    return window.hrCanMenu(page) && (!feature || hasFeature(feature)) &&
      (!action || window.hrCanAction(action)) && (!locations || locations.length > 0);
  };

  window.hrIsLocationAllowed = function(locId) {
    var allowed = window.hrGetAllowedLocationIds();
    if (!allowed) return true;
    if (!locId) return false;
    return allowed.indexOf(locId) !== -1;
  };

  window.hrGetFirstAllowedPage = function() {
    for (var i = 0; i < ALL_MENUS.length; i++) {
      var m = ALL_MENUS[i];
      if (window.hrCanAccess(m.pageId)) return m.pageId;
    }
    return null;
  };

  window.hrApplyRbacToUI = function() {
    // 1. Sidebar menu visibility (gabungkan dengan feature flag)
    ALL_MENUS.forEach(function(m) {
      var navEl = document.getElementById(m.navId);
      if (!navEl) return;
      var allowed = window.hrCanAccess(m.pageId);
      var reqFeat = navEl.getAttribute('data-feature');
      var featOk = !reqFeat || (typeof hasFeature !== 'function') || hasFeature(reqFeat);
      navEl.classList.toggle('hidden', !(allowed && featOk));
    });

    // 2. Elemen aksi sensitif berlabel [data-rbac-action]
    document.querySelectorAll('[data-rbac-action], [data-rbac-menu]').forEach(function(el) {
      var act = el.getAttribute('data-rbac-action');
      var page = el.getAttribute('data-rbac-menu');
      var ok = page ? window.hrCanAccess(page, act) : window.hrCanAction(act);
      if (el.hasAttribute('data-rbac-all-locations') && window.hrGetAllowedLocationIds()) ok = false;
      el.classList.toggle('hidden', !ok);
    });

    // 3. Tampilkan nama & role di footer sidebar
    var acc = window.HR_ACCESS;
    var roleEl = document.getElementById('hr-user-role-name');
    if (roleEl && acc) {
      var meta = getRoleMeta(acc.role);
      roleEl.textContent = (acc.display_name || 'Admin HR') + ' • ' + meta.label;
    }
  };

  window.hrLoadMyAccess = function(companyId, user) {
    var fallback = noAccess();
    var loaded;
    window.HR_ACCESS = fallback;
    window.hrApplyRbacToUI();
    if (!companyId || !user || typeof sb === 'undefined') return Promise.resolve(fallback);
    return sb.rpc('hr_admin_get_my_access', { p_company_id: companyId }).then(function(res) {
      var d = res.data;
      if (window.HR_ACCESS !== fallback || res.error || !d || d.ok !== true ||
          d.is_active !== true || d.user_id !== user.id) return fallback;
      var perms = d.permissions || {};
      if (!Array.isArray(perms.menus) || !Array.isArray(perms.actions) ||
          (perms.allowed_location_ids !== null && !Array.isArray(perms.allowed_location_ids))) return fallback;
      // RPC normalizes legacy accounts. manage_admins alone never widens explicit scope.
      loaded = {
        loaded: true,
        company_id: companyId,
        id: d.id || null,
        user_id: d.user_id || (user && user.id) || null,
        email: d.email || (user && user.email) || '',
        role: d.role || 'custom',
        display_name: d.display_name || (user && user.email ? user.email.split('@')[0] : 'Admin HR'),
        is_active: true,
        is_super_admin: !!d.is_super_admin,
        is_legacy_full: !!d.is_legacy_full,
        permissions: perms
      };
      window.HR_ACCESS = loaded;
      window.hrApplyRbacToUI();
      return loaded;
    }).catch(function() {
      if (window.HR_ACCESS === loaded) window.HR_ACCESS = fallback;
      return fallback;
    });
  };

  // ===== GLOBAL OPS RULES & NATIONAL HOLIDAYS HELPERS =====
  window.hrGetOpsRules = function() {
    var f = (typeof activeCompany !== 'undefined' && activeCompany && activeCompany.features) ? activeCompany.features : {};
    var r = (f && typeof f.ops_rules === 'object' && f.ops_rules) ? f.ops_rules : {};
    return {
      max_shift_hours: Number(r.max_shift_hours) > 0 ? Number(r.max_shift_hours) : 28,
      late_tolerance_min: Number(r.late_tolerance_min) >= 0 && r.late_tolerance_min !== '' && r.late_tolerance_min != null ? Number(r.late_tolerance_min) : 15,
      face_rec_enabled: r.face_rec_enabled !== undefined ? !!r.face_rec_enabled : (f.people_face_rec !== false),
      max_gps_accuracy_m: Number(r.max_gps_accuracy_m) > 0 ? Number(r.max_gps_accuracy_m) : 100
    };
  };

  window.hrGetCompanyNationalHolidaysList = function() {
    var f = (typeof activeCompany !== 'undefined' && activeCompany && activeCompany.features) ? activeCompany.features : {};
    var arr = Array.isArray(f.national_holidays) ? f.national_holidays : [];
    var seen = {};
    var out = [];
    arr.forEach(function(item) {
      var dt = '', nm = '';
      if (typeof item === 'string') { dt = item.slice(0, 10); nm = 'Libur Nasional'; }
      else if (item && item.date) { dt = String(item.date).slice(0, 10); nm = String(item.name || '').trim() || 'Libur Nasional'; }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dt) && !seen[dt]) {
        seen[dt] = true;
        out.push({ date: dt, name: nm });
      }
    });
    return out.sort(function(a, b) { return a.date.localeCompare(b.date); });
  };

  window.hrGetCompanyNationalHolidays = function(startYmd, endYmd) {
    return window.hrGetCompanyNationalHolidaysList()
      .map(function(h) { return h.date; })
      .filter(function(dt) {
        if (startYmd && dt < startYmd) return false;
        if (endYmd && dt > endYmd) return false;
        return true;
      });
  };

  // ===== AUDIT TRAIL HELPER (NON-BLOCKING) =====
  window.hrLogAudit = function(moduleName, actionName, targetLabel, details) {
    try {
      if (typeof sb === 'undefined' || typeof activeCompany === 'undefined' || !activeCompany || !activeCompany.id) return Promise.resolve();
      var acc = window.HR_ACCESS || {};
      var row = {
        company_id: activeCompany.id,
        actor_user_id: acc.user_id || null,
        actor_email: acc.email || (document.getElementById('hr-user-email') ? document.getElementById('hr-user-email').textContent.trim() : null),
        actor_name: acc.display_name || acc.email || 'Admin HR',
        module: String(moduleName || 'PENGATURAN').toUpperCase(),
        action: String(actionName || 'UPDATE').toUpperCase(),
        target_label: targetLabel ? String(targetLabel).slice(0, 180) : null,
        details: (details && typeof details === 'object') ? details : {}
      };
      return sb.from('hris_audit_logs').insert([row]).then(function() {
        // Jika tab audit sedang terbuka, biarkan user refresh atau muat ulang diam-diam
      }).catch(function() {});
    } catch (e) {
      return Promise.resolve();
    }
  };

  // ===== RENDER HALAMAN 08 PENGATURAN (5 TAB) =====
  var TABS = [
    { key: 'profil', label: '1. Profil & Branding' },
    { key: 'admins', label: '2. Kelola Admin (RBAC)', requireAction: 'manage_admins' },
    { key: 'ops',    label: '3. Aturan & Libur Nasional' },
    { key: 'integ',  label: '4. Integrasi & Storage' },
    { key: 'audit',  label: '5. Log Aktivitas' }
  ];

  function renderSettingsPage() {
    var root = document.getElementById('page-set');
    if (!root || !activeCompany || !window.hrCanAccess('set')) return;

    var visibleTabs = TABS.filter(function(t) {
      return !t.requireAction || window.hrCanAction(t.requireAction);
    });
    if (!visibleTabs.some(function(t) { return t.key === setState.activeTab; })) {
      setState.activeTab = visibleTabs[0] ? visibleTabs[0].key : 'profil';
    }

    var roleMeta = getRoleMeta(window.HR_ACCESS && window.HR_ACCESS.role);
    var tabNavHtml = visibleTabs.map(function(t) {
      var active = t.key === setState.activeTab;
      var cls = active
        ? 'bg-[#0F2942] dark:bg-[#1D5BD6] text-white border-[#0F2942] dark:border-[#1D5BD6] shadow-sm'
        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800';
      return '<button type="button" onclick="window._hrSettingsSwitchTab(\'' + t.key + '\')" class="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold border whitespace-nowrap transition-colors ' + cls + '">' + escapeHtml(t.label) + '</button>';
    }).join('');

    var bodyHtml = '';
    if (setState.activeTab === 'profil') bodyHtml = renderTabProfil();
    else if (setState.activeTab === 'admins') bodyHtml = renderTabAdmins();
    else if (setState.activeTab === 'ops') bodyHtml = renderTabOps();
    else if (setState.activeTab === 'integ') bodyHtml = renderTabInteg();
    else if (setState.activeTab === 'audit') bodyHtml = renderTabAudit();

    root.innerHTML =
      '<div class="flex flex-col sm:flex-row sm:items-end justify-between gap-3">' +
        '<div>' +
          '<div class="flex items-center gap-2 text-xs font-bold text-[#0D9488] dark:text-teal-400 mb-1"><span>Pengaturan Enterprise</span></div>' +
          '<h2 class="text-2xl font-extrabold tracking-tight text-[#0F2942] dark:text-white">Pengaturan Perusahaan</h2>' +
        '</div>' +
        '<span class="self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ' + roleMeta.badgeCls + '">Peran Anda: ' + escapeHtml(roleMeta.label) + '</span>' +
      '</div>' +
      '<div class="flex items-center gap-2 overflow-x-auto pb-1">' + tabNavHtml + '</div>' +
      bodyHtml;
  }

  function resolveBrandAccentColor(raw) {
    var v = String(raw || '').trim();
    if (v && v.charAt(0) !== '#') v = '#' + v;
    if (/^#[0-9a-fA-F]{6}$/.test(v) && v.toUpperCase() !== '#000000') return v.toUpperCase();
    return '#0F2942';
  }

  // ----- TAB 1: PROFIL, BRANDING & KOP SURAT -----
  function renderTabProfil() {
    var b = (activeCompany && activeCompany.branding) || {};
    var compName = String(b.company_name || '').trim();
    var subClean = cleanSubtitleValue(b.app_subtitle, compName);
    var addr = String(b.office_address || '').trim();
    var logo = String(b.logo_url || '').trim();
    var wa = String(b.admin_wa || '').trim();
    var col = resolveBrandAccentColor(b.primary_color);
    var sigName = String(b.hr_signatory_name || '').trim();
    var sigTitle = String(b.hr_signatory_title || '').trim();
    var initials = computeBrandInitials(compName);

    var logoPreviewInner = logo
      ? '<img src="' + escapeHtml(logo) + '" alt="Logo Preview" class="w-full h-full object-contain bg-white p-1.5" onerror="this.style.display=\'none\'; this.parentNode.textContent=\'' + escapeHandlerString(initials) + '\'" />'
      : escapeHtml(initials);

    var presetBtns = COLOR_PRESETS.map(function(p) {
      return '<button type="button" onclick="window._hrSettingsPickColor(\'' + p.hex + '\')" class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-[#0F2942] dark:hover:border-slate-400 transition-colors">' +
        '<span class="w-3.5 h-3.5 rounded-full border border-black/10" style="background:' + p.hex + '"></span>' +
        '<span>' + escapeHtml(p.label) + '</span>' +
      '</button>';
    }).join('');

    return '<div class="grid grid-cols-1 lg:grid-cols-3 gap-5">' +
      '<div class="lg:col-span-2 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-sm">' +
        '<form onsubmit="window._hrSettingsSaveProfil(event)" class="space-y-4">' +
          '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">' +
            '<div><label class="' + LBL_CLS + '">Nama Perusahaan <span class="text-rose-600">*</span></label><input id="set-comp-name" value="' + escapeHtml(compName) + '" oninput="window._hrSettingsUpdateBrandPreview()" required class="' + INP_CLS + '" /></div>' +
            '<div><label class="' + LBL_CLS + '">Sub-Judul / Divisi (Opsional)</label><input id="set-comp-sub" value="' + escapeHtml(subClean) + '" oninput="window._hrSettingsUpdateBrandPreview()" placeholder="Misal: Divisi Operasional & SDM" class="' + INP_CLS + '" /></div>' +
          '</div>' +
          '<div><label class="' + LBL_CLS + '">Alamat Kantor (Kop Surat Dokumen Resmi)</label><input id="set-comp-addr" value="' + escapeHtml(addr) + '" oninput="window._hrSettingsUpdateBrandPreview()" placeholder="Jl. Raya ..., Surabaya — Jawa Timur" class="' + INP_CLS + '" /></div>' +
          '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">' +
            '<div><label class="' + LBL_CLS + '">URL Logo Perusahaan (Opsional)</label><input id="set-comp-logo" value="' + escapeHtml(logo) + '" oninput="window._hrSettingsUpdateBrandPreview()" placeholder="https://.../logo.png" class="' + INP_CLS + '" /></div>' +
            '<div><label class="' + LBL_CLS + '">Nomor WA Admin Bantuan</label><input id="set-comp-wa" value="' + escapeHtml(wa) + '" placeholder="Contoh: 6281234567890" class="' + INP_CLS + ' font-mono" /></div>' +
          '</div>' +
          '<div class="p-4 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2.5">' +
            '<label class="' + LBL_CLS + '">Warna Aksen Utama</label>' +
            '<div class="flex flex-wrap items-center gap-2.5">' +
              '<input id="set-col-picker" type="color" value="' + escapeHtml(col) + '" oninput="window._hrSettingsSyncColor(\'picker\')" class="h-10 w-16 p-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 cursor-pointer" />' +
              '<input id="set-col-hex" type="text" value="' + escapeHtml(col) + '" maxlength="7" oninput="window._hrSettingsSyncColor(\'hex\')" placeholder="#0F2942" class="w-28 px-3 py-2 text-sm font-mono uppercase rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700" />' +
              '<div class="flex flex-wrap gap-1.5">' + presetBtns + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">' +
            '<div>' +
              '<p class="text-xs font-bold text-[#0F2942] dark:text-white">Penandatangan Resmi Dokumen (A4 / F4)</p>' +
              '<p class="text-[11px] text-slate-500">Tampil pada blok tanda tangan Matriks Presensi, Rapor Evaluasi, &amp; Rekap Kualitas Layanan.</p>' +
            '</div>' +
            '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">' +
              '<div><label class="' + LBL_CLS + '">Nama Penandatangan HRD / Operasional</label><input id="set-sig-name" value="' + escapeHtml(sigName) + '" placeholder="Misal: Budi Santoso, S.Psi." class="' + INP_CLS + '" /></div>' +
              '<div><label class="' + LBL_CLS + '">Jabatan Penandatangan</label><input id="set-sig-title" value="' + escapeHtml(sigTitle) + '" placeholder="Misal: HR &amp; Operasional" class="' + INP_CLS + '" /></div>' +
            '</div>' +
          '</div>' +
          '<div class="flex justify-end pt-2">' +
            '<button type="submit" class="px-5 py-2.5 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white shadow-sm transition-colors">Simpan Profil &amp; Branding</button>' +
          '</div>' +
        '</form>' +
      '</div>' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm space-y-4 self-start">' +
        '<div class="text-xs font-bold uppercase tracking-wider text-slate-500">Live Preview Kop &amp; Logo</div>' +
        '<div class="p-4 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">' +
          '<div class="flex items-center gap-3 pb-3 border-b-2 border-[#0F2942] dark:border-slate-400">' +
            '<div id="set-preview-logo" class="w-12 h-12 rounded-xl flex items-center justify-center shrink-0 overflow-hidden font-extrabold text-sm text-white border border-slate-200 dark:border-slate-700" style="background:' + escapeHtml(col) + '">' + logoPreviewInner + '</div>' +
            '<div class="min-w-0">' +
              '<div id="set-preview-name" class="text-sm font-extrabold text-[#0F2942] dark:text-white leading-tight">' + escapeHtml(compName || 'NAMA PERUSAHAAN') + '</div>' +
              '<div id="set-preview-sub" class="text-xs text-slate-600 dark:text-slate-300 mt-0.5 ' + (subClean ? '' : 'hidden') + '">' + escapeHtml(subClean) + '</div>' +
              '<div id="set-preview-addr" class="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 ' + (addr ? '' : 'hidden') + '">' + escapeHtml(addr) + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="mt-3 flex items-center justify-between text-[11px] text-slate-500">' +
            '<span>Inisial otomatis (non-PT):</span>' +
            '<span id="set-preview-init" class="font-mono font-bold text-[#0F2942] dark:text-white">' + escapeHtml(initials) + '</span>' +
          '</div>' +
        '</div>' +
        '<p class="text-[11px] text-slate-500 leading-relaxed">Jika URL logo kosong atau gagal dimuat, inisial perusahaan tanpa awalan badan usaha (<code>PT/CV/UD</code>) akan digunakan otomatis pada header &amp; halaman Kotak Saran.</p>' +
      '</div>' +
    '</div>';
  }

  window._hrSettingsPickColor = function(hex) {
    var safeHex = resolveBrandAccentColor(hex);
    var pk = document.getElementById('set-col-picker');
    var hx = document.getElementById('set-col-hex');
    if (pk) pk.value = safeHex;
    if (hx) hx.value = safeHex;
    window._hrSettingsUpdateBrandPreview();
  };

  window._hrSettingsSyncColor = function(from) {
    var pk = document.getElementById('set-col-picker');
    var hx = document.getElementById('set-col-hex');
    if (!pk || !hx) return;
    if (from === 'picker') {
      hx.value = pk.value.toUpperCase();
    } else {
      var v = hx.value.trim();
      if (v && v.charAt(0) !== '#') v = '#' + v;
      if (/^#[0-9a-fA-F]{6}$/.test(v)) pk.value = v.toUpperCase();
    }
    window._hrSettingsUpdateBrandPreview();
  };

  window._hrSettingsUpdateBrandPreview = function() {
    var nm = (document.getElementById('set-comp-name') || {}).value || '';
    var sub = cleanSubtitleValue((document.getElementById('set-comp-sub') || {}).value || '', nm);
    var addr = String((document.getElementById('set-comp-addr') || {}).value || '').trim();
    var logo = String((document.getElementById('set-comp-logo') || {}).value || '').trim();
    var hxVal = String((document.getElementById('set-col-hex') || {}).value || '').trim();
    var pkVal = String((document.getElementById('set-col-picker') || {}).value || '').trim();
    var col = /^#[0-9a-fA-F]{6}$/.test(hxVal) ? hxVal.toUpperCase() : resolveBrandAccentColor(pkVal);
    var init = computeBrandInitials(nm);

    var pName = document.getElementById('set-preview-name');
    var pSub = document.getElementById('set-preview-sub');
    var pAddr = document.getElementById('set-preview-addr');
    var pInit = document.getElementById('set-preview-init');
    var pLogo = document.getElementById('set-preview-logo');
    if (pName) pName.textContent = nm.trim() || 'NAMA PERUSAHAAN';
    if (pSub) { pSub.textContent = sub; pSub.classList.toggle('hidden', !sub); }
    if (pAddr) { pAddr.textContent = addr; pAddr.classList.toggle('hidden', !addr); }
    if (pInit) pInit.textContent = init;
    if (pLogo) {
      pLogo.style.background = col;
      if (logo) {
        pLogo.innerHTML = '<img src="' + escapeHtml(logo) + '" alt="Logo Preview" class="w-full h-full object-contain bg-white p-1.5" onerror="this.style.display=\'none\'; this.parentNode.textContent=\'' + escapeHandlerString(init) + '\'" />';
      } else {
        pLogo.textContent = init;
      }
    }
    var sideInit = document.getElementById('hr-initials');
    if (sideInit) sideInit.style.backgroundColor = col;
  };

  window._hrSettingsSaveProfil = function(ev) {
    ev.preventDefault();
    if (!activeCompany) return;
    var compName = document.getElementById('set-comp-name').value.trim();
    var subClean = cleanSubtitleValue(document.getElementById('set-comp-sub').value, compName);
    var colHex = document.getElementById('set-col-hex').value.trim();
    if (colHex && colHex.charAt(0) !== '#') colHex = '#' + colHex;
    var finalCol = /^#[0-9a-fA-F]{6}$/.test(colHex)
      ? resolveBrandAccentColor(colHex)
      : resolveBrandAccentColor(document.getElementById('set-col-picker').value);

    var newBranding = Object.assign({}, activeCompany.branding || {}, {
      company_name: compName,
      app_subtitle: subClean,
      office_address: document.getElementById('set-comp-addr').value.trim(),
      logo_url: document.getElementById('set-comp-logo').value.trim(),
      primary_color: finalCol,
      admin_wa: document.getElementById('set-comp-wa').value.trim(),
      hr_signatory_name: document.getElementById('set-sig-name').value.trim(),
      hr_signatory_title: document.getElementById('set-sig-title').value.trim()
    });

    sb.from('companies').update({ branding: newBranding, updated_at: new Date().toISOString() }).eq('id', activeCompany.id).then(function(r) {
      if (r.error) { showToast(r.error.message, true); return; }
      activeCompany.branding = newBranding;
      if (typeof applyBranding === 'function') applyBranding(newBranding, hasFeature('custom_whitelabel'));
      window.hrLogAudit('PENGATURAN', 'UPDATE_BRANDING', compName, { primary_color: finalCol, has_logo: !!newBranding.logo_url });
      showToast('Profil & branding perusahaan tersimpan');
      renderSettingsPage();
    });
  };

  // ----- TAB 2: KELOLA ADMIN & HAK AKSES (RBAC) -----
  function locationScopeMode(ids) {
    if (ids == null) return 'ALL';
    return Array.isArray(ids) && ids.length ? 'SELECTED' : 'NONE';
  }

  function summarizeAdminAccess(u) {
    const perms = u.permissions || {};
    const ids = perms.allowed_location_ids;
    const mode = locationScopeMode(ids);
    const scope = mode === 'ALL' ? 'Semua Lokasi' : mode === 'NONE' ? 'Tanpa Lokasi' : ids.length + ' Lokasi Pilihan';
    const summary = Object.keys(perms).length === 0 ? 'Akses Penuh (8 Menu)' :
      (perms.menus || []).length + ' Menu • ' + (perms.actions || []).length + ' Aksi';
    return '<span class="font-semibold">' + escapeHtml(summary) + '</span> • <span class="text-slate-500">' + escapeHtml(scope) + '</span>';
  }

  function renderTabAdmins() {
    var rowsHtml = '';
    if (setState.adminsLoading) {
      rowsHtml = '<tr><td colspan="6" class="py-8 px-4 text-center text-slate-400">Memuat daftar admin...</td></tr>';
    } else if (setState.adminsError) {
      rowsHtml = '<tr><td colspan="6" class="py-8 px-4 text-center text-rose-600 text-xs font-semibold">' + escapeHtml(setState.adminsError) + '</td></tr>';
    } else if (!setState.admins.length) {
      rowsHtml = '<tr><td colspan="6" class="py-8 px-4 text-center text-slate-400">Belum ada data admin.</td></tr>';
    } else {
      var myUid = window.HR_ACCESS ? window.HR_ACCESS.user_id : null;
      rowsHtml = setState.admins.map(function(u) {
        var meta = getRoleMeta(u.role);
        var isMe = !!(myUid && u.user_id === myUid);
        var stBadge = u.is_active
          ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">Aktif</span>'
          : '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400 border border-slate-200 dark:border-slate-700">Nonaktif</span>';
        var meTag = isMe ? ' <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/20 dark:text-blue-300">Anda</span>' : '';
        return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
          '<td class="py-3 px-4"><div class="font-semibold text-[#0F2942] dark:text-white">' + escapeHtml(u.display_name || (u.email ? u.email.split('@')[0] : '-')) + meTag + '</div><div class="text-xs font-mono text-slate-500">' + escapeHtml(u.email || '-') + '</div></td>' +
          '<td class="py-3 px-4 whitespace-nowrap"><span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold border ' + meta.badgeCls + '">' + escapeHtml(meta.label) + '</span></td>' +
          '<td class="py-3 px-4 text-xs">' + summarizeAdminAccess(u) + '</td>' +
          '<td class="py-3 px-4 whitespace-nowrap">' + stBadge + '</td>' +
          '<td class="py-3 px-4 text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">' + escapeHtml(formatDateTimeWIB(u.last_sign_in_at)) + '</td>' +
          '<td class="py-3 px-4 text-right whitespace-nowrap">' +
            '<button type="button" onclick="window._hrSettingsOpenAdminModal(\'' + escapeHandlerString(u.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 mr-1.5">Edit</button>' +
            (!isMe ? '<button type="button" onclick="window._hrSettingsRemoveAdmin(\'' + escapeHandlerString(u.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">Hapus</button>' : '') +
          '</td>' +
        '</tr>';
      }).join('');
    }

    return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">' +
      '<div class="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">' +
        '<div>' +
          '<h3 class="text-sm font-bold text-[#0F2942] dark:text-white">Daftar Admin &amp; Hak Akses Granular</h3>' +
          '<p class="text-xs text-slate-500 mt-0.5">Atur akses per menu sidebar, izin aksi sensitif, hingga pembatasan lokasi penempatan per admin.</p>' +
        '</div>' +
        '<div class="flex items-center gap-2">' +
          '<button type="button" onclick="window._hrSettingsLoadAdmins(true)" class="px-3 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">↻ Muat Ulang</button>' +
          '<button type="button" onclick="window._hrSettingsOpenAdminModal()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white shadow-sm">+ Tambah Admin</button>' +
        '</div>' +
      '</div>' +
      '<div class="overflow-x-auto">' +
        '<table class="w-full text-left border-collapse text-sm">' +
          '<thead><tr class="border-b border-slate-200/80 dark:border-slate-800 bg-[#F7F9FC] dark:bg-slate-800/40 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">' +
            '<th class="py-3.5 px-4">Admin &amp; Email</th><th class="py-3.5 px-4">Role</th><th class="py-3.5 px-4">Ringkasan Hak Akses</th><th class="py-3.5 px-4">Status</th><th class="py-3.5 px-4">Login Terakhir</th><th class="py-3.5 px-4 text-right">Aksi</th>' +
          '</tr></thead>' +
          '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>' +
    '</div>';
  }

  window._hrSettingsLoadAdmins = function(showLoading) {
    if (!activeCompany || !window.hrCanAction('manage_admins')) return Promise.resolve();
    if (showLoading) { setState.adminsLoading = true; setState.adminsError = ''; renderSettingsPage(); }
    return sb.rpc('hr_admin_list_users', { p_company_id: activeCompany.id }).then(function(res) {
      setState.adminsLoading = false;
      if (res.error || !res.data || !res.data.ok) {
        setState.adminsError = (res.data && res.data.message) || (res.error && res.error.message) || 'Gagal memuat daftar admin.';
        setState.admins = [];
      } else {
        setState.adminsError = '';
        setState.admins = res.data.users || [];
      }
      if (setState.activeTab === 'admins') renderSettingsPage();
    });
  };

  window._hrSettingsOpenAdminModal = function(userRoleId) {
    if (!window.hrCanAccess('set', 'manage_admins')) return;
    var existing = userRoleId ? setState.admins.find(function(x) { return x.id === userRoleId; }) : null;
    if (userRoleId && !existing) return;
    var isEdit = !!existing;
    var curPerms = (existing && existing.permissions && Object.keys(existing.permissions).length)
      ? existing.permissions
      : {
          menus: ROLE_PRESETS.super_admin.menus.slice(),
          actions: ROLE_PRESETS.super_admin.actions.slice(),
          allowed_location_ids: null
        };
    var curRole = existing ? (existing.role || 'super_admin') : 'hr_ops';
    if (!existing) {
      curPerms = {
        menus: ROLE_PRESETS.hr_ops.menus.slice(),
        actions: ROLE_PRESETS.hr_ops.actions.slice(),
        allowed_location_ids: null
      };
    }
    var curMenus = Array.isArray(curPerms.menus) ? curPerms.menus : [];
    var curActions = Array.isArray(curPerms.actions) ? curPerms.actions : [];
    var curLocIds = Array.isArray(curPerms.allowed_location_ids) && curPerms.allowed_location_ids.length ? curPerms.allowed_location_ids : [];
    var scopeMode = locationScopeMode(curPerms.allowed_location_ids);
    var allLocs = (hrCache && (hrCache.allLocations || hrCache.locations)) || [];

    var presetBtns = Object.keys(ROLE_PRESETS).map(function(k) {
      var p = ROLE_PRESETS[k];
      return '<button type="button" onclick="window._hrSettingsApplyRolePreset(\'' + k + '\')" class="px-2.5 py-1.5 rounded-lg text-xs font-bold border transition-colors ' + p.badgeCls + ' hover:opacity-85">' + escapeHtml(p.label) + '</button>';
    }).join('');

    var menuChecks = ALL_MENUS.map(function(m) {
      var chk = curMenus.indexOf(m.key) !== -1 ? 'checked' : '';
      return '<label class="flex items-center gap-2 p-2 rounded-lg bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 text-xs font-semibold cursor-pointer">' +
        '<input type="checkbox" class="rbac-menu-chk rounded" value="' + m.key + '" ' + chk + ' />' +
        '<span class="font-mono text-[11px] text-[#0D9488]">' + m.num + '</span><span>' + escapeHtml(m.label) + '</span>' +
      '</label>';
    }).join('');

    var actionChecks = ALL_ACTIONS.map(function(a) {
      var chk = curActions.indexOf(a.key) !== -1 ? 'checked' : '';
      return '<label class="flex items-center gap-2 p-2 rounded-lg bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 text-xs font-semibold cursor-pointer">' +
        '<input type="checkbox" class="rbac-act-chk rounded" value="' + a.key + '" ' + chk + ' />' +
        '<span>' + escapeHtml(a.label) + '</span>' +
      '</label>';
    }).join('');

    // Pertahankan ID yang belum termuat agar edit nama tidak mengubah cakupan.
    var missing = curLocIds.filter(id => !allLocs.some(l => l.id === id));
    allLocs = allLocs.concat(missing.map(id => ({ id, nama_lokasi: 'Lokasi tidak tersedia (' + id + ')' })));
    var locChecks = allLocs.length
      ? allLocs.map(function(l) {
          var chk = curLocIds.indexOf(l.id) !== -1 ? 'checked' : '';
          return '<label class="flex items-center gap-2 text-xs py-1 cursor-pointer">' +
            '<input type="checkbox" class="rbac-loc-chk rounded" value="' + escapeHtml(l.id) + '" ' + chk + ' />' +
            '<span>' + escapeHtml(l.nama_lokasi) + (l.kota ? ' (' + escapeHtml(l.kota) + ')' : '') + '</span>' +
          '</label>';
        }).join('')
      : '<p class="text-xs text-slate-400">Belum ada data lokasi penempatan.</p>';

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold text-[#0F2942] dark:text-white">' + (isEdit ? 'Edit Hak Akses Admin' : '+ Tambah Admin Perusahaan') + '</h3><p class="text-xs text-slate-500 mt-0.5">' + (isEdit ? 'Perbarui hak akses akun ini.' : 'Jika email belum terdaftar, sistem akan otomatis membuatkan akun login dan password sementara.') + '</p></div>' +
        '<button type="button" onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<form id="adm-access-form" class="space-y-4">' +
        '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Email Akun <span class="text-rose-600">*</span></label><input type="email" id="adm-email" value="' + escapeHtml(existing ? (existing.email || '') : '') + '" ' + (isEdit ? 'readonly' : 'required') + ' placeholder="nama@perusahaan.com" class="' + INP_CLS + (isEdit ? ' opacity-75' : '') + '" /></div>' +
          '<div><label class="' + LBL_CLS + '">Nama Tampilan</label><input id="adm-name" value="' + escapeHtml(existing ? (existing.display_name || '') : '') + '" placeholder="Misal: Rina — PIC Surabaya" class="' + INP_CLS + '" /></div>' +
        '</div>' +
        (isEdit ? '' : '<div><label for="adm-password" class="' + LBL_CLS + '">Password Awal (opsional)</label>' +
          '<input type="password" autocomplete="new-password" id="adm-password" minlength="8" placeholder="Kosongkan untuk generate password otomatis" class="' + INP_CLS + '" />' +
          '<p class="mt-1 text-xs text-slate-500 dark:text-slate-400">Minimal 8 karakter. Password akun yang sudah terdaftar tetap sama.</p></div>') +
        '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">' +
          '<div>' +
            '<label class="' + LBL_CLS + '">Label Role</label>' +
            '<select id="adm-role" class="' + INP_CLS + '">' +
              '<option value="super_admin" ' + (curRole === 'super_admin' || curRole === 'owner' || curRole === 'admin' ? 'selected' : '') + '>Super Admin</option>' +
              '<option value="hr_ops" ' + (curRole === 'hr_ops' ? 'selected' : '') + '>HR Operasional</option>' +
              '<option value="bpjs_admin" ' + (curRole === 'bpjs_admin' ? 'selected' : '') + '>Admin BPJS</option>' +
              '<option value="pic_wilayah" ' + (curRole === 'pic_wilayah' ? 'selected' : '') + '>PIC Wilayah / Site</option>' +
              '<option value="custom" ' + (curRole === 'custom' ? 'selected' : '') + '>Custom</option>' +
            '</select>' +
          '</div>' +
          '<label class="flex items-center gap-2 p-2.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs font-bold cursor-pointer">' +
            '<input type="checkbox" id="adm-active" ' + (!existing || existing.is_active ? 'checked' : '') + ' class="rounded" /> Akun Admin Aktif' +
          '</label>' +
        '</div>' +
        '<div class="p-3 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200/70 dark:border-blue-800/50 space-y-2">' +
          '<div class="text-[11px] font-bold uppercase tracking-wider text-[#0F2942] dark:text-blue-200">Preset Role Cepat (Klik untuk mengisi otomatis, tetap bisa di-custom)</div>' +
          '<div class="flex flex-wrap gap-1.5">' + presetBtns + '</div>' +
        '</div>' +
        '<div class="space-y-2">' +
          '<div class="text-xs font-bold text-[#0F2942] dark:text-white">Akses Menu Sidebar (01–08)</div>' +
          '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">' + menuChecks + '</div>' +
        '</div>' +
        '<div class="space-y-2">' +
          '<div class="text-xs font-bold text-[#0F2942] dark:text-white">Izin Aksi Sensitif</div>' +
          '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">' + actionChecks + '</div>' +
        '</div>' +
        '<div class="p-3.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2.5">' +
          '<div class="flex flex-wrap items-center justify-between gap-2">' +
            '<span class="text-xs font-bold text-[#0F2942] dark:text-white">Batasan Lokasi Penempatan</span>' +
            '<div class="flex flex-wrap items-center gap-3 text-xs font-semibold">' +
              '<label class="inline-flex items-center gap-1.5 cursor-pointer"><input type="radio" name="adm-loc-scope" value="ALL" ' + (scopeMode === 'ALL' ? 'checked' : '') + ' onchange="window._hrSettingsToggleLocScope()" /> Semua Lokasi</label>' +
              '<label class="inline-flex items-center gap-1.5 cursor-pointer"><input type="radio" name="adm-loc-scope" value="SELECTED" ' + (scopeMode === 'SELECTED' ? 'checked' : '') + ' onchange="window._hrSettingsToggleLocScope()" /> Lokasi Pilihan</label>' +
              '<label class="inline-flex items-center gap-1.5 cursor-pointer"><input type="radio" name="adm-loc-scope" value="NONE" ' + (scopeMode === 'NONE' ? 'checked' : '') + ' onchange="window._hrSettingsToggleLocScope()" /> Tanpa Lokasi</label>' +
            '</div>' +
          '</div>' +
          '<div id="adm-loc-list" class="' + (scopeMode === 'SELECTED' ? '' : 'hidden') + ' max-h-36 overflow-y-auto pt-1 border-t border-slate-200 dark:border-slate-700">' + locChecks + '</div>' +
        '</div>' +
        '<div class="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-semibold border border-slate-200 dark:border-slate-700">Batal</button>' +
          '<button type="submit" id="btn-save-admin" class="px-5 py-2 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white">Simpan Akses Admin</button>' +
        '</div>' +
      '</form>'
    );
    const access = window.HR_ACCESS;
    document.getElementById('adm-access-form').onsubmit = ev => saveAdmin(ev, access, isEdit);
  };

  window._hrSettingsApplyRolePreset = function(presetKey) {
    var p = ROLE_PRESETS[presetKey];
    if (!p) return;
    var roleSel = document.getElementById('adm-role');
    if (roleSel) roleSel.value = presetKey;
    document.querySelectorAll('.rbac-menu-chk').forEach(function(cb) {
      cb.checked = p.menus.indexOf(cb.value) !== -1;
    });
    document.querySelectorAll('.rbac-act-chk').forEach(function(cb) {
      cb.checked = p.actions.indexOf(cb.value) !== -1;
    });
    // Pada akun lama, mengganti preset menu tidak boleh mengubah cakupan tersimpan.
    if (document.getElementById('adm-email')?.readOnly) return;
    var radios = document.querySelectorAll('input[name="adm-loc-scope"]');
    radios.forEach(function(r) { r.checked = (p.scopeAll ? r.value === 'ALL' : r.value === 'SELECTED'); });
    window._hrSettingsToggleLocScope();
  };

  window._hrSettingsToggleLocScope = function() {
    var sel = document.querySelector('input[name="adm-loc-scope"]:checked');
    var list = document.getElementById('adm-loc-list');
    if (list) list.classList.toggle('hidden', !sel || sel.value !== 'SELECTED');
  };

  function showAdminCredentials(account, notice) {
    const login = window.location.origin + '/admin';
    const title = notice ? 'Akun Login Dibuat' : 'Akun Admin Siap Digunakan';
    openModal(
      '<div id="adm-credentials" class="space-y-4 text-sm text-[#0F2942] dark:text-slate-100">' +
        '<h3 class="text-base font-bold">' + title + '</h3>' +
        (notice ? '<p role="alert" class="text-amber-700 dark:text-amber-300">' + escapeHtml(notice) + '</p>' : '') +
        '<dl class="space-y-3 rounded-xl bg-slate-50 dark:bg-slate-800 p-4 break-all">' +
          '<div><dt class="text-xs font-semibold">Email akun</dt><dd>' + escapeHtml(account.email) + '</dd></div>' +
          '<div><dt class="text-xs font-semibold">Password sementara</dt><dd class="font-mono tabular-nums select-all whitespace-pre-wrap">' + escapeHtml(account.temp_password) + '</dd></div>' +
          '<div><dt class="text-xs font-semibold">Link login</dt><dd><a class="underline" target="_blank" rel="noopener" href="' + escapeHtml(login) + '">' + escapeHtml(login) + '</a></dd></div>' +
        '</dl><p class="text-xs">Simpan password sebelum menutup jendela ini. Bagikan hanya kepada pemilik akun.</p>' +
        '<div class="flex flex-wrap justify-end gap-2">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border dark:border-slate-700">Tutup</button>' +
          (notice ? '' : '<button type="button" id="adm-copy-wa" class="px-4 py-2 rounded-xl font-bold bg-[#0F2942] dark:bg-[#1E3A5F] text-white">Salin Pesan WA</button>') +
        '</div></div>'
    );
    if (notice) return;
    document.getElementById('adm-copy-wa').onclick = async function() {
      const message = [
        'Akun Admin Veropsa Anda siap digunakan.',
        'Login: ' + login, 'Email: ' + account.email, 'Password sementara: ' + account.temp_password,
        '', 'Segera ganti password setelah login dan jangan bagikan kepada siapa pun.'
      ].join('\n');
      try {
        await navigator.clipboard.writeText(message);
        showToast('Pesan WA disalin.');
      } catch {
        showToast('Gagal menyalin pesan. Silakan salin secara manual.', true);
      }
    };
  }

  async function saveAdmin(ev, access, isEdit) {
    ev.preventDefault();
    const allowed = () => access && access === window.HR_ACCESS && access.company_id === activeCompany?.id &&
      window.hrCanAccess('set', 'manage_admins');
    if (!allowed()) return;
    const password = document.getElementById('adm-password');
    const email = document.getElementById('adm-email').value.trim().toLowerCase();
    var displayName = document.getElementById('adm-name').value.trim();
    var role = document.getElementById('adm-role').value;
    var isActive = document.getElementById('adm-active').checked;

    var menus = [];
    document.querySelectorAll('.rbac-menu-chk:checked').forEach(function(cb) { menus.push(cb.value); });
    if (!menus.length) { showToast('Pilih minimal 1 menu sidebar.', true); return; }

    var actions = [];
    document.querySelectorAll('.rbac-act-chk:checked').forEach(function(cb) { actions.push(cb.value); });

    var scopeEl = document.querySelector('input[name="adm-loc-scope"]:checked');
    if (!scopeEl || !['ALL', 'NONE', 'SELECTED'].includes(scopeEl.value)) {
      showToast('Pilih cakupan lokasi.', true);
      return;
    }
    var allowedLocs = scopeEl.value === 'ALL' ? null : [];
    if (scopeEl.value === 'SELECTED') {
      document.querySelectorAll('.rbac-loc-chk:checked').forEach(function(cb) { allowedLocs.push(cb.value); });
      if (!allowedLocs.length) {
        showToast('Pilih minimal satu lokasi atau ubah mode cakupan.', true);
        return;
      }
    }

    const btn = document.getElementById('btn-save-admin');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    btn.textContent = 'Menyimpan...';
    let account;
    const current = () => allowed() && btn.isConnected;
    const failed = message => {
      if (!current()) return;
      if (account?.status === 'created') {
        showAdminCredentials(account, 'Penyimpanan akses belum terkonfirmasi. Simpan password, lalu periksa daftar admin dan ulangi bila perlu. ' + message);
      } else {
        showToast(message, true);
      }
    };
    try {
      if (!isEdit) {
        const token = await getAdminAccessToken();
        if (!current()) return;
        const response = await fetch('/api/admin/provision-user', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            company_id: access.company_id, email, display_name: displayName,
            custom_password: password.value || undefined
          })
        });
        const result = await response.json();
        if (!current()) return;
        if (!response.ok) return failed(result.message || 'Gagal membuat akun login.');
        if (!['created', 'existing'].includes(result.status) || !result.user_id || result.email !== email ||
            (result.status === 'created' && !result.temp_password)) return failed('Respons akun login tidak valid.');
        account = result;
        password.value = '';
      }
      const res = await sb.rpc('hr_admin_upsert_user_by_email', {
        p_company_id: access.company_id,
        p_email: email,
        p_role: role,
        p_display_name: displayName || null,
        p_permissions: { menus, actions, allowed_location_ids: allowedLocs },
        p_is_active: isActive
      });
      if (!current()) return;
      if (res.error || !res.data?.ok) return failed(res.data?.message || res.error?.message || 'Gagal menyimpan admin.');
      if (account?.status === 'created') {
        showAdminCredentials(account, isActive ? '' : 'Akses admin disimpan dalam keadaan nonaktif.');
      } else {
        closeModal();
        showToast(account ? 'Akses admin berhasil ditambahkan (menggunakan akun login yang sudah terdaftar).' : res.data.message || 'Akses admin tersimpan');
      }
      window._hrSettingsLoadAdmins(true);
    } catch {
      failed('Periksa koneksi dan sesi login Anda.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Simpan Akses Admin';
    }
  }

  window._hrSettingsRemoveAdmin = function(userRoleId) {
    var u = setState.admins.find(function(x) { return x.id === userRoleId; });
    var lbl = u ? (u.display_name || u.email) : 'admin ini';
    if (!confirm('Hapus akses "' + lbl + '" dari perusahaan ini?')) return;
    sb.rpc('hr_admin_remove_user', {
      p_company_id: activeCompany.id,
      p_user_role_id: userRoleId
    }).then(function(res) {
      if (res.error || !res.data || !res.data.ok) {
        showToast((res.data && res.data.message) || (res.error && res.error.message) || 'Gagal menghapus admin.', true);
        return;
      }
      showToast(res.data.message || 'Akses admin dihapus');
      window._hrSettingsLoadAdmins(true);
    });
  };

  // ----- TAB 3: ATURAN OPERASIONAL & KALENDER LIBUR NASIONAL -----
  function renderTabOps() {
    var rules = window.hrGetOpsRules();
    var holList = setState.holidaysDraft;
    var holRowsHtml = holList.length
      ? holList.map(function(h) {
          return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
            '<td class="py-2.5 px-3 font-mono text-xs font-bold tabular-nums whitespace-nowrap">' + escapeHtml(h.date) + '</td>' +
            '<td class="py-2.5 px-3 text-xs text-slate-700 dark:text-slate-200">' + escapeHtml(h.name) + '</td>' +
            '<td class="py-2.5 px-3 text-right"><button type="button" onclick="window._hrSettingsRemoveHoliday(\'' + escapeHandlerString(h.date) + '\')" class="px-2 py-0.5 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">✕</button></td>' +
          '</tr>';
        }).join('')
      : '<tr><td colspan="3" class="py-5 px-3 text-center text-xs text-slate-400">Belum ada tanggal merah tersimpan. Tambahkan tanggal libur nasional agar otomatis terpakai di Evaluasi &amp; Matriks Presensi.</td></tr>';

    return '<form onsubmit="window._hrSettingsSaveOps(event)" class="grid grid-cols-1 lg:grid-cols-2 gap-5">' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm space-y-4">' +
        '<div>' +
          '<h3 class="text-sm font-bold text-[#0F2942] dark:text-white">Aturan Presensi &amp; Pengamanan Lapangan</h3>' +
          '<p class="text-xs text-slate-500 mt-0.5">Disimpan pada konfigurasi fitur perusahaan (<code>companies.features</code>).</p>' +
        '</div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3.5">' +
          '<div>' +
            '<label class="' + LBL_CLS + '">Batas Jam Lupa Pulang (Jam)</label>' +
            '<input type="number" id="set-ops-shift" min="8" max="72" value="' + escapeHtml(rules.max_shift_hours) + '" required class="' + INP_CLS + ' font-mono tabular-nums" />' +
            '<p class="text-[11px] text-slate-500 mt-1">Default 28 jam (aman untuk shift 24 jam).</p>' +
          '</div>' +
          '<div>' +
            '<label class="' + LBL_CLS + '">Toleransi Keterlambatan (Menit)</label>' +
            '<input type="number" id="set-ops-late" min="0" max="120" value="' + escapeHtml(rules.late_tolerance_min) + '" required class="' + INP_CLS + ' font-mono tabular-nums" />' +
            '<p class="text-[11px] text-slate-500 mt-1">Default 15 menit dari jadwal masuk.</p>' +
          '</div>' +
        '</div>' +
        '<div class="p-3.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">' +
          '<label class="flex items-center justify-between gap-3 cursor-pointer">' +
            '<div>' +
              '<div class="text-xs font-bold text-[#0F2942] dark:text-white">Verifikasi Wajah Otomatis (face-api.js)</div>' +
              '<div class="text-[11px] text-slate-500">Aktifkan pencocokan biometrik wajah saat presensi masuk/pulang.</div>' +
            '</div>' +
            '<input type="checkbox" id="set-ops-face" ' + (rules.face_rec_enabled ? 'checked' : '') + ' class="w-4 h-4 rounded shrink-0" />' +
          '</label>' +
          '<div class="pt-2 border-t border-slate-200 dark:border-slate-700">' +
            '<label class="' + LBL_CLS + '">Batas Akurasi GPS Maksimal (Meter)</label>' +
            '<input type="number" id="set-ops-gps" min="15" max="1000" value="' + escapeHtml(rules.max_gps_accuracy_m) + '" required class="' + INP_CLS + ' font-mono tabular-nums max-w-[180px]" />' +
            '<p class="text-[11px] text-slate-500 mt-1">Default 100 m. Sinyal GPS lebih meleset dari batas ini akan ditandai/ditolak.</p>' +
          '</div>' +
        '</div>' +
        '<div class="flex justify-end pt-1">' +
          '<button type="submit" class="px-5 py-2.5 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white shadow-sm">Simpan Aturan &amp; Kalender Libur</button>' +
        '</div>' +
      '</div>' +

      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm space-y-4">' +
        '<div>' +
          '<h3 class="text-sm font-bold text-[#0F2942] dark:text-white">Kalender Tanggal Merah / Libur Nasional</h3>' +
          '<p class="text-xs text-slate-500 mt-0.5">Otomatis terisi saat membuka Periode Penilaian baru &amp; otomatis ditandai libur di Matriks Presensi.</p>' +
        '</div>' +
        '<div class="flex flex-wrap gap-2">' +
          '<input type="date" id="set-hol-date" class="px-3 py-2 text-xs font-mono rounded-xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />' +
          '<input type="text" id="set-hol-name" placeholder="Keterangan (misal: Hari Raya Natal)" class="flex-1 min-w-[160px] px-3 py-2 text-xs rounded-xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />' +
          '<button type="button" onclick="window._hrSettingsAddHoliday()" class="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#0D9488] hover:bg-teal-700 text-white whitespace-nowrap">+ Tambah</button>' +
        '</div>' +
        '<div class="border border-slate-200 dark:border-slate-700 rounded-xl overflow-hidden max-h-72 overflow-y-auto">' +
          '<table class="w-full text-left border-collapse">' +
            '<thead><tr class="bg-[#F7F9FC] dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700 text-[10px] font-bold uppercase tracking-wider text-slate-500"><th class="py-2 px-3">Tanggal</th><th class="py-2 px-3">Keterangan Libur</th><th class="py-2 px-3 text-right">Hapus</th></tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' + holRowsHtml + '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="text-[11px] text-slate-500">Total tersusun: <b class="tabular-nums text-[#0F2942] dark:text-white">' + holList.length + '</b> hari libur. Jangan lupa klik <b>Simpan Aturan &amp; Kalender Libur</b>.</div>' +
      '</div>' +
    '</form>';
  }

  window._hrSettingsAddHoliday = function() {
    var dt = (document.getElementById('set-hol-date') || {}).value || '';
    var nm = String((document.getElementById('set-hol-name') || {}).value || '').trim() || 'Libur Nasional';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dt)) { showToast('Pilih tanggal libur terlebih dahulu.', true); return; }
    var exists = setState.holidaysDraft.some(function(h) { return h.date === dt; });
    if (exists) {
      setState.holidaysDraft = setState.holidaysDraft.map(function(h) { return h.date === dt ? { date: dt, name: nm } : h; });
    } else {
      setState.holidaysDraft.push({ date: dt, name: nm });
      setState.holidaysDraft.sort(function(a, b) { return a.date.localeCompare(b.date); });
    }
    renderSettingsPage();
  };

  window._hrSettingsRemoveHoliday = function(ymd) {
    setState.holidaysDraft = setState.holidaysDraft.filter(function(h) { return h.date !== ymd; });
    renderSettingsPage();
  };

  window._hrSettingsSaveOps = function(ev) {
    ev.preventDefault();
    if (!activeCompany) return;
    var maxShift = parseInt(document.getElementById('set-ops-shift').value, 10) || 28;
    var lateTol = parseInt(document.getElementById('set-ops-late').value, 10);
    if (isNaN(lateTol) || lateTol < 0) lateTol = 15;
    var faceOn = document.getElementById('set-ops-face').checked;
    var gpsAcc = parseInt(document.getElementById('set-ops-gps').value, 10) || 100;

    var newOps = {
      max_shift_hours: maxShift,
      late_tolerance_min: lateTol,
      face_rec_enabled: faceOn,
      max_gps_accuracy_m: gpsAcc
    };
    var newFeatures = Object.assign({}, activeCompany.features || {}, {
      ops_rules: newOps,
      national_holidays: setState.holidaysDraft.slice()
    });

    sb.from('companies').update({ features: newFeatures, updated_at: new Date().toISOString() }).eq('id', activeCompany.id).then(function(r) {
      if (r.error) { showToast(r.error.message, true); return; }
      activeCompany.features = newFeatures;
      if (typeof activeFeatures !== 'undefined') activeFeatures = newFeatures;
      window.hrLogAudit('PENGATURAN', 'UPDATE_OPS_RULES', 'Aturan Operasional & Kalender Libur', {
        max_shift_hours: maxShift,
        late_tolerance_min: lateTol,
        face_rec_enabled: faceOn,
        max_gps_accuracy_m: gpsAcc,
        holidays_count: setState.holidaysDraft.length
      });
      showToast('Aturan operasional & kalender libur tersimpan');
      renderSettingsPage();
    });
  };

  // ----- TAB 4: INTEGRASI & PENYIMPANAN -----
  function getSavedStorageProvider() {
    var feat = (activeCompany && activeCompany.features) || {};
    var integ = (activeCompany && activeCompany.integrations) || {};
    if (typeof window.hrisGetActiveStorageProvider === 'function') {
      return window.hrisGetActiveStorageProvider(feat, integ);
    }
    var p = String(feat.storage_provider || integ.storage_provider || 'google_apps_script').trim().toLowerCase();
    return p === 'cloudflare_r2' ? 'cloudflare_r2' : 'google_apps_script';
  }

  function renderTabInteg() {
    var integ = (activeCompany && activeCompany.integrations) || {};
    var drvUrl = String(integ.people_drive_webhook || '').trim();
    var drvSec = String(integ.people_drive_secret || '').trim();
    var savedProv = getSavedStorageProvider();
    var activeProv = setState.storageProviderDraft || savedProv;
    var isR2 = activeProv === 'cloudflare_r2';
    var isGas = activeProv === 'google_apps_script';
    var isDirtyProv = activeProv !== savedProv;

    var r2Badge = '';
    if (setState.r2Status) {
      var r2Cls = setState.r2Status.ok
        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200 dark:border-rose-500/30';
      r2Badge = '<div class="p-3 rounded-xl border text-xs font-bold ' + r2Cls + '">' + escapeHtml(setState.r2Status.text) + '</div>';
    }

    var statusBadge = '';
    if (setState.webhookStatus) {
      var stCls = setState.webhookStatus.ok
        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200 dark:border-rose-500/30';
      statusBadge = '<div class="p-3 rounded-xl border text-xs font-bold ' + stCls + '">' + escapeHtml(setState.webhookStatus.text) + '</div>';
    }

    var cardActiveCls = 'border-2 border-[#0F2942] dark:border-slate-300 bg-slate-50/90 dark:bg-slate-800/80 text-left';
    var cardIdleCls = 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/40 hover:border-[#0F2942]/60 dark:hover:border-slate-500 text-left';

    return '<div class="max-w-3xl space-y-5">' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-sm space-y-5">' +
        '<div>' +
          '<h3 class="text-sm font-bold text-[#0F2942] dark:text-white">Penyimpanan Foto Presensi &amp; Bukti Operasional</h3>' +
          '<p class="text-xs font-semibold text-teal-700 dark:text-teal-300 mt-1">Penyimpanan aktif (' + (savedProv === 'cloudflare_r2' ? 'Cloudflare R2' : 'Google Apps Script') + ')</p>' +
          '<p class="text-xs text-slate-500 mt-0.5">Pilih jalur utama penyimpanan foto. Klik kartu lalu tekan <b>Simpan Integrasi</b> agar langsung aktif di Portal Karyawan &amp; Evaluasi.</p>' +
          '<div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-3">' +
            '<button type="button" id="card-prov-r2" onclick="window._hrSettingsSelectProvider(\'cloudflare_r2\')" class="p-3 rounded-xl transition-colors cursor-pointer ' + (isR2 ? cardActiveCls : cardIdleCls) + '">' +
              '<div class="flex items-center justify-between gap-1">' +
                '<span class="text-xs font-extrabold text-[#0F2942] dark:text-white">Cloudflare R2</span>' +
                (isR2
                  ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold ' + (savedProv === 'cloudflare_r2' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300' : 'bg-slate-200 text-[#0F2942] dark:bg-slate-700 dark:text-white') + '">' + (savedProv === 'cloudflare_r2' ? 'Aktif' : 'Dipilih') + '</span>'
                  : '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-teal-50 text-[#0D9488] dark:bg-teal-500/20 dark:text-teal-300">Siap Pakai</span>') +
              '</div>' +
              '<p class="text-[11px] text-slate-600 dark:text-slate-300 mt-1">Zero egress storage via Worker (<code>/api/upload-photo</code>). Cepat &amp; stabil.</p>' +
            '</button>' +
            '<button type="button" id="card-prov-gas" onclick="window._hrSettingsSelectProvider(\'google_apps_script\')" class="p-3 rounded-xl transition-colors cursor-pointer ' + (isGas ? cardActiveCls : cardIdleCls) + '">' +
              '<div class="flex items-center justify-between gap-1">' +
                '<span class="text-xs font-extrabold text-[#0F2942] dark:text-white">Google Apps Script</span>' +
                (isGas
                  ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold ' + (savedProv === 'google_apps_script' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300' : 'bg-slate-200 text-[#0F2942] dark:bg-slate-700 dark:text-white') + '">' + (savedProv === 'google_apps_script' ? 'Aktif' : 'Dipilih') + '</span>'
                  : '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 dark:bg-slate-700 text-slate-600 dark:text-slate-300">Fallback</span>') +
              '</div>' +
              '<p class="text-[11px] text-slate-600 dark:text-slate-300 mt-1">Kurir webhook ke Google Drive perusahaan (+ fallback otomatis non-publik).</p>' +
            '</button>' +
            '<div class="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 opacity-70 cursor-not-allowed">' +
              '<div class="flex items-center justify-between gap-1"><span class="text-xs font-bold text-slate-700 dark:text-slate-200">Google Drive Direct</span><span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300">Segera Hadir</span></div>' +
              '<p class="text-[11px] text-slate-500 mt-1">OAuth direct upload tanpa webhook.</p>' +
            '</div>' +
          '</div>' +
          (isDirtyProv
            ? '<div class="mt-2.5 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-[11px] font-semibold text-amber-800 dark:text-amber-200">Perubahan provider belum disimpan. Klik tombol <b>Simpan Integrasi</b> di bawah untuk menerapkan.</div>'
            : '') +
        '</div>' +

        '<div class="p-4 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">' +
          '<div class="flex flex-wrap items-center justify-between gap-2">' +
            '<div>' +
              '<div class="text-xs font-extrabold text-[#0F2942] dark:text-white">Status Koneksi Cloudflare R2</div>' +
              '<div class="text-[11px] text-slate-500">Klik Tes Koneksi R2 untuk memeriksa kesiapan penyimpanan foto.</div>' +
            '</div>' +
            '<button type="button" id="btn-test-r2" onclick="window._hrSettingsTestR2()" class="px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-slate-800 text-[#0F2942] dark:text-slate-100 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap">Tes Koneksi R2</button>' +
          '</div>' +
          r2Badge +
        '</div>' +

        '<form onsubmit="window._hrSettingsSaveInteg(event)" class="space-y-4 pt-3 border-t border-slate-100 dark:border-slate-800">' +
          '<div>' +
            '<div class="text-xs font-bold text-[#0F2942] dark:text-white mb-0.5">Konfigurasi Google Apps Script ' + (isR2 ? '<span class="font-semibold text-slate-500">(Cadangan / Fallback Non-Publik)</span>' : '<span class="font-semibold text-[#0F2942] dark:text-slate-200">(Provider Utama)</span>') + '</div>' +
            (isR2
              ? '<p class="text-[11px] text-slate-500 mb-3">Opsional saat Cloudflare R2 aktif. Jika diisi, sistem otomatis mem-fallback upload foto presensi/pengajuan ke Google Drive apabila R2 sedang gangguan.</p>'
              : '<p class="text-[11px] text-slate-500 mb-3">Digunakan sebagai kurir utama upload foto presensi dan pengajuan ke Google Drive perusahaan.</p>') +
            '<label class="' + LBL_CLS + '">Link Kurir Foto Google Drive (Webhook URL)</label>' +
            '<input id="set-drv-url" type="url" value="' + escapeHtml(drvUrl) + '" placeholder="https://script.google.com/macros/s/.../exec" class="' + INP_CLS + ' font-mono text-xs" />' +
          '</div>' +
          '<div>' +
            '<label class="' + LBL_CLS + '">Kunci Rahasia Kurir Foto (Drive Secret)</label>' +
            '<div class="flex items-center gap-2">' +
              '<input id="set-drv-sec" type="password" value="' + escapeHtml(drvSec) + '" autocomplete="new-password" placeholder="Kunci rahasia Apps Script klien ini" class="' + INP_CLS + ' font-mono text-xs flex-1" />' +
              '<button type="button" id="btn-toggle-drv-sec" onclick="window._hrSettingsToggleSecret()" class="px-3.5 py-2 rounded-xl text-xs font-bold bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700 whitespace-nowrap">Lihat</button>' +
            '</div>' +
          '</div>' +
          statusBadge +
          '<div class="flex flex-wrap items-center justify-between gap-2 pt-2">' +
            '<button type="button" id="btn-test-webhook" onclick="window._hrSettingsTestWebhook()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-white dark:bg-slate-800 text-[#0F2942] dark:text-slate-100 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700">Tes Koneksi Webhook</button>' +
            '<button type="submit" class="px-5 py-2.5 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white shadow-sm">Simpan Integrasi</button>' +
          '</div>' +
        '</form>' +
      '</div>' +
      renderArchiveManagerCard() +
    '</div>';
  }

  // ----- SUB-PANEL TAB 4: MANAJEMEN ARSIP & BACKUP FOTO (CLOUDFLARE R2) -----
  function formatArchiveBytes(bytes) {
    var b = Number(bytes) || 0;
    if (b <= 0) return '0 MB';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    if (b < 1024 * 1024 * 1024) return (b / (1024 * 1024)).toFixed(2) + ' MB';
    return (b / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function getArchiveCatLabel(catKey) {
    for (var i = 0; i < ARCHIVE_CATEGORIES.length; i++) {
      if (ARCHIVE_CATEGORIES[i].val === catKey) return ARCHIVE_CATEGORIES[i].label;
    }
    return catKey || 'Lainnya';
  }

  function getArchivePeriodLabel(year, month) {
    var mLabel = 'Semua Bulan';
    for (var i = 0; i < ARCHIVE_MONTHS.length; i++) {
      if (ARCHIVE_MONTHS[i].val === month) { mLabel = ARCHIVE_MONTHS[i].label; break; }
    }
    if (year && month) return mLabel + ' ' + year;
    if (year) return 'Semua Bulan ' + year;
    if (month) return mLabel + ' (Semua Tahun)';
    return 'Seluruh Periode';
  }

  function getAllowedArchiveLocations() {
    var locs = (typeof hrCache !== 'undefined' && hrCache && Array.isArray(hrCache.locations)) ? hrCache.locations : [];
    var allowedIds = (typeof window.hrGetAllowedLocationIds === 'function') ? window.hrGetAllowedLocationIds() : null;
    if (Array.isArray(allowedIds)) {
      return locs.filter(function(l) { return allowedIds.indexOf(l.id) !== -1; });
    }
    return locs;
  }

  function getArchiveLocationName(locId) {
    if (!locId) return 'Semua Lokasi';
    var locs = getAllowedArchiveLocations();
    for (var i = 0; i < locs.length; i++) {
      if (locs[i].id === locId) return locs[i].nama_lokasi || 'Lokasi';
    }
    var allLocs = (typeof hrCache !== 'undefined' && hrCache && Array.isArray(hrCache.locations)) ? hrCache.locations : [];
    for (var j = 0; j < allLocs.length; j++) {
      if (allLocs[j].id === locId) return allLocs[j].nama_lokasi || 'Lokasi';
    }
    return 'Lokasi Terpilih';
  }

  function sanitizePathSegment(str, maxLen) {
    var limit = maxLen || 60;
    var s = String(str == null ? '' : str)
      .trim()
      .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[_\.]+|[_\.]+$/g, '');
    if (s.length > limit) {
      s = s.slice(0, limit).replace(/[_\.]+$/g, '');
    }
    return s || 'Tanpa_Nama';
  }
  window._hrSettingsSanitizePathSegment = sanitizePathSegment;

  function extractR2KeyFromUrl(url) {
    var raw = String(url || '').trim();
    if (!raw || raw.indexOf('/api/photo') === -1) return '';
    var m = raw.match(/[?&]key=([^&#]+)/i);
    if (!m || !m[1]) return '';
    try {
      return decodeURIComponent(m[1].replace(/\+/g, '%20')).trim();
    } catch (e) {
      return m[1].trim();
    }
  }
  window._hrSettingsExtractR2Key = extractR2KeyFromUrl;

  function formatTimeCompactWIB(iso) {
    if (!iso) return '';
    try {
      var hhmm = (typeof getHHMMWIB === 'function')
        ? getHHMMWIB(iso)
        : new Date(new Date(iso).getTime() + 7 * 3600 * 1000).toISOString().slice(11, 16);
      return String(hhmm || '').replace(/:/g, '');
    } catch (e) {
      return '';
    }
  }

  function formatDateSafeWIB(isoOrYmd) {
    if (!isoOrYmd) return '';
    var s = String(isoOrYmd).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    try {
      return (typeof getDateWIB === 'function')
        ? getDateWIB(s)
        : new Date(new Date(s).getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
    } catch (e) {
      return s.slice(0, 10);
    }
  }

  function formatRequestJenisLabel(jenis) {
    var j = String(jenis || '').trim().toUpperCase();
    var map = {
      SAKIT: 'Sakit',
      IZIN: 'Izin',
      CUTI: 'Cuti',
      DINAS_LUAR: 'DL',
      DL: 'DL',
      LUPA_MASUK: 'Lupa_Masuk',
      LUPA_PULANG: 'Lupa_Pulang'
    };
    return map[j] || (j ? j.charAt(0) + j.slice(1).toLowerCase() : 'Pengajuan');
  }

  function shiftYmd(ymd, deltaDays) {
    if (typeof addDaysStr === 'function') return addDaysStr(ymd, deltaDays);
    var p = ymd.split('-');
    return new Date(Date.UTC(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10) + deltaDays)).toISOString().slice(0, 10);
  }

  function computeMetadataDateBounds(year, month) {
    if (!year) return null;
    var y = parseInt(year, 10);
    if (isNaN(y)) return null;
    var startYmd, endYmd;
    if (month) {
      var m = parseInt(month, 10);
      var lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      startYmd = year + '-' + String(m).padStart(2, '0') + '-01';
      endYmd = year + '-' + String(m).padStart(2, '0') + '-' + String(lastDay).padStart(2, '0');
    } else {
      startYmd = year + '-01-01';
      endYmd = year + '-12-31';
    }
    // Padding ±7 hari untuk shift lewat tengah malam / pengajuan lintas batas bulan
    var padStart = shiftYmd(startYmd, -7);
    var padEnd = shiftYmd(endYmd, 7);
    return {
      startDate: padStart,
      endDate: padEnd,
      startIso: padStart + 'T00:00:00+07:00',
      endIso: padEnd + 'T23:59:59+07:00'
    };
  }

  function safeSupabaseRows(promise) {
    return Promise.resolve(promise).then(function(r) {
      return (r && !r.error && Array.isArray(r.data)) ? r.data : [];
    }).catch(function() {
      return [];
    });
  }

  function buildR2PhotoMetadataMap(companyId, year, month) {
    var metaMap = new Map();
    if (!companyId || typeof sb === 'undefined' || !sb || typeof sb.from !== 'function') {
      return Promise.resolve(metaMap);
    }

    var bounds = computeMetadataDateBounds(year, month);

    var qLocs = sb.from('hris_locations').select('id, nama_lokasi, kota').eq('company_id', companyId);
    var qEmps = sb.from('hris_employees').select('id, nama_lengkap, location_id').eq('company_id', companyId);

    var qAtt = sb.from('hris_attendance')
      .select('employee_id, location_id, tanggal, jam_masuk, jam_pulang, foto_masuk_url, foto_pulang_url')
      .eq('company_id', companyId)
      .or('foto_masuk_url.not.is.null,foto_pulang_url.not.is.null');
    if (bounds) qAtt = qAtt.gte('tanggal', bounds.startDate).lte('tanggal', bounds.endDate);

    var qReq = sb.from('hris_requests').select('*').eq('company_id', companyId);
    if (bounds) qReq = qReq.gte('tanggal', bounds.startDate).lte('tanggal', bounds.endDate);

    var qInc = sb.from('os_incidents').select('*').eq('company_id', companyId);
    if (bounds) qInc = qInc.gte('incident_date', bounds.startDate).lte('incident_date', bounds.endDate);

    var qEval = sb.from('os_evaluations').select('*').eq('company_id', companyId);
    if (bounds) qEval = qEval.gte('created_at', bounds.startIso).lte('created_at', bounds.endIso);

    var qFb = sb.from('os_public_feedback').select('*').eq('company_id', companyId);
    if (bounds) qFb = qFb.gte('created_at', bounds.startIso).lte('created_at', bounds.endIso);

    return Promise.all([
      safeSupabaseRows(qLocs),
      safeSupabaseRows(qEmps),
      safeSupabaseRows(qAtt),
      safeSupabaseRows(qReq),
      safeSupabaseRows(qInc),
      safeSupabaseRows(qEval),
      safeSupabaseRows(qFb)
    ]).then(function(results) {
      var locs = results[0];
      var emps = results[1];
      var atts = results[2];
      var reqs = results[3];
      var incs = results[4];
      var evals = results[5];
      var fbs = results[6];

      var locMap = {};
      if ((!locs || !locs.length) && typeof hrCache !== 'undefined' && hrCache && Array.isArray(hrCache.locations)) {
        locs = hrCache.locations;
      }
      (locs || []).forEach(function(l) {
        if (l && l.id) locMap[l.id] = l.nama_lokasi || 'Lokasi';
      });

      var empMap = {};
      (emps || []).forEach(function(e) {
        if (e && e.id) empMap[e.id] = { nama: e.nama_lengkap || 'Karyawan', location_id: e.location_id || '' };
      });

      function putMeta(url, info) {
        var key = extractR2KeyFromUrl(url);
        if (!key) return;
        metaMap.set(key, info);
      }

      // 1. Presensi (hris_attendance)
      atts.forEach(function(row) {
        var emp = empMap[row.employee_id] || {};
        var locId = row.location_id || emp.location_id || '';
        var locName = locMap[locId] || 'Tanpa_Lokasi';
        var empName = emp.nama || 'Karyawan';
        var fotoIn = row.foto_masuk_url || row.foto_masuk || '';
        var fotoOut = row.foto_pulang_url || row.foto_pulang || '';
        var tIn = row.jam_masuk || row.waktu_masuk || '';
        var tOut = row.jam_pulang || row.waktu_pulang || '';
        var dateIn = row.tanggal || formatDateSafeWIB(tIn);
        var dateOut = row.tanggal || formatDateSafeWIB(tOut);

        if (fotoIn) {
          var hhIn = formatTimeCompactWIB(tIn);
          putMeta(fotoIn, {
            location_id: locId,
            location_name: locName,
            employee_name: empName,
            date_str: dateIn,
            label: hhIn ? ('MASUK_' + hhIn) : 'MASUK',
            category_label: 'Presensi'
          });
        }
        if (fotoOut) {
          var hhOut = formatTimeCompactWIB(tOut);
          putMeta(fotoOut, {
            location_id: locId,
            location_name: locName,
            employee_name: empName,
            date_str: dateOut,
            label: hhOut ? ('PULANG_' + hhOut) : 'PULANG',
            category_label: 'Presensi'
          });
        }
      });

      // 2. Pengajuan (hris_requests)
      reqs.forEach(function(row) {
        var foto = row.foto_bukti_url || row.foto_url || '';
        if (!foto) return;
        var emp = empMap[row.employee_id] || {};
        var locId = row.location_id || emp.location_id || '';
        putMeta(foto, {
          location_id: locId,
          location_name: locMap[locId] || 'Tanpa_Lokasi',
          employee_name: emp.nama || 'Karyawan',
          date_str: row.tanggal || row.tanggal_mulai || formatDateSafeWIB(row.created_at),
          label: formatRequestJenisLabel(row.jenis),
          category_label: 'Pengajuan'
        });
      });

      // 3. Log Insiden (os_incidents)
      incs.forEach(function(row) {
        var emp = empMap[row.employee_id] || {};
        var locId = row.location_id || emp.location_id || '';
        var locName = locMap[locId] || 'Tanpa_Lokasi';
        var empName = emp.nama || 'Karyawan';
        var catCode = String(row.category || 'INSIDEN').trim();
        var dStr = row.incident_date || formatDateSafeWIB(row.created_at);
        if (row.photo_url) {
          putMeta(row.photo_url, {
            location_id: locId,
            location_name: locName,
            employee_name: empName,
            date_str: dStr,
            label: catCode + '_bukti',
            category_label: 'Insiden'
          });
        }
        if (row.resolution_photo_url) {
          putMeta(row.resolution_photo_url, {
            location_id: locId,
            location_name: locName,
            employee_name: empName,
            date_str: dStr,
            label: catCode + '_tindaklanjut',
            category_label: 'Insiden'
          });
        }
      });

      // 4. Evaluasi Korlap & Pejabat (os_evaluations)
      evals.forEach(function(row) {
        if (!row.photo_url) return;
        var emp = empMap[row.employee_id] || {};
        var locId = row.location_id || emp.location_id || '';
        var evType = String(row.evaluator_type || '').toUpperCase();
        var lbl = evType === 'PEJABAT' ? 'Eval_Pejabat' : 'Eval_Korlap';
        putMeta(row.photo_url, {
          location_id: locId,
          location_name: locMap[locId] || 'Tanpa_Lokasi',
          employee_name: emp.nama || 'Karyawan',
          date_str: formatDateSafeWIB(row.submitted_at || row.created_at),
          label: lbl,
          category_label: 'Evaluasi'
        });
      });

      // 5. Saran Publik (os_public_feedback)
      fbs.forEach(function(row) {
        if (!row.photo_url) return;
        var locId = row.location_id || '';
        var area = String(row.service_area || 'Layanan').trim();
        var rating = Number(row.rating) || 0;
        putMeta(row.photo_url, {
          location_id: locId,
          location_name: locMap[locId] || 'Tanpa_Lokasi',
          employee_name: String(row.employee_name_hint || '').trim() || area,
          date_str: formatDateSafeWIB(row.created_at),
          label: area + '_Bintang' + rating,
          category_label: 'Saran_Publik'
        });
      });

      return metaMap;
    });
  }
  window._hrSettingsBuildR2PhotoMetadataMap = buildR2PhotoMetadataMap;

  function applyArchiveLocationFilter(rawData, metadataMap, locationId) {
    if (!rawData) return null;
    var allFiles = Array.isArray(rawData.files) ? rawData.files : [];
    var allowedIds = (typeof window.hrGetAllowedLocationIds === 'function') ? window.hrGetAllowedLocationIds() : null;
    var hasScopeRestriction = Array.isArray(allowedIds);
    var filterLocId = String(locationId || '').trim();

    var byCat = {
      presensi: { count: 0, bytes: 0 },
      pengajuan: { count: 0, bytes: 0 },
      insiden: { count: 0, bytes: 0 },
      evaluasi: { count: 0, bytes: 0 },
      saran_publik: { count: 0, bytes: 0 }
    };
    var filteredFiles = [];
    var totalBytes = 0;
    var matchedCount = 0;
    var unmatchedCount = 0;

    allFiles.forEach(function(f) {
      var key = String((f && f.key) || '');
      var meta = (metadataMap && typeof metadataMap.get === 'function') ? metadataMap.get(key) : null;

      if (hasScopeRestriction && (!meta || !allowedIds.includes(meta.location_id))) return;
      if (filterLocId && (!meta || meta.location_id !== filterLocId)) return;

      if (meta) matchedCount++;
      else unmatchedCount++;

      var parts = key.split('/');
      var cat = parts[1] || 'presensi';
      var sz = Number(f.size) || 0;
      totalBytes += sz;
      if (!byCat[cat]) byCat[cat] = { count: 0, bytes: 0 };
      byCat[cat].count++;
      byCat[cat].bytes += sz;
      filteredFiles.push(f);
    });

    return {
      ok: true,
      company_slug: rawData.company_slug || '',
      total_files: filteredFiles.length,
      total_bytes: totalBytes,
      truncated: !!rawData.truncated,
      by_category: byCat,
      files: filteredFiles,
      matched_count: matchedCount,
      unmatched_count: unmatchedCount,
      location_id: filterLocId,
      location_name: getArchiveLocationName(filterLocId)
    };
  }

  function buildArchiveZipPlan(files, metadataMap, layout) {
    var mode = (layout === 'lokasi_tanggal' || layout === 'kategori_lokasi') ? layout : 'lokasi_kategori';
    var usedPaths = {}; // lowercase path -> true (anti-tabrakan Windows case-insensitive)

    function ensureUniquePath(candidatePath) {
      var low = candidatePath.toLowerCase();
      if (!usedPaths[low]) {
        usedPaths[low] = true;
        return candidatePath;
      }
      var dotIdx = candidatePath.lastIndexOf('.');
      var slashIdx = candidatePath.lastIndexOf('/');
      var stem = (dotIdx > slashIdx) ? candidatePath.slice(0, dotIdx) : candidatePath;
      var ext = (dotIdx > slashIdx) ? candidatePath.slice(dotIdx) : '';
      var seq = 2;
      while (usedPaths[(stem + '_' + seq + ext).toLowerCase()]) {
        seq++;
      }
      var finalPath = stem + '_' + seq + ext;
      usedPaths[finalPath.toLowerCase()] = true;
      return finalPath;
    }

    return (files || []).map(function(item, idx) {
      var key = String((item && item.key) || '');
      var parts = key.split('/');
      var keyCat = parts[1] || 'lainnya';
      var keyYyyy = parts[2] || '0000';
      var keyMm = parts[3] || '00';
      var origFile = parts.slice(4).join('_') || ('foto_' + (idx + 1) + '.jpg');
      var extMatch = origFile.match(/\.(jpe?g|png|webp)$/i);
      var ext = extMatch ? extMatch[0].toLowerCase() : '.jpg';

      var meta = (metadataMap && typeof metadataMap.get === 'function') ? metadataMap.get(key) : null;
      var rawPath = '';
      var indexRow = null;

      if (meta) {
        var datePart = /^\d{4}-\d{2}-\d{2}$/.test(String(meta.date_str || ''))
          ? String(meta.date_str)
          : (keyYyyy + '-' + keyMm + '-00');
        var personPart = sanitizePathSegment(meta.employee_name || 'Tanpa_Nama', 40);
        var labelPart = sanitizePathSegment(meta.label || meta.category_label || 'Foto', 35);
        var locDir = sanitizePathSegment(meta.location_name || 'Tanpa_Lokasi', 50);
        var catDir = sanitizePathSegment(meta.category_label || getArchiveCatLabel(keyCat), 30);
        var baseFile = datePart + '_' + personPart + '_' + labelPart + ext;

        if (mode === 'lokasi_tanggal') {
          rawPath = locDir + '/' + datePart + '/' + catDir + '_' + baseFile;
        } else if (mode === 'kategori_lokasi') {
          rawPath = catDir + '/' + locDir + '/' + baseFile;
        } else {
          rawPath = locDir + '/' + catDir + '/' + baseFile;
        }

        indexRow = {
          lokasi: meta.location_name || 'Tanpa Lokasi',
          kategori: meta.category_label || getArchiveCatLabel(keyCat),
          tanggal: datePart,
          personel: meta.employee_name || '-',
          keterangan: meta.label || '-',
          path: '',
          r2_key: key
        };
      } else {
        var origStem = origFile.replace(/\.(jpe?g|png|webp)$/i, '');
        var safeOrig = sanitizePathSegment(origStem, 60) + ext;
        rawPath = 'Lainnya_Tanpa_Referensi/' + sanitizePathSegment(keyCat, 30) + '/' + safeOrig;
        indexRow = {
          lokasi: 'Tanpa Referensi',
          kategori: getArchiveCatLabel(keyCat),
          tanggal: keyYyyy + '-' + keyMm,
          personel: '-',
          keterangan: 'File R2 tanpa referensi database',
          path: '',
          r2_key: key
        };
      }

      var uniquePath = ensureUniquePath(rawPath);
      indexRow.path = uniquePath;
      return {
        item: item,
        key: key,
        zipPath: uniquePath,
        indexRow: indexRow
      };
    });
  }
  window._hrSettingsBuildArchiveZipPlan = buildArchiveZipPlan;

  function buildArchiveIndexCsv(rows) {
    function csvCell(v) {
      return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    }
    var sorted = (rows || []).slice().sort(function(a, b) {
      return String(a.path || '').localeCompare(String(b.path || ''));
    });
    var lines = ['Lokasi,Kategori,Tanggal,Personel,Keterangan,Path_File_ZIP,R2_Key'];
    sorted.forEach(function(r) {
      lines.push([
        csvCell(r.lokasi),
        csvCell(r.kategori),
        csvCell(r.tanggal),
        csvCell(r.personel),
        csvCell(r.keterangan),
        csvCell(r.path),
        csvCell(r.r2_key)
      ].join(','));
    });
    return '\uFEFF' + lines.join('\r\n');
  }

  function renderArchiveManagerCard() {
    var ar = setState.archive;
    var curYearNum = parseInt(defaultYm.year, 10) || new Date().getFullYear();
    var yearOpts = '<option value="" ' + (ar.year === '' ? 'selected' : '') + '>Semua Tahun</option>';
    for (var y = curYearNum + 1; y >= curYearNum - 3; y--) {
      var ys = String(y);
      yearOpts += '<option value="' + ys + '" ' + (ar.year === ys ? 'selected' : '') + '>' + ys + '</option>';
    }

    var monthOpts = ARCHIVE_MONTHS.map(function(m) {
      return '<option value="' + m.val + '" ' + (ar.month === m.val ? 'selected' : '') + '>' + escapeHtml(m.label) + '</option>';
    }).join('');

    var catOpts = ARCHIVE_CATEGORIES.map(function(c) {
      return '<option value="' + c.val + '" ' + (ar.category === c.val ? 'selected' : '') + '>' + escapeHtml(c.label) + '</option>';
    }).join('');

    var allowedLocs = getAllowedArchiveLocations();
    var locOpts = '<option value="" ' + (ar.locationId === '' ? 'selected' : '') + '>Semua Lokasi</option>' +
      allowedLocs.map(function(l) {
        var lbl = l.nama_lokasi + (l.kota ? (' (' + l.kota + ')') : '');
        return '<option value="' + escapeHtml(l.id) + '" ' + (ar.locationId === l.id ? 'selected' : '') + '>' + escapeHtml(lbl) + '</option>';
      }).join('');

    var layoutOpts = ARCHIVE_LAYOUTS.map(function(ly) {
      return '<option value="' + ly.val + '" ' + (ar.layout === ly.val ? 'selected' : '') + '>' + escapeHtml(ly.label) + '</option>';
    }).join('');

    var isSuperAdmin = window.hrCanAccess('set', 'manage_admins') && window.HR_ACCESS.is_super_admin === true && !window.hrGetAllowedLocationIds();
    var res = ar.result;
    var totalFiles = res ? (Number(res.total_files) || 0) : 0;
    var totalBytes = res ? (Number(res.total_bytes) || 0) : 0;
    var busy = ar.loading || ar.zipping || ar.deleting;

    var summaryHtml = '';
    if (ar.error) {
      summaryHtml = '<div class="p-3 rounded-xl border bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200 dark:border-rose-500/30 text-xs font-bold">' + escapeHtml(ar.error) + '</div>';
    } else if (res) {
      var byCat = res.by_category || {};
      var catKeys = ['presensi', 'pengajuan', 'insiden', 'evaluasi', 'saran_publik'];
      var chipsHtml = catKeys.map(function(ck) {
        var info = byCat[ck] || { count: 0, bytes: 0 };
        var cnt = Number(info.count) || 0;
        var chipCls = cnt > 0
          ? 'bg-blue-50 text-[#0F2942] dark:bg-blue-500/15 dark:text-blue-200 border-blue-200 dark:border-blue-500/30'
          : 'bg-slate-50 text-slate-400 dark:bg-slate-800/60 dark:text-slate-500 border-slate-200 dark:border-slate-700';
        return '<span class="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-semibold tabular-nums ' + chipCls + '">' +
          '<span>' + escapeHtml(getArchiveCatLabel(ck)) + ':</span>' +
          '<b class="font-mono">' + cnt.toLocaleString('id-ID') + '</b>' +
          (cnt > 0 ? '<span class="text-[10px] opacity-75">(' + escapeHtml(formatArchiveBytes(info.bytes)) + ')</span>' : '') +
        '</span>';
      }).join('');

      var metaFoot = res.location_id
        ? ('Lokasi: ' + escapeHtml(res.location_name || '-'))
        : ('Terpetakan DB: ' + Number(res.matched_count || 0).toLocaleString('id-ID') + (res.unmatched_count > 0 ? (' • Tanpa referensi: ' + Number(res.unmatched_count).toLocaleString('id-ID')) : ''));

      summaryHtml =
        '<div class="grid grid-cols-1 sm:grid-cols-3 gap-3">' +
          '<div class="p-3.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">' +
            '<div class="text-[11px] font-bold uppercase tracking-wider text-slate-500">Jumlah File</div>' +
            '<div class="text-xl font-extrabold font-mono tabular-nums text-[#0F2942] dark:text-white mt-1">' + totalFiles.toLocaleString('id-ID') + ' <span class="text-xs font-sans font-semibold text-slate-500">foto</span></div>' +
            '<div class="text-[10px] text-slate-500 mt-0.5 truncate">' + metaFoot + '</div>' +
            (res.truncated ? '<div class="text-[10px] font-bold text-amber-700 dark:text-amber-300 mt-0.5">Maks 10.000 file/cek — persempit filter</div>' : '') +
          '</div>' +
          '<div class="p-3.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">' +
            '<div class="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Ukuran</div>' +
            '<div class="text-xl font-extrabold font-mono tabular-nums text-[#1D5BD6] dark:text-blue-400 mt-1">' + escapeHtml(formatArchiveBytes(totalBytes)) + '</div>' +
            '<div class="text-[10px] text-slate-500 mt-0.5 font-mono truncate">Folder: ' + escapeHtml(res.company_slug || '-') + '/</div>' +
          '</div>' +
          '<div class="p-3.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">' +
            '<div class="text-[11px] font-bold uppercase tracking-wider text-slate-500">Rincian per Kategori</div>' +
            '<div class="flex flex-wrap gap-1.5 mt-1.5">' + chipsHtml + '</div>' +
          '</div>' +
        '</div>';
    } else {
      summaryHtml = '<div class="p-4 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/40 border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500 text-center">Pilih filter Bulan, Tahun, Kategori, dan Lokasi lalu klik <b>Cek Arsip</b> untuk melihat jumlah file, pemetaan lokasi, dan kuota Cloudflare R2.</div>';
    }

    var zipPct = ar.zipTotal > 0 ? Math.min(100, Math.round((ar.zipDone / ar.zipTotal) * 100)) : 0;
    var zipLabel = archiveZipLabel(ar);

    var progressHtml = ar.zipping
      ? '<div id="r2-zip-progress-box" class="p-3.5 rounded-xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 space-y-2">' +
          '<div class="flex items-center justify-between gap-2 text-xs">' +
            '<span id="r2-zip-status-txt" class="font-bold text-[#0F2942] dark:text-blue-100 tabular-nums">' + escapeHtml(zipLabel) + '</span>' +
            '<div class="flex items-center gap-2 shrink-0">' +
              '<span id="r2-zip-pct-txt" class="font-mono font-extrabold tabular-nums text-[#1D5BD6] dark:text-blue-300">' + zipPct + '%</span>' +
              '<button type="button" onclick="window._hrSettingsCancelZip()" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white dark:bg-slate-800 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-500/40 hover:bg-rose-50">Batal</button>' +
            '</div>' +
          '</div>' +
          '<div class="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">' +
            '<div id="r2-zip-bar" class="h-full bg-[#1D5BD6] transition-all duration-150" style="width:' + zipPct + '%"></div>' +
          '</div>' +
        '</div>'
      : '';

    var canDownload = window.hrCanAccess('set', 'export_sensitive') && totalFiles > 0 && !busy;
    var canDelete = isSuperAdmin && totalFiles > 0 && !busy;

    return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 shadow-sm space-y-4">' +
      '<div>' +
        '<h3 class="text-sm font-bold text-[#0F2942] dark:text-white">Manajemen Arsip &amp; Backup Foto (Cloudflare R2)</h3>' +
        '<p class="text-xs text-slate-500 mt-0.5">Cek kuota foto tenant, susun subfolder rapi per lokasi/tanggal lengkap dengan <code>00_INDEX_ARSIP.csv</code> di dalam <code>.ZIP</code>, dan bersihkan arsip lama setelah di-backup.</p>' +
      '</div>' +

      '<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 items-end">' +
        '<div>' +
          '<label class="' + LBL_CLS + '">Bulan</label>' +
          '<select id="r2-ar-month" onchange="window._hrSettingsSetArchiveFilter(\'month\', this.value)" ' + (busy ? 'disabled' : '') + ' class="' + INP_CLS + '">' + monthOpts + '</select>' +
        '</div>' +
        '<div>' +
          '<label class="' + LBL_CLS + '">Tahun</label>' +
          '<select id="r2-ar-year" onchange="window._hrSettingsSetArchiveFilter(\'year\', this.value)" ' + (busy ? 'disabled' : '') + ' class="' + INP_CLS + '">' + yearOpts + '</select>' +
        '</div>' +
        '<div>' +
          '<label class="' + LBL_CLS + '">Kategori</label>' +
          '<select id="r2-ar-cat" onchange="window._hrSettingsSetArchiveFilter(\'category\', this.value)" ' + (busy ? 'disabled' : '') + ' class="' + INP_CLS + '">' + catOpts + '</select>' +
        '</div>' +
        '<div>' +
          '<label class="' + LBL_CLS + '">Filter Lokasi</label>' +
          '<select id="r2-ar-loc" onchange="window._hrSettingsSetArchiveFilter(\'locationId\', this.value)" ' + (busy ? 'disabled' : '') + ' class="' + INP_CLS + '">' + locOpts + '</select>' +
        '</div>' +
        '<div>' +
          '<label class="' + LBL_CLS + '">Susunan Folder ZIP</label>' +
          '<select id="r2-ar-layout" onchange="window._hrSettingsSetArchiveFilter(\'layout\', this.value)" ' + (busy ? 'disabled' : '') + ' class="' + INP_CLS + '">' + layoutOpts + '</select>' +
        '</div>' +
        '<div>' +
          '<button type="button" id="btn-r2-check" onclick="window._hrSettingsCheckArchive()" ' + (busy ? 'disabled' : '') + ' class="w-full px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#1D5BD6] disabled:opacity-50 text-white transition-colors">' +
            (ar.loading ? 'Memeriksa...' : 'Cek Arsip') +
          '</button>' +
        '</div>' +
      '</div>' +

      summaryHtml +
      progressHtml +

      '<div class="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">' +
        '<button type="button" id="btn-r2-zip" onclick="window._hrSettingsDownloadZip()" ' + (canDownload ? '' : 'disabled') + ' class="px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-500 text-white shadow-sm transition-colors">' +
          'Download Arsip (.ZIP)' + (totalFiles > 0 ? (' (' + totalFiles.toLocaleString('id-ID') + ')') : '') +
        '</button>' +
        (isSuperAdmin
          ? '<button type="button" id="btn-r2-delete" onclick="window._hrSettingsOpenDeleteArchiveModal()" ' + (canDelete ? '' : 'disabled') + ' class="px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white dark:bg-rose-500/15 dark:text-rose-300 dark:hover:bg-rose-600 dark:hover:text-white border border-rose-200 dark:border-rose-500/40 disabled:opacity-45 disabled:pointer-events-none transition-colors">' +
              'Bersihkan Arsip Terpilih' +
            '</button>'
          : '<span class="text-[11px] text-slate-400">Hapus arsip hanya tersedia untuk Super Admin.</span>') +
      '</div>' +
    '</div>';
  }

  function getAdminAccessToken() {
    if (typeof sb === 'undefined' || !sb || !sb.auth || typeof sb.auth.getSession !== 'function') {
      return Promise.reject(new Error('Sesi Supabase tidak tersedia.'));
    }
    return sb.auth.getSession().then(function(res) {
      var token = (res && res.data && res.data.session && res.data.session.access_token) ? res.data.session.access_token : '';
      if (!token) throw new Error('Sesi login admin sudah berakhir. Silakan login ulang.');
      return token;
    });
  }

  function loadJsZipLazy() {
    if (typeof window.JSZip !== 'undefined') return Promise.resolve(window.JSZip);
    if (jsZipLoaderPromise) return jsZipLoaderPromise;
    jsZipLoaderPromise = new Promise(function(resolve, reject) {
      var script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
      script.async = true;
      script.onload = function() {
        if (typeof window.JSZip !== 'undefined') resolve(window.JSZip);
        else { jsZipLoaderPromise = null; reject(new Error('Library JSZip tidak ditemukan setelah dimuat.')); }
      };
      script.onerror = function() {
        jsZipLoaderPromise = null;
        reject(new Error('Gagal mengunduh library JSZip dari CDN. Periksa koneksi internet Anda.'));
      };
      document.head.appendChild(script);
    });
    return jsZipLoaderPromise;
  }

  function archiveZipLabel(ar) {
    if (ar.zipPhase === 'loading_lib') return 'Memuat modul ZIP...';
    return (ar.zipPhase === 'packing' ? 'Mengemas' : 'Mengunduh') + ' bagian ' + ar.zipPart +
      ' • ' + (ar.zipDone - ar.zipFailed) + ' berhasil, ' + ar.zipFailed + ' gagal dari ' + ar.zipTotal +
      ' foto • ' + formatArchiveBytes(ar.zipBytes) + ' dari perkiraan ' + formatArchiveBytes(ar.zipEstimate);
  }

  function updateArchiveZipProgressUI() {
    var ar = setState.archive;
    var pct = ar.zipTotal > 0 ? Math.min(100, Math.round((ar.zipDone / ar.zipTotal) * 100)) : 0;
    var statusEl = document.getElementById('r2-zip-status-txt');
    var pctEl = document.getElementById('r2-zip-pct-txt');
    var barEl = document.getElementById('r2-zip-bar');
    if (statusEl) statusEl.textContent = archiveZipLabel(ar);
    if (pctEl) pctEl.textContent = pct + '%';
    if (barEl) barEl.style.width = pct + '%';
  }

  window._hrSettingsSetArchiveFilter = function(field, val) {
    if (!setState.archive || setState.archive.zipping) return;
    if (field === 'layout') {
      setState.archive.layout = val || 'lokasi_kategori';
      renderSettingsPage();
      return;
    }
    if (field === 'locationId') {
      setState.archive.locationId = val || '';
      if (setState.archive.rawResult) {
        setState.archive.result = applyArchiveLocationFilter(setState.archive.rawResult, setState.archive.metadataMap, setState.archive.locationId);
        if (setState.archive.resultFilter) {
          setState.archive.resultFilter = Object.assign({}, setState.archive.resultFilter, { location_id: setState.archive.locationId });
        }
      }
      renderSettingsPage();
      return;
    }
    if (field === 'month' || field === 'year' || field === 'category') {
      setState.archive[field] = val;
      // Kosongkan hasil lama agar tidak terjadi salah hapus terhadap filter yang berbeda
      setState.archive.rawResult = null;
      setState.archive.metadataMap = null;
      setState.archive.result = null;
      setState.archive.resultFilter = null;
      setState.archive.error = '';
      renderSettingsPage();
    }
  };

  window._hrSettingsCheckArchive = function() {
    if (!window.hrCanAccess('set')) return;
    var ar = setState.archive;
    if (ar.loading || ar.zipping || ar.deleting) return;

    ar.loading = true;
    ar.error = '';
    var reqFilter = {
      company_id: activeCompany.id,
      category: ar.category || 'all',
      year: ar.year || '',
      month: ar.month || '',
      location_id: ar.locationId || ''
    };
    renderSettingsPage();

    var r2ListPromise = getAdminAccessToken().then(function(token) {
      return fetch('/api/storage-list', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          company_id: reqFilter.company_id,
          category: reqFilter.category,
          year: reqFilter.year,
          month: reqFilter.month
        })
      }).then(function(resp) {
        return resp.json().catch(function() { return {}; }).then(function(body) {
          if (!resp.ok || !body || !body.ok) {
            throw new Error((body && body.message) || ('Gagal memeriksa arsip (HTTP ' + resp.status + ').'));
          }
          return body;
        });
      });
    });

    var metaPromise = buildR2PhotoMetadataMap(activeCompany.id, reqFilter.year, reqFilter.month);

    Promise.all([r2ListPromise, metaPromise]).then(function(pair) {
      var rawData = pair[0];
      var metaMap = pair[1];
      ar.loading = false;
      ar.rawResult = rawData;
      ar.metadataMap = metaMap;
      ar.result = applyArchiveLocationFilter(rawData, metaMap, ar.locationId);
      ar.resultFilter = reqFilter;
      ar.error = '';
      renderSettingsPage();
    }).catch(function(err) {
      ar.loading = false;
      ar.rawResult = null;
      ar.metadataMap = null;
      ar.result = null;
      ar.resultFilter = null;
      ar.error = (err && err.message) ? err.message : 'Gagal menghubungi endpoint /api/storage-list.';
      renderSettingsPage();
    });
  };

  window._hrSettingsCancelZip = function() {
    var ar = setState.archive;
    if (!ar.zipping) return;
    ar.zipCancelRequested = true;
    activeZipControllers.forEach(function(c) {
      try { c.abort(); } catch (e) {}
    });
    activeZipControllers = [];
  };

  window._hrSettingsDownloadZip = function() {
    if (!window.hrCanAccess('set', 'export_sensitive')) return;
    var ar = setState.archive;
    var res = ar.result;
    var rf = ar.resultFilter || { year: ar.year, month: ar.month, category: ar.category, location_id: ar.locationId };
    if (!res || !Array.isArray(res.files) || res.files.length === 0) return;
    if (ar.zipping || ar.loading || ar.deleting) return;

    if (res.total_bytes > ZIP_PART_BYTES || res.total_files > 1500) {
      if (!confirm('Perkiraan ukuran ' + formatArchiveBytes(res.total_bytes) + ' untuk ' + res.total_files +
        ' foto. Arsip dipecah otomatis setiap 100 MB. Izinkan beberapa unduhan di browser dan periksa semua bagian sebelum menghapus foto. Lanjutkan?')) return;
    }

    var plan = buildArchiveZipPlan(res.files, ar.metadataMap, ar.layout);
    var access = window.HR_ACCESS;
    ar.zipPart = 1;
    ar.zipBytes = 0;
    ar.zipEstimate = res.total_bytes;
    ar.zipping = true;
    ar.zipCancelRequested = false;
    ar.zipDone = 0;
    ar.zipTotal = plan.length;
    ar.zipFailed = 0;
    ar.zipPhase = 'loading_lib';
    activeZipControllers = [];
    renderSettingsPage();

    return loadJsZipLazy().then(async function(JSZipCtor) {
      function checkActive() {
        if (ar.zipCancelRequested || access !== window.HR_ACCESS || !window.hrCanAccess('set', 'export_sensitive')) {
          throw new Error('CANCELLED');
        }
      }

      async function downloadPhoto(entry) {
        var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        if (ctrl) activeZipControllers.push(ctrl);
        try {
          var resp = await fetch('/api/photo?key=' + encodeURIComponent(entry.key), {
            signal: ctrl ? ctrl.signal : undefined
          });
          if (!resp.ok || Number(resp.headers.get('Content-Length')) > ZIP_PART_BYTES) {
            if (resp.body) await resp.body.cancel();
            return null;
          }
          var buf = await resp.arrayBuffer();
          return buf.byteLength && buf.byteLength <= ZIP_PART_BYTES ? buf : null;
        } catch (err) {
          return null;
        } finally {
          var pos = activeZipControllers.indexOf(ctrl);
          if (pos !== -1) activeZipControllers.splice(pos, 1);
        }
      }

      var slug = sanitizePathSegment(res.company_slug || (activeCompany && activeCompany.slug) || 'tenant', 40);
      var periodTag = (rf.year && rf.month)
        ? (rf.year + '-' + rf.month)
        : (rf.year ? (rf.year + '-ALL') : (rf.month ? ('ALL-' + rf.month) : 'ALL'));
      var locTag = res.location_id ? sanitizePathSegment(res.location_name || 'Lokasi', 40) : 'Semua';
      var catTag = rf.category || 'all';
      var prefix = 'Arsip_R2_' + slug + '_' + periodTag + '_' + locTag + (catTag === 'all' ? '' : '_' + catTag);
      var zip = null;
      var rows = [];
      var partBytes = 0;
      var partFailed = 0;

      async function savePart() {
        checkActive();
        ar.zipPhase = 'packing';
        updateArchiveZipProgressUI();
        var zipName = prefix + '-part' + ar.zipPart + '.zip';
        var url;
        try {
          zip.file('00_INDEX_ARSIP.csv', buildArchiveIndexCsv(rows));
          var blob = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true });
          checkActive();
          url = URL.createObjectURL(blob);
          var link = document.createElement('a');
          link.href = url;
          link.download = zipName;
          document.body.appendChild(link);
          try { link.click(); } finally { link.remove(); }
          if (typeof window.hrLogAudit === 'function') {
            window.hrLogAudit('PENGATURAN', 'DOWNLOAD_R2_ARCHIVE', zipName, {
              company_slug: slug, location: res.location_name || 'Semua Lokasi',
              layout: ar.layout || 'lokasi_kategori', category: catTag,
              year: rf.year || 'ALL', month: rf.month || 'ALL',
              downloaded_files: rows.length, failed_files: partFailed, total_bytes: partBytes
            });
          }
          ar.zipPart++;
        } finally {
          zip = null;
          rows = [];
          partBytes = 0;
          partFailed = 0;
          if (url) {
            // Beri browser waktu mengambil blob sebelum memulai bagian berikutnya.
            await new Promise(function(resolve) { setTimeout(resolve, 1000); });
            URL.revokeObjectURL(url);
          }
        }
      }

      // Hanya enam respons di luar ZIP aktif. Pengemasan selalu berurutan.
      var concurrency = 6;
      ar.zipPhase = 'fetching';
      updateArchiveZipProgressUI();
      for (var i = 0; i < plan.length; i += concurrency) {
        checkActive();
        var batch = plan.slice(i, i + concurrency);
        var buffers = await Promise.all(batch.map(downloadPhoto));
        for (var n = 0; n < batch.length; n++) {
          checkActive();
          var buf = buffers[n];
          buffers[n] = null;
          if (buf) {
            if (partBytes + buf.byteLength > ZIP_PART_BYTES) {
              await savePart();
              checkActive();
              ar.zipPhase = 'fetching';
            }
            if (!zip) zip = new JSZipCtor();
            zip.file(batch[n].zipPath, buf);
            rows.push(batch[n].indexRow);
            partBytes += buf.byteLength;
            ar.zipBytes += buf.byteLength;
            buf = null;
          } else {
            ar.zipFailed++;
            partFailed++;
          }
          ar.zipDone++;
          updateArchiveZipProgressUI();
        }
      }
      if (zip) await savePart();
      if (ar.zipPart === 1) throw new Error('Semua ' + ar.zipFailed + ' foto gagal diunduh. Tidak ada ZIP yang dibuat.');
      ar.zipping = false;
      ar.zipPhase = '';
      renderSettingsPage();
      showToast((ar.zipPart - 1) + ' bagian ZIP dibuat. ' + (ar.zipDone - ar.zipFailed) + ' foto berhasil, ' +
        ar.zipFailed + ' gagal. Periksa semua bagian di folder unduhan.', ar.zipFailed > 0);
    }).catch(function(err) {
      var cancelled = ar.zipCancelRequested || (err && err.message === 'CANCELLED');
      ar.zipping = false;
      ar.zipCancelRequested = false;
      ar.zipPhase = '';
      activeZipControllers = [];
      renderSettingsPage();
      if (cancelled) {
        showToast('Unduhan arsip .ZIP dibatalkan');
      } else {
        showToast((err && err.message) ? err.message : 'Gagal menyusun file arsip .ZIP.', true);
      }
    });
  };

  window._hrSettingsOpenDeleteArchiveModal = function() {
    if (!window.hrCanAccess('set', 'manage_admins') || window.HR_ACCESS.is_super_admin !== true || window.hrGetAllowedLocationIds()) {
      showToast('Akses ditolak: hanya Super Admin yang dapat menghapus arsip.', true);
      return;
    }
    var ar = setState.archive;
    var res = ar.result;
    var rf = ar.resultFilter || { year: ar.year, month: ar.month, category: ar.category, location_id: ar.locationId };
    if (!res || !Array.isArray(res.files) || res.files.length === 0) return;

    var periodTxt = getArchivePeriodLabel(rf.year, rf.month);
    var catTxt = getArchiveCatLabel(rf.category || 'all');
    var locTxt = res.location_id ? (res.location_name || 'Lokasi Terpilih') : 'Semua Lokasi';

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div>' +
          '<h3 class="text-base font-extrabold text-rose-700 dark:text-rose-400">Konfirmasi Hapus Arsip Cloudflare R2</h3>' +
          '<p class="text-xs text-slate-500 mt-0.5">Tindakan ini menghapus file foto secara permanen dari bucket R2.</p>' +
        '</div>' +
        '<button type="button" onclick="closeModal()" class="p-1 text-slate-400 hover:text-slate-600">✕</button>' +
      '</div>' +
      '<div class="space-y-4">' +
        '<div class="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-300 dark:border-rose-500/40 text-xs text-rose-800 dark:text-rose-200 leading-relaxed space-y-1">' +
          '<div class="font-extrabold">PERINGATAN PENTING — PASTIKAN BACKUP .ZIP SUDAH DIUNDUH!</div>' +
          '<div>Pastikan Anda telah mengunduh dan memeriksa isi file <b>.ZIP</b> arsip di komputer/penyimpanan lokal sebelum menghapus. File foto yang dihapus dari Cloudflare R2 <b>tidak dapat dikembalikan</b>.</div>' +
        '</div>' +
        '<div class="p-3.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5">' +
          '<div class="flex justify-between gap-2"><span class="text-slate-500">Folder Tenant:</span><b class="font-mono text-[#0F2942] dark:text-white">' + escapeHtml(res.company_slug || '-') + '/</b></div>' +
          '<div class="flex justify-between gap-2"><span class="text-slate-500">Lokasi:</span><b class="text-[#0F2942] dark:text-white">' + escapeHtml(locTxt) + '</b></div>' +
          '<div class="flex justify-between gap-2"><span class="text-slate-500">Periode Arsip:</span><b class="text-[#0F2942] dark:text-white">' + escapeHtml(periodTxt) + '</b></div>' +
          '<div class="flex justify-between gap-2"><span class="text-slate-500">Kategori:</span><b class="text-[#0F2942] dark:text-white">' + escapeHtml(catTxt) + '</b></div>' +
          '<div class="flex justify-between gap-2"><span class="text-slate-500">Jumlah File Dihapus:</span><b class="font-mono tabular-nums text-rose-700 dark:text-rose-400">' + Number(res.total_files || 0).toLocaleString('id-ID') + ' foto (' + escapeHtml(formatArchiveBytes(res.total_bytes || 0)) + ')</b></div>' +
        '</div>' +
        '<form onsubmit="window._hrSettingsConfirmDeleteArchive(event)" class="space-y-3">' +
          '<div>' +
            '<label for="r2-del-confirm-input" class="' + LBL_CLS + '">Ketik kata <code class="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-bold">HAPUS</code> untuk mengonfirmasi:</label>' +
            '<input id="r2-del-confirm-input" type="text" autocomplete="off" placeholder="Ketik HAPUS" oninput="window._hrSettingsOnDeleteInput(this.value)" class="' + INP_CLS + ' font-mono uppercase tracking-wider" />' +
          '</div>' +
          '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
            '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
            '<button type="submit" id="btn-r2-del-confirm" disabled class="px-4 py-2 rounded-xl text-sm font-bold bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-500 text-white transition-colors">Hapus Permanen</button>' +
          '</div>' +
        '</form>' +
      '</div>'
    );
  };

  window._hrSettingsOnDeleteInput = function(val) {
    var btn = document.getElementById('btn-r2-del-confirm');
    if (btn) btn.disabled = (String(val || '').trim().toUpperCase() !== 'HAPUS');
  };

  window._hrSettingsConfirmDeleteArchive = function(ev) {
    ev.preventDefault();
    if (!window.hrCanAccess('set', 'manage_admins') || window.HR_ACCESS.is_super_admin !== true || window.hrGetAllowedLocationIds()) {
      showToast('Akses ditolak: hanya Super Admin yang dapat menghapus arsip.', true);
      return;
    }
    var inp = document.getElementById('r2-del-confirm-input');
    if (!inp || String(inp.value || '').trim().toUpperCase() !== 'HAPUS') {
      showToast('Ketik HAPUS dengan benar untuk melanjutkan.', true);
      return;
    }

    var ar = setState.archive;
    var res = ar.result;
    var rf = ar.resultFilter || { year: ar.year, month: ar.month, category: ar.category, location_id: ar.locationId };
    if (!activeCompany || !res || !Array.isArray(res.files) || res.files.length === 0) return;

    var keys = res.files.map(function(f) { return f.key; });
    var btn = document.getElementById('btn-r2-del-confirm');
    if (btn) { btn.disabled = true; btn.textContent = 'Menghapus...'; }
    ar.deleting = true;

    getAdminAccessToken().then(function(token) {
      return fetch('/api/storage-delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + token
        },
        body: JSON.stringify({
          company_id: activeCompany.id,
          keys: keys
        })
      }).then(function(resp) {
        return resp.json().catch(function() { return {}; }).then(function(body) {
          if (!resp.ok || !body || !body.ok) {
            throw new Error((body && body.message) || ('Gagal menghapus arsip (HTTP ' + resp.status + ').'));
          }
          return body;
        });
      });
    }).then(function(delRes) {
      ar.deleting = false;
      closeModal();
      var delCnt = Number(delRes.deleted_count) || keys.length;
      if (typeof window.hrLogAudit === 'function') {
        window.hrLogAudit('PENGATURAN', 'DELETE_R2_ARCHIVE', 'Pembersihan Arsip R2 (' + getArchivePeriodLabel(rf.year, rf.month) + ')', {
          company_slug: delRes.company_slug || res.company_slug || '',
          location: res.location_name || 'Semua Lokasi',
          category: rf.category || 'all',
          year: rf.year || 'ALL',
          month: rf.month || 'ALL',
          deleted_count: delCnt,
          freed_bytes: res.total_bytes || 0
        });
      }
      showToast('Berhasil menghapus ' + delCnt.toLocaleString('id-ID') + ' file arsip dari Cloudflare R2');
      ar.rawResult = null;
      ar.metadataMap = null;
      ar.result = null;
      ar.resultFilter = null;
      window._hrSettingsCheckArchive();
    }).catch(function(err) {
      ar.deleting = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Hapus Permanen'; }
      showToast((err && err.message) ? err.message : 'Gagal menghapus arsip R2.', true);
    });
  };

  window._hrSettingsSelectProvider = function(prov) {
    if (prov !== 'cloudflare_r2' && prov !== 'google_apps_script') return;
    setState.storageProviderDraft = prov;
    renderSettingsPage();
  };

  window._hrSettingsTestR2 = function() {
    var btn = document.getElementById('btn-test-r2');
    if (btn) { btn.disabled = true; btn.textContent = 'Menguji R2...'; }

    var checkPromise = (typeof window.hrisCheckR2Health === 'function')
      ? window.hrisCheckR2Health(8000)
      : fetch('/api/storage-health', { method: 'GET', cache: 'no-store' }).then(function(r) { return r.json(); });

    checkPromise.then(function(res) {
      if (res && res.ok && res.r2_ready) {
        setState.r2Status = {
          ok: true,
          text: 'Cloudflare R2 terhubung dan siap menerima foto.'
        };
      } else if (res && res.ok && !res.r2_ready) {
        setState.r2Status = {
          ok: false,
          text: 'Gagal — Worker aktif tetapi binding PHOTOS_BUCKET belum terhubung di Cloudflare.'
        };
      } else {
        setState.r2Status = {
          ok: false,
          text: 'Gagal — endpoint /api/storage-health tidak merespons (' + ((res && res.error) || 'Periksa deployment Worker') + ').'
        };
      }
      renderSettingsPage();
    }).catch(function() {
      setState.r2Status = {
        ok: false,
        text: 'Gagal — tidak dapat menghubungi /api/storage-health. Pastikan Worker aktif.'
      };
      renderSettingsPage();
    });
  };

  window._hrSettingsToggleSecret = function() {
    var inp = document.getElementById('set-drv-sec');
    var btn = document.getElementById('btn-toggle-drv-sec');
    if (!inp || !btn) return;
    var showing = inp.type === 'text';
    inp.type = showing ? 'password' : 'text';
    btn.textContent = showing ? 'Lihat' : 'Sembunyikan';
  };

  window._hrSettingsTestWebhook = function() {
    var urlEl = document.getElementById('set-drv-url');
    var url = urlEl ? urlEl.value.trim() : '';
    if (!url || !/^https?:\/\/.+/i.test(url)) {
      setState.webhookStatus = { ok: false, text: 'Gagal — masukkan URL webhook yang valid (diawali https://).' };
      renderSettingsPage();
      return;
    }
    var btn = document.getElementById('btn-test-webhook');
    if (btn) { btn.disabled = true; btn.textContent = 'Menguji koneksi...'; }

    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = setTimeout(function() { if (ctrl) ctrl.abort(); }, 8000);

    fetch(url, { method: 'GET', mode: 'cors', signal: ctrl ? ctrl.signal : undefined }).then(function(resp) {
      clearTimeout(timer);
      if (resp.ok || resp.status === 405 || resp.status === 400) {
        setState.webhookStatus = { ok: true, text: '✓ Terhubung — endpoint webhook merespons (HTTP ' + resp.status + ').' };
      } else {
        setState.webhookStatus = { ok: false, text: 'Gagal — server mengembalikan status HTTP ' + resp.status + '. Cek ulang URL deployment.' };
      }
      renderSettingsPage();
    }).catch(function(err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') {
        setState.webhookStatus = { ok: false, text: 'Gagal — koneksi timeout (> 8 detik). Cek URL atau jaringan.' };
        renderSettingsPage();
        return;
      }
      // Fallback ping no-cors untuk Google Apps Script (umum memblokir baca header CORS pada GET)
      var ctrl2 = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer2 = setTimeout(function() { if (ctrl2) ctrl2.abort(); }, 6000);
      fetch(url, { method: 'GET', mode: 'no-cors', signal: ctrl2 ? ctrl2.signal : undefined }).then(function() {
        clearTimeout(timer2);
        setState.webhookStatus = { ok: true, text: '✓ Terhubung — endpoint webhook aktif & dapat dijangkau (mode no-cors Apps Script).' };
        renderSettingsPage();
      }).catch(function() {
        clearTimeout(timer2);
        setState.webhookStatus = { ok: false, text: 'Gagal — URL tidak dapat dijangkau. Cek kembali alamat webhook.' };
        renderSettingsPage();
      });
    });
  };

  window._hrSettingsSaveInteg = function(ev) {
    ev.preventDefault();
    if (!activeCompany) return;
    var provider = setState.storageProviderDraft || getSavedStorageProvider();
    var drvUrl = document.getElementById('set-drv-url').value.trim();
    var drvSec = document.getElementById('set-drv-sec').value.trim();
    var newFeatures = Object.assign({}, activeCompany.features || {}, {
      storage_provider: provider
    });
    var newInteg = Object.assign({}, activeCompany.integrations || {}, {
      storage_provider: provider,
      people_drive_webhook: drvUrl,
      people_drive_secret: drvSec
    });
    sb.from('companies').update({
      features: newFeatures,
      integrations: newInteg,
      updated_at: new Date().toISOString()
    }).eq('id', activeCompany.id).then(function(r) {
      if (r.error) { showToast(r.error.message, true); return; }
      activeCompany.features = newFeatures;
      activeCompany.integrations = newInteg;
      if (typeof activeFeatures !== 'undefined') activeFeatures = newFeatures;
      setState.storageProviderDraft = provider;
      window.hrLogAudit('PENGATURAN', 'UPDATE_INTEGRATIONS', 'Penyimpanan Foto & Integrasi', {
        storage_provider: provider,
        has_webhook_url: !!drvUrl,
        secret_configured: !!drvSec
      });
      showToast('Pengaturan penyimpanan & integrasi tersimpan (' + (provider === 'cloudflare_r2' ? 'Cloudflare R2' : 'Google Apps Script') + ')');
      renderSettingsPage();
    });
  };

  // ----- TAB 5: LOG AKTIVITAS ADMIN (AUDIT TRAIL) -----
  function modulePill(mod) {
    var m = String(mod || '').toUpperCase();
    var map = {
      PRESENSI: 'bg-blue-50 text-[#1D5BD6] border-blue-200',
      PENGAJUAN: 'bg-amber-50 text-amber-800 border-amber-200',
      EVALUASI: 'bg-teal-50 text-[#0D9488] border-teal-200',
      KARYAWAN: 'bg-purple-50 text-purple-700 border-purple-200',
      PENGATURAN: 'bg-slate-100 text-[#0F2942] border-slate-300',
      ADMIN_RBAC: 'bg-rose-50 text-rose-700 border-rose-200'
    };
    var cls = map[m] || 'bg-slate-100 text-slate-600 border-slate-200';
    return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border whitespace-nowrap ' + cls + '">' + escapeHtml(m || '-') + '</span>';
  }

  function formatAuditDetails(details) {
    if (!details || typeof details !== 'object') return '';
    var keys = Object.keys(details).filter(function(k) {
      return details[k] !== null && details[k] !== undefined && details[k] !== '';
    });
    if (!keys.length) return '';
    return keys.slice(0, 4).map(function(k) {
      var v = details[k];
      if (Array.isArray(v)) v = v.length ? (v.length + ' item') : 'kosong';
      else if (typeof v === 'object') v = JSON.stringify(v);
      return escapeHtml(k) + ': ' + escapeHtml(String(v));
    }).join(' • ');
  }

  function renderTabAudit() {
    var q = String(setState.auditSearch || '').toLowerCase().trim();
    var modF = setState.auditModule || 'ALL';
    var filtered = setState.auditLogs.filter(function(row) {
      if (modF !== 'ALL' && String(row.module || '').toUpperCase() !== modF) return false;
      if (!q) return true;
      var hay = [row.actor_name, row.actor_email, row.module, row.action, row.target_label, JSON.stringify(row.details || {})].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    var rowsHtml = '';
    if (setState.auditLoading) {
      rowsHtml = '<tr><td colspan="5" class="py-8 px-4 text-center text-slate-400">Memuat log aktivitas...</td></tr>';
    } else if (!filtered.length) {
      rowsHtml = '<tr><td colspan="5" class="py-8 px-4 text-center text-slate-400">Belum ada catatan aktivitas yang sesuai filter.</td></tr>';
    } else {
      rowsHtml = filtered.map(function(row) {
        var detTxt = formatAuditDetails(row.details);
        return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
          '<td class="py-3 px-4 font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">' + escapeHtml(formatDateTimeWIB(row.created_at)) + '</td>' +
          '<td class="py-3 px-4"><div class="text-xs font-bold text-[#0F2942] dark:text-white">' + escapeHtml(row.actor_name || '-') + '</div><div class="text-[11px] font-mono text-slate-400">' + escapeHtml(row.actor_email || '') + '</div></td>' +
          '<td class="py-3 px-4 whitespace-nowrap">' + modulePill(row.module) + '</td>' +
          '<td class="py-3 px-4 font-mono text-xs font-semibold text-[#0F2942] dark:text-slate-200 whitespace-nowrap">' + escapeHtml(row.action || '-') + '</td>' +
          '<td class="py-3 px-4 text-xs"><div class="font-semibold text-slate-800 dark:text-slate-100">' + escapeHtml(row.target_label || '—') + '</div>' + (detTxt ? '<div class="text-[11px] text-slate-500 mt-0.5">' + detTxt + '</div>' : '') + '</td>' +
        '</tr>';
      }).join('');
    }

    return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">' +
      '<div class="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2.5">' +
        '<div class="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">' +
          '<select id="audit-filter-mod" onchange="window._hrSettingsSetAuditFilter(\'module\', this.value)" class="px-3 py-2 text-xs sm:text-sm rounded-xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-semibold">' +
            '<option value="ALL" ' + (modF === 'ALL' ? 'selected' : '') + '>Semua Modul</option>' +
            '<option value="PRESENSI" ' + (modF === 'PRESENSI' ? 'selected' : '') + '>PRESENSI</option>' +
            '<option value="PENGAJUAN" ' + (modF === 'PENGAJUAN' ? 'selected' : '') + '>PENGAJUAN</option>' +
            '<option value="EVALUASI" ' + (modF === 'EVALUASI' ? 'selected' : '') + '>EVALUASI</option>' +
            '<option value="KARYAWAN" ' + (modF === 'KARYAWAN' ? 'selected' : '') + '>KARYAWAN</option>' +
            '<option value="PENGATURAN" ' + (modF === 'PENGATURAN' ? 'selected' : '') + '>PENGATURAN</option>' +
            '<option value="ADMIN_RBAC" ' + (modF === 'ADMIN_RBAC' ? 'selected' : '') + '>ADMIN_RBAC</option>' +
          '</select>' +
          '<input id="audit-search-input" value="' + escapeHtml(setState.auditSearch) + '" oninput="window._hrSettingsSetAuditFilter(\'search\', this.value)" placeholder="Cari admin, aksi, atau target..." class="flex-1 min-w-[180px] px-3.5 py-2 text-xs sm:text-sm rounded-xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:outline-none focus:border-[#1D5BD6]" />' +
        '</div>' +
        '<div class="flex items-center gap-2">' +
          '<span class="text-[11px] font-semibold text-slate-500 tabular-nums">Read-only • 100 terbaru</span>' +
          '<button type="button" onclick="window._hrSettingsLoadAudit(true)" class="px-3 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">↻ Muat Ulang</button>' +
        '</div>' +
      '</div>' +
      '<div class="overflow-x-auto">' +
        '<table class="w-full text-left border-collapse text-sm">' +
          '<thead><tr class="border-b border-slate-200/80 dark:border-slate-800 bg-[#F7F9FC] dark:bg-slate-800/40 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">' +
            '<th class="py-3.5 px-4">Waktu (WIB)</th><th class="py-3.5 px-4">Admin</th><th class="py-3.5 px-4">Modul</th><th class="py-3.5 px-4">Aksi</th><th class="py-3.5 px-4">Target &amp; Detail</th>' +
          '</tr></thead>' +
          '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' + rowsHtml + '</tbody>' +
        '</table>' +
      '</div>' +
    '</div>';
  }

  window._hrSettingsSetAuditFilter = function(field, val) {
    if (field === 'module') setState.auditModule = val;
    else setState.auditSearch = val;
    renderSettingsPage();
    if (field === 'search') {
      var inp = document.getElementById('audit-search-input');
      if (inp) { inp.focus(); try { inp.setSelectionRange(val.length, val.length); } catch (e) {} }
    }
  };

  window._hrSettingsLoadAudit = function(showLoading) {
    if (!activeCompany) return Promise.resolve();
    if (showLoading) { setState.auditLoading = true; renderSettingsPage(); }
    return sb.from('hris_audit_logs')
      .select('*')
      .eq('company_id', activeCompany.id)
      .order('created_at', { ascending: false })
      .limit(100)
      .then(function(res) {
        setState.auditLoading = false;
        setState.auditLogs = (res && res.data) ? res.data : [];
        if (setState.activeTab === 'audit') renderSettingsPage();
      });
  };

  // ===== NAVIGASI TAB & LIFECYCLE =====
  window._hrSettingsSwitchTab = function(tabKey) {
    var tab = TABS.find(function(t) { return t.key === tabKey; });
    if (!tab || !window.hrCanAccess('set', tab.requireAction)) return;
    setState.activeTab = tabKey;
    setState.webhookStatus = null;
    if (tabKey === 'ops') setState.holidaysDraft = window.hrGetCompanyNationalHolidaysList();
    renderSettingsPage();
    if (tabKey === 'admins') window._hrSettingsLoadAdmins(true);
    if (tabKey === 'audit') window._hrSettingsLoadAudit(true);
  };

  window.hrSettingsInitCompany = function(comp) {
    setState.admins = [];
    setState.auditLogs = [];
    setState.webhookStatus = null;
    setState.holidaysDraft = window.hrGetCompanyNationalHolidaysList();
    renderSettingsPage();
  };

  window.hrSettingsOnPageOpen = function() {
    if (!activeCompany) return;
    if (setState.activeTab === 'ops') setState.holidaysDraft = window.hrGetCompanyNationalHolidaysList();
    renderSettingsPage();
    if (setState.activeTab === 'admins') window._hrSettingsLoadAdmins(true);
    if (setState.activeTab === 'audit') window._hrSettingsLoadAudit(true);
  };
})();
