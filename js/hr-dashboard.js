// =============================================================================
// HRIS PAMUJA — 01 DASHBOARD: EXECUTIVE COMMAND CENTER (js/hr-dashboard.js)
// 4 KPI Cards with Trend Context, Lazy-Loaded Chart.js (3 Charts),
// Action Center (Pending Requests, Public Feedback, Active Evaluation Progress),
// Parallel Supabase Queries + Session Cache, Full RBAC & Dark Mode Sync.
// =============================================================================
(function() {
  'use strict';

  var CHARTJS_CDN = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js';
  var LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  var LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
  var OSM_TILE = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var STATUS_PRIORITY = { DINAS_LUAR: 6, HADIR: 5, TERLAMBAT: 4, SAKIT: 3, IZIN: 2, CUTI: 2, ALPA: 1, ALPHA: 1 };

  var chartJsPromise = null;
  var leafletPromise = null;
  var dashCharts = { trend: null, comp: null, loc: null };
  var dashMap = { instance: null, tileLayer: null, markersLayer: null, isDark: null };

  var dashState = {
    companyId: null,
    scopeSig: '',
    loadedAt: 0,
    loading: false,
    pendingForceReload: false,
    pendingRender: false,
    trendDays: 7,       // 7 | 14 | 30
    locChartMode: 'attendance', // attendance | eval
    locShowAll: false,
    attendanceRows: [],
    publicFeedback: [],
    periods: [],
    korlapMembers: [],
    activePeriod: null,
    periodEvals: [],
    periodTokens: [],
    periodSnapshots: [],
    computed: null
  };

  function canMenu(pageId) {
    return typeof window.hrCanAccess === 'function' && window.hrCanAccess(pageId);
  }

  function hasFeat(key) {
    if (typeof hasFeature === 'function') return hasFeature(key);
    return true;
  }

  function isLocAllowed(locId) {
    return typeof window.hrIsLocationAllowed === 'function' && window.hrIsLocationAllowed(locId);
  }

  function getScopeSignature() {
    var locs = (typeof window.hrGetAllowedLocationIds === 'function') ? window.hrGetAllowedLocationIds() : null;
    var acc = window.HR_ACCESS || {};
    var menus = (acc.permissions && Array.isArray(acc.permissions.menus)) ? acc.permissions.menus.join(',') : 'ALL';
    return (locs ? locs.slice().sort().join(',') : 'ALL') + '|' + menus;
  }

  function isDarkMode() {
    return document.documentElement.classList.contains('dark');
  }

  function isDashboardVisible() {
    var el = document.getElementById('page-dash');
    var viewHr = document.getElementById('view-hr');
    return !!(el && !el.classList.contains('hidden') && viewHr && !viewHr.classList.contains('hidden'));
  }

  function getHolidaySet() {
    var set = {};
    if (typeof window.hrGetNationalHolidays === 'function') {
      (window.hrGetNationalHolidays() || []).forEach(function(d) { if (d) set[d] = true; });
    }
    return set;
  }

  function getDayOfWeekUTC(ymd) {
    var p = String(ymd || '').split('-');
    if (p.length !== 3) return 1;
    return new Date(Date.UTC(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10))).getUTCDay();
  }

  function formatShortDate(ymd) {
    if (!ymd) return '-';
    var d = new Date(ymd + 'T00:00:00');
    if (isNaN(d.getTime())) return ymd;
    return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
  }

  function formatWeekdayShortDate(ymd) {
    if (!ymd) return '-';
    var d = new Date(ymd + 'T00:00:00');
    if (isNaN(d.getTime())) return ymd;
    return d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });
  }

  function formatPct(num) {
    if (!isFinite(num)) return '0%';
    return num.toFixed(1).replace('.', ',') + '%';
  }

  function periodIncludesLocation(period, locId) {
    if (!period || !Array.isArray(period.target_location_ids) || period.target_location_ids.length === 0) return true;
    return !!(locId && period.target_location_ids.indexOf(locId) !== -1);
  }

  // ===========================================================================
  // 1. LAZY-LOAD CHART.JS (hanya diunduh saat menu 01 Dashboard dibuka)
  // ===========================================================================
  function ensureChartJs() {
    if (typeof window.Chart !== 'undefined') return Promise.resolve(window.Chart);
    if (chartJsPromise) return chartJsPromise;
    chartJsPromise = new Promise(function(resolve, reject) {
      var existing = document.querySelector('script[data-hr-chartjs="1"]');
      if (existing) {
        existing.addEventListener('load', function() { resolve(window.Chart); });
        existing.addEventListener('error', reject);
        return;
      }
      var s = document.createElement('script');
      s.src = CHARTJS_CDN;
      s.async = true;
      s.setAttribute('data-hr-chartjs', '1');
      s.onload = function() { resolve(window.Chart); };
      s.onerror = function() {
        chartJsPromise = null;
        reject(new Error('Gagal memuat Chart.js'));
      };
      document.head.appendChild(s);
    });
    return chartJsPromise;
  }

  function ensureLeaflet() {
    if (typeof window.L !== 'undefined') return Promise.resolve(window.L);
    if (leafletPromise) return leafletPromise;
    leafletPromise = new Promise(function(resolve, reject) {
      if (!document.querySelector('link[data-hr-leaflet-css="1"]')) {
        var lk = document.createElement('link');
        lk.rel = 'stylesheet';
        lk.href = LEAFLET_CSS;
        lk.setAttribute('data-hr-leaflet-css', '1');
        document.head.appendChild(lk);
      }
      var existing = document.querySelector('script[data-hr-leaflet-js="1"]');
      if (existing) {
        existing.addEventListener('load', function() { resolve(window.L); });
        existing.addEventListener('error', reject);
        return;
      }
      var s = document.createElement('script');
      s.src = LEAFLET_JS;
      s.async = true;
      s.setAttribute('data-hr-leaflet-js', '1');
      s.onload = function() { resolve(window.L); };
      s.onerror = function() {
        leafletPromise = null;
        reject(new Error('Gagal memuat Leaflet.js'));
      };
      document.head.appendChild(s);
    });
    return leafletPromise;
  }

  // ===========================================================================
  // 2. DATA LOADING (PARALLEL PROMISE.ALL + SESSION CACHE)
  // ===========================================================================
  function setLoadingVisual(isLoading) {
    var btn = document.getElementById('dash-refresh-btn');
    if (btn) {
      btn.disabled = !!isLoading;
      btn.textContent = isLoading ? 'Memuat...' : '↻ Muat Ulang Data';
    }
  }

  function loadDashboardData(force, notify) {
    if (typeof activeCompany === 'undefined' || !activeCompany) return Promise.resolve();
    if (!canMenu('dash')) return Promise.resolve();

    var cid = activeCompany.id;
    var sig = getScopeSignature();
    var cacheValid = !force && dashState.companyId === cid && dashState.scopeSig === sig && dashState.loadedAt > 0;
    if (cacheValid) {
      renderAllDashboard();
      return Promise.resolve();
    }

    if (dashState.loading) {
      if (force) dashState.pendingForceReload = true;
      else dashState.pendingRender = true;
      return Promise.resolve();
    }
    dashState.loading = true;
    dashState.pendingForceReload = false;
    dashState.pendingRender = false;
    setLoadingVisual(true);

    var today = getTodayWIB();
    var d30 = addDaysStr(today, -29);
    var monthStart = today.slice(0, 7) + '-01';
    var startDate = d30 < monthStart ? d30 : monthStart;

    var allowPres = hasFeat('people_presensi') && canMenu('pres');
    var allowEval = canMenu('eval');

    var pAtt = allowPres
      ? sb.from('hris_attendance')
          .select('employee_id, location_id, tanggal, status, jam_masuk, face_status, face_status_masuk, face_status_pulang, device_id')
          .eq('company_id', cid)
          .gte('tanggal', startDate)
          .lte('tanggal', today)
          .then(function(r) {
            if (r && r.error) {
              return sb.from('hris_attendance')
                .select('employee_id, location_id, tanggal, status, jam_masuk, face_status, face_status_masuk, face_status_pulang')
                .eq('company_id', cid)
                .gte('tanggal', startDate)
                .lte('tanggal', today);
            }
            return r;
          })
      : Promise.resolve({ data: [] });

    var pFb = allowEval
      ? sb.from('os_public_feedback')
          .select('id, location_id, service_area, rating, comment, employee_name_hint, reporter_name, status, created_at, hris_locations(nama_lokasi, kota)')
          .eq('company_id', cid)
          .eq('status', 'BARU')
          .order('created_at', { ascending: false })
          .limit(25)
      : Promise.resolve({ data: [] });

    var pPeriods = allowEval
      ? sb.from('os_eval_periods')
          .select('*')
          .eq('company_id', cid)
          .order('start_date', { ascending: false })
          .limit(5)
      : Promise.resolve({ data: [] });

    var pKorlap = allowEval
      ? sb.from('os_korlap_members')
          .select('korlap_id, member_id')
          .eq('company_id', cid)
      : Promise.resolve({ data: [] });

    return Promise.all([pAtt, pFb, pPeriods, pKorlap]).then(function(res) {
      var rawAtt = (res[0] && res[0].data) || [];
      var rawFb = (res[1] && res[1].data) || [];
      var periods = (res[2] && res[2].data) || [];
      var korlapMembers = (res[3] && res[3].data) || [];

      dashState.attendanceRows = rawAtt;
      dashState.publicFeedback = rawFb.filter(function(fb) {
        return isLocAllowed(fb.location_id);
      });
      dashState.periods = periods;
      dashState.korlapMembers = korlapMembers;

      var openP = periods.find(function(p) { return p.status === 'open'; });
      var activePeriod = openP || periods[0] || null;
      dashState.activePeriod = activePeriod;

      if (allowEval && activePeriod) {
        return Promise.all([
          sb.from('os_evaluations')
            .select('employee_id, evaluator_employee_id, evaluator_type, avg_score, is_late')
            .eq('company_id', cid)
            .eq('period_id', activePeriod.id),
          sb.from('os_eval_tokens')
            .select('location_id, used_at, revoked_at')
            .eq('company_id', cid)
            .eq('period_id', activePeriod.id),
          sb.from('os_eval_snapshots')
            .select('employee_id, location_id, final_score')
            .eq('company_id', cid)
            .eq('period_id', activePeriod.id)
        ]).then(function(evRes) {
          dashState.periodEvals = (evRes[0] && evRes[0].data) || [];
          dashState.periodTokens = (evRes[1] && evRes[1].data) || [];
          dashState.periodSnapshots = (evRes[2] && evRes[2].data) || [];
        });
      } else {
        dashState.periodEvals = [];
        dashState.periodTokens = [];
        dashState.periodSnapshots = [];
      }
    }).then(function() {
      dashState.companyId = cid;
      dashState.scopeSig = sig;
      dashState.loadedAt = Date.now();
      dashState.loading = false;
      setLoadingVisual(false);
      renderAllDashboard();
      if (notify && typeof window.hrToast === 'function') {
        window.hrToast('Data Dashboard Command Center diperbarui', 'success');
      }
      if (dashState.pendingForceReload) {
        dashState.pendingForceReload = false;
        dashState.pendingRender = false;
        return loadDashboardData(true, false);
      }
      if (dashState.pendingRender) {
        dashState.pendingRender = false;
        renderAllDashboard();
      }
    }).catch(function(err) {
      dashState.loading = false;
      setLoadingVisual(false);
      console.error('[hr-dashboard] gagal memuat data:', err);
      if (typeof window.hrToast === 'function') {
        window.hrToast('Sebagian data dashboard gagal dimuat.', 'warning');
      }
      renderAllDashboard();
    });
  }

  // ===========================================================================
  // 3. AGGREGATION & METRIC COMPUTATION (RBAC-AWARE)
  // ===========================================================================
  function classifyAttendanceStatus(rawStatus, workPattern) {
    var st = String(rawStatus || '').toUpperCase();
    if (isNonWorkStatus(st)) return 'LEAVE';
    if (st === 'ALPA' || st === 'ALPHA') return 'ALPA';
    if (st === 'TERLAMBAT' && workPattern !== 'SHIFT') return 'LATE';
    return 'ON_TIME'; // HADIR, DINAS_LUAR, atau TERLAMBAT pada SHIFT
  }

  function computeDashboardMetrics() {
    var today = getTodayWIB();
    var holidays = getHolidaySet();
    var cache = (typeof hrCache !== 'undefined' && hrCache) ? hrCache : { employees: [], locations: [], requests: [], bpjs: [] };

    var activeEmps = (cache.employees || []).filter(function(e) {
      return e.status_kerja === 'AKTIF' && isLocAllowed(e.location_id);
    });
    var activeEmpMap = {};
    var activeLocSet = {};
    activeEmps.forEach(function(e) {
      activeEmpMap[e.id] = e;
      if (e.location_id) activeLocSet[e.location_id] = true;
    });

    var allowedLocs = (cache.locations || []).filter(function(l) { return isLocAllowed(l.id); });
    var totalActiveEmps = activeEmps.length;
    var activeLocCount = Object.keys(activeLocSet).length || allowedLocs.length;

    // Deduplicate attendance per (tanggal, employee_id) keeping highest priority status
    var byDateEmp = {};
    dashState.attendanceRows.forEach(function(a) {
      if (!activeEmpMap[a.employee_id] || (a.location_id && !isLocAllowed(a.location_id))) return;
      var d = a.tanggal;
      if (!d) return;
      if (!byDateEmp[d]) byDateEmp[d] = {};
      var cur = byDateEmp[d][a.employee_id];
      var prioNew = STATUS_PRIORITY[a.status] || 0;
      var prioCur = cur ? (STATUS_PRIORITY[cur.status] || 0) : -1;
      if (!cur || prioNew >= prioCur) {
        byDateEmp[d][a.employee_id] = a;
      }
    });

    function summarizeDate(ymd) {
      var map = byDateEmp[ymd] || {};
      var onTime = 0, late = 0, leave = 0, alpa = 0;
      Object.keys(map).forEach(function(eid) {
        var row = map[eid];
        var emp = activeEmpMap[eid];
        var cls = classifyAttendanceStatus(row.status, emp ? emp.work_pattern : '');
        if (cls === 'ON_TIME') onTime++;
        else if (cls === 'LATE') late++;
        else if (cls === 'LEAVE') leave++;
        else alpa++;
      });
      var present = onTime + late;
      var accounted = present + leave;
      var missing = Math.max(0, totalActiveEmps - accounted);
      var pct = totalActiveEmps > 0 ? (present / totalActiveEmps) * 100 : 0;
      return { ymd: ymd, onTime: onTime, late: late, present: present, leave: leave, missing: missing, pct: pct };
    }

    var todaySum = summarizeDate(today);

    // Cari hari kerja sebelumnya (lewati Minggu & libur nasional; jika Sabtu 0 hadir & Jumat > 0, gunakan Jumat)
    var prevWorkDate = addDaysStr(today, -1);
    for (var step = 1; step <= 7; step++) {
      var cand = addDaysStr(today, -step);
      var dow = getDayOfWeekUTC(cand);
      if (dow === 0 || holidays[cand]) continue;
      if (dow === 6) {
        var satSum = summarizeDate(cand);
        var friDate = addDaysStr(cand, -1);
        var friSum = summarizeDate(friDate);
        if (satSum.present === 0 && friSum.present > 0 && !holidays[friDate]) {
          prevWorkDate = friDate;
          break;
        }
      }
      prevWorkDate = cand;
      break;
    }
    var prevSum = summarizeDate(prevWorkDate);

    // Build 30-day daily trend series
    var trend30 = [];
    for (var i = 29; i >= 0; i--) {
      var dStr = addDaysStr(today, -i);
      trend30.push(summarizeDate(dStr));
    }

    // Build Month-to-Date Attendance per Location
    var monthStart = today.slice(0, 7) + '-01';
    var elapsedWorkdays = [];
    var cursor = monthStart;
    while (cursor <= today) {
      var dw = getDayOfWeekUTC(cursor);
      if (dw !== 0 && !holidays[cursor]) elapsedWorkdays.push(cursor);
      cursor = addDaysStr(cursor, 1);
    }
    var workdaysCount = Math.max(1, elapsedWorkdays.length);

    var locEmpCount = {};
    var locNameMap = {};
    allowedLocs.forEach(function(l) {
      locNameMap[l.id] = l.nama_lokasi || l.kode_lokasi || 'Lokasi';
    });
    activeEmps.forEach(function(e) {
      if (!e.location_id) return;
      locEmpCount[e.location_id] = (locEmpCount[e.location_id] || 0) + 1;
      if (!locNameMap[e.location_id] && e.hris_locations && e.hris_locations.nama_lokasi) {
        locNameMap[e.location_id] = e.hris_locations.nama_lokasi;
      }
    });

    var locPresentDays = {};
    elapsedWorkdays.forEach(function(dStr) {
      var map = byDateEmp[dStr] || {};
      Object.keys(map).forEach(function(eid) {
        var emp = activeEmpMap[eid];
        if (!emp || !emp.location_id) return;
        var cls = classifyAttendanceStatus(map[eid].status, emp.work_pattern);
        if (cls === 'ON_TIME' || cls === 'LATE') {
          locPresentDays[emp.location_id] = (locPresentDays[emp.location_id] || 0) + 1;
        }
      });
    });

    var locAttendanceList = Object.keys(locEmpCount).map(function(lid) {
      var empCnt = locEmpCount[lid];
      var denom = empCnt * workdaysCount;
      var presentTotal = locPresentDays[lid] || 0;
      var pct = denom > 0 ? Math.min(100, (presentTotal / denom) * 100) : 0;
      return {
        locId: lid,
        label: locNameMap[lid] || 'Lokasi',
        empCount: empCnt,
        value: Math.round(pct * 10) / 10
      };
    }).sort(function(a, b) { return b.value - a.value; });

    // Live Geo-Map per lokasi penempatan (hari ini, patuh allowed_location_ids)
    var todayEmpMap = byDateEmp[today] || {};
    var locActiveEmps = {};
    activeEmps.forEach(function(e) {
      if (!e.location_id) return;
      if (!locActiveEmps[e.location_id]) locActiveEmps[e.location_id] = [];
      locActiveEmps[e.location_id].push(e);
    });
    var geoLocations = allowedLocs.map(function(l) {
      var lat = parseFloat(l.latitude);
      var lng = parseFloat(l.longitude);
      var hasCoord = isFinite(lat) && isFinite(lng) && !(lat === 0 && lng === 0);
      var emps = locActiveEmps[l.id] || [];
      var total = emps.length;
      var onTime = 0, late = 0, dinasLuar = 0, leave = 0, missing = 0;
      emps.forEach(function(emp) {
        var row = todayEmpMap[emp.id];
        if (!row) {
          missing++;
          return;
        }
        var rawSt = String(row.status || '').toUpperCase();
        var cls = classifyAttendanceStatus(rawSt, emp.work_pattern);
        if (cls === 'ALPA') {
          missing++;
        } else if (cls === 'LEAVE') {
          leave++;
        } else if (cls === 'LATE') {
          late++;
        } else if (rawSt === 'DINAS_LUAR') {
          dinasLuar++;
        } else {
          onTime++;
        }
      });
      var present = onTime + late + dinasLuar;
      var statusKey = 'EMPTY';
      var color = '#94A3B8';
      var statusLabel = 'Belum Ada Personel Aktif';
      if (total > 0) {
        if (missing > 0) {
          statusKey = 'MISSING';
          color = '#EF4444';
          statusLabel = 'Ada Belum Absen';
        } else if (late > 0 || dinasLuar > 0 || leave > 0) {
          statusKey = 'WARN';
          color = '#F59E0B';
          statusLabel = 'Hadir (Telat / DL / Izin)';
        } else {
          statusKey = 'OK';
          color = '#10B981';
          statusLabel = '100% Tepat Waktu';
        }
      }
      return {
        id: l.id,
        kode: l.kode_lokasi || '',
        nama: l.nama_lokasi || l.kode_lokasi || 'Lokasi',
        kota: l.kota || '',
        lat: lat,
        lng: lng,
        hasCoord: hasCoord,
        total: total,
        present: present,
        onTime: onTime,
        late: late,
        dinasLuar: dinasLuar,
        leave: leave,
        missing: missing,
        statusKey: statusKey,
        color: color,
        statusLabel: statusLabel
      };
    });

    // Radar Anomali & Anti-Titip Absen (patuh allowed_location_ids & activeEmps)
    var dupDevBuckets = {};
    var noFaceToday = [];
    Object.keys(todayEmpMap).forEach(function(eid) {
      var row = todayEmpMap[eid];
      var emp = activeEmpMap[eid];
      if (!row || !emp) return;
      var locNm = locNameMap[row.location_id || emp.location_id] || (emp.hris_locations && emp.hris_locations.nama_lokasi) || '-';
      var jamInStr = row.jam_masuk
        ? new Date(row.jam_masuk).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' })
        : '—';
      var dev = String(row.device_id || '').trim();
      if (dev) {
        if (!dupDevBuckets[dev]) dupDevBuckets[dev] = [];
        dupDevBuckets[dev].push({
          id: emp.id,
          nama: emp.nama_lengkap || '-',
          jabatan: emp.jabatan || '-',
          lokasi: locNm,
          jamMasuk: jamInStr
        });
      }
      var fm = String(row.face_status_masuk || row.face_status || '').toUpperCase();
      var fp = String(row.face_status_pulang || '').toUpperCase();
      if (fm === 'NO_FACE' || fp === 'NO_FACE') {
        noFaceToday.push({
          id: emp.id,
          nama: emp.nama_lengkap || '-',
          jabatan: emp.jabatan || '-',
          lokasi: locNm,
          jamMasuk: jamInStr,
          detail: (fm === 'NO_FACE' && fp === 'NO_FACE') ? 'Masuk & Pulang Tanpa Wajah' : (fm === 'NO_FACE' ? 'Masuk Tanpa Wajah' : 'Pulang Tanpa Wajah')
        });
      }
    });

    var duplicateDevices = Object.keys(dupDevBuckets)
      .filter(function(dev) { return dupDevBuckets[dev].length >= 2; })
      .map(function(dev) {
        return {
          deviceId: dev,
          employees: dupDevBuckets[dev]
        };
      });

    // Pola Terlambat >= 3 hari kerja berturut-turut
    var recentWorkdays = [];
    for (var wdStep = 0; wdStep < 21 && recentWorkdays.length < 14; wdStep++) {
      var wdDate = addDaysStr(today, -wdStep);
      var wdDow = getDayOfWeekUTC(wdDate);
      if (wdDow === 0 || holidays[wdDate]) continue;
      recentWorkdays.push(wdDate);
    }

    var lateStreaks = [];
    activeEmps.forEach(function(emp) {
      if (emp.work_pattern === 'SHIFT') return;
      var streak = 0;
      var streakDates = [];
      for (var k = 0; k < recentWorkdays.length; k++) {
        var dYmd = recentWorkdays[k];
        var r = byDateEmp[dYmd] ? byDateEmp[dYmd][emp.id] : null;
        if (!r) {
          // Jika hari ini belum presensi, mulai hitung dari hari kerja sebelumnya
          if (k === 0 && dYmd === today) continue;
          break;
        }
        var cls = classifyAttendanceStatus(r.status, emp.work_pattern);
        if (cls === 'LATE') {
          streak++;
          streakDates.push(dYmd);
        } else {
          break;
        }
      }
      if (streak >= 3) {
        lateStreaks.push({
          id: emp.id,
          nama: emp.nama_lengkap || '-',
          jabatan: emp.jabatan || '-',
          lokasi: locNameMap[emp.location_id] || (emp.hris_locations && emp.hris_locations.nama_lokasi) || '-',
          streak: streak,
          dates: streakDates
        });
      }
    });
    lateStreaks.sort(function(a, b) { return b.streak - a.streak; });

    var anomalies = {
      duplicateDevices: duplicateDevices,
      lateStreaks: lateStreaks,
      noFaceToday: noFaceToday
    };

    // Evaluation progress & location eval averages
    var evalInfo = computeEvalProgress(activeEmps, activeEmpMap, locNameMap);

    // Pending requests (RBAC & location filtered)
    var allowReq = hasFeat('people_pengajuan') && canMenu('req');
    var pendingRequests = allowReq
      ? (cache.requests || []).filter(function(r) {
          var lid = r.hris_employees ? r.hris_employees.location_id : null;
          return r.status === 'PENDING' && isLocAllowed(lid);
        })
      : [];

    var allowEval = canMenu('eval');
    var newFeedbacks = allowEval ? (dashState.publicFeedback || []) : [];

    return {
      today: today,
      totalActiveEmps: totalActiveEmps,
      activeLocCount: activeLocCount,
      todaySum: todaySum,
      prevWorkDate: prevWorkDate,
      prevSum: prevSum,
      trend30: trend30,
      locAttendanceList: locAttendanceList,
      geoLocations: geoLocations,
      anomalies: anomalies,
      workdaysCount: workdaysCount,
      pendingRequests: pendingRequests,
      newFeedbacks: newFeedbacks,
      evalInfo: evalInfo
    };
  }

  function computeEvalProgress(activeEmps, activeEmpMap, locNameMap) {
    var period = dashState.activePeriod;
    if (!period) return null;

    // 1. Korlap pairs progress
    var korlapMap = {};
    activeEmps.forEach(function(e) { if (e.is_korlap) korlapMap[e.id] = e; });

    var korlapEvalsSet = {};
    dashState.periodEvals.forEach(function(ev) {
      if (ev.evaluator_type === 'KORLAP' && ev.evaluator_employee_id && ev.employee_id) {
        korlapEvalsSet[ev.evaluator_employee_id + ':' + ev.employee_id] = true;
      }
    });

    var korlapTotal = 0, korlapDone = 0;
    dashState.korlapMembers.forEach(function(km) {
      var k = korlapMap[km.korlap_id];
      var m = activeEmpMap[km.member_id];
      if (!k || !m || km.korlap_id === km.member_id) return;
      if (!periodIncludesLocation(period, m.location_id)) return;
      korlapTotal++;
      if (korlapEvalsSet[km.korlap_id + ':' + km.member_id]) korlapDone++;
    });

    // 2. Pejabat progress per location in period scope
    var scopedLocSet = {};
    activeEmps.forEach(function(e) {
      if (e.location_id && periodIncludesLocation(period, e.location_id)) {
        scopedLocSet[e.location_id] = true;
      }
    });
    var totalScopedLocs = Object.keys(scopedLocSet).length;
    var pejabatDoneLocSet = {};
    dashState.periodTokens.forEach(function(t) {
      if (t.used_at && !t.revoked_at && scopedLocSet[t.location_id]) {
        pejabatDoneLocSet[t.location_id] = true;
      }
    });
    dashState.periodEvals.forEach(function(ev) {
      if (ev.evaluator_type === 'PEJABAT' && activeEmpMap[ev.employee_id]) {
        var lid = activeEmpMap[ev.employee_id].location_id;
        if (lid && scopedLocSet[lid]) pejabatDoneLocSet[lid] = true;
      }
    });
    var pejabatDoneLocs = Object.keys(pejabatDoneLocSet).length;

    // 3. Location average score (from snapshots if available, else live os_evaluations)
    var locScores = {};
    if (dashState.periodSnapshots.length > 0) {
      dashState.periodSnapshots.forEach(function(s) {
        if (s.final_score == null || !s.location_id || !isLocAllowed(s.location_id)) return;
        if (!locScores[s.location_id]) locScores[s.location_id] = { sum: 0, cnt: 0 };
        locScores[s.location_id].sum += Number(s.final_score);
        locScores[s.location_id].cnt++;
      });
    } else {
      dashState.periodEvals.forEach(function(ev) {
        var emp = activeEmpMap[ev.employee_id];
        if (!emp || !emp.location_id || ev.avg_score == null) return;
        if (!locScores[emp.location_id]) locScores[emp.location_id] = { sum: 0, cnt: 0 };
        locScores[emp.location_id].sum += Number(ev.avg_score);
        locScores[emp.location_id].cnt++;
      });
    }

    var locEvalList = Object.keys(locScores).map(function(lid) {
      var st = locScores[lid];
      return {
        locId: lid,
        label: locNameMap[lid] || 'Lokasi',
        evalCount: st.cnt,
        value: Math.round((st.sum / st.cnt) * 100) / 100
      };
    }).sort(function(a, b) { return b.value - a.value; });

    return {
      period: period,
      korlapTotal: korlapTotal,
      korlapDone: korlapDone,
      korlapPct: korlapTotal > 0 ? Math.round((korlapDone / korlapTotal) * 100) : 0,
      pejabatTotal: totalScopedLocs,
      pejabatDone: pejabatDoneLocs,
      pejabatPct: totalScopedLocs > 0 ? Math.round((pejabatDoneLocs / totalScopedLocs) * 100) : 0,
      locEvalList: locEvalList
    };
  }

  // ===========================================================================
  // 4. RENDERING KPI CARDS, ACTION CENTER & CHARTS
  // ===========================================================================
  function renderAllDashboard() {
    var m = computeDashboardMetrics();
    dashState.computed = m;

    renderDashboardHeaderMeta();
    renderKpiCards(m);
    renderAnomalyRadar(m);
    renderActionCenter(m);
    applyDashboardRbacVisibility();

    if (isDashboardVisible()) {
      ensureChartJs().then(function() {
        renderTrendChart(m);
        renderCompositionChart(m);
        renderLocationChart(m);
      }).catch(function(err) {
        console.warn('[hr-dashboard] Chart.js fallback:', err);
      });

      if ((hasFeat('people_presensi') && canMenu('pres')) || canMenu('loc')) {
        ensureLeaflet().then(function() {
          renderGeoMap(m);
        }).catch(function(err) {
          console.warn('[hr-dashboard] Leaflet fallback:', err);
        });
      }
    }
  }

  function renderAnomalyRadar(m) {
    var anom = (m && m.anomalies) || { duplicateDevices: [], lateStreaks: [], noFaceToday: [] };
    var dupCnt = anom.duplicateDevices.length;
    var streakCnt = anom.lateStreaks.length;
    var noFaceCnt = anom.noFaceToday.length;
    var totalAnom = dupCnt + streakCnt + noFaceCnt;

    var dupEl = document.getElementById('dash-anom-dup-count');
    var streakEl = document.getElementById('dash-anom-streak-count');
    var noFaceEl = document.getElementById('dash-anom-noface-count');
    var badgeEl = document.getElementById('dash-anom-summary-badge');

    if (dupEl) {
      dupEl.textContent = dupCnt;
      dupEl.className = 'text-2xl font-extrabold font-mono tabular-nums shrink-0 ' +
        (dupCnt > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white');
    }
    if (streakEl) {
      streakEl.textContent = streakCnt;
      streakEl.className = 'text-2xl font-extrabold font-mono tabular-nums shrink-0 ' +
        (streakCnt > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white');
    }
    if (noFaceEl) {
      noFaceEl.textContent = noFaceCnt;
      noFaceEl.className = 'text-2xl font-extrabold font-mono tabular-nums shrink-0 ' +
        (noFaceCnt > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white');
    }
    if (badgeEl) {
      if (totalAnom === 0) {
        badgeEl.textContent = 'Status Aman';
        badgeEl.className = 'self-start sm:self-auto px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30';
      } else {
        badgeEl.textContent = totalAnom + ' Temuan Perlu Dicek';
        badgeEl.className = 'self-start sm:self-auto px-2.5 py-1 rounded-full text-[11px] font-bold font-mono tabular-nums ' +
          (dupCnt > 0
            ? 'bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
            : 'bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30');
      }
    }
  }

  window.hrDashOpenAnomalyDrawer = function(kind) {
    if (!canMenu('dash') || !canMenu('pres') || dashState.scopeSig !== getScopeSignature() ||
        dashState.companyId !== activeCompany.id) return;
    if (typeof window.hrDrawer === 'undefined' || !window.hrDrawer) return;
    var m = dashState.computed;
    var anom = (m && m.anomalies) || { duplicateDevices: [], lateStreaks: [], noFaceToday: [] };
    var title = 'Radar Anomali';
    var subtitle = formatShortDate(m ? m.today : getTodayWIB());
    var badgeHtml = '';
    var bodyHtml = '';

    if (kind === 'duplicate_device') {
      title = 'Perangkat Ganda (Indikasi Titip Absen)';
      subtitle = '1 perangkat dipakai oleh ≥ 2 karyawan berbeda hari ini';
      badgeHtml = '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold font-mono tabular-nums ' +
        (anom.duplicateDevices.length > 0 ? 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-200' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300') +
        '">' + anom.duplicateDevices.length + ' Perangkat</span>';
      if (!anom.duplicateDevices.length) {
        bodyHtml = '<div class="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/20 p-5 text-center">' +
          '<p class="text-sm font-bold text-emerald-800 dark:text-emerald-300">Tidak ditemukan indikasi titip absen hari ini</p>' +
          '<p class="text-xs text-slate-600 dark:text-slate-400 mt-1">Setiap perangkat tercatat hanya digunakan oleh 1 NIK karyawan.</p>' +
        '</div>';
      } else {
        bodyHtml = '<div class="space-y-3">' + anom.duplicateDevices.map(function(d) {
          var shortDev = d.deviceId.length > 26 ? (d.deviceId.slice(0, 16) + '…' + d.deviceId.slice(-6)) : d.deviceId;
          var empRows = d.employees.map(function(e) {
            return '<div class="py-2 flex items-center justify-between gap-2">' +
              '<div class="min-w-0">' +
                '<p class="text-xs font-bold text-[#0F2942] dark:text-white truncate">' + escapeHtml(e.nama) + '</p>' +
                '<p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">' + escapeHtml(e.jabatan) + ' • ' + escapeHtml(e.lokasi) + '</p>' +
              '</div>' +
              '<span class="font-mono tabular-nums text-xs font-bold text-rose-700 dark:text-rose-300 shrink-0">' + escapeHtml(e.jamMasuk) + ' WIB</span>' +
            '</div>';
          }).join('');
          return '<div class="rounded-xl border border-rose-200 dark:border-rose-800/60 bg-white dark:bg-slate-900 overflow-hidden">' +
            '<div class="px-3.5 py-2.5 bg-rose-50/70 dark:bg-rose-950/30 border-b border-rose-200/70 dark:border-rose-800/50 flex items-center justify-between gap-2">' +
              '<span class="font-mono text-[11px] font-bold text-rose-800 dark:text-rose-200">' + escapeHtml(shortDev) + '</span>' +
              '<span class="text-[11px] font-bold font-mono tabular-nums text-rose-700 dark:text-rose-300">' + d.employees.length + ' NIK</span>' +
            '</div>' +
            '<div class="px-3.5 divide-y divide-slate-100 dark:divide-slate-800">' + empRows + '</div>' +
          '</div>';
        }).join('') + '</div>';
      }
    } else if (kind === 'late_streak') {
      title = 'Pola Terlambat ≥ 3 Hari Beruntun';
      subtitle = 'Karyawan reguler dengan keterlambatan beruntun pada hari kerja terakhir';
      badgeHtml = '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold font-mono tabular-nums ' +
        (anom.lateStreaks.length > 0 ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300') +
        '">' + anom.lateStreaks.length + ' Personel</span>';
      if (!anom.lateStreaks.length) {
        bodyHtml = '<div class="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/20 p-5 text-center">' +
          '<p class="text-sm font-bold text-emerald-800 dark:text-emerald-300">Tidak ada pola keterlambatan beruntun</p>' +
          '<p class="text-xs text-slate-600 dark:text-slate-400 mt-1">Belum ada karyawan yang terlambat ≥ 3 hari kerja berturut-turut.</p>' +
        '</div>';
      } else {
        bodyHtml = '<div class="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">' +
          anom.lateStreaks.map(function(s) {
            return '<div class="px-4 py-3 flex items-center justify-between gap-3">' +
              '<div class="min-w-0">' +
                '<p class="text-sm font-bold text-[#0F2942] dark:text-white truncate">' + escapeHtml(s.nama) + '</p>' +
                '<p class="text-xs text-slate-500 dark:text-slate-400 truncate">' + escapeHtml(s.jabatan) + ' • ' + escapeHtml(s.lokasi) + '</p>' +
              '</div>' +
              '<span class="px-2.5 py-1 rounded-full text-xs font-bold font-mono tabular-nums bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200 shrink-0">' + s.streak + ' hari</span>' +
            '</div>';
          }).join('') +
        '</div>';
      }
    } else {
      title = 'Presensi Tanpa Wajah Hari Ini';
      subtitle = 'Foto presensi yang gagal mendeteksi wajah (perlu verifikasi manual)';
      badgeHtml = '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold font-mono tabular-nums ' +
        (anom.noFaceToday.length > 0 ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300') +
        '">' + anom.noFaceToday.length + ' Catatan</span>';
      if (!anom.noFaceToday.length) {
        bodyHtml = '<div class="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/20 p-5 text-center">' +
          '<p class="text-sm font-bold text-emerald-800 dark:text-emerald-300">Semua selfie presensi hari ini terverifikasi</p>' +
          '<p class="text-xs text-slate-600 dark:text-slate-400 mt-1">Tidak ada presensi berstatus TANPA WAJAH hari ini.</p>' +
        '</div>';
      } else {
        bodyHtml = '<div class="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">' +
          anom.noFaceToday.map(function(n) {
            return '<div class="px-4 py-3 flex items-center justify-between gap-3">' +
              '<div class="min-w-0">' +
                '<p class="text-sm font-bold text-[#0F2942] dark:text-white truncate">' + escapeHtml(n.nama) + '</p>' +
                '<p class="text-xs text-slate-500 dark:text-slate-400 truncate">' + escapeHtml(n.lokasi) + ' • ' + escapeHtml(n.detail) + '</p>' +
              '</div>' +
              '<span class="font-mono tabular-nums text-xs font-bold text-amber-700 dark:text-amber-300 shrink-0">' + escapeHtml(n.jamMasuk) + ' WIB</span>' +
            '</div>';
          }).join('') +
        '</div>';
      }
    }

    var allowPres = hasFeat('people_presensi') && canMenu('pres');
    var footerHtml =
      '<button type="button" onclick="window.hrDrawer.close()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Tutup</button>' +
      (allowPres
        ? '<button type="button" onclick="window.hrDrawer.close(); window.hrDashGoToPresToday()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors shadow-sm">Buka 02 Presensi &amp; Rekap →</button>'
        : '');

    window.hrDrawer.open({
      title: title,
      subtitle: subtitle,
      badgeHtml: badgeHtml,
      bodyHtml: bodyHtml,
      footerHtml: footerHtml,
      widthClass: 'max-w-lg'
    });
  };

  function renderDashboardHeaderMeta() {
    var dateEl = document.getElementById('dash-today-label');
    if (dateEl) {
      var now = new Date(getTodayWIB() + 'T00:00:00');
      dateEl.textContent = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    }
    var updEl = document.getElementById('dash-last-updated');
    if (updEl && dashState.loadedAt) {
      var tStr = new Date(dashState.loadedAt).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
      updEl.textContent = 'Diperbarui ' + tStr + ' WIB';
    }
  }

  function applyDashboardRbacVisibility() {
    var allowPres = hasFeat('people_presensi') && canMenu('pres');
    var allowReq = hasFeat('people_pengajuan') && canMenu('req');
    var allowEval = canMenu('eval');
    var allowBpjs = hasFeat('people_bpjs') && canMenu('bpjs');

    var presChartsWrap = document.getElementById('dash-charts-grid');
    if (presChartsWrap) presChartsWrap.classList.toggle('hidden', !allowPres);

    var geoCard = document.getElementById('dash-geomap-card');
    if (geoCard) geoCard.classList.toggle('hidden', !(allowPres || canMenu('loc')));

    var anomCard = document.getElementById('dash-anomaly-card');
    if (anomCard) anomCard.classList.toggle('hidden', !allowPres);

    var bpjsPanel = document.getElementById('dash-bpjs-panel');
    if (bpjsPanel) bpjsPanel.classList.toggle('hidden', !allowBpjs);

    var evalModeBtn = document.getElementById('dash-loc-mode-eval');
    if (evalModeBtn) evalModeBtn.classList.toggle('hidden', !allowEval);

    var acReqCard = document.getElementById('dash-ac-req-card');
    if (acReqCard) acReqCard.classList.toggle('hidden', !allowReq);

    var acFbCard = document.getElementById('dash-ac-fb-card');
    if (acFbCard) acFbCard.classList.toggle('hidden', !allowEval);

    var acEvalCard = document.getElementById('dash-ac-eval-card');
    if (acEvalCard) acEvalCard.classList.toggle('hidden', !allowEval);

    var acWrap = document.getElementById('dash-action-center');
    if (acWrap) acWrap.classList.toggle('hidden', !(allowReq || allowEval));
  }

  function renderKpiCards(m) {
    var allowPres = hasFeat('people_presensi') && canMenu('pres');
    var allowReq = hasFeat('people_pengajuan') && canMenu('req');
    var allowEval = canMenu('eval');

    // KPI 1: Karyawan Aktif
    var kEmpEl = document.getElementById('k-emp');
    var kEmpSub = document.getElementById('dash-kpi-emp-sub');
    if (kEmpEl) kEmpEl.textContent = m.totalActiveEmps;
    if (kEmpSub) {
      kEmpSub.textContent = m.activeLocCount + ' lokasi penempatan aktif';
    }

    // KPI 2: Kehadiran Hari Ini
    var kHadirEl = document.getElementById('k-hadir');
    var kHadirPct = document.getElementById('dash-kpi-hadir-pct');
    var kHadirTrend = document.getElementById('dash-kpi-hadir-trend');
    var kpiHadirCard = document.getElementById('dash-kpi-hadir-card');
    if (kpiHadirCard) kpiHadirCard.classList.toggle('hidden', !allowPres);

    if (allowPres) {
      if (kHadirEl) kHadirEl.textContent = m.todaySum.present;
      if (kHadirPct) kHadirPct.textContent = formatPct(m.todaySum.pct);
      if (kHadirTrend) {
        var diffPct = m.todaySum.pct - m.prevSum.pct;
        var diffAbs = Math.abs(diffPct).toFixed(1).replace('.', ',');
        var yesterdayYmd = addDaysStr(m.today, -1);
        var prevShort = formatShortDate(m.prevWorkDate);
        var prevRefLabel = (m.prevWorkDate === yesterdayYmd)
          ? ('Kemarin (' + prevShort + ')')
          : ('Hari Kerja Lalu (' + prevShort + ')');
        if (m.prevSum.present === 0 && m.todaySum.present === 0) {
          kHadirTrend.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold font-mono tabular-nums bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700';
          kHadirTrend.textContent = 'vs ' + prevRefLabel + ': —';
        } else if (diffPct > 0.05) {
          kHadirTrend.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold font-mono tabular-nums bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-500/30';
          kHadirTrend.textContent = '▲ +' + diffAbs + '% vs ' + prevRefLabel;
        } else if (diffPct < -0.05) {
          kHadirTrend.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold font-mono tabular-nums bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border border-rose-200/80 dark:border-rose-500/30';
          kHadirTrend.textContent = '▼ -' + diffAbs + '% vs ' + prevRefLabel;
        } else {
          kHadirTrend.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold font-mono tabular-nums bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700';
          kHadirTrend.textContent = '= 0,0% vs ' + prevRefLabel;
        }
      }
    }

    // KPI 3: Terlambat & Belum Absen (Clickable -> 02 Presensi)
    var kpiLateCard = document.getElementById('dash-kpi-late-card');
    if (kpiLateCard) kpiLateCard.classList.toggle('hidden', !allowPres);
    var kLateVal = document.getElementById('dash-kpi-late-missing');
    var kLateSub = document.getElementById('dash-kpi-late-sub');
    if (allowPres) {
      var lateMissing = m.todaySum.late + m.todaySum.missing;
      if (kLateVal) {
        kLateVal.textContent = lateMissing;
        kLateVal.className = 'text-3xl font-extrabold font-mono tabular-nums tracking-tight text-slate-900 dark:text-white';
      }
      if (kLateSub) {
        kLateSub.innerHTML =
          '<span class="font-semibold text-amber-700 dark:text-amber-300">' + m.todaySum.late + ' terlambat</span>' +
          '<span class="mx-1.5 text-slate-300 dark:text-slate-600">•</span>' +
          '<span class="font-semibold text-rose-700 dark:text-rose-300">' + m.todaySum.missing + ' belum absen</span>';
      }
    }

    // KPI 4: Perlu Tindak Lanjut (Pending Pengajuan + Saran Publik Baru)
    var kpiFollowCard = document.getElementById('dash-kpi-followup-card');
    if (kpiFollowCard) kpiFollowCard.classList.toggle('hidden', !(allowReq || allowEval));
    var reqCnt = m.pendingRequests.length;
    var fbCnt = m.newFeedbacks.length;
    var totalFollow = reqCnt + fbCnt;
    var kFollowVal = document.getElementById('dash-kpi-followup');
    var kFollowIcon = document.getElementById('dash-kpi-followup-icon');
    var kFollowSub = document.getElementById('dash-kpi-followup-sub');
    if (kFollowVal) {
      kFollowVal.textContent = totalFollow;
      kFollowVal.className = totalFollow > 0
        ? 'text-3xl font-extrabold font-mono tabular-nums tracking-tight text-rose-600 dark:text-rose-400'
        : 'text-3xl font-extrabold font-mono tabular-nums tracking-tight text-emerald-600 dark:text-emerald-400';
    }
    if (kFollowIcon) {
      kFollowIcon.className = totalFollow > 0
        ? 'w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 text-rose-600 dark:text-rose-300 flex items-center justify-center'
        : 'w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30 text-emerald-600 dark:text-emerald-300 flex items-center justify-center';
    }
    if (kpiFollowCard) {
      kpiFollowCard.classList.toggle('hover:border-rose-400', totalFollow > 0);
      kpiFollowCard.classList.toggle('dark:hover:border-rose-500/60', totalFollow > 0);
      kpiFollowCard.classList.toggle('hover:border-slate-300', totalFollow === 0);
      kpiFollowCard.classList.toggle('dark:hover:border-slate-700', totalFollow === 0);
      kpiFollowCard.classList.remove('hover:border-emerald-400', 'dark:hover:border-emerald-500/60', 'border-emerald-400', 'border-emerald-500', 'dark:border-emerald-500/60');
    }
    if (kFollowSub) {
      var parts = [];
      if (allowReq) parts.push('<span class="font-semibold text-[#0F2942] dark:text-slate-200">' + reqCnt + ' pengajuan</span>');
      if (allowEval) parts.push('<span class="font-semibold text-[#0D9488] dark:text-teal-300">' + fbCnt + ' saran baru</span>');
      kFollowSub.innerHTML = parts.join('<span class="mx-1.5 text-slate-300 dark:text-slate-600">•</span>') || 'Semua tertangani';
    }
  }

  function renderActionCenter(m) {
    var pillNeutralCls = 'px-2 py-0.5 rounded-full text-[11px] font-mono font-bold tabular-nums bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
    var pillAlertRoseCls = 'px-2 py-0.5 rounded-full text-[11px] font-mono font-bold tabular-nums bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30';
    var pillAlertAmberCls = 'px-2 py-0.5 rounded-full text-[11px] font-mono font-bold tabular-nums bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30';

    // 1. Pengajuan Menunggu Persetujuan (maks. 5 terbaru)
    var reqBody = document.getElementById('dash-ac-requests');
    var reqBadge = document.getElementById('dash-ac-req-count');
    if (reqBadge) {
      reqBadge.textContent = m.pendingRequests.length;
      reqBadge.className = m.pendingRequests.length > 0 ? pillAlertRoseCls : pillNeutralCls;
    }
    if (reqBody) {
      var topReqs = m.pendingRequests.slice(0, 5);
      if (!topReqs.length) {
        reqBody.innerHTML =
          '<div class="py-8 px-4 text-center">' +
            '<p class="text-xs font-bold text-emerald-700 dark:text-emerald-400">Semua pengajuan sudah diproses</p>' +
            '<p class="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Tidak ada antrean izin, sakit, atau cuti saat ini.</p>' +
          '</div>';
      } else {
        reqBody.innerHTML = topReqs.map(function(r) {
          var empName = (r.hris_employees && r.hris_employees.nama_lengkap) || 'Karyawan';
          var dateTxt = typeof formatDateRange === 'function' ? formatDateRange(r.tanggal, r.tanggal_selesai) : (r.tanggal || '-');
          var jenisCls = r.jenis === 'SAKIT'
            ? 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30'
            : (r.jenis === 'CUTI'
                ? 'bg-teal-50 text-[#0D9488] border-teal-200 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/30'
                : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30');
          return '<button type="button" onclick="window.hrDashGoToRequests()" class="w-full text-left px-4 py-3 hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors flex items-start justify-between gap-3">' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex items-center gap-2">' +
                '<span class="text-xs font-bold text-[#0F2942] dark:text-white truncate">' + escapeHtml(empName) + '</span>' +
                '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold border shrink-0 ' + jenisCls + '">' + escapeHtml(String(r.jenis || 'IZIN').replace(/_/g, ' ')) + '</span>' +
              '</div>' +
              '<p class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">' + escapeHtml(r.alasan || 'Tanpa keterangan') + '</p>' +
            '</div>' +
            '<span class="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 shrink-0">' + escapeHtml(dateTxt) + '</span>' +
          '</button>';
        }).join('');
      }
    }

    // 2. Saran Publik Terbaru (maks. 5 yang belum ditindaklanjuti)
    var fbBody = document.getElementById('dash-ac-feedback');
    var fbBadge = document.getElementById('dash-ac-fb-count');
    if (fbBadge) {
      fbBadge.textContent = m.newFeedbacks.length;
      fbBadge.className = m.newFeedbacks.length > 0 ? pillAlertAmberCls : pillNeutralCls;
    }
    if (fbBody) {
      var topFb = m.newFeedbacks.slice(0, 5);
      if (!topFb.length) {
        fbBody.innerHTML =
          '<div class="py-8 px-4 text-center">' +
            '<p class="text-xs font-bold text-emerald-700 dark:text-emerald-400">Tidak ada saran publik baru</p>' +
            '<p class="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Seluruh masukan QR 360° sudah ditinjau.</p>' +
          '</div>';
      } else {
        fbBody.innerHTML = topFb.map(function(fb) {
          var locName = (fb.hris_locations && fb.hris_locations.nama_lokasi) || 'Lokasi';
          var rNum = Number(fb.rating) || 0;
          var rCls = rNum >= 4
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
            : (rNum === 3
                ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30');
          var dateStr = fb.created_at ? formatShortDate(getDateWIB(fb.created_at)) : '-';
          return '<button type="button" onclick="window.hrDashGoToFeedback()" class="w-full text-left px-4 py-3 hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors flex items-start justify-between gap-3">' +
            '<div class="min-w-0 flex-1">' +
              '<div class="flex items-center gap-2">' +
                '<span class="px-1.5 py-0.5 rounded font-mono text-[10px] font-bold border shrink-0 tabular-nums ' + rCls + '">★ ' + rNum + '/5</span>' +
                '<span class="text-xs font-bold text-[#0F2942] dark:text-white truncate">' + escapeHtml(locName) + '</span>' +
              '</div>' +
              '<p class="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">' +
                '<span class="font-semibold text-[#0D9488] dark:text-teal-400">' + escapeHtml(fb.service_area || 'Umum') + ':</span> ' +
                escapeHtml(String(fb.comment || '').trim() || '(Tanpa komentar tertulis)') +
              '</p>' +
            '</div>' +
            '<span class="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 shrink-0">' + escapeHtml(dateStr) + '</span>' +
          '</button>';
        }).join('');
      }
    }

    // 3. Status Periode Evaluasi Aktif
    var evalBody = document.getElementById('dash-ac-eval');
    if (evalBody) {
      var ev = m.evalInfo;
      if (!ev || !ev.period) {
        evalBody.innerHTML =
          '<div class="py-8 px-4 text-center">' +
            '<p class="text-xs font-bold text-[#0F2942] dark:text-slate-200">Belum ada periode evaluasi aktif</p>' +
            '<p class="text-[11px] text-slate-500 dark:text-slate-400 mt-1 mb-3">Buka periode penilaian baru di menu Penilaian OS.</p>' +
            '<button type="button" onclick="window.hrDashGoToEval()" class="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#0F2942] hover:bg-[#163A5F] text-white transition-colors">Buka Penilaian OS →</button>' +
          '</div>';
      } else {
        var p = ev.period;
        var isOpen = p.status === 'open';
        var stPill = isOpen
          ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30">● Open</span>'
          : '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">Finalized</span>';

        evalBody.innerHTML =
          '<div class="p-4 space-y-4">' +
            '<div class="flex items-start justify-between gap-2">' +
              '<div class="min-w-0">' +
                '<p class="text-sm font-extrabold text-[#0F2942] dark:text-white truncate">' + escapeHtml(p.nama_periode || 'Periode Aktif') + '</p>' +
                '<p class="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">' +
                  escapeHtml(formatIndoDate(p.start_date)) + ' – ' + escapeHtml(formatIndoDate(p.end_date)) +
                '</p>' +
              '</div>' +
              stPill +
            '</div>' +

            '<div class="space-y-3">' +
              '<div>' +
                '<div class="flex items-center justify-between text-xs mb-1.5">' +
                  '<span class="font-semibold text-slate-600 dark:text-slate-300">Penilaian Korlap</span>' +
                  '<span class="font-mono font-bold tabular-nums text-[#0F2942] dark:text-white">' + ev.korlapDone + ' / ' + ev.korlapTotal + ' <span class="text-slate-400 font-normal">(' + ev.korlapPct + '%)</span></span>' +
                '</div>' +
                '<div class="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">' +
                  '<div class="h-full rounded-full bg-[#0F2942] dark:bg-blue-400 transition-all duration-300" style="width:' + ev.korlapPct + '%"></div>' +
                '</div>' +
              '</div>' +

              '<div>' +
                '<div class="flex items-center justify-between text-xs mb-1.5">' +
                  '<span class="font-semibold text-slate-600 dark:text-slate-300">Penilaian Pejabat Lokasi</span>' +
                  '<span class="font-mono font-bold tabular-nums text-[#0F2942] dark:text-white">' + ev.pejabatDone + ' / ' + ev.pejabatTotal + ' <span class="text-slate-400 font-normal">(' + ev.pejabatPct + '%)</span></span>' +
                '</div>' +
                '<div class="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">' +
                  '<div class="h-full rounded-full bg-[#0D9488] transition-all duration-300" style="width:' + ev.pejabatPct + '%"></div>' +
                '</div>' +
              '</div>' +
            '</div>' +

            '<div class="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px]">' +
              '<span class="text-slate-500 dark:text-slate-400">Cut-off: <b class="font-mono tabular-nums text-[#0F2942] dark:text-slate-200">' + escapeHtml(formatIndoDate(p.cut_off_date)) + '</b></span>' +
              '<button type="button" onclick="window.hrDashGoToEval()" class="font-bold text-[#0F2942] dark:text-blue-400 hover:underline">Detail Evaluasi →</button>' +
            '</div>' +
          '</div>';
      }
    }
  }

  // ===========================================================================
  // 5. CHART.JS RENDERERS + DARK MODE THEME SYNC
  // ===========================================================================
  function getChartColors() {
    var dark = isDarkMode();
    return {
      dark: dark,
      text: dark ? '#94A3B8' : '#475569',
      strongText: dark ? '#F1F5F9' : '#0F2942',
      grid: dark ? 'rgba(51, 65, 85, 0.55)' : 'rgba(226, 232, 240, 0.85)',
      tooltipBg: dark ? '#0F172A' : '#0F2942',
      tooltipBorder: dark ? '#334155' : '#1E3A5F',
      onTime: dark ? '#14B8A6' : '#0D9488',
      late: dark ? '#F59E0B' : '#D97706',
      leave: dark ? '#3B82F6' : '#1D5BD6',
      missing: dark ? '#475569' : '#CBD5E1',
      barHigh: dark ? '#14B8A6' : '#0D9488',
      barMid: dark ? '#3B82F6' : '#1D5BD6',
      barLow: dark ? '#F59E0B' : '#D97706'
    };
  }

  function renderTrendChart(m) {
    var canvas = document.getElementById('chart-dash-trend');
    if (!canvas || typeof window.Chart === 'undefined') return;

    var days = dashState.trendDays || 7;
    var slice = m.trend30.slice(-days);
    var labels = slice.map(function(s) { return formatShortDate(s.ymd); });
    var onTimeData = slice.map(function(s) { return s.onTime; });
    var lateData = slice.map(function(s) { return s.late; });
    var maxDaily = slice.reduce(function(mx, s) { return Math.max(mx, (s.onTime || 0) + (s.late || 0)); }, 0);
    var c = getChartColors();

    // Update pill buttons UI (Dark Navy primer)
    [7, 14, 30].forEach(function(d) {
      var btn = document.getElementById('dash-trend-pill-' + d);
      if (!btn) return;
      var active = d === days;
      btn.className = active
        ? 'px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#0F2942] dark:bg-slate-700 text-white transition-colors'
        : 'px-2.5 py-1 rounded-lg text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors';
    });

    if (dashCharts.trend) {
      dashCharts.trend.destroy();
      dashCharts.trend = null;
    }

    var yTicksCfg = {
      color: c.text,
      precision: 0,
      font: { family: '"JetBrains Mono", monospace', size: 10 },
      callback: function(v) { return Number.isInteger(v) ? v : ''; }
    };
    if (maxDaily <= 6) {
      yTicksCfg.stepSize = 1;
    }

    dashCharts.trend = new window.Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [
          {
            label: 'Tepat Waktu',
            data: onTimeData,
            backgroundColor: c.onTime,
            borderRadius: { topLeft: 0, topRight: 0, bottomLeft: 3, bottomRight: 3 },
            maxBarThickness: days === 7 ? 32 : (days === 14 ? 20 : 12)
          },
          {
            label: 'Terlambat',
            data: lateData,
            backgroundColor: c.late,
            borderRadius: { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
            maxBarThickness: days === 7 ? 32 : (days === 14 ? 20 : 12)
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: {
              color: c.text,
              usePointStyle: true,
              pointStyle: 'rectRounded',
              boxWidth: 10,
              boxHeight: 10,
              font: { family: '"Plus Jakarta Sans", sans-serif', size: 11, weight: '600' }
            }
          },
          tooltip: {
            backgroundColor: c.tooltipBg,
            borderColor: c.tooltipBorder,
            borderWidth: 1,
            padding: 10,
            titleFont: { family: '"Plus Jakarta Sans", sans-serif', size: 12, weight: '700' },
            bodyFont: { family: '"JetBrains Mono", monospace', size: 11 },
            callbacks: {
              afterBody: function(items) {
                var idx = items[0] ? items[0].dataIndex : -1;
                if (idx < 0 || !slice[idx]) return '';
                var row = slice[idx];
                return 'Total Hadir: ' + row.present + ' (' + formatPct(row.pct) + ')';
              }
            }
          }
        },
        scales: {
          x: {
            stacked: true,
            grid: { display: false },
            ticks: {
              color: c.text,
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: days === 30 ? 10 : days,
              font: { family: '"JetBrains Mono", monospace', size: 10 }
            }
          },
          y: {
            stacked: true,
            beginAtZero: true,
            suggestedMax: Math.max(4, maxDaily),
            grid: { color: c.grid },
            border: { display: false },
            ticks: yTicksCfg
          }
        }
      }
    });
  }

  function renderCompositionChart(m) {
    var canvas = document.getElementById('chart-dash-comp');
    if (!canvas || typeof window.Chart === 'undefined') return;

    var s = m.todaySum;
    var total = m.totalActiveEmps;
    var c = getChartColors();

    var centerTotal = document.getElementById('dash-comp-total');
    if (centerTotal) centerTotal.textContent = total;

    var legendEl = document.getElementById('dash-comp-legend');
    if (legendEl) {
      var items = [
        { label: 'Tepat Waktu', val: s.onTime, dot: 'bg-[#0D9488] dark:bg-teal-400' },
        { label: 'Terlambat', val: s.late, dot: 'bg-amber-600 dark:bg-amber-400' },
        { label: 'Izin/Sakit/Cuti', val: s.leave, dot: 'bg-[#1D5BD6] dark:bg-blue-400' },
        { label: 'Belum Absen', val: s.missing, dot: 'bg-slate-300 dark:bg-slate-600' }
      ];
      legendEl.innerHTML = items.map(function(it) {
        var pct = total > 0 ? Math.round((it.val / total) * 100) : 0;
        return '<div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60">' +
          '<span class="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate">' +
            '<span class="w-2 h-2 rounded-full shrink-0 ' + it.dot + '"></span>' +
            '<span class="truncate">' + it.label + '</span>' +
          '</span>' +
          '<span class="font-mono text-[11px] font-bold tabular-nums text-[#0F2942] dark:text-white shrink-0">' + it.val + ' <span class="text-[10px] font-normal text-slate-400">(' + pct + '%)</span></span>' +
        '</div>';
      }).join('');
    }

    if (dashCharts.comp) {
      dashCharts.comp.destroy();
      dashCharts.comp = null;
    }

    var values = total > 0 ? [s.onTime, s.late, s.leave, s.missing] : [0, 0, 0, 1];
    dashCharts.comp = new window.Chart(canvas.getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: ['Tepat Waktu', 'Terlambat', 'Izin/Sakit/Cuti', 'Belum Absen'],
        datasets: [{
          data: values,
          backgroundColor: [c.onTime, c.late, c.leave, c.missing],
          borderColor: c.dark ? '#0F172A' : '#FFFFFF',
          borderWidth: 2,
          hoverOffset: 4
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: total > 0,
            backgroundColor: c.tooltipBg,
            borderColor: c.tooltipBorder,
            borderWidth: 1,
            padding: 10,
            bodyFont: { family: '"JetBrains Mono", monospace', size: 11 },
            callbacks: {
              label: function(ctx) {
                var val = ctx.parsed || 0;
                var pct = total > 0 ? ((val / total) * 100).toFixed(1).replace('.', ',') : '0,0';
                return ' ' + ctx.label + ': ' + val + ' org (' + pct + '%)';
              }
            }
          }
        }
      }
    });
  }

  function renderLocationChart(m) {
    var canvas = document.getElementById('chart-dash-loc');
    var canvasWrap = document.getElementById('dash-loc-canvas-wrap');
    var emptyEl = document.getElementById('dash-loc-empty');
    var subEl = document.getElementById('dash-loc-subtitle');
    var toggleBtn = document.getElementById('dash-loc-scope-toggle');
    if (!canvas || typeof window.Chart === 'undefined') return;

    var allowEval = canMenu('eval');
    var mode = (dashState.locChartMode === 'eval' && allowEval) ? 'eval' : 'attendance';

    ['attendance', 'eval'].forEach(function(key) {
      var btn = document.getElementById('dash-loc-mode-' + key);
      if (!btn) return;
      var active = mode === key;
      btn.className = active
        ? 'px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#0F2942] dark:bg-slate-700 text-white transition-colors'
        : 'px-2.5 py-1 rounded-lg text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors';
    });

    var fullList = [];
    if (mode === 'eval') {
      fullList = (m.evalInfo && m.evalInfo.locEvalList) ? m.evalInfo.locEvalList.slice() : [];
    } else {
      fullList = (m.locAttendanceList || []).slice();
    }

    var totalLocs = fullList.length;
    var isTrimmed = totalLocs > 10 && !dashState.locShowAll;
    var list = isTrimmed
      ? fullList.slice(0, 5).concat(fullList.slice(-5))
      : fullList;

    if (toggleBtn) {
      if (totalLocs > 10) {
        toggleBtn.classList.remove('hidden');
        toggleBtn.textContent = dashState.locShowAll
          ? 'Tampilkan Top 5 & Bottom 5'
          : ('Tampilkan Semua (' + totalLocs + ')');
      } else {
        toggleBtn.classList.add('hidden');
      }
    }

    var countInfo = totalLocs > 0
      ? (isTrimmed ? (' • Top 5 & Bottom 5 dari ' + totalLocs + ' lokasi') : (' • ' + totalLocs + ' lokasi'))
      : '';

    if (subEl) {
      if (mode === 'eval') {
        subEl.textContent = (m.evalInfo && m.evalInfo.period)
          ? ('Rata-rata skor periode: ' + m.evalInfo.period.nama_periode + ' (skala 1–5)' + countInfo)
          : 'Belum ada data skor evaluasi pada periode aktif.';
      } else {
        subEl.textContent = 'Persentase kehadiran bulan berjalan (' + m.workdaysCount + ' hari kerja)' + countInfo;
      }
    }

    if (dashCharts.loc) {
      dashCharts.loc.destroy();
      dashCharts.loc = null;
    }

    if (!list.length) {
      canvas.classList.add('hidden');
      if (canvasWrap) canvasWrap.style.height = '220px';
      if (emptyEl) {
        emptyEl.classList.remove('hidden');
        emptyEl.textContent = mode === 'eval'
          ? 'Belum ada nilai evaluasi masuk untuk dibandingkan antar-lokasi.'
          : 'Belum ada data lokasi penempatan aktif.';
      }
      return;
    }

    canvas.classList.remove('hidden');
    if (emptyEl) emptyEl.classList.add('hidden');

    // Tinggi dinamis di dalam container max-height scrollable agar bar tetap terbaca saat lokasi banyak
    if (canvasWrap) {
      var dynH = Math.max(220, list.length * 36);
      canvasWrap.style.height = dynH + 'px';
    }

    var c = getChartColors();
    var labels = list.map(function(x) {
      return x.label.length > 24 ? (x.label.slice(0, 22) + '…') : x.label;
    });
    var values = list.map(function(x) { return x.value; });
    var colors = list.map(function(x) {
      if (mode === 'eval') return x.value >= 4.0 ? c.barHigh : (x.value >= 3.0 ? c.barMid : c.barLow);
      return x.value >= 85 ? c.barHigh : (x.value >= 70 ? c.barMid : c.barLow);
    });

    dashCharts.loc = new window.Chart(canvas.getContext('2d'), {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{
          label: mode === 'eval' ? 'Rata-rata Skor' : 'Kehadiran (%)',
          data: values,
          backgroundColor: colors,
          borderRadius: 4,
          maxBarThickness: 22
        }]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: c.tooltipBg,
            borderColor: c.tooltipBorder,
            borderWidth: 1,
            padding: 10,
            titleFont: { family: '"Plus Jakarta Sans", sans-serif', size: 12, weight: '700' },
            bodyFont: { family: '"JetBrains Mono", monospace', size: 11 },
            callbacks: {
              title: function(items) {
                var idx = items[0] ? items[0].dataIndex : 0;
                return list[idx] ? list[idx].label : '';
              },
              label: function(ctx) {
                var item = list[ctx.dataIndex];
                if (mode === 'eval') {
                  return ' Skor: ' + item.value.toFixed(2) + ' / 5,00 (' + item.evalCount + ' penilaian)';
                }
                return ' Kehadiran: ' + formatPct(item.value) + ' (' + item.empCount + ' personel aktif)';
              }
            }
          }
        },
        scales: {
          x: {
            beginAtZero: true,
            max: mode === 'eval' ? 5 : 100,
            grid: { color: c.grid },
            border: { display: false },
            ticks: {
              color: c.text,
              font: { family: '"JetBrains Mono", monospace', size: 10 },
              callback: function(v) { return mode === 'eval' ? v.toFixed(1) : (v + '%'); }
            }
          },
          y: {
            grid: { display: false },
            ticks: {
              color: c.strongText,
              font: { family: '"Plus Jakarta Sans", sans-serif', size: 11, weight: '600' }
            }
          }
        }
      }
    });
  }

  // ===========================================================================
  // 6. INTERACTIVE NAVIGATION & PUBLIC HOOKS
  // ===========================================================================
  window.hrDashSetTrendRange = function(days) {
    var d = parseInt(days, 10);
    if (d !== 7 && d !== 14 && d !== 30) d = 7;
    dashState.trendDays = d;
    if (dashState.computed) renderTrendChart(dashState.computed);
  };

  window.hrDashSetLocChartMode = function(mode) {
    dashState.locChartMode = (mode === 'eval') ? 'eval' : 'attendance';
    dashState.locShowAll = false;
    if (dashState.computed) renderLocationChart(dashState.computed);
  };

  window.hrDashToggleLocShowAll = function() {
    dashState.locShowAll = !dashState.locShowAll;
    if (dashState.computed) renderLocationChart(dashState.computed);
  };

  window.hrDashGoToEmployees = function() {
    if (!canMenu('emp') || typeof showHrPage !== 'function') return;
    showHrPage('emp', document.getElementById('nav-emp'));
  };

  window.hrDashGoToPresToday = function() {
    if (!hasFeat('people_presensi') || !canMenu('pres') || typeof showHrPage !== 'function') return;
    showHrPage('pres', document.getElementById('nav-pres'));
    if (typeof switchPresTab === 'function') switchPresTab('harian');
    var dateEl = document.getElementById('filter-date');
    var today = getTodayWIB();
    var locEl = document.getElementById('filter-pres-loc');
    var searchEl = document.getElementById('search-pres');
    var anomEl = document.getElementById('filter-pres-anomali');
    if (locEl) locEl.value = '';
    if (searchEl) searchEl.value = '';
    if (anomEl) anomEl.value = 'ALL';
    if (dateEl && dateEl.value !== today) {
      dateEl.value = today;
      if (typeof syncIndoDateDisplay === 'function') syncIndoDateDisplay('filter-date');
      if (typeof loadAttendance === 'function') loadAttendance();
    } else if (typeof renderAttendanceTable === 'function') {
      if (typeof syncIndoDateDisplay === 'function') syncIndoDateDisplay('filter-date');
      renderAttendanceTable();
    }
    var missingCnt = (dashState.computed && dashState.computed.todaySum) ? dashState.computed.todaySum.missing : 0;
    if (missingCnt > 0) {
      setTimeout(function() {
        var belumCard = document.getElementById('belum-card');
        if (belumCard) belumCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 180);
    }
  };

  window.hrDashGoToRequests = function() {
    if (!hasFeat('people_pengajuan') || !canMenu('req') || typeof showHrPage !== 'function') return;
    showHrPage('req', document.getElementById('nav-req'));
    var filterEl = document.getElementById('filter-req');
    if (filterEl) filterEl.value = 'PENDING';
    if (typeof renderRequests === 'function') renderRequests();
  };

  window.hrDashGoToFeedback = function() {
    if (!canMenu('eval') || typeof showHrPage !== 'function') return;
    showHrPage('eval', document.getElementById('nav-eval'));
    setTimeout(function() {
      if (typeof window._hrEvalSwitchSubTab === 'function') {
        window._hrEvalSwitchSubTab('saran');
      }
    }, 60);
  };

  window.hrDashGoToEval = function() {
    if (!canMenu('eval') || typeof showHrPage !== 'function') return;
    showHrPage('eval', document.getElementById('nav-eval'));
  };

  window.hrDashGoToFollowUp = function() {
    var m = dashState.computed;
    if (m && m.pendingRequests.length > 0 && hasFeat('people_pengajuan') && canMenu('req')) {
      window.hrDashGoToRequests();
    } else if (m && m.newFeedbacks.length > 0 && canMenu('eval')) {
      window.hrDashGoToFeedback();
    } else if (hasFeat('people_pengajuan') && canMenu('req')) {
      window.hrDashGoToRequests();
    } else if (canMenu('eval')) {
      window.hrDashGoToFeedback();
    }
  };

  window.hrDashGoToBpjs = function() {
    if (!hasFeat('people_bpjs') || !canMenu('bpjs') || typeof showHrPage !== 'function') return;
    showHrPage('bpjs', document.getElementById('nav-bpjs'));
    var modeEl = document.getElementById('filter-bpjs-mode');
    if (modeEl) modeEl.value = 'ALERT';
    if (typeof renderBpjs === 'function') renderBpjs();
  };

  // ===========================================================================
  // 5B. LIVE GEO-MAP OPERASIONAL LOKASI (LEAFLET.JS + OPENSTREETMAP)
  // ===========================================================================
  function syncGeoMapTileLayer() {
    if (!dashMap.instance || typeof window.L === 'undefined') return;
    var dark = isDarkMode();
    if (dashMap.tileLayer && dashMap.isDark === dark) return;
    if (dashMap.tileLayer) {
      dashMap.instance.removeLayer(dashMap.tileLayer);
    }
    var url = OSM_TILE;
    dashMap.tileLayer = window.L.tileLayer(url, {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19
    }).addTo(dashMap.instance);
    dashMap.isDark = dark;
  }

  function renderGeoMap(m) {
    var container = document.getElementById('dash-geomap-canvas');
    var emptyEl = document.getElementById('dash-geomap-empty');
    var subEl = document.getElementById('dash-geomap-subtitle');
    if (!container || typeof window.L === 'undefined') return;

    var allLocs = (m && Array.isArray(m.geoLocations)) ? m.geoLocations : [];
    var validLocs = allLocs.filter(function(l) { return l.hasCoord; });

    if (subEl) {
      subEl.textContent = validLocs.length > 0
        ? ('Menampilkan ' + validLocs.length + ' titik lokasi aktif hari ini (' + formatShortDate(m.today) + ') — klik pin untuk rincian')
        : 'Sebaran status kehadiran hari ini per titik lokasi penempatan';
    }

    if (!validLocs.length) {
      if (emptyEl) {
        emptyEl.innerHTML =
          '<div class="max-w-xs">' +
            '<p class="font-bold text-[#0F2942] dark:text-slate-200">Belum ada koordinat GPS lokasi</p>' +
            '<p class="mt-1">Tambahkan Latitude &amp; Longitude pada menu 07 Lokasi Penempatan untuk menampilkan peta operasional.</p>' +
          '</div>';
        emptyEl.classList.remove('hidden');
      }
      if (dashMap.markersLayer) dashMap.markersLayer.clearLayers();
      return;
    }

    if (emptyEl) emptyEl.classList.add('hidden');

    if (!dashMap.instance) {
      dashMap.instance = window.L.map(container, {
        zoomControl: true,
        scrollWheelZoom: false
      });
      dashMap.markersLayer = window.L.layerGroup().addTo(dashMap.instance);
    }

    syncGeoMapTileLayer();
    dashMap.markersLayer.clearLayers();

    var dark = isDarkMode();
    var allowPres = hasFeat('people_presensi') && canMenu('pres');
    var bounds = [];

    validLocs.forEach(function(loc) {
      bounds.push([loc.lat, loc.lng]);
      var marker = window.L.circleMarker([loc.lat, loc.lng], {
        radius: 9,
        fillColor: loc.color,
        color: dark ? '#0F172A' : '#FFFFFF',
        weight: 2.5,
        opacity: 1,
        fillOpacity: 0.92
      });

      var badgeBg = loc.statusKey === 'OK'
        ? '#ECFDF5;color:#047857;border:1px solid #A7F3D0'
        : (loc.statusKey === 'WARN'
            ? '#FFFBEB;color:#B45309;border:1px solid #FDE68A'
            : (loc.statusKey === 'MISSING'
                ? '#FEF2F2;color:#B91C1C;border:1px solid #FECACA'
                : '#F1F5F9;color:#475569;border:1px solid #CBD5E1'));

      var extraLine = (loc.dinasLuar > 0 || loc.leave > 0)
        ? '<div style="font-size:11px;color:#475569;margin-top:4px;font-variant-numeric:tabular-nums;">Dinas Luar: <b>' + escapeHtml(loc.dinasLuar) + '</b> &bull; Izin/Sakit/Cuti: <b>' + escapeHtml(loc.leave) + '</b></div>'
        : '';

      var btnHtml = allowPres
        ? '<button type="button" onclick="window.hrDashGoToPresLocation(\'' + escapeHandlerString(loc.id) + '\')" style="margin-top:10px;width:100%;padding:7px 10px;border-radius:8px;border:none;background:#0F2942;color:#FFFFFF;font-size:11px;font-weight:700;cursor:pointer;">Lihat Presensi Lokasi Ini &rarr;</button>'
        : '';

      var popupHtml =
        '<div style="min-width:210px;font-family:\'Plus Jakarta Sans\',system-ui,sans-serif;color:#0F2942;">' +
          '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">' +
            '<div>' +
              '<div style="font-weight:800;font-size:13px;line-height:1.25;">' + escapeHtml(loc.nama) + '</div>' +
              (loc.kota ? '<div style="font-size:11px;color:#64748B;margin-top:2px;">' + escapeHtml(loc.kota) + '</div>' : '') +
            '</div>' +
          '</div>' +
          '<div style="margin-top:6px;"><span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:700;background:' + badgeBg + ';">' + escapeHtml(loc.statusLabel) + '</span></div>' +
          '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:8px;padding-top:8px;border-top:1px solid #E2E8F0;font-variant-numeric:tabular-nums;">' +
            '<div><div style="font-size:10px;color:#64748B;">Hadir</div><div style="font-family:\'JetBrains Mono\',monospace;font-weight:800;font-size:12px;color:#0F2942;">' + escapeHtml(loc.present) + '/' + escapeHtml(loc.total) + '</div></div>' +
            '<div><div style="font-size:10px;color:#64748B;">Telat</div><div style="font-family:\'JetBrains Mono\',monospace;font-weight:800;font-size:12px;color:' + (loc.late > 0 ? '#D97706' : '#0F2942') + ';">' + escapeHtml(loc.late) + '</div></div>' +
            '<div><div style="font-size:10px;color:#64748B;">Belum</div><div style="font-family:\'JetBrains Mono\',monospace;font-weight:800;font-size:12px;color:' + (loc.missing > 0 ? '#DC2626' : '#059669') + ';">' + escapeHtml(loc.missing) + '</div></div>' +
          '</div>' +
          extraLine +
          btnHtml +
        '</div>';

      marker.bindPopup(popupHtml, { maxWidth: 270 });
      marker.addTo(dashMap.markersLayer);
    });

    if (bounds.length === 1) {
      dashMap.instance.setView(bounds[0], 15);
    } else if (bounds.length > 1) {
      dashMap.instance.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
    }

    setTimeout(function() {
      if (dashMap.instance) dashMap.instance.invalidateSize();
    }, 120);
  }

  window.hrDashGoToPresLocation = function(locId) {
    if (!isLocAllowed(locId)) return;
    if (!hasFeat('people_presensi') || !canMenu('pres') || typeof showHrPage !== 'function') return;
    showHrPage('pres', document.getElementById('nav-pres'));
    if (typeof switchPresTab === 'function') switchPresTab('harian');
    var dateEl = document.getElementById('filter-date');
    var today = getTodayWIB();
    var locEl = document.getElementById('filter-pres-loc');
    var searchEl = document.getElementById('search-pres');
    var anomEl = document.getElementById('filter-pres-anomali');
    if (searchEl) searchEl.value = '';
    if (anomEl) anomEl.value = 'ALL';
    if (locEl && locId) locEl.value = locId;
    if (dateEl && dateEl.value !== today) {
      dateEl.value = today;
      if (typeof syncIndoDateDisplay === 'function') syncIndoDateDisplay('filter-date');
      if (typeof loadAttendance === 'function') loadAttendance();
    } else if (typeof renderAttendanceTable === 'function') {
      if (typeof syncIndoDateDisplay === 'function') syncIndoDateDisplay('filter-date');
      renderAttendanceTable();
    }
  };


  // ===========================================================================
  // MODE TV / WALLBOARD (fullscreen + auto-refresh 90 detik, interval selalu dibersihkan)
  // ===========================================================================
  var TV_REFRESH_SEC = 90;
  var tvState = { active: false, timer: null, remaining: TV_REFRESH_SEC, refreshing: false };

  function tvTick() {
    var now = new Date();
    var clk = document.getElementById('hr-tv-clock');
    var dt = document.getElementById('hr-tv-date');
    var cd = document.getElementById('hr-tv-countdown');
    if (clk) clk.textContent = now.toLocaleTimeString('id-ID', { hour12: false, timeZone: 'Asia/Jakarta' }).replace(/\./g, ':');
    if (dt) dt.textContent = now.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta' });
    tvState.remaining--;
    if (tvState.remaining <= 0) {
      tvState.remaining = TV_REFRESH_SEC;
      if (!tvState.refreshing && typeof window.hrDashRefresh === 'function') {
        tvState.refreshing = true;
        Promise.resolve(window.hrDashRefresh(false)).catch(function() {}).then(function() { tvState.refreshing = false; });
      }
    }
    if (cd) cd.textContent = 'Auto-refresh ' + tvState.remaining + 'd';
  }

  function tvResizeViews() {
    setTimeout(function() {
      if (dashMap.instance && dashMap.instance.invalidateSize) dashMap.instance.invalidateSize();
      ['trend', 'comp', 'loc'].forEach(function(k) { if (dashCharts[k] && dashCharts[k].resize) dashCharts[k].resize(); });
    }, 250);
  }

  function tvOnFsChange() {
    if (tvState.active && !document.fullscreenElement) window.hrDashTvExit();
  }

  function tvOnKey(e) {
    if (e.key === 'Escape' && tvState.active) window.hrDashTvExit();
  }

  window.hrDashTvEnter = function() {
    if (tvState.active) return;
    if (!canMenu('dash')) return;
    if (typeof showHrPage === 'function' && !isDashboardVisible()) showHrPage('dash', document.getElementById('nav-dash'));
    tvState.active = true;
    document.body.classList.add('hr-tv-mode');
    var comp = document.getElementById('hr-company');
    var tvc = document.getElementById('hr-tv-company');
    if (tvc && comp) tvc.textContent = comp.textContent;
    var logo = document.getElementById('hr-logo');
    var tvl = document.getElementById('hr-tv-logo');
    var tvi = document.getElementById('hr-tv-initials');
    var ini = document.getElementById('hr-initials');
    if (tvl && logo && logo.src && !logo.classList.contains('hidden')) { tvl.src = logo.src; tvl.classList.remove('hidden'); if (tvi) tvi.classList.add('hidden'); }
    else { if (tvl) tvl.classList.add('hidden'); if (tvi) { tvi.classList.remove('hidden'); if (ini) tvi.textContent = ini.textContent; } }
    try {
      var el = document.documentElement;
      if (el.requestFullscreen && !document.fullscreenElement) {
        var pr = el.requestFullscreen();
        if (pr && pr.catch) pr.catch(function() {});
      }
    } catch (err) {}
    document.addEventListener('fullscreenchange', tvOnFsChange);
    document.addEventListener('keydown', tvOnKey);
    tvState.remaining = TV_REFRESH_SEC;
    tvState.refreshing = false;
    if (tvState.timer) clearInterval(tvState.timer);
    tvTick(); tvState.remaining = TV_REFRESH_SEC;
    tvState.timer = setInterval(tvTick, 1000);
    tvResizeViews();
    if (typeof window.hrToast === 'function') window.hrToast('Mode TV aktif — data diperbarui otomatis tiap 90 detik', 'success');
  };

  window.hrDashTvExit = function() {
    if (tvState.timer) { clearInterval(tvState.timer); tvState.timer = null; }
    document.removeEventListener('fullscreenchange', tvOnFsChange);
    document.removeEventListener('keydown', tvOnKey);
    var wasActive = tvState.active;
    tvState.active = false;
    tvState.refreshing = false;
    document.body.classList.remove('hr-tv-mode');
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        var pr = document.exitFullscreen();
        if (pr && pr.catch) pr.catch(function() {});
      }
    } catch (err) {}
    if (wasActive) tvResizeViews();
  };

  window.hrDashTvIsActive = function() { return tvState.active; };

  window.hrDashRefresh = function(notify) {
    var pCore = (typeof loadHrData === 'function') ? loadHrData(false) : Promise.resolve();
    var pDash = loadDashboardData(true, false);
    return Promise.all([pCore, pDash]).then(function() {
      renderAllDashboard();
      if (notify !== false && typeof window.hrToast === 'function') {
        window.hrToast('Data Dashboard Command Center diperbarui', 'success');
      }
    });
  };

  window.hrDashOnDataLoaded = function(force) {
    if (!isDashboardVisible()) {
      // Invalidate cache if forced so next visit to Dashboard reloads cleanly
      if (force) dashState.loadedAt = 0;
      return;
    }
    loadDashboardData(!!force, false);
  };

  window.hrDashOnPageOpen = function() {
    if (typeof activeCompany === 'undefined' || !activeCompany) return;
    loadDashboardData(false, false);
  };

  // Sinkronisasi warna grafik Chart.js & basemap Leaflet otomatis saat Dark Mode berubah (tanpa reload)
  window.addEventListener('hr:theme-changed', function() {
    if (!dashState.computed || !isDashboardVisible()) return;
    if (typeof window.Chart !== 'undefined') {
      renderTrendChart(dashState.computed);
      renderCompositionChart(dashState.computed);
      renderLocationChart(dashState.computed);
    }
    if (typeof window.L !== 'undefined' && dashMap.instance) {
      syncGeoMapTileLayer();
      renderGeoMap(dashState.computed);
    }
  });
})();
