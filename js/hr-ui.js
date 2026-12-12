// =============================================================================
// HRIS PAMUJA — ENTERPRISE SHELL UI MODULE (js/hr-ui.js)
// Collapsible Sidebar, Sticky Topbar, Quick Search (Ctrl+K), Dark Mode Sync,
// Toast Stack (window.hrToast), Custom Confirm Modal (window.hrConfirm).
// =============================================================================
(function() {
  'use strict';

  var SIDEBAR_STORAGE_KEY = 'hris_sidebar_collapsed';
  var THEME_STORAGE_KEY = 'hris_dark';

  var HR_PAGES = {
    dash: { id: 'dash', num: '01', group: 'Operasional', label: 'Dashboard', keywords: 'dashboard ringkasan kpi grafik command center' },
    pres: { id: 'pres', num: '02', group: 'Operasional', label: 'Presensi & Rekap', feature: 'people_presensi', keywords: 'presensi absen harian rekap bulanan terlambat' },
    req:  { id: 'req',  num: '03', group: 'Operasional', label: 'Pengajuan & Izin', feature: 'people_pengajuan', keywords: 'pengajuan izin sakit cuti koreksi approval' },
    bpjs: { id: 'bpjs', num: '04', group: 'Operasional', label: 'Kontrol BPJS', feature: 'people_bpjs', keywords: 'bpjs jkn kpj kesehatan ketenagakerjaan' },
    eval: { id: 'eval', num: '05', group: 'Operasional', label: 'Penilaian OS', keywords: 'penilaian evaluasi os korlap pejabat insiden saran publik' },
    emp:  { id: 'emp',  num: '06', group: 'Master & Sistem', label: 'Master Karyawan', keywords: 'karyawan pegawai sdm nik ktp biodata korlap' },
    loc:  { id: 'loc',  num: '07', group: 'Master & Sistem', label: 'Lokasi Penempatan', keywords: 'lokasi site penempatan geofencing radius' },
    set:  { id: 'set',  num: '08', group: 'Master & Sistem', label: 'Pengaturan', keywords: 'pengaturan settings rbac admin storage r2 audit log' }
  };

  var HR_PAGE_ORDER = ['dash', 'pres', 'req', 'bpjs', 'eval', 'emp', 'loc', 'set'];

  var uiState = {
    currentPage: 'dash',
    sidebarCollapsed: false,
    tooltipEl: null,
    qsOpen: false,
    qsItems: [],
    qsSelectedIdx: 0,
    confirmResolve: null,
    confirmEscHandler: null
  };

  function isMenuAllowed(pageId) {
    var meta = HR_PAGES[pageId];
    if (!meta) return false;
    if (meta.feature && typeof hasFeature === 'function' && !hasFeature(meta.feature)) return false;
    return typeof window.hrCanAccess === 'function' && window.hrCanAccess(pageId);
  }

  function isLocAllowed(locId) {
    return typeof window.hrIsLocationAllowed === 'function' && window.hrIsLocationAllowed(locId);
  }

  function isHrLoggedIn() {
    var viewHr = document.getElementById('view-hr');
    return !!(viewHr && !viewHr.classList.contains('hidden'));
  }

  // ===========================================================================
  // 1. DARK MODE SYNC & CUSTOM EVENT (hr:theme-changed)
  // ===========================================================================
  window.hrUiApplyTheme = function(isDark, emitEvent) {
    var html = document.documentElement;
    var dark = !!isDark;
    html.classList.toggle('dark', dark);
    html.classList.toggle('light', !dark);
    html.style.colorScheme = dark ? 'dark' : 'light';
    try { localStorage.setItem(THEME_STORAGE_KEY, dark ? '1' : '0'); } catch (e) {}

    var mobileThemeLbl = document.getElementById('hr-mobile-theme-label');
    if (mobileThemeLbl) mobileThemeLbl.textContent = dark ? 'Terang' : 'Gelap';

    if (emitEvent !== false) {
      try {
        window.dispatchEvent(new CustomEvent('hr:theme-changed', {
          detail: { isDark: dark, theme: dark ? 'dark' : 'light' }
        }));
      } catch (e) {}
    }
  };

  window.hrToggleTheme = function() {
    var toDark = !document.documentElement.classList.contains('dark');
    window.hrUiApplyTheme(toDark, true);
  };

  // ===========================================================================
  // 2. COLLAPSIBLE SIDEBAR & FLOATING TOOLTIP
  // ===========================================================================
  function hideSidebarTooltip() {
    if (uiState.tooltipEl) {
      uiState.tooltipEl.classList.add('hidden');
    }
  }

  function ensureSidebarTooltip() {
    if (uiState.tooltipEl) return uiState.tooltipEl;
    var tip = document.createElement('div');
    tip.id = 'hr-sidebar-tooltip';
    tip.className = 'fixed z-[70] pointer-events-none hidden px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[#0F2942] dark:bg-slate-800 text-white border border-slate-700/80 shadow-md whitespace-nowrap';
    document.body.appendChild(tip);
    uiState.tooltipEl = tip;
    return tip;
  }

  function showSidebarTooltip(targetEl) {
    if (!uiState.sidebarCollapsed || window.innerWidth < 1024) return;
    var label = targetEl.getAttribute('data-tooltip');
    if (!label) return;
    var tip = ensureSidebarTooltip();
    var rect = targetEl.getBoundingClientRect();
    tip.textContent = label;
    tip.classList.remove('hidden');
    var top = Math.round(rect.top + (rect.height - tip.offsetHeight) / 2);
    var left = Math.round(rect.right + 10);
    tip.style.top = Math.max(8, top) + 'px';
    tip.style.left = left + 'px';
  }

  function applySidebarCollapsedDOM(collapsed) {
    uiState.sidebarCollapsed = !!collapsed;
    var sbEl = document.getElementById('sidebar');
    if (sbEl) {
      sbEl.classList.toggle('sidebar-collapsed', uiState.sidebarCollapsed);
    }
    var btn = document.getElementById('sidebar-collapse-btn');
    if (btn) {
      btn.setAttribute('aria-expanded', uiState.sidebarCollapsed ? 'false' : 'true');
      btn.setAttribute('title', uiState.sidebarCollapsed ? 'Perluas Sidebar' : 'Lipat Sidebar');
      btn.setAttribute('aria-label', uiState.sidebarCollapsed ? 'Perluas Sidebar' : 'Lipat Sidebar');
    }
    var icon = document.getElementById('sidebar-collapse-icon');
    if (icon) {
      icon.style.transform = uiState.sidebarCollapsed ? 'rotate(180deg)' : 'rotate(0deg)';
    }
    hideSidebarTooltip();
  }

  window.hrToggleSidebarCollapse = function(forceState) {
    var next = (typeof forceState === 'boolean') ? forceState : !uiState.sidebarCollapsed;
    applySidebarCollapsedDOM(next);
    try { localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? '1' : '0'); } catch (e) {}
    try {
      window.dispatchEvent(new CustomEvent('hr:sidebar-toggled', { detail: { collapsed: next } }));
    } catch (e) {}
  };

  function bindSidebarTooltips() {
    var sbEl = document.getElementById('sidebar');
    if (!sbEl || sbEl.dataset.tooltipBound === '1') return;
    sbEl.dataset.tooltipBound = '1';

    sbEl.addEventListener('mouseover', function(e) {
      if (!uiState.sidebarCollapsed || window.innerWidth < 1024) return;
      var target = e.target.closest('[data-tooltip]');
      if (target && sbEl.contains(target)) {
        showSidebarTooltip(target);
      }
    });

    sbEl.addEventListener('mouseout', function(e) {
      var target = e.target.closest('[data-tooltip]');
      if (!target) return;
      var rel = e.relatedTarget;
      if (!rel || !target.contains(rel)) hideSidebarTooltip();
    });

    sbEl.addEventListener('scroll', hideSidebarTooltip, true);
    window.addEventListener('resize', hideSidebarTooltip);
  }

  // ===========================================================================
  // 3. STICKY TOPBAR: BREADCRUMB & STORAGE BADGE
  // ===========================================================================
  window.hrUiSyncPage = function(pageId) {
    if (pageId !== 'dash' && typeof window.hrDashTvExit === 'function') window.hrDashTvExit();
    var meta = HR_PAGES[pageId] || HR_PAGES.dash;
    uiState.currentPage = meta.id;

    var grpEl = document.getElementById('hr-breadcrumb-group');
    var numEl = document.getElementById('hr-breadcrumb-num');
    var lblEl = document.getElementById('hr-breadcrumb-label');
    if (grpEl) grpEl.textContent = meta.group;
    if (numEl) numEl.textContent = meta.num;
    if (lblEl) lblEl.textContent = meta.label;

    window.hrUiUpdateStorageBadge();
  };

  window.hrUiUpdateStorageBadge = function() {
    var badge = document.getElementById('hr-storage-badge');
    if (!badge) return;

    var feat = (typeof activeCompany !== 'undefined' && activeCompany && activeCompany.features) ? activeCompany.features : {};
    var integ = (typeof activeCompany !== 'undefined' && activeCompany && activeCompany.integrations) ? activeCompany.integrations : {};
    var provider = 'google_apps_script';
    if (typeof window.hrisGetActiveStorageProvider === 'function') {
      provider = window.hrisGetActiveStorageProvider(feat, integ);
    } else {
      var raw = String(feat.storage_provider || integ.storage_provider || 'google_apps_script').trim().toLowerCase();
      provider = (raw === 'cloudflare_r2') ? 'cloudflare_r2' : 'google_apps_script';
    }

    var isR2 = provider === 'cloudflare_r2';
    var dotEl = document.getElementById('hr-storage-dot');
    var textEl = document.getElementById('hr-storage-text');

    if (isR2) {
      badge.className = 'shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors bg-teal-50 text-[#0D9488] border-teal-200 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/30';
      if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-[#0D9488] dark:bg-teal-400 shrink-0';
      if (textEl) textEl.textContent = 'R2 Aktif';
      badge.title = 'Penyimpanan Foto: Cloudflare R2 Aktif';
    } else {
      badge.className = 'shrink-0 whitespace-nowrap inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors bg-slate-100 text-[#0F2942] border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
      if (dotEl) dotEl.className = 'w-1.5 h-1.5 rounded-full bg-[#0F2942] dark:bg-slate-300 shrink-0';
      if (textEl) textEl.textContent = 'Apps Script';
      badge.title = 'Penyimpanan Foto: Google Apps Script';
    }

    var canSettings = isMenuAllowed('set');
    badge.style.cursor = canSettings ? 'pointer' : 'default';
  };

  window.hrUiOnStorageBadgeClick = function() {
    if (!isMenuAllowed('set')) return;
    if (typeof showHrPage === 'function') {
      showHrPage('set', document.getElementById('nav-set'));
    }
  };

  // ===========================================================================
  // 4. QUICK SEARCH MODAL (Ctrl+K / Cmd+K)
  // ===========================================================================
  function ensureQuickSearchDOM() {
    if (document.getElementById('hr-qs-backdrop')) return;
    var wrap = document.createElement('div');
    wrap.id = 'hr-qs-backdrop';
    wrap.className = 'fixed inset-0 z-[72] bg-[#0F2942]/55 hidden items-start justify-center pt-[10vh] px-4';
    wrap.innerHTML =
      '<div id="hr-qs-dialog" role="dialog" aria-modal="true" aria-label="Pencarian Cepat" class="w-full max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl overflow-hidden flex flex-col max-h-[75vh]">' +
        '<div class="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200 dark:border-slate-800">' +
          '<svg class="w-4 h-4 text-slate-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35m0 0A7.5 7.5 0 1010.5 18a7.5 7.5 0 006.15-3.35z"/></svg>' +
          '<input id="hr-qs-input" type="text" autocomplete="off" spellcheck="false" placeholder="Cari karyawan, lokasi, menu, atau ketik > untuk perintah cepat..." class="flex-1 bg-transparent text-sm text-[#0F2942] dark:text-white placeholder:text-slate-400 focus:outline-none" />' +
          '<button type="button" onclick="window.hrCloseQuickSearch()" class="px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:text-[#0F2942] dark:hover:text-white">ESC</button>' +
        '</div>' +
        '<div id="hr-qs-results" class="overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80 p-2"></div>' +
        '<div class="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-[#F7F9FC] dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">' +
          '<div class="flex flex-wrap items-center gap-2">' +
            '<span>Ketik <kbd class="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">&gt;</kbd> untuk perintah cepat</span>' +
            '<span class="text-slate-300 dark:text-slate-600">•</span>' +
            '<span><kbd class="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">↑↓</kbd> navigasi</span>' +
            '<span class="text-slate-300 dark:text-slate-600">•</span>' +
            '<span><kbd class="px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[10px]">Enter</kbd> pilih</span>' +
          '</div>' +
          '<span id="hr-qs-count" class="font-mono tabular-nums">0 hasil</span>' +
        '</div>' +
      '</div>';

    wrap.addEventListener('click', function(e) {
      if (e.target === wrap) window.hrCloseQuickSearch();
    });
    document.body.appendChild(wrap);

    var inp = document.getElementById('hr-qs-input');
    inp.addEventListener('input', function() {
      renderQuickSearchResults(inp.value);
    });
    inp.addEventListener('keydown', function(e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (uiState.qsItems.length > 0) {
          uiState.qsSelectedIdx = (uiState.qsSelectedIdx + 1) % uiState.qsItems.length;
          highlightQuickSearchRow();
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (uiState.qsItems.length > 0) {
          uiState.qsSelectedIdx = (uiState.qsSelectedIdx - 1 + uiState.qsItems.length) % uiState.qsItems.length;
          highlightQuickSearchRow();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (uiState.qsItems[uiState.qsSelectedIdx]) {
          executeQuickSearchItem(uiState.qsItems[uiState.qsSelectedIdx]);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        window.hrCloseQuickSearch();
      }
    });
  }

  function buildQuickActions(cmdQuery) {
    var allActions = [
      {
        id: 'input_manual',
        allowed: isMenuAllowed('pres'),
        badge: '> input',
        title: 'Input Manual Presensi',
        subtitle: 'Buka 02 Presensi & langsung buka modal Input Manual',
        keywords: 'input manual presensi absen masuk pulang',
        actionHint: 'Jalankan'
      },
      {
        id: 'goto_bpjs',
        allowed: isMenuAllowed('bpjs'),
        badge: '> bpjs',
        title: 'Buka Kontrol BPJS',
        subtitle: 'Lompat ke menu 04 Kontrol BPJS (JKN & KPJ)',
        keywords: 'bpjs jkn kpj faskes kesehatan ketenagakerjaan',
        actionHint: 'Buka'
      },
      {
        id: 'add_emp',
        allowed: isMenuAllowed('emp'),
        badge: '> karyawan',
        title: 'Tambah Karyawan Baru',
        subtitle: 'Buka 06 Master Karyawan & buka modal Tambah Karyawan',
        keywords: 'karyawan tambah karyawan pegawai os baru',
        actionHint: 'Jalankan'
      },
      {
        id: 'add_loc',
        allowed: isMenuAllowed('loc') && !window.hrGetAllowedLocationIds(),
        badge: '> lokasi',
        title: 'Tambah Lokasi Penempatan',
        subtitle: 'Buka 07 Lokasi Penempatan & buka modal Tambah Lokasi',
        keywords: 'lokasi tambah lokasi site cabang geofence gps',
        actionHint: 'Jalankan'
      },
      {
        id: 'goto_r2',
        allowed: isMenuAllowed('set'),
        badge: '> r2',
        title: 'Integrasi & Storage (Cloudflare R2)',
        subtitle: 'Buka 08 Pengaturan → Tab 4 Integrasi, R2 & Webhook',
        keywords: 'r2 arsip storage integrasi cloudflare webhook drive foto',
        actionHint: 'Buka Tab'
      },
      {
        id: 'tv_mode',
        allowed: isMenuAllowed('dash'),
        badge: '> tv',
        title: 'Mode TV / Wallboard',
        subtitle: 'Tampilkan Dashboard layar penuh dengan auto-refresh 90 detik',
        keywords: 'tv wallboard fullscreen layar penuh monitor kantor',
        actionHint: 'Aktifkan'
      },
      {
        id: 'toggle_theme',
        allowed: true,
        badge: '> tema',
        title: 'Toggle Light / Dark Mode',
        subtitle: 'Ubah tampilan antarmuka antara Mode Terang dan Mode Gelap',
        keywords: 'dark light tema theme mode gelap terang',
        actionHint: 'Toggle'
      },
      {
        id: 'toggle_sidebar',
        allowed: true,
        badge: '> sidebar',
        title: 'Lipat / Buka Sidebar',
        subtitle: 'Perluas atau perkecil panel navigasi samping',
        keywords: 'sidebar menu samping lipat collapse expand',
        actionHint: 'Toggle'
      }
    ];

    var q = String(cmdQuery || '').trim().toLowerCase();
    var matches = [];
    allActions.forEach(function(act) {
      if (!act.allowed) return;
      var hay = (act.badge + ' ' + act.title + ' ' + act.subtitle + ' ' + act.keywords).toLowerCase();
      if (!q || hay.indexOf(q) !== -1) {
        matches.push({
          type: 'action',
          actionId: act.id,
          badge: act.badge,
          title: act.title,
          subtitle: act.subtitle,
          actionHint: act.actionHint
        });
      }
    });
    return matches;
  }

  function buildQuickSearchItems(rawQuery) {
    var trimmed = String(rawQuery || '').trim();
    var isCommandMode = trimmed.charAt(0) === '>';
    var q = (isCommandMode ? trimmed.slice(1).trim() : trimmed).toLowerCase();
    var groups = [];
    var flat = [];

    // 0. AKSI CEPAT (tampil saat kosong, saat mode perintah '>', atau cocok kata kunci)
    var actionMatches = buildQuickActions(q);
    if (actionMatches.length) {
      groups.push({ label: 'Aksi Cepat', items: actionMatches });
    }

    if (isCommandMode) {
      groups.forEach(function(g) {
        g.items.forEach(function(it) {
          it._idx = flat.length;
          flat.push(it);
        });
      });
      return { groups: groups, flat: flat };
    }

    // 1. MENU (01-08) sesuai RBAC & Feature Flag
    var menuMatches = [];
    HR_PAGE_ORDER.forEach(function(pid) {
      if (!isMenuAllowed(pid)) return;
      var p = HR_PAGES[pid];
      var hay = (p.num + ' ' + p.label + ' ' + p.group + ' ' + p.keywords).toLowerCase();
      if (!q || hay.indexOf(q) !== -1) {
        menuMatches.push({
          type: 'menu',
          pageId: p.id,
          badge: p.num,
          title: p.label,
          subtitle: p.group,
          actionHint: 'Buka Menu'
        });
      }
    });
    if (menuMatches.length) groups.push({ label: 'Navigasi Menu', items: menuMatches });

    var canEmp = isMenuAllowed('emp');
    var canPres = isMenuAllowed('pres');
    var canLoc = isMenuAllowed('loc');
    var cache = (typeof hrCache !== 'undefined' && hrCache) ? hrCache : { employees: [], locations: [] };

    // 2. KARYAWAN (filter RBAC menu & allowed_location_ids)
    if ((canEmp || canPres) && Array.isArray(cache.employees)) {
      var empMatches = [];
      for (var i = 0; i < cache.employees.length; i++) {
        var emp = cache.employees[i];
        if (!isLocAllowed(emp.location_id)) continue;
        var nik = String(emp.nik_ktp || emp.nik_karyawan || '');
        var nama = String(emp.nama_lengkap || '');
        var jab = String(emp.jabatan || '');
        var locNm = (emp.hris_locations && emp.hris_locations.nama_lokasi) ? emp.hris_locations.nama_lokasi : '';
        if (!q) {
          if (emp.status_kerja !== 'AKTIF') continue;
        } else {
          var empHay = (nama + ' ' + nik + ' ' + String(emp.nik_karyawan || '') + ' ' + jab + ' ' + locNm).toLowerCase();
          if (empHay.indexOf(q) === -1) continue;
        }
        empMatches.push({
          type: 'emp',
          emp: emp,
          badge: emp.status_kerja === 'AKTIF' ? 'AKTIF' : 'NONAKTIF',
          title: nama || '-',
          subtitle: (nik ? nik + ' • ' : '') + (jab || 'Karyawan') + (locNm ? ' • ' + locNm : ''),
          actionHint: canEmp ? 'Filter Karyawan' : 'Filter Presensi'
        });
        if (empMatches.length >= (q ? 8 : 4)) break;
      }
      if (empMatches.length) groups.push({ label: 'Karyawan', items: empMatches });
    }

    // 3. LOKASI PENEMPATAN (filter RBAC allowed_location_ids)
    if ((canPres || canEmp || canLoc) && Array.isArray(cache.locations)) {
      var locMatches = [];
      for (var j = 0; j < cache.locations.length; j++) {
        var loc = cache.locations[j];
        if (!isLocAllowed(loc.id)) continue;
        var lHay = ((loc.nama_lokasi || '') + ' ' + (loc.kode_lokasi || '') + ' ' + (loc.kota || '')).toLowerCase();
        if (q && lHay.indexOf(q) === -1) continue;
        locMatches.push({
          type: 'loc',
          loc: loc,
          badge: loc.kode_lokasi || 'LOC',
          title: loc.nama_lokasi || '-',
          subtitle: (loc.kota || '-') + (loc.radius_meter ? (' • Radius ' + loc.radius_meter + 'm') : ''),
          actionHint: canPres ? 'Filter Presensi' : (canEmp ? 'Filter Karyawan' : 'Buka Lokasi')
        });
        if (locMatches.length >= (q ? 6 : 4)) break;
      }
      if (locMatches.length) groups.push({ label: 'Lokasi Penempatan', items: locMatches });
    }

    groups.forEach(function(g) {
      g.items.forEach(function(it) {
        it._idx = flat.length;
        flat.push(it);
      });
    });

    return { groups: groups, flat: flat };
  }

  function renderQuickSearchResults(query) {
    var container = document.getElementById('hr-qs-results');
    var countEl = document.getElementById('hr-qs-count');
    if (!container) return;

    var built = buildQuickSearchItems(query);
    uiState.qsItems = built.flat;
    uiState.qsSelectedIdx = 0;

    if (countEl) countEl.textContent = built.flat.length + ' hasil';

    if (!built.flat.length) {
      container.innerHTML =
        '<div class="py-10 px-4 text-center">' +
          '<p class="text-sm font-bold text-[#0F2942] dark:text-slate-200">Tidak ada hasil ditemukan</p>' +
          '<p class="text-xs text-slate-500 dark:text-slate-400 mt-1">Coba kata kunci nama karyawan, NIK, kode lokasi, menu (01–08), atau ketik <code>&gt;</code> untuk perintah cepat.</p>' +
        '</div>';
      return;
    }

    var html = built.groups.map(function(g) {
      var rows = g.items.map(function(item) {
        var badgeCls = item.type === 'action'
          ? 'bg-[#0F2942] text-white dark:bg-[#1E3A5F] dark:text-slate-100'
          : (item.type === 'menu'
              ? 'bg-slate-800 text-white dark:bg-slate-700'
              : (item.type === 'loc'
                  ? 'bg-teal-50 text-[#0D9488] border border-teal-200 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/30'
                  : (item.badge === 'AKTIF'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
                      : 'bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700')));
        return '<button type="button" data-qs-idx="' + item._idx + '" class="hr-qs-row w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left transition-colors hover:bg-[#F7F9FC] dark:hover:bg-slate-800/80">' +
          '<div class="flex items-center gap-3 min-w-0">' +
            '<span class="px-2 py-0.5 rounded-md font-mono text-[10px] font-bold shrink-0 ' + badgeCls + '">' + escapeHtml(item.badge) + '</span>' +
            '<div class="min-w-0">' +
              '<div class="text-sm font-semibold text-[#0F2942] dark:text-white truncate">' + escapeHtml(item.title) + '</div>' +
              '<div class="text-[11px] text-slate-500 dark:text-slate-400 truncate">' + escapeHtml(item.subtitle) + '</div>' +
            '</div>' +
          '</div>' +
          '<span class="text-[11px] font-semibold text-slate-400 dark:text-slate-500 shrink-0">' + escapeHtml(item.actionHint) + ' →</span>' +
        '</button>';
      }).join('');

      return '<div class="py-1.5">' +
        '<div class="px-3 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">' + escapeHtml(g.label) + '</div>' +
        '<div class="space-y-0.5">' + rows + '</div>' +
      '</div>';
    }).join('');

    container.innerHTML = html;

    container.querySelectorAll('.hr-qs-row').forEach(function(btn) {
      btn.addEventListener('mouseenter', function() {
        uiState.qsSelectedIdx = parseInt(btn.getAttribute('data-qs-idx'), 10) || 0;
        highlightQuickSearchRow(false);
      });
      btn.addEventListener('click', function() {
        var idx = parseInt(btn.getAttribute('data-qs-idx'), 10);
        if (uiState.qsItems[idx]) executeQuickSearchItem(uiState.qsItems[idx]);
      });
    });

    highlightQuickSearchRow(false);
  }

  function highlightQuickSearchRow(shouldScroll) {
    var container = document.getElementById('hr-qs-results');
    if (!container) return;
    var rows = container.querySelectorAll('.hr-qs-row');
    rows.forEach(function(row) {
      var idx = parseInt(row.getAttribute('data-qs-idx'), 10);
      var active = idx === uiState.qsSelectedIdx;
      row.classList.toggle('bg-slate-100', active);
      row.classList.toggle('dark:bg-slate-800', active);
      row.classList.toggle('ring-1', active);
      row.classList.toggle('ring-[#0F2942]/20', active);
      row.classList.toggle('dark:ring-slate-600', active);
      if (active && shouldScroll !== false) {
        row.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function executeQuickSearchItem(item) {
    window.hrCloseQuickSearch();
    if (!item) return;

    if (item.type === 'action') {
      var actId = item.actionId;
      if (!buildQuickActions('').some(function(a) { return a.actionId === actId; })) return;
      if (actId === 'tv_mode') {
        if (typeof showHrPage === 'function') showHrPage('dash', document.getElementById('nav-dash'));
        if (typeof window.hrDashTvEnter === 'function') window.hrDashTvEnter();
        return;
      }
      if (actId === 'toggle_theme') {
        if (typeof window.hrToggleTheme === 'function') window.hrToggleTheme();
        return;
      }
      if (actId === 'toggle_sidebar') {
        if (typeof window.hrToggleSidebarCollapse === 'function') window.hrToggleSidebarCollapse();
        return;
      }
      if (typeof showHrPage !== 'function') return;
      if (actId === 'input_manual' && isMenuAllowed('pres')) {
        showHrPage('pres', document.getElementById('nav-pres'));
        if (typeof switchPresTab === 'function') switchPresTab('harian');
        setTimeout(function() {
          if (typeof openManualAttModal === 'function') openManualAttModal();
        }, 60);
        return;
      }
      if (actId === 'goto_bpjs' && isMenuAllowed('bpjs')) {
        showHrPage('bpjs', document.getElementById('nav-bpjs'));
        return;
      }
      if (actId === 'add_emp' && isMenuAllowed('emp')) {
        showHrPage('emp', document.getElementById('nav-emp'));
        setTimeout(function() {
          if (typeof openAddEmpModal === 'function') openAddEmpModal();
        }, 60);
        return;
      }
      if (actId === 'add_loc' && isMenuAllowed('loc')) {
        showHrPage('loc', document.getElementById('nav-loc'));
        setTimeout(function() {
          if (typeof openAddLocModal === 'function') openAddLocModal();
        }, 60);
        return;
      }
      if (actId === 'goto_r2' && isMenuAllowed('set')) {
        showHrPage('set', document.getElementById('nav-set'));
        setTimeout(function() {
          if (isMenuAllowed('set') && typeof window._hrSettingsSwitchTab === 'function') window._hrSettingsSwitchTab('integ');
        }, 80);
        return;
      }
      return;
    }

    if (typeof showHrPage !== 'function') return;

    if (item.type === 'menu' && isMenuAllowed(item.pageId)) {
      showHrPage(item.pageId, document.getElementById('nav-' + item.pageId));
      return;
    }

    if (item.type === 'emp' && item.emp) {
      var emp = item.emp;
      if (!isLocAllowed(emp.location_id)) return;
      if (isMenuAllowed('emp')) {
        showHrPage('emp', document.getElementById('nav-emp'));
        var statusEl = document.getElementById('filter-emp-status');
        var locEl = document.getElementById('filter-emp-loc');
        var patEl = document.getElementById('filter-emp-pattern');
        var searchEl = document.getElementById('search-emp');
        if (statusEl && emp.status_kerja !== 'AKTIF') statusEl.value = 'ALL';
        if (locEl) locEl.value = '';
        if (patEl) patEl.value = '';
        if (searchEl) searchEl.value = emp.nama_lengkap || emp.nik_ktp || emp.nik_karyawan || '';
        if (typeof renderEmployees === 'function') renderEmployees();
        window.hrToast('Menampilkan karyawan: ' + (emp.nama_lengkap || '-'), 'info');
      } else if (isMenuAllowed('pres')) {
        showHrPage('pres', document.getElementById('nav-pres'));
        if (typeof switchPresTab === 'function') switchPresTab('harian');
        var presSearch = document.getElementById('search-pres');
        if (presSearch) presSearch.value = emp.nama_lengkap || '';
        if (typeof renderAttendanceTable === 'function') renderAttendanceTable();
        window.hrToast('Filter presensi: ' + (emp.nama_lengkap || '-'), 'info');
      }
      return;
    }

    if (item.type === 'loc' && item.loc) {
      var loc = item.loc;
      if (!isLocAllowed(loc.id)) return;
      if (isMenuAllowed('pres')) {
        showHrPage('pres', document.getElementById('nav-pres'));
        if (typeof switchPresTab === 'function') switchPresTab('harian');
        var presLoc = document.getElementById('filter-pres-loc');
        var presSearch2 = document.getElementById('search-pres');
        var presAnom = document.getElementById('filter-pres-anomali');
        if (presSearch2) presSearch2.value = '';
        if (presAnom) presAnom.value = 'ALL';
        if (presLoc) presLoc.value = loc.id;
        if (typeof renderAttendanceTable === 'function') renderAttendanceTable();
        window.hrToast('Filter presensi lokasi: ' + (loc.nama_lokasi || '-'), 'info');
      } else if (isMenuAllowed('emp')) {
        showHrPage('emp', document.getElementById('nav-emp'));
        var empLoc = document.getElementById('filter-emp-loc');
        var empSearch = document.getElementById('search-emp');
        if (empSearch) empSearch.value = '';
        if (empLoc) empLoc.value = loc.id;
        if (typeof renderEmployees === 'function') renderEmployees();
        window.hrToast('Filter karyawan lokasi: ' + (loc.nama_lokasi || '-'), 'info');
      } else if (isMenuAllowed('loc')) {
        showHrPage('loc', document.getElementById('nav-loc'));
      }
    }
  }

  window.hrOpenQuickSearch = function() {
    if (!isHrLoggedIn()) return;
    ensureQuickSearchDOM();
    var bg = document.getElementById('hr-qs-backdrop');
    var inp = document.getElementById('hr-qs-input');
    uiState.qsOpen = true;
    bg.classList.remove('hidden');
    bg.classList.add('flex');
    inp.value = '';
    renderQuickSearchResults('');
    setTimeout(function() { inp.focus(); }, 20);
  };

  window.hrCloseQuickSearch = function() {
    var bg = document.getElementById('hr-qs-backdrop');
    uiState.qsOpen = false;
    if (bg) {
      bg.classList.add('hidden');
      bg.classList.remove('flex');
    }
  };

  // ===========================================================================
  // 5. TOAST NOTIFICATION STACK: window.hrToast(message, type = 'info')
  // ===========================================================================
  function ensureToastStack() {
    var stack = document.getElementById('hr-toast-stack');
    if (stack) return stack;
    stack = document.createElement('div');
    stack.id = 'hr-toast-stack';
    stack.setAttribute('aria-live', 'polite');
    stack.className = 'fixed bottom-5 right-5 z-[80] flex flex-col gap-2.5 max-w-sm w-[calc(100vw-2.5rem)] pointer-events-none';
    document.body.appendChild(stack);
    return stack;
  }

  window.hrToast = function(message, type) {
    var kind = String(type || 'info').toLowerCase();
    if (kind !== 'success' && kind !== 'error' && kind !== 'warning' && kind !== 'info') kind = 'info';

    var palette = {
      success: {
        border: 'border-emerald-200 dark:border-emerald-700/70',
        bar: 'bg-emerald-500',
        iconWrap: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300',
        icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M5 13l4 4L19 7"/></svg>'
      },
      error: {
        border: 'border-rose-200 dark:border-rose-700/70',
        bar: 'bg-rose-600',
        iconWrap: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
        icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M6 18L18 6M6 6l12 12"/></svg>'
      },
      warning: {
        border: 'border-amber-200 dark:border-amber-700/70',
        bar: 'bg-amber-500',
        iconWrap: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
        icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M12 9v3.75m0 3.75h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg>'
      },
      info: {
        border: 'border-blue-200 dark:border-blue-700/70',
        bar: 'bg-[#1D5BD6]',
        iconWrap: 'bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/15 dark:text-blue-300',
        icon: '<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>'
      }
    };

    var st = palette[kind];
    var stack = ensureToastStack();
    while (stack.children.length >= 4) {
      stack.removeChild(stack.firstChild);
    }

    var item = document.createElement('div');
    item.setAttribute('role', 'status');
    item.className = 'pointer-events-auto relative overflow-hidden flex items-start gap-2.5 pl-3.5 pr-2.5 py-3 rounded-xl bg-white dark:bg-slate-900 border shadow-lg transition-all duration-200 opacity-0 translate-y-2 ' + st.border;
    item.innerHTML =
      '<span class="absolute left-0 top-0 bottom-0 w-1 ' + st.bar + '"></span>' +
      '<span class="w-6 h-6 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ' + st.iconWrap + '">' + st.icon + '</span>' +
      '<p class="flex-1 text-xs font-semibold leading-relaxed text-[#0F2942] dark:text-slate-100 break-words">' + escapeHtml(message) + '</p>' +
      '<button type="button" aria-label="Tutup notifikasi" class="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0">' +
        '<svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/></svg>' +
      '</button>';

    var dismissed = false;
    var timer = null;
    function dismiss() {
      if (dismissed) return;
      dismissed = true;
      clearTimeout(timer);
      item.classList.add('opacity-0', 'translate-y-2');
      setTimeout(function() {
        if (item.parentNode) item.parentNode.removeChild(item);
      }, 200);
    }

    item.querySelector('button').addEventListener('click', dismiss);
    item.addEventListener('mouseenter', function() { clearTimeout(timer); });
    item.addEventListener('mouseleave', function() {
      if (!dismissed) timer = setTimeout(dismiss, 2200);
    });

    stack.appendChild(item);
    requestAnimationFrame(function() {
      item.classList.remove('opacity-0', 'translate-y-2');
    });

    var duration = kind === 'error' ? 4800 : 3500;
    timer = setTimeout(dismiss, duration);
  };

  // ===========================================================================
  // 6. CUSTOM CONFIRM MODAL: window.hrConfirm({ title, message, confirmText, danger })
  // ===========================================================================
  function ensureConfirmDOM() {
    if (document.getElementById('hr-confirm-backdrop')) return;
    var bg = document.createElement('div');
    bg.id = 'hr-confirm-backdrop';
    bg.className = 'fixed inset-0 z-[75] bg-[#0F2942]/55 hidden items-center justify-center p-4';
    bg.innerHTML =
      '<div id="hr-confirm-dialog" role="alertdialog" aria-modal="true" class="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-xl p-5">' +
        '<div class="flex items-start gap-3">' +
          '<div id="hr-confirm-icon" class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"></div>' +
          '<div class="min-w-0 flex-1">' +
            '<h3 id="hr-confirm-title" class="text-base font-extrabold text-[#0F2942] dark:text-white leading-snug">Konfirmasi</h3>' +
            '<p id="hr-confirm-msg" class="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed whitespace-pre-line"></p>' +
          '</div>' +
        '</div>' +
        '<div class="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2.5">' +
          '<button type="button" id="hr-confirm-cancel" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Batal</button>' +
          '<button type="button" id="hr-confirm-ok" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white transition-colors shadow-sm">Lanjutkan</button>' +
        '</div>' +
      '</div>';

    bg.addEventListener('click', function(e) {
      if (e.target === bg) finishConfirm(false);
    });
    document.body.appendChild(bg);

    document.getElementById('hr-confirm-cancel').addEventListener('click', function() { finishConfirm(false); });
    document.getElementById('hr-confirm-ok').addEventListener('click', function() { finishConfirm(true); });
  }

  function finishConfirm(answer) {
    var bg = document.getElementById('hr-confirm-backdrop');
    if (bg) {
      bg.classList.add('hidden');
      bg.classList.remove('flex');
    }
    if (uiState.confirmEscHandler) {
      document.removeEventListener('keydown', uiState.confirmEscHandler);
      uiState.confirmEscHandler = null;
    }
    var fn = uiState.confirmResolve;
    uiState.confirmResolve = null;
    if (typeof fn === 'function') fn(!!answer);
  }

  window.hrConfirm = function(opts) {
    var cfg = (typeof opts === 'string') ? { message: opts } : (opts || {});
    if (uiState.confirmResolve) finishConfirm(false);

    ensureConfirmDOM();
    var titleEl = document.getElementById('hr-confirm-title');
    var msgEl = document.getElementById('hr-confirm-msg');
    var okBtn = document.getElementById('hr-confirm-ok');
    var cancelBtn = document.getElementById('hr-confirm-cancel');
    var iconWrap = document.getElementById('hr-confirm-icon');
    var bg = document.getElementById('hr-confirm-backdrop');

    var isDanger = !!cfg.danger;
    titleEl.textContent = cfg.title || (isDanger ? 'Konfirmasi Tindakan' : 'Konfirmasi');
    msgEl.textContent = cfg.message || 'Apakah Anda yakin ingin melanjutkan?';
    okBtn.textContent = cfg.confirmText || (isDanger ? 'Ya, Lanjutkan' : 'Ya, Konfirmasi');
    cancelBtn.textContent = cfg.cancelText || 'Batal';

    if (isDanger) {
      iconWrap.className = 'w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400 border border-rose-200 dark:border-rose-500/30';
      iconWrap.innerHTML = '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v3.75m0 3.75h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/></svg>';
      okBtn.className = 'px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white bg-rose-600 hover:bg-rose-700 transition-colors shadow-sm';
    } else {
      iconWrap.className = 'w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700';
      iconWrap.innerHTML = '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>';
      okBtn.className = 'px-4 py-2 rounded-xl text-xs sm:text-sm font-bold text-white bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] transition-colors shadow-sm';
    }

    bg.classList.remove('hidden');
    bg.classList.add('flex');

    return new Promise(function(resolve) {
      uiState.confirmResolve = resolve;
      uiState.confirmEscHandler = function(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          finishConfirm(false);
        }
      };
      document.addEventListener('keydown', uiState.confirmEscHandler);
      setTimeout(function() {
        (isDanger ? cancelBtn : okBtn).focus();
      }, 20);
    });
  };

  // ===========================================================================
  // 7. GLOBAL SLIDE-OVER DRAWER: window.hrDrawer.open(...) / .close()
  // ===========================================================================
  var DRAWER_WIDTH_CLASSES = ['max-w-md', 'max-w-lg', 'max-w-xl', 'max-w-2xl', 'max-w-3xl'];
  var drawerState = {
    open: false,
    closeTimer: null
  };

  function syncBodyScrollLock() {
    var locked = drawerState.open || lightboxState.open;
    document.body.style.overflow = locked ? 'hidden' : '';
  }

  function ensureDrawerBound() {
    var bg = document.getElementById('hr-drawer-backdrop');
    if (bg && bg.dataset.bound !== '1') {
      bg.dataset.bound = '1';
      bg.addEventListener('click', function() {
        window.hrDrawer.close();
      });
    }
  }

  window.hrDrawer = {
    isOpen: function() {
      return !!drawerState.open;
    },
    open: function(opts) {
      var cfg = opts || {};
      var bg = document.getElementById('hr-drawer-backdrop');
      var panel = document.getElementById('hr-drawer-panel');
      var titleEl = document.getElementById('hr-drawer-title');
      var subEl = document.getElementById('hr-drawer-subtitle');
      var badgeWrap = document.getElementById('hr-drawer-badge-wrap');
      var bodyEl = document.getElementById('hr-drawer-body');
      var footerEl = document.getElementById('hr-drawer-footer');
      if (!bg || !panel || !bodyEl) return;

      ensureDrawerBound();
      if (drawerState.closeTimer) {
        clearTimeout(drawerState.closeTimer);
        drawerState.closeTimer = null;
      }

      // Reset & apply widthClass
      DRAWER_WIDTH_CLASSES.forEach(function(cls) { panel.classList.remove(cls); });
      var wCls = String(cfg.widthClass || 'max-w-xl').trim();
      wCls.split(/\s+/).forEach(function(c) { if (c) panel.classList.add(c); });

      if (titleEl) titleEl.textContent = cfg.title || 'Detail';

      if (subEl) {
        if (cfg.subtitle) {
          subEl.textContent = cfg.subtitle;
          subEl.classList.remove('hidden');
        } else {
          subEl.textContent = '';
          subEl.classList.add('hidden');
        }
      }

      if (badgeWrap) {
        if (cfg.badgeHtml || cfg.badge) {
          var badgeStr = String(cfg.badge);
          badgeWrap.innerHTML = cfg.badgeHtml || '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/15 dark:text-blue-300 border border-blue-200 dark:border-blue-500/30">' + escapeHtml(badgeStr) + '</span>';
          badgeWrap.classList.remove('hidden');
        } else {
          badgeWrap.innerHTML = '';
          badgeWrap.classList.add('hidden');
        }
      }

      // Only templates built by the app use *Html. Plain values stay text.
      if (cfg.bodyHtml) bodyEl.innerHTML = cfg.bodyHtml;
      else bodyEl.textContent = cfg.body || '';
      bodyEl.scrollTop = 0;

      if (footerEl) {
        if (cfg.footerHtml) {
          footerEl.innerHTML = cfg.footerHtml;
          footerEl.classList.remove('hidden');
          footerEl.classList.add('flex');
        } else {
          footerEl.innerHTML = '';
          footerEl.classList.add('hidden');
          footerEl.classList.remove('flex');
        }
      }

      drawerState.open = true;
      bg.classList.remove('hidden');
      panel.classList.remove('hidden');
      panel.classList.add('flex');
      syncBodyScrollLock();

      requestAnimationFrame(function() {
        panel.classList.remove('translate-x-full');
        panel.classList.add('translate-x-0');
      });
    },
    close: function() {
      var bg = document.getElementById('hr-drawer-backdrop');
      var panel = document.getElementById('hr-drawer-panel');
      if (!bg || !panel) return;

      drawerState.open = false;
      panel.classList.remove('translate-x-0');
      panel.classList.add('translate-x-full');
      syncBodyScrollLock();

      if (drawerState.closeTimer) clearTimeout(drawerState.closeTimer);
      drawerState.closeTimer = setTimeout(function() {
        if (!drawerState.open) {
          bg.classList.add('hidden');
          panel.classList.add('hidden');
          panel.classList.remove('flex');
        }
      }, 200);
    }
  };

  // ===========================================================================
  // 8. GLOBAL PHOTO LIGHTBOX: window.hrPreviewPhoto(url, caption)
  // ===========================================================================
  var lightboxState = {
    open: false,
    url: '',
    caption: ''
  };

  function resolvePreviewUrl(rawUrl) {
    var u = String(rawUrl || '').trim();
    if (!u) return '';
    if (typeof window.hrisResolvePhotoUrl === 'function') {
      var resolved = window.hrisResolvePhotoUrl(u);
      if (resolved) return resolved;
    }
    return u;
  }

  function sanitizeFilename(name) {
    var base = String(name || 'foto-hris').trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return (base || 'foto-hris') + '.jpg';
  }

  function triggerPhotoDownload(url, caption) {
    if (!url) return;
    var fname = sanitizeFilename(caption);
    var isSameOrigin = url.charAt(0) === '/' || url.indexOf(window.location.origin) === 0;
    if (isSameOrigin && typeof fetch === 'function') {
      fetch(url)
        .then(function(res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.blob();
        })
        .then(function(blob) {
          var objUrl = URL.createObjectURL(blob);
          var a = document.createElement('a');
          a.href = objUrl;
          a.download = fname;
          document.body.appendChild(a);
          a.click();
          setTimeout(function() {
            if (a.parentNode) a.parentNode.removeChild(a);
            URL.revokeObjectURL(objUrl);
          }, 250);
        })
        .catch(function() {
          window.open(url, '_blank', 'noopener,noreferrer');
        });
      return;
    }
    var link = document.createElement('a');
    link.href = url;
    link.download = fname;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    setTimeout(function() {
      if (link.parentNode) link.parentNode.removeChild(link);
    }, 150);
  }

  function ensureLightboxBound() {
    var bg = document.getElementById('hr-lightbox-backdrop');
    var stage = document.getElementById('hr-lightbox-stage');
    var dlBtn = document.getElementById('hr-lightbox-download');
    var imgEl = document.getElementById('hr-lightbox-img');
    var errEl = document.getElementById('hr-lightbox-error');
    if (bg && bg.dataset.bound !== '1') {
      bg.dataset.bound = '1';
      if (stage) {
        stage.addEventListener('click', function(e) {
          if (e.target === stage) window.hrClosePhotoPreview();
        });
      }
      if (dlBtn) {
        dlBtn.addEventListener('click', function() {
          triggerPhotoDownload(lightboxState.url, lightboxState.caption);
        });
      }
      if (imgEl) {
        imgEl.addEventListener('error', function() {
          if (!lightboxState.open) return;
          imgEl.classList.add('hidden');
          if (errEl) errEl.classList.remove('hidden');
        });
        imgEl.addEventListener('load', function() {
          if (!lightboxState.open) return;
          imgEl.classList.remove('hidden');
          if (errEl) errEl.classList.add('hidden');
        });
      }
    }
  }

  window.hrPreviewPhoto = function(url, caption) {
    var resolved = resolvePreviewUrl(url);
    if (!resolved) {
      if (typeof window.hrToast === 'function') window.hrToast('Tautan foto tidak tersedia.', 'warning');
      return;
    }
    var bg = document.getElementById('hr-lightbox-backdrop');
    var imgEl = document.getElementById('hr-lightbox-img');
    var capEl = document.getElementById('hr-lightbox-caption');
    var openEl = document.getElementById('hr-lightbox-open');
    var errEl = document.getElementById('hr-lightbox-error');
    var errLink = document.getElementById('hr-lightbox-error-link');
    if (!bg || !imgEl) {
      window.open(resolved, '_blank', 'noopener,noreferrer');
      return;
    }

    ensureLightboxBound();
    lightboxState.open = true;
    lightboxState.url = resolved;
    lightboxState.caption = caption || 'Pratinjau Foto';

    if (capEl) capEl.textContent = lightboxState.caption;
    if (openEl) openEl.href = resolved;
    if (errLink) errLink.href = resolved;
    if (errEl) errEl.classList.add('hidden');
    imgEl.classList.remove('hidden');
    imgEl.alt = lightboxState.caption;
    imgEl.src = resolved;

    bg.classList.remove('hidden');
    bg.classList.add('flex');
    syncBodyScrollLock();
  };

  window.hrClosePhotoPreview = function() {
    var bg = document.getElementById('hr-lightbox-backdrop');
    var imgEl = document.getElementById('hr-lightbox-img');
    lightboxState.open = false;
    if (bg) {
      bg.classList.add('hidden');
      bg.classList.remove('flex');
    }
    if (imgEl) imgEl.src = '';
    syncBodyScrollLock();
  };

  // ===========================================================================
  // 9. REUSABLE TABLE EMPTY STATE HELPER
  // ===========================================================================
  window.hrEmptyStateHtml = function(opts) {
    var cfg = opts || {};
    var colspan = parseInt(cfg.colspan, 10) || 1;
    var title = cfg.title || 'Tidak ada data ditemukan';
    var description = cfg.description || 'Coba ubah kata kunci pencarian atau reset filter yang aktif.';
    var resetOnclick = cfg.resetOnclick || '';
    var resetLabel = cfg.resetLabel || 'Reset Filter';
    var iconSvg = cfg.iconSvg ||
      '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"/></svg>';

    var btnHtml = resetOnclick
      ? '<button type="button" onclick="' + resetOnclick + '" class="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-800 text-[#0F2942] dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-[#0F2942] dark:hover:border-slate-500 transition-colors shadow-sm">' + escapeHtml(resetLabel) + '</button>'
      : '';

    return '<tr><td colspan="' + colspan + '" class="py-12 px-4 text-center">' +
      '<div class="max-w-sm mx-auto flex flex-col items-center">' +
        '<div class="w-11 h-11 rounded-2xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-400 flex items-center justify-center mb-3">' + iconSvg + '</div>' +
        '<p class="text-sm font-bold text-[#0F2942] dark:text-slate-100">' + escapeHtml(title) + '</p>' +
        '<p class="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">' + escapeHtml(description) + '</p>' +
        btnHtml +
      '</div>' +
    '</td></tr>';
  };

  // ===========================================================================
  // 9B. INDONESIAN DATE PICKER DISPLAY HELPER (DD Mmm YYYY)
  // ===========================================================================
  window.syncIndoDateDisplay = function(inputId, displayId) {
    var inp = document.getElementById(inputId);
    var disp = document.getElementById(displayId || (inputId + '-display'));
    if (!inp || !disp) return;
    var val = String(inp.value || '').trim();
    if (!val) {
      disp.textContent = 'Pilih Tanggal';
      return;
    }
    var d = new Date(val + 'T00:00:00');
    if (isNaN(d.getTime())) {
      disp.textContent = val;
      return;
    }
    disp.textContent = d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  window.openIndoDatePicker = function(inputId) {
    var inp = document.getElementById(inputId);
    if (!inp) return;
    try {
      if (typeof inp.showPicker === 'function') {
        inp.showPicker();
        return;
      }
    } catch (e) {}
    inp.focus();
    try { inp.click(); } catch (e2) {}
  };

  // ===========================================================================
  // 10. GLOBAL KEYBOARD SHORTCUTS & INITIALIZATION
  // ===========================================================================
  function initShell() {
    // Restore dark mode state cleanly (tanpa flicker, sinkron colorScheme)
    var savedDark = false;
    try { savedDark = localStorage.getItem(THEME_STORAGE_KEY) === '1'; } catch (e) {}
    window.hrUiApplyTheme(savedDark, false);

    // Restore collapsible sidebar state
    var savedCollapsed = false;
    try { savedCollapsed = localStorage.getItem(SIDEBAR_STORAGE_KEY) === '1'; } catch (e) {}
    applySidebarCollapsedDOM(savedCollapsed);
    bindSidebarTooltips();

    // Update platform shortcut hint (Cmd+K vs Ctrl+K)
    var kbdEl = document.getElementById('hr-qs-kbd');
    if (kbdEl) {
      var isMac = /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');
      kbdEl.textContent = isMac ? '⌘ K' : 'Ctrl K';
    }

    // Global Ctrl+K / Cmd+K & Escape handler (prioritas: Lightbox > Confirm > QuickSearch > Drawer)
    document.addEventListener('keydown', function(e) {
      if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
        if (!isHrLoggedIn()) return;
        e.preventDefault();
        if (uiState.qsOpen) window.hrCloseQuickSearch();
        else window.hrOpenQuickSearch();
        return;
      }
      if (e.key === 'Escape') {
        if (lightboxState.open) {
          e.preventDefault();
          window.hrClosePhotoPreview();
          return;
        }
        if (uiState.confirmResolve) {
          return; // ditangani oleh confirmEscHandler
        }
        if (uiState.qsOpen) {
          e.preventDefault();
          window.hrCloseQuickSearch();
          return;
        }
        if (drawerState.open) {
          e.preventDefault();
          window.hrDrawer.close();
        }
      }
    });
  }

  window.hrUiInit = initShell;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initShell);
  } else {
    initShell();
  }
})();
