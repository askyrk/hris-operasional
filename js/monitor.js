// ===== STANDALONE LIVE MONITORING KEHADIRAN (TANPA LOGIN BERTOKEN) =====
(function() {
  var MONTHS_ID = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];

  var state = {
    token: '',
    mode: 'today', // 'today' | '7d' | 'month'
    date: getTodayWIB(),
    followToday: true,
    requestVersion: 0,
    month: getTodayWIB().slice(0, 7),
    locationId: '',
    locations: [],
    data: null,
    expandedEmpIds: {}
  };

  function initTheme() {
    if (localStorage.getItem('hris_dark') === '1') {
      document.documentElement.classList.remove('light');
      document.documentElement.classList.add('dark');
    }
  }

  window.toggleMonitorTheme = function() {
    var html = document.documentElement;
    var toDark = !html.classList.contains('dark');
    html.classList.toggle('dark', toDark);
    html.classList.toggle('light', !toDark);
    localStorage.setItem('hris_dark', toDark ? '1' : '0');
  };

  function getInitials(name) {
    var words = String(name || 'HR').trim().split(/\s+/);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    return String(name || 'HR').slice(0, 2).toUpperCase();
  }

  function formatIndoDate(ymd, withWeekday) {
    if (!ymd) return '-';
    var d = new Date(String(ymd).slice(0, 10) + 'T00:00:00');
    if (isNaN(d.getTime())) return ymd;
    var opts = withWeekday
      ? { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }
      : { day: 'numeric', month: 'short', year: 'numeric' };
    return d.toLocaleDateString('id-ID', opts);
  }

  function formatMonthLabel(ym) {
    if (!ym || ym.length < 7) return ym || '-';
    var parts = ym.split('-');
    var y = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (!y || !m || m < 1 || m > 12) return ym;
    return MONTHS_ID[m - 1] + ' ' + y;
  }

  function isMultiLocation() {
    return Array.isArray(state.locations) && state.locations.length > 1;
  }

  function statusBadgeHtml(status) {
    var s = String(status || 'Belum Absen').trim();
    var lower = s.toLowerCase();
    if (lower === 'off' || lower === 'libur') {
      return '<span class="text-xs font-bold text-slate-500">' + escapeHtml(s.toUpperCase()) + '</span>';
    }
    if (lower === 'hadir') {
      return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30 whitespace-nowrap">Hadir</span>';
    }
    if (lower === 'dinas luar') {
      return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30 whitespace-nowrap">Dinas Luar</span>';
    }
    if (lower === 'izin' || lower === 'sakit' || lower === 'cuti') {
      return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30 whitespace-nowrap">' + escapeHtml(s) + '</span>';
    }
    return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30 whitespace-nowrap">' + (lower === 'belum absen' ? 'Belum Absen' : 'Tidak dikenal') + '</span>';
  }

  function formatPulangHtml(row) {
    if (row.jam_masuk && !row.jam_pulang && ['Hadir','Dinas Luar'].includes(row.status)) return 'Sedang kerja';
    var time = escapeHtml(row.jam_pulang || '—');
    if (row.jam_pulang && row.pulang_lintas_hari) time += ' +1';
    return time;
  }

  function sessionHtml(row) {
    return row.session_count > 1
      ? '<span class="ml-1 text-[11px] tabular-nums text-slate-600 dark:text-slate-300">' + escapeHtml(row.session_count) + ' sesi</span>'
      : '';
  }

  function formatJamPairHtml(row) {
    var jamIn = row.jam_masuk;
    var jamOut = row.jam_pulang;
    var jIn = jamIn ? escapeHtml(jamIn) : '—';
    var jOut = formatPulangHtml(row);
    if (!jamIn && !jamOut) {
      return '<span class="font-mono text-xs tabular-nums text-slate-400 dark:text-slate-500">—</span>';
    }
    return '<div class="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums">' +
      '<span class="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-bold text-[#0F2942] dark:text-slate-100">' + jIn + '</span>' +
      '<span class="text-slate-400">→</span>' +
      '<span class="px-1.5 py-0.5 rounded ' + (jamOut ? 'bg-slate-100 dark:bg-slate-800 font-bold text-[#0F2942] dark:text-slate-100' : 'text-slate-400 dark:text-slate-500') + '">' + jOut + '</span>' +
    '</div>';
  }

  function showFatalError(msg) {
    document.getElementById('mon-loading').classList.add('hidden');
    document.getElementById('mon-content').classList.add('hidden');
    document.getElementById('mon-refresh-btn').classList.add('hidden');
    document.getElementById('mon-err-msg').textContent = msg || 'Link monitoring tidak valid atau sudah dinonaktifkan.';
    document.getElementById('mon-error').classList.remove('hidden');
  }

  function showInlineAlert(msg) {
    var el = document.getElementById('mon-alert');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function initPeriodControls() {
    var dateInp = document.getElementById('mon-date-input');
    if (dateInp) dateInp.value = state.date;
    syncDateDisplay();

    var mSel = document.getElementById('mon-month-select');
    var ySel = document.getElementById('mon-year-select');
    var curYear = parseInt(state.month.slice(0, 4), 10);
    var curMonth = parseInt(state.month.slice(5, 7), 10);

    if (mSel) {
      mSel.innerHTML = MONTHS_ID.map(function(name, idx) {
        var val = String(idx + 1).padStart(2, '0');
        return '<option value="' + val + '"' + (idx + 1 === curMonth ? ' selected' : '') + '>' + name + '</option>';
      }).join('');
    }
    if (ySel) {
      var years = [];
      for (var y = curYear + 1; y >= curYear - 3; y--) {
        years.push('<option value="' + y + '"' + (y === curYear ? ' selected' : '') + '>' + y + '</option>');
      }
      ySel.innerHTML = years.join('');
    }
  }

  function syncDateDisplay() {
    var disp = document.getElementById('mon-date-display');
    if (!disp) return;
    var today = getTodayWIB();
    disp.textContent = (state.date === today)
      ? ('Hari Ini, ' + formatIndoDate(state.date))
      : formatIndoDate(state.date);
  }

  window.monitorOpenDatePicker = function() {
    var inp = document.getElementById('mon-date-input');
    if (!inp) return;
    if (typeof inp.showPicker === 'function') {
      try { inp.showPicker(); return; } catch (e) {}
    }
    inp.focus();
    inp.click();
  };

  window.monitorChangeDate = function(val) {
    if (!val) return;
    state.date = val;
    state.followToday = val === getTodayWIB();
    syncDateDisplay();
    fetchMonitorData(true);
  };

  window.monitorChangeMonth = function() {
    var mSel = document.getElementById('mon-month-select');
    var ySel = document.getElementById('mon-year-select');
    if (!mSel || !ySel) return;
    state.month = ySel.value + '-' + mSel.value;
    state.expandedEmpIds = {};
    fetchMonitorData(true);
  };

  window.monitorChangeLocation = function(locId) {
    state.locationId = locId || '';
    state.expandedEmpIds = {};
    fetchMonitorData(true);
  };

  window.monitorSwitchTab = function(mode) {
    if (mode !== 'today' && mode !== '7d' && mode !== 'month') mode = 'today';
    if (state.mode === mode && state.data && !(state.followToday && state.date !== getTodayWIB())) return;
    state.mode = mode;
    state.expandedEmpIds = {};
    updateTabUI();
    fetchMonitorData(true);
  };

  window.monitorRefresh = function() {
    fetchMonitorData(true);
  };

  function updateTabUI() {
    var activeCls = 'min-h-[42px] px-3 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] dark:bg-[#1E3A5F] text-white transition-colors';
    var idleCls = 'min-h-[42px] px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors';

    document.getElementById('mon-tab-today').className = state.mode === 'today' ? activeCls : idleCls;
    document.getElementById('mon-tab-7d').className = state.mode === '7d' ? activeCls : idleCls;
    document.getElementById('mon-tab-month').className = state.mode === 'month' ? activeCls : idleCls;

    document.getElementById('mon-ctrl-today').classList.toggle('hidden', state.mode !== 'today');
    document.getElementById('mon-ctrl-7d').classList.toggle('hidden', state.mode !== '7d');
    document.getElementById('mon-ctrl-month').classList.toggle('hidden', state.mode !== 'month');

    document.getElementById('mon-view-today').classList.toggle('hidden', state.mode !== 'today');
    document.getElementById('mon-view-recap').classList.toggle('hidden', state.mode === 'today');
  }

  function applyHeaderAndLocations(d) {
    var compName = d.company_name || 'Portal HRIS';
    document.title = 'Live Monitoring Kehadiran — ' + compName;
    document.getElementById('mon-company').textContent = compName;

    var logoEl = document.getElementById('mon-logo');
    var initEl = document.getElementById('mon-initials');
    initEl.textContent = getInitials(compName);
    if (d.logo_url) {
      logoEl.src = d.logo_url;
      logoEl.classList.remove('hidden');
      initEl.classList.add('hidden');
    } else {
      logoEl.classList.add('hidden');
      initEl.classList.remove('hidden');
    }

    var roleLabel = d.role_type === 'pejabat' ? 'Pejabat Lokasi' : 'Korlap';
    document.getElementById('mon-role-badge').textContent = roleLabel;
    document.getElementById('mon-label').textContent = d.label || roleLabel;
    var scope = document.getElementById('mon-scope');
    var names = d.scope_type === 'korlap' && Array.isArray(d.korlap_names) ? d.korlap_names : [];
    scope.classList.remove('hidden');
    scope.textContent = d.scope_type === 'korlap'
      ? 'Anggota Binaan Korlap' + (names.length ? ' · ' + names.join(', ') : '')
      : 'Seluruh personel di lokasi terpilih';

    var nowWib = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
    document.getElementById('mon-updated').textContent = 'Diperbarui ' + nowWib + ' WIB';

    state.locations = Array.isArray(d.locations) ? d.locations : [];
    var filterWrap = document.getElementById('mon-loc-filter-wrap');
    var singleLoc = document.getElementById('mon-single-loc');
    var selectEl = document.getElementById('mon-loc-select');

    if (state.locations.length > 1) {
      filterWrap.classList.remove('hidden');
      singleLoc.classList.add('hidden');
      var opts = '<option value="">Semua Lokasi Binaan (' + state.locations.length + ')</option>' +
        state.locations.map(function(loc) {
          var label = loc.name + (loc.kota ? (' — ' + loc.kota) : '');
          var sel = state.locationId === loc.id ? ' selected' : '';
          return '<option value="' + escapeHtml(loc.id) + '"' + sel + '>' + escapeHtml(label) + '</option>';
        }).join('');
      selectEl.innerHTML = opts;
    } else if (state.locations.length === 1) {
      filterWrap.classList.add('hidden');
      singleLoc.classList.remove('hidden');
      var only = state.locations[0];
      singleLoc.textContent = only.name + (only.kota ? (' — ' + only.kota) : '');
    } else {
      filterWrap.classList.add('hidden');
      singleLoc.classList.remove('hidden');
      singleLoc.textContent = 'Belum ada lokasi penempatan yang terhubung';
    }
  }

  window.monitorRenderTodayTable = function() {
    var d = state.data;
    if (!d || state.mode !== 'today') return;

    var multiLoc = isMultiLocation();
    var thLoc = document.getElementById('mon-today-th-loc');
    if (thLoc) thLoc.classList.toggle('hidden', !multiLoc);

    var q = String((document.getElementById('mon-today-search') || {}).value || '').trim().toLowerCase();
    var stFilter = String((document.getElementById('mon-today-status-filter') || {}).value || '');
    var recs = Array.isArray(d.records) ? d.records : [];

    var filtered = recs.filter(function(r) {
      if (stFilter) {
        if (stFilter === 'Izin/Sakit/Cuti') {
          var low = String(r.status || '').toLowerCase();
          if (low !== 'izin' && low !== 'sakit' && low !== 'cuti') return false;
        } else if (r.status !== stFilter) {
          return false;
        }
      }
      if (q) {
        var hay = (String(r.nama || '') + ' ' + String(r.jabatan || '') + ' ' + String(r.location_name || '')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    var subEl = document.getElementById('mon-today-subtitle');
    if (subEl) {
      subEl.textContent = formatIndoDate(d.date_from, true) + ' • Menampilkan ' + filtered.length + ' dari ' + recs.length + ' personel';
    }

    var tbody = document.getElementById('mon-today-tbody');
    var cards = document.getElementById('mon-today-cards');
    var colCount = multiLoc ? 4 : 3;

    if (!filtered.length) {
      var emptyMsg = recs.length ? 'Tidak ada personel yang cocok dengan filter.' : 'Belum ada personel aktif pada lokasi ini.';
      tbody.innerHTML = '<tr><td colspan="' + colCount + '" class="py-10 px-4 text-center text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(emptyMsg) + '</td></tr>';
      cards.innerHTML = '<div class="py-10 px-4 text-center text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(emptyMsg) + '</div>';
      return;
    }

    tbody.innerHTML = filtered.map(function(r) {
      return '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
        '<td class="py-3 px-4">' +
          '<div class="font-bold text-[#0F2942] dark:text-white">' + escapeHtml(r.nama || '-') + '</div>' +
          '<div class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(r.jabatan || 'Tenaga OS') + '</div>' +
        '</td>' +
        (multiLoc ? '<td class="py-3 px-4 text-xs font-medium text-slate-700 dark:text-slate-300">' + escapeHtml(r.location_name || '-') + '</td>' : '') +
        '<td class="py-3 px-4 whitespace-nowrap">' + formatJamPairHtml(r) + sessionHtml(r) + '</td>' +
        '<td class="py-3 px-4 whitespace-nowrap">' + statusBadgeHtml(r.status) + '</td>' +
      '</tr>';
    }).join('');

    cards.innerHTML = filtered.map(function(r) {
      return '<div class="p-4 space-y-2.5">' +
        '<div class="flex items-start justify-between gap-2">' +
          '<div class="min-w-0">' +
            '<div class="font-bold text-sm text-[#0F2942] dark:text-white truncate">' + escapeHtml(r.nama || '-') + '</div>' +
            '<div class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(r.jabatan || 'Tenaga OS') + (multiLoc ? (' • ' + escapeHtml(r.location_name || '-')) : '') + '</div>' +
          '</div>' +
          statusBadgeHtml(r.status) +
        '</div>' +
        '<div class="flex items-center justify-between gap-3 pt-1 border-t border-slate-100 dark:border-slate-800 text-xs">' +
          '<div class="flex items-center gap-3 tabular-nums">' +
            '<div><span class="text-slate-400">Masuk:</span> <span class="font-mono tabular-nums font-bold text-[#0F2942] dark:text-slate-100">' + escapeHtml(r.jam_masuk || '—') + '</span></div>' +
            '<div><span class="text-slate-400">Pulang:</span> <span class="font-mono tabular-nums font-bold text-[#0F2942] dark:text-slate-100">' + formatPulangHtml(r) + sessionHtml(r) + '</span></div>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  };

  function buildDailyLogsHtml(logs) {
    if (!Array.isArray(logs) || !logs.length) {
      return '<div class="py-4 px-3 text-center text-xs text-slate-500 dark:text-slate-400">Belum ada catatan kehadiran pada periode ini.</div>';
    }
    return '<div class="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">' +
      '<table class="w-full text-left border-collapse text-xs">' +
        '<thead>' +
          '<tr class="bg-slate-50 dark:bg-slate-800/80 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-700">' +
            '<th class="py-2 px-3">Tanggal</th>' +
            '<th class="py-2 px-3">Status</th>' +
            '<th class="py-2 px-3">Jam Masuk</th>' +
            '<th class="py-2 px-3">Jam Pulang</th>' +
          '</tr>' +
        '</thead>' +
        '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
          logs.map(function(log) {
            return '<tr>' +
              '<td class="py-2 px-3 font-semibold text-[#0F2942] dark:text-slate-200 whitespace-nowrap tabular-nums">' + escapeHtml(formatIndoDate(log.tanggal, true)) + '</td>' +
              '<td class="py-2 px-3 whitespace-nowrap">' + statusBadgeHtml(log.status) + '</td>' +
              '<td class="py-2 px-3 font-mono font-bold tabular-nums text-[#0F2942] dark:text-slate-100 whitespace-nowrap">' + escapeHtml(log.jam_masuk || '—') + '</td>' +
              '<td class="py-2 px-3 font-mono font-bold tabular-nums text-[#0F2942] dark:text-slate-100 whitespace-nowrap">' + formatPulangHtml(log) + sessionHtml(log) + '</td>' +
            '</tr>';
          }).join('') +
        '</tbody>' +
      '</table>' +
    '</div>';
  }

  function buildMobileDailyLogsHtml(logs) {
    if (!Array.isArray(logs) || !logs.length) {
      return '<div class="py-3 text-center text-xs text-slate-500 dark:text-slate-400">Belum ada catatan kehadiran pada periode ini.</div>';
    }
    return '<div class="space-y-2">' +
      logs.map(function(log) {
        return '<div class="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-1.5">' +
          '<div class="flex items-center justify-between gap-2">' +
            '<span class="text-xs font-bold text-[#0F2942] dark:text-white tabular-nums">' + escapeHtml(formatIndoDate(log.tanggal, true)) + '</span>' +
            statusBadgeHtml(log.status) +
          '</div>' +
          '<div class="flex items-center gap-4 text-xs tabular-nums">' +
            '<span><span class="text-slate-400">Masuk:</span> <strong class="font-mono tabular-nums text-[#0F2942] dark:text-slate-100">' + escapeHtml(log.jam_masuk || '—') + '</strong></span>' +
            '<span><span class="text-slate-400">Pulang:</span> <strong class="font-mono tabular-nums text-[#0F2942] dark:text-slate-100">' + formatPulangHtml(log) + sessionHtml(log) + '</strong></span>' +
          '</div>' +
        '</div>';
      }).join('') +
    '</div>';
  }

  window.monitorToggleEmpLogs = function(empId) {
    if (!empId) return;
    state.expandedEmpIds[empId] = !state.expandedEmpIds[empId];
    window.monitorRenderRecapTable();
  };

  window.monitorRenderRecapTable = function() {
    var d = state.data;
    if (!d || state.mode === 'today') return;

    var multiLoc = isMultiLocation();
    var thLoc = document.getElementById('mon-recap-th-loc');
    if (thLoc) thLoc.classList.toggle('hidden', !multiLoc);

    var q = String((document.getElementById('mon-recap-search') || {}).value || '').trim().toLowerCase();
    var emps = Array.isArray(d.employees) ? d.employees : [];

    var filtered = emps.filter(function(e) {
      if (!q) return true;
      var hay = (String(e.nama || '') + ' ' + String(e.jabatan || '') + ' ' + String(e.location_name || '')).toLowerCase();
      return hay.indexOf(q) !== -1;
    });

    var titleEl = document.getElementById('mon-recap-title');
    if (titleEl) {
      titleEl.textContent = state.mode === '7d'
        ? 'Rekap 7 Hari Terakhir'
        : ('Rekap Bulanan — ' + formatMonthLabel(state.month));
    }
    var subEl = document.getElementById('mon-recap-subtitle');
    if (subEl) {
      subEl.textContent = formatIndoDate(d.date_from) + ' s.d. ' + formatIndoDate(d.date_to) + ' • Klik baris untuk melihat jam harian';
    }

    var tbody = document.getElementById('mon-recap-tbody');
    var cards = document.getElementById('mon-recap-cards');
    var colCount = multiLoc ? 6 : 5;

    if (!filtered.length) {
      var emptyMsg = emps.length ? 'Tidak ada personel yang cocok dengan pencarian.' : 'Belum ada personel aktif pada lokasi ini.';
      tbody.innerHTML = '<tr><td colspan="' + colCount + '" class="py-10 px-4 text-center text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(emptyMsg) + '</td></tr>';
      cards.innerHTML = '<div class="py-10 px-4 text-center text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(emptyMsg) + '</div>';
      return;
    }

    tbody.innerHTML = filtered.map(function(e) {
      var expanded = !!state.expandedEmpIds[e.employee_id];
      var mainRow = '<tr onclick="window.monitorToggleEmpLogs(\'' + escapeHandlerString(e.employee_id) + '\')" class="cursor-pointer hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors ' + (expanded ? 'bg-[#F7F9FC] dark:bg-slate-800/40' : '') + '">' +
        '<td class="py-3 px-4">' +
          '<div class="font-bold text-[#0F2942] dark:text-white">' + escapeHtml(e.nama || '-') + '</div>' +
          '<div class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(e.jabatan || 'Tenaga OS') + '</div>' +
        '</td>' +
        (multiLoc ? '<td class="py-3 px-4 text-xs font-medium text-slate-700 dark:text-slate-300">' + escapeHtml(e.location_name || '-') + '</td>' : '') +
        '<td class="py-3 px-3 text-center"><span class="inline-flex min-w-[32px] justify-center px-2 py-0.5 rounded-lg text-xs font-extrabold tabular-nums bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">' + escapeHtml(e.count_hadir || 0) + '</span></td>' +
        '<td class="py-3 px-3 text-center"><span class="inline-flex min-w-[32px] justify-center px-2 py-0.5 rounded-lg text-xs font-extrabold tabular-nums bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">' + escapeHtml(e.count_dl || 0) + '</span></td>' +
        '<td class="py-3 px-3 text-center"><span class="inline-flex min-w-[32px] justify-center px-2 py-0.5 rounded-lg text-xs font-extrabold tabular-nums bg-amber-50 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">' + escapeHtml(e.count_izin_sakit || 0) + '</span></td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap">' +
          '<button type="button" onclick="event.stopPropagation(); window.monitorToggleEmpLogs(\'' + escapeHandlerString(e.employee_id) + '\')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold ' + (expanded ? 'bg-[#0F2942] text-white dark:bg-[#1E3A5F]' : 'bg-white dark:bg-slate-800 text-[#0F2942] dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700') + ' transition-colors">' +
            (expanded ? 'Tutup Jam Harian ▲' : 'Lihat Jam Harian ▼') +
          '</button>' +
        '</td>' +
      '</tr>';

      if (!expanded) return mainRow;
      var detailRow = '<tr class="bg-[#F7F9FC] dark:bg-slate-950/60">' +
        '<td colspan="' + colCount + '" class="px-4 py-3.5">' +
          buildDailyLogsHtml(e.daily_logs) +
        '</td>' +
      '</tr>';
      return mainRow + detailRow;
    }).join('');

    cards.innerHTML = filtered.map(function(e) {
      var expanded = !!state.expandedEmpIds[e.employee_id];
      return '<div class="p-4 space-y-3">' +
        '<div onclick="window.monitorToggleEmpLogs(\'' + escapeHandlerString(e.employee_id) + '\')" class="cursor-pointer space-y-2.5">' +
          '<div class="flex items-start justify-between gap-2">' +
            '<div class="min-w-0">' +
              '<div class="font-bold text-sm text-[#0F2942] dark:text-white truncate">' + escapeHtml(e.nama || '-') + '</div>' +
              '<div class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(e.jabatan || 'Tenaga OS') + (multiLoc ? (' • ' + escapeHtml(e.location_name || '-')) : '') + '</div>' +
            '</div>' +
            '<span class="text-xs font-bold text-[#0F2942] dark:text-slate-300 shrink-0">' + (expanded ? 'Tutup ▲' : 'Jam Harian ▼') + '</span>' +
          '</div>' +
          '<div class="grid grid-cols-3 gap-2 text-center">' +
            '<div class="py-1.5 px-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15">' +
              '<div class="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">Hadir</div>' +
              '<div class="text-base font-extrabold tabular-nums text-emerald-700 dark:text-emerald-300">' + escapeHtml(e.count_hadir || 0) + '</div>' +
            '</div>' +
            '<div class="py-1.5 px-2 rounded-xl bg-indigo-50 dark:bg-indigo-500/15">' +
              '<div class="text-[10px] font-bold uppercase text-indigo-700 dark:text-indigo-300">DL</div>' +
              '<div class="text-base font-extrabold tabular-nums text-indigo-700 dark:text-indigo-300">' + escapeHtml(e.count_dl || 0) + '</div>' +
            '</div>' +
            '<div class="py-1.5 px-2 rounded-xl bg-amber-50 dark:bg-amber-500/15">' +
              '<div class="text-[10px] font-bold uppercase text-amber-800 dark:text-amber-300">Izin/Sakit</div>' +
              '<div class="text-base font-extrabold tabular-nums text-amber-800 dark:text-amber-300">' + escapeHtml(e.count_izin_sakit || 0) + '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
        (expanded ? '<div class="pt-2 border-t border-slate-200 dark:border-slate-800 bg-[#F7F9FC] dark:bg-slate-950/60 -mx-4 px-4 py-3">' + buildMobileDailyLogsHtml(e.daily_logs) + '</div>' : '') +
      '</div>';
    }).join('');
  };

  function renderData(d) {
    state.data = d;
    showInlineAlert('');
    applyHeaderAndLocations(d);

    document.getElementById('mon-loading').classList.add('hidden');
    document.getElementById('mon-error').classList.add('hidden');
    document.getElementById('mon-content').classList.remove('hidden');
    document.getElementById('mon-refresh-btn').classList.remove('hidden');

    var sum = d.summary || {};

    if (state.mode === 'today') {
      document.getElementById('kpi-today-total').textContent = sum.total_personel || 0;
      document.getElementById('kpi-today-hadir').textContent = sum.hadir || 0;
      document.getElementById('kpi-today-dl').textContent = sum.dinas_luar || 0;
      document.getElementById('kpi-today-izin').textContent = sum.izin_sakit || 0;
      document.getElementById('kpi-today-belum').textContent = sum.belum_absen || 0;
      document.getElementById('kpi-today-other').textContent =
        'OFF / Libur ' + (sum.off_libur || 0) + ' · Tidak dikenal ' + (sum.tidak_dikenal || 0);
      window.monitorRenderTodayTable();
    } else {
      if (state.mode === '7d') {
        document.getElementById('mon-7d-range').textContent = formatIndoDate(d.date_from) + ' – ' + formatIndoDate(d.date_to);
      }
      document.getElementById('kpi-recap-total').textContent = sum.total_personel || 0;
      document.getElementById('kpi-recap-hadir').textContent = sum.total_hadir || 0;
      document.getElementById('kpi-recap-dl').textContent = sum.total_dinas_luar || 0;
      document.getElementById('kpi-recap-izin').textContent = sum.total_izin_sakit || 0;
      document.getElementById('kpi-recap-other').textContent =
        'OFF / Libur ' + (sum.total_off_libur || 0) + ' · Tidak dikenal ' + (sum.total_tidak_dikenal || 0);
      window.monitorRenderRecapTable();
    }
  }

  async function fetchMonitorData(isReload) {
    const version = ++state.requestVersion;
    if (state.followToday) {
      state.date = getTodayWIB();
      document.getElementById('mon-date-input').value = state.date;
      syncDateDisplay();
    }
    // Jangan tampilkan hasil lama di bawah filter yang baru.
    document.getElementById('mon-view-today').classList.add('hidden');
    document.getElementById('mon-view-recap').classList.add('hidden');
    if (isReload) showInlineAlert('');
    var btn = document.getElementById('mon-refresh-btn');
    if (btn && isReload) {
      btn.disabled = true;
      btn.innerHTML = '<span>↻</span><span class="hidden sm:inline">Memuat...</span>';
    }

    var params = {
      p_token: state.token,
      p_mode: state.mode,
      p_date: state.date,
      p_month: state.month,
      p_location_id: state.locationId || null
    };

    try {
      const res = await sb.rpc('os_monitor_get_data', params);
      if (version !== state.requestVersion) return;
      const d = res?.data;
      if (!res?.error && d?.ok) {
        renderData(d);
        updateTabUI();
        return;
      }
      const msg = d?.error || res?.error?.message || 'Link monitoring tidak valid atau sudah dinonaktifkan.';
      if (state.data) showInlineAlert(msg);
      else showFatalError(msg);
    } catch (err) {
      if (version !== state.requestVersion) return;
      if (state.data) showInlineAlert('Koneksi terganggu. Silakan coba muat ulang.');
      else showFatalError('Tidak dapat terhubung ke server. Periksa koneksi internet Anda lalu muat ulang halaman.');
    } finally {
      if (version === state.requestVersion && btn) {
        btn.disabled = false;
        btn.innerHTML = '<span>↻</span><span class="hidden sm:inline">Muat Ulang</span>';
      }
    }
  }

  document.addEventListener('visibilitychange', function() {
    if (!document.hidden && state.token && state.followToday && state.date !== getTodayWIB()) {
      fetchMonitorData(true);
    }
  });

  window.addEventListener('DOMContentLoaded', function() {
    initTheme();
    initPeriodControls();
    updateTabUI();

    var params = new URLSearchParams(window.location.search);
    state.token = (params.get('token') || '').trim();
    if (!state.token) {
      showFatalError('Tautan tidak menyertakan token monitoring. Pastikan Anda membuka tautan lengkap yang dikirim oleh HR.');
      return;
    }

    fetchMonitorData(false);
  });
})();
