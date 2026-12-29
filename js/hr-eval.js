// ===== MODUL PENILAIAN TENAGA OUTSOURCING (OS) & KORLAP V2 — ADMIN / HR =====
(function() {
  var FREQ_LABELS = {
    BIWEEKLY: '2 Mingguan',
    MONTHLY: 'Bulanan',
    QUARTERLY: 'Triwulanan',
    CUSTOM: 'Custom'
  };

  var CRITERIA_ROLES = [
    { key: 'korlap_to_os', label: 'Korlap → OS', desc: 'Indikator teknis harian yang dinilai Korlap untuk anggota OS binaannya.' },
    { key: 'pejabat_to_os', label: 'Pejabat → OS', desc: 'Indikator makro layanan yang dinilai Pejabat Lokasi untuk tenaga OS.' },
    { key: 'pejabat_to_korlap', label: 'Pejabat → Korlap', desc: 'Indikator supervisi & koordinasi yang dinilai Pejabat Lokasi khusus untuk Korlap.' },
    { key: 'os_to_korlap', label: 'Anggota → Korlap (Anonim)', desc: 'Indikator upward feedback anonim dari anggota OS terhadap Korlap-nya.' }
  ];

  var INCIDENT_META = {
    KOMPLAIN_KLIEN: { label: 'Komplain Klien', cls: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200/70 dark:border-rose-500/20' },
    TEGURAN: { label: 'Teguran', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border-amber-200/70 dark:border-amber-500/20' },
    SP: { label: 'Surat Peringatan (SP)', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-500/25 dark:text-rose-200 border-rose-300 dark:border-rose-500/30' },
    APRESIASI: { label: 'Apresiasi', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200/70 dark:border-emerald-500/20' },
    LAINNYA: { label: 'Lainnya', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700' }
  };

  var evalCache = {
    loadedCompanyId: null,
    periods: [],
    selectedPeriodId: '',
    loadedPeriodId: '',
    activeSubTab: 'ringkasan', // ringkasan | korlap | pejabat | insiden | saran | indikator
    activeCriteriaRole: 'korlap_to_os',
    criteria: [],
    korlapMembers: [],
    evaluations: [],
    adjustments: [],
    tokens: [],
    incidents: [],
    publicFeedback: [],
    periodAttendance: [],
    snapshots: [],
    filters: { q: '', loc: '', role: 'ALL', cond: 'ALL' },
    incFilter: { empId: '', cat: '' },
    fbFilter: { loc: '', status: 'ALL' },
    memberModal: { korlapId: null, selectedSet: {} },
    periodHolidaysDraft: []
  };

  // ===== HELPER MATEMATIKA & FORMAT =====
  // Snapshot berasal dari JSONB. Abaikan struktur asing sebelum membuat tabel maupun cetakan.
  function finiteMetric(value, fallback = null) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return fallback;
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function evalMetadata(snapshot) {
    const record = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    const att = record(snapshot.attendance_meta);
    const incidents = record(snapshot.incident_summary);
    const weights = record(snapshot.weights_used);
    const attMeta = {
      workPattern: ['SHIFT','5_HARI','6_HARI'].includes(att.workPattern) ? att.workPattern : '',
      isProRata: att.isProRata === true,
      calcEndDate: typeof att.calcEndDate === 'string' && /^\d{4}-\d\d-\d\d$/.test(att.calcEndDate) ? att.calcEndDate : ''
    };
    for (const key of ['hadir','dl','izin','cuti','sakit','terlambat','alpa','lupa','piketLembur','targetDays','fullTargetDays','targetShiftDays','totalRecords']) {
      const n = finiteMetric(att[key]);
      attMeta[key] = Number.isSafeInteger(n) && n >= 0 ? n : null;
    }
    const incSummary = {};
    for (const key of ['total','komplain','sp','teguran','apresiasi','lainnya']) {
      const n = finiteMetric(incidents[key]);
      incSummary[key] = Number.isSafeInteger(n) && n >= 0 ? n : 0;
    }
    const components = {};
    const raw = record(weights.components);
    for (const key of ['presensi','korlap','kepatuhan','pejabat','feedback_anggota','hrd']) {
      const c = raw[key];
      if (!c || c !== record(c)) continue;
      components[key] = {
        nominal: finiteMetric(c.nominal, 0), effective_pct: finiteMetric(c.effective_pct, 0),
        score: finiteMetric(c.score), used: c.used === true, excluded: c.excluded === true,
        exclude_reason: c.exclude_reason === 'SHIFT' ? 'SHIFT' : ''
      };
    }
    return { attMeta, incSummary, weightsUsed: { components },
      baseScore: finiteMetric(weights.base_score, finiteMetric(snapshot.final_score)) };
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function formatSigned(val) {
    var n = round2(Number(val) || 0);
    if (n > 0) return '+' + n.toFixed(2);
    if (n < 0) return n.toFixed(2);
    return '0.00';
  }

  function slugifyCode(label) {
    var base = String(label || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32);
    return base || ('ind_' + Math.random().toString(36).slice(2, 7));
  }

  function formatCriteriaLabel(code, snapshotArr) {
    if (Array.isArray(snapshotArr)) {
      var found = snapshotArr.find(function(c) { return c.code === code; });
      if (found && found.label) return found.label;
    }
    var fromDb = evalCache.criteria.find(function(c) { return c.code === code; });
    if (fromDb && fromDb.label) return fromDb.label;
    return String(code || '').replace(/_/g, ' ').replace(/\b\w/g, function(ch) { return ch.toUpperCase(); });
  }

  function formatScoresInline(ev) {
    if (!ev || !ev.scores) return '';
    var snap = Array.isArray(ev.criteria_snapshot) ? ev.criteria_snapshot : null;
    var keys = snap && snap.length
      ? snap.map(function(c) { return c.code; }).filter(function(k) { return ev.scores[k] !== undefined; })
      : Object.keys(ev.scores);
    return keys.map(function(k) {
      return escapeHtml(formatCriteriaLabel(k, snap)) + ': <b>' + escapeHtml(ev.scores[k]) + '</b>';
    }).join(' • ');
  }

  function getPeriodHolidays(period) {
    if (!period || !Array.isArray(period.holidays)) return [];
    return period.holidays.filter(function(d) { return /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')); }).slice().sort();
  }

  window.getEvalPeriodHolidaysForMonth = function(ym) {
    if (!ym || !evalCache || !Array.isArray(evalCache.periods)) return [];
    var set = {};
    evalCache.periods.forEach(function(p) {
      getPeriodHolidays(p).forEach(function(h) {
        if (h.indexOf(ym) === 0) set[h] = true;
      });
    });
    return Object.keys(set).sort();
  };

  function countCalendarDays(startYmd, endYmd) {
    if (!startYmd || !endYmd || endYmd < startYmd) return 0;
    var s = startYmd.split('-'), e = endYmd.split('-');
    var d1 = Date.UTC(parseInt(s[0], 10), parseInt(s[1], 10) - 1, parseInt(s[2], 10));
    var d2 = Date.UTC(parseInt(e[0], 10), parseInt(e[1], 10) - 1, parseInt(e[2], 10));
    return Math.max(0, Math.round((d2 - d1) / 86400000) + 1);
  }

  function countWorkDays(startYmd, endYmd, pattern, holidaysArr) {
    if (!startYmd || !endYmd || endYmd < startYmd) return 0;
    var holMap = {};
    (Array.isArray(holidaysArr) ? holidaysArr : []).forEach(function(h) {
      if (h) holMap[String(h).slice(0, 10)] = true;
    });
    var count = 0;
    var cur = startYmd;
    var guard = 0;
    while (cur <= endYmd && guard < 400) {
      if (isWorkday(cur, pattern, holMap)) count++;
      cur = addDaysStr(cur, 1);
      guard++;
    }
    return count;
  }

  function countWorkDaysMonSat(startYmd, endYmd) {
    return Math.max(1, countWorkDays(startYmd, endYmd, '6_HARI', []));
  }

  function getSelectedPeriod() {
    return evalCache.periods.find(function(p) { return p.id === evalCache.selectedPeriodId; }) || null;
  }

  function isPeriodScoped(period) {
    return !!(period && Array.isArray(period.target_location_ids) && period.target_location_ids.length > 0);
  }

  function periodIncludesLocation(period, locationId) {
    if (!isPeriodScoped(period)) return true;
    return !!locationId && period.target_location_ids.indexOf(locationId) !== -1;
  }

  function getPeriodLocations(period) {
    var locs = hrCache.locations || [];
    if (!isPeriodScoped(period)) return locs;
    return locs.filter(function(l) { return period.target_location_ids.indexOf(l.id) !== -1; });
  }

  function getPeriodTargetLocNames(period) {
    if (!isPeriodScoped(period)) return [];
    return period.target_location_ids.map(function(id) {
      var l = getLocById(id);
      return l ? l.nama_lokasi : id;
    });
  }

  function getPeriodScopeBadgeHtml(period) {
    if (!isPeriodScoped(period)) {
      return '<span class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700 whitespace-nowrap">📍 Semua Lokasi</span>';
    }
    var names = getPeriodTargetLocNames(period);
    var label = names.length === 1
      ? ('📍 ' + names[0])
      : ('📍 ' + names.length + ' Lokasi');
    return '<span title="Cakupan lokasi: ' + escapeHtml(names.join(', ')) + '" class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/15 dark:text-blue-300 border border-blue-200/80 dark:border-blue-500/30 whitespace-nowrap">' + escapeHtml(label) + '</span>';
  }

  function getActiveEvaluatableEmployees(period) {
    return (hrCache.employees || []).filter(function(e) {
      if (e.status_kerja !== 'AKTIF' || (e.kategori !== 'OS' && !e.is_korlap)) return false;
      if (period && !periodIncludesLocation(period, e.location_id)) return false;
      return true;
    });
  }

  function getActiveKorlaps() {
    return (hrCache.employees || []).filter(function(e) {
      return e.status_kerja === 'AKTIF' && !!e.is_korlap;
    });
  }

  function getScopedKorlaps(period, compMap) {
    var all = getActiveKorlaps();
    if (!isPeriodScoped(period)) return all;
    return all.filter(function(k) {
      if (periodIncludesLocation(period, k.location_id)) return true;
      return !!(compMap && compMap[k.id] && compMap[k.id].totalMembers > 0);
    });
  }

  function getMemberKorlapsMap() {
    var map = {};
    evalCache.korlapMembers.forEach(function(km) {
      if (!map[km.member_id]) map[km.member_id] = [];
      map[km.member_id].push(km.korlap_id);
    });
    return map;
  }

  function getKorlapMembersMap() {
    var map = {};
    evalCache.korlapMembers.forEach(function(km) {
      if (!map[km.korlap_id]) map[km.korlap_id] = [];
      map[km.korlap_id].push(km.member_id);
    });
    return map;
  }

  function getUnassignedActiveOS(period) {
    var mMap = getMemberKorlapsMap();
    return (hrCache.employees || []).filter(function(e) {
      if (e.status_kerja !== 'AKTIF' || e.kategori !== 'OS' || e.is_korlap) return false;
      if (mMap[e.id] && mMap[e.id].length > 0) return false;
      if (period && !periodIncludesLocation(period, e.location_id)) return false;
      return true;
    });
  }

  function getEmpById(id) {
    return (hrCache.employees || []).find(function(e) { return e.id === id; }) || null;
  }

  function getLocById(id) {
    return (hrCache.locations || []).find(function(l) { return l.id === id; }) || null;
  }

  function getEmpLocName(e) {
    if (!e) return '-';
    if (e.hris_locations && e.hris_locations.nama_lokasi) return e.hris_locations.nama_lokasi;
    var l = getLocById(e.location_id);
    return l ? l.nama_lokasi : '-';
  }

  function formatDateTimeWIB(iso) {
    if (!iso) return '-';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' }) +
      ' ' + d.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
  }

  function scoreColorCls(sc, provisional) {
    if (provisional) return 'text-slate-700 dark:text-slate-200';
    if (sc === null || sc === undefined || isNaN(sc)) return 'text-slate-400';
    if (sc >= 4.0) return 'text-emerald-600 dark:text-emerald-400';
    if (sc >= 3.0) return 'text-[#1D5BD6] dark:text-blue-400';
    if (sc >= 2.5) return 'text-amber-600 dark:text-amber-400';
    return 'text-rose-600 dark:text-rose-400';
  }

  function scorePredicate(sc) {
    if (sc === null || sc === undefined || isNaN(sc)) return '-';
    if (sc >= 4.0) return 'Sangat Baik';
    if (sc >= 3.0) return 'Baik';
    if (sc >= 2.5) return 'Cukup';
    return 'Kurang';
  }

  function recommendationLabel(rec) {
    if (rec === 'SANGAT_BAIK') return 'Sangat Baik — Pertahankan';
    if (rec === 'BAIK' || rec === 'PERTAHANKAN') return 'Baik — Pertahankan';
    if (rec === 'PEMBINAAN' || rec === 'PEMBINAAN_SP') return 'Perlu Pembinaan';
    if (rec === 'EVALUASI_KONTRAK') return 'Evaluasi Kontrak / SP';
    return 'Menunggu Data';
  }

  function badgeRecommendation(r) {
    var rec = r.recommendation;
    var lbl = r.isPartialOpen ? r.progressLabel : recommendationLabel(rec);
    if (r.isPartialOpen || rec === 'DATA_BELUM_LENGKAP') {
      return '<span class="inline-flex tabular-nums whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">' + escapeHtml(lbl) + '</span>' +
        (r.isPartialOpen ? '<div class="mt-1 text-[11px] text-slate-600 dark:text-slate-300">' + escapeHtml(r.liveStatusLabel) + '</div>' : '');
    }
    if (rec === 'SANGAT_BAIK') {
      return '<span class="inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/20">' + escapeHtml(lbl) + '</span>';
    }
    if (rec === 'BAIK' || rec === 'PERTAHANKAN') {
      return '<span class="inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/15 dark:text-blue-300 border border-blue-200/70 dark:border-blue-500/20">' + escapeHtml(lbl) + '</span>';
    }
    if (rec === 'PEMBINAAN' || rec === 'PEMBINAAN_SP') {
      return '<span class="inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border border-amber-200/70 dark:border-amber-500/20">' + escapeHtml(lbl) + '</span>';
    }
    if (rec === 'EVALUASI_KONTRAK') {
      return '<span class="inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border border-rose-200/70 dark:border-rose-500/20">' + escapeHtml(lbl) + '</span>';
    }
    return '<span class="inline-flex items-center whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">Menunggu Data</span>';
  }

  function recommendationPrintCls(rec, isPartialOpen) {
    if (isPartialOpen || rec === 'DATA_BELUM_LENGKAP') return 'b-neutral';
    if (rec === 'SANGAT_BAIK') return 'b-ok';
    if (rec === 'BAIK' || rec === 'PERTAHANKAN') return 'b-info';
    if (rec === 'PEMBINAAN' || rec === 'PEMBINAAN_SP') return 'b-warn';
    if (rec === 'EVALUASI_KONTRAK') return 'b-bad';
    return 'b-neutral';
  }

  function followUpActionLabel(rec, isPartialOpen, finalScore) {
    if (rec === 'DATA_BELUM_LENGKAP' || finalScore === null || finalScore === undefined || isNaN(finalScore)) {
      return 'Menunggu Data';
    }
    if (isPartialOpen) return 'Estimasi (Belum Final)';
    if (rec === 'SANGAT_BAIK' || rec === 'BAIK' || rec === 'PERTAHANKAN') return 'Pertahankan';
    if (rec === 'PEMBINAAN' || rec === 'PEMBINAAN_SP') return 'Pembinaan';
    if (rec === 'EVALUASI_KONTRAK') return 'Evaluasi Kontrak / SP';
    return 'Menunggu Data';
  }

  // ===== KALKULASI RUMUS DINAMIS V2.4: PRESENSI ADIL (5/6 HARI + PIKET/LEMBUR + SHIFT 30% + CUTI/SAKIT NETRAL + PENALTI ALPA) =====
  function computeAttendanceByEmp(period, forceFinalize) {
    var byEmp = {};
    if (!period) {
      return {
        byEmp: byEmp,
        targetDaysByPattern: { '5_HARI': 0, '6_HARI': 0, SHIFT: null },
        fullTargetByPattern: { '5_HARI': 0, '6_HARI': 0, SHIFT: null },
        targetDays: 1,
        calcEndDate: null,
        isProRata: false,
        periodStarted: false,
        isOpenBeforeCutoff: true,
        anyAttInPeriod: false
      };
    }

    var emp24 = {};
    var empPatternMap = {};
    var empTargetShiftMap = {};
    (hrCache.employees || []).forEach(function(e) {
      emp24[e.id] = !!e.is_shift_24h;
      empPatternMap[e.id] = getEmployeeWorkPattern(e);
      var ts = (e.target_shift_days !== null && e.target_shift_days !== undefined && Number(e.target_shift_days) > 0)
        ? Math.round(Number(e.target_shift_days))
        : null;
      empTargetShiftMap[e.id] = ts;
    });

    var holidays = getPeriodHolidays(period).concat(
      window.hrGetCompanyNationalHolidays?.(period.start_date, period.end_date) || []
    );
    var holMap = {};
    holidays.forEach(function(h) { holMap[h] = true; });

    var today = getTodayWIB();
    var isFullPeriod = (period.status === 'finalized') || !!forceFinalize || (today >= period.end_date);
    var periodStarted = isFullPeriod ? true : (today >= period.start_date);
    var calcEndDate = isFullPeriod ? period.end_date : today;
    var isProRata = !isFullPeriod && periodStarted && (calcEndDate < period.end_date);
    var isOpenBeforeCutoff = (period.status === 'open') && !forceFinalize && (!period.cut_off_date || today <= period.cut_off_date);

    var manualTarget = (period.target_work_days !== null && period.target_work_days !== undefined && Number(period.target_work_days) > 0)
      ? Math.round(Number(period.target_work_days))
      : null;

    var fullAuto5 = countWorkDays(period.start_date, period.end_date, '5_HARI', holidays);
    var fullAuto6 = countWorkDays(period.start_date, period.end_date, '6_HARI', holidays);
    var elapsedAuto5 = periodStarted ? countWorkDays(period.start_date, calcEndDate, '5_HARI', holidays) : 0;
    var elapsedAuto6 = periodStarted ? countWorkDays(period.start_date, calcEndDate, '6_HARI', holidays) : 0;

    var fullTarget5 = manualTarget !== null ? manualTarget : fullAuto5;
    var fullTarget6 = manualTarget !== null ? manualTarget : fullAuto6;
    var effTarget5 = !periodStarted ? 0 : (isFullPeriod ? fullTarget5 : (manualTarget !== null ? Math.min(manualTarget, elapsedAuto5) : elapsedAuto5));
    var effTarget6 = !periodStarted ? 0 : (isFullPeriod ? fullTarget6 : (manualTarget !== null ? Math.min(manualTarget, elapsedAuto6) : elapsedAuto6));

    var totalCalDays = Math.max(1, countCalendarDays(period.start_date, period.end_date));
    var elapsedCalDays = periodStarted ? Math.max(1, countCalendarDays(period.start_date, calcEndDate)) : 0;

    var targetDaysByPattern = { '5_HARI': effTarget5, '6_HARI': effTarget6, SHIFT: null };
    var fullTargetByPattern = { '5_HARI': fullTarget5, '6_HARI': fullTarget6, SHIFT: null };

    evalCache.periodAttendance.forEach(function(a) {
      if (!isFullPeriod && a.tanggal && calcEndDate && a.tanggal > calcEndDate) return;
      var wp = empPatternMap[a.employee_id] || '5_HARI';
      if (!byEmp[a.employee_id]) {
        byEmp[a.employee_id] = {
          hadir: 0, dl: 0, izin: 0, cuti: 0, sakit: 0,
          terlambat: 0, alpaExplicit: 0, alpa: 0, lupa: 0,
          piketLembur: 0, totalRecords: 0,
          workPattern: wp, isProRata: isProRata, calcEndDate: calcEndDate
        };
      }
      var m = byEmp[a.employee_id];
      m.totalRecords++;
      var st = String(a.status || '').toUpperCase();

      // Cek apakah absen jatuh di akhir pekan / tanggal merah (piket / lembur)
      var isOffDay = wp !== 'SHIFT' && !isWorkday(a.tanggal, wp, holMap);

      if (st === 'DINAS_LUAR') {
        m.dl++;
        if (isOffDay) m.piketLembur++;
      } else if (st === 'IZIN') {
        m.izin++;
      } else if (st === 'CUTI') {
        m.cuti++;
      } else if (st === 'SAKIT') {
        m.sakit++;
      } else if (st === 'ALPHA' || st === 'ALPA') {
        if (!isOffDay && wp !== 'SHIFT') m.alpaExplicit++;
      } else if (st === 'HADIR' || st === 'TERLAMBAT') {
        m.hadir++;
        if (isOffDay) m.piketLembur++;
        // Pola SHIFT (Security / jadwal dinamis) tidak dihitung keterlambatannya
        if (st === 'TERLAMBAT' && !isOffDay && wp !== 'SHIFT') m.terlambat++;
      }
      if (isLupaPulang(a, emp24[a.employee_id])) m.lupa++;
    });

    Object.keys(byEmp).forEach(function(empId) {
      var m = byEmp[empId];
      var wp = m.workPattern || empPatternMap[empId] || '5_HARI';
      m.workPattern = wp;
      m.isProRata = isProRata;
      m.calcEndDate = calcEndDate;

      // ===== ATURAN POLA SHIFT (SATPAM / 24 JAM — TETAP MASUK BOBOT PRESENSI 30% / 25%, TANPA TERLAMBAT) =====
      if (wp === 'SHIFT') {
        var ts = empTargetShiftMap[empId] || null;
        var shiftHadir = m.hadir + m.dl;
        m.terlambat = 0;
        m.alpa = 0;
        m.targetShiftDays = ts;
        m.fullTargetDays = ts;

        if (!periodStarted) {
          m.targetDays = ts;
          m.score = null;
          return;
        }

        if (ts !== null && ts > 0) {
          var effShiftTarget = isFullPeriod
            ? ts
            : Math.max(1, Math.round(ts * (elapsedCalDays / totalCalDays)));
          var adjShiftTarget = Math.max(1, effShiftTarget - (m.cuti + m.sakit));
          m.targetDays = adjShiftTarget;

          if (shiftHadir === 0 && (m.cuti + m.sakit + m.izin) === 0) {
            m.score = isOpenBeforeCutoff ? null : 1.00;
            return;
          }
          if ((m.cuti + m.sakit) >= effShiftTarget) {
            var penShiftNeut = Math.min(1.0, m.lupa * 0.15);
            m.score = round2(clamp(5.0 - penShiftNeut, 1.0, 5.0));
            return;
          }
          var shiftEff = shiftHadir + (m.izin * 0.5);
          var shiftRatio = clamp(shiftEff / adjShiftTarget, 0, 1);
          var shiftPen = Math.min(1.0, m.lupa * 0.15);
          m.score = round2(clamp(1 + (4 * shiftRatio) - shiftPen, 1.0, 5.0));
        } else {
          // target_shift_days kosong -> fleksibel: >=1 hadir mulai dari 5.00 - (0.25 * lupa)
          m.targetDays = null;
          if (shiftHadir >= 1) {
            m.score = round2(clamp(5.00 - (m.lupa * 0.25), 1.0, 5.0));
          } else if ((m.cuti + m.sakit) >= 1) {
            m.score = 5.00;
          } else {
            m.score = isOpenBeforeCutoff ? null : 1.00;
          }
        }
        return;
      }

      // ===== ATURAN POLA 5 HARI / 6 HARI =====
      var rawTarget = targetDaysByPattern[wp] || 0;
      m.fullTargetDays = fullTargetByPattern[wp] || 0;

      if (!periodStarted) {
        m.targetDays = rawTarget;
        m.alpa = 0;
        m.score = null;
        return;
      }

      // Cuti & Sakit disetujui bersifat NETRAL (kurangi dari target efektif, minimal 1)
      var neutralDays = m.cuti + m.sakit;
      var remainingTarget = rawTarget - neutralDays;
      var adjustedTarget = Math.max(1, remainingTarget);
      m.targetDays = rawTarget > 0 ? adjustedTarget : 0;

      // Dinas Luar (DL) = 1.0 hadir penuh; Izin pribadi = 0.5 hadir; Alpa = 0 + penalti -0.30/hari
      var presentAndDl = m.hadir + m.dl;
      var lupaPen = Math.min(1.0, m.lupa * 0.15);

      if (rawTarget <= 0) {
        // Periode baru di hari libur/akhir pekan: tidak ada target wajib dulu
        m.alpa = m.alpaExplicit;
        if (presentAndDl <= 0 && m.izin <= 0 && m.alpaExplicit <= 0) {
          m.score = null;
          return;
        }
        m.score = round2(clamp(5.0 - (m.alpa * 0.30) - lupaPen, 1.0, 5.0));
        return;
      }

      if (remainingTarget <= 0 && m.alpaExplicit === 0) {
        // Seluruh hari kerja periode tertutupi oleh Cuti/Sakit disetujui (netral)
        m.alpa = 0;
        m.score = round2(clamp(5.0 - lupaPen, 1.0, 5.0));
        return;
      }

      var accounted = presentAndDl + m.izin;
      m.alpa = Math.max(m.alpaExplicit, Math.max(0, adjustedTarget - accounted));
      var effPresence = presentAndDl + (m.izin * 0.5);
      var ratio = clamp(effPresence / adjustedTarget, 0, 1);
      var alpaPen = m.alpa * 0.30;
      m.score = round2(clamp(1 + (4 * ratio) - alpaPen - lupaPen, 1.0, 5.0));
    });

    return {
      byEmp: byEmp,
      targetDaysByPattern: targetDaysByPattern,
      fullTargetByPattern: fullTargetByPattern,
      targetDays: effTarget5 || fullTarget5 || 1,
      calcEndDate: calcEndDate,
      isProRata: isProRata,
      periodStarted: periodStarted,
      isOpenBeforeCutoff: isOpenBeforeCutoff,
      anyAttInPeriod: evalCache.periodAttendance.length > 0
    };
  }

  function computeKorlapComplianceMap(period, forceFinalize) {
    var result = {};
    if (!period) return result;
    var kmMap = getKorlapMembersMap();
    var activeEmpMap = {};
    (hrCache.employees || []).forEach(function(e) { if (e.status_kerja === 'AKTIF') activeEmpMap[e.id] = e; });

    var korlapEvalsByEvaluator = {};
    evalCache.evaluations.forEach(function(ev) {
      if (ev.evaluator_type !== 'KORLAP' || !ev.evaluator_employee_id) return;
      if (!korlapEvalsByEvaluator[ev.evaluator_employee_id]) korlapEvalsByEvaluator[ev.evaluator_employee_id] = {};
      korlapEvalsByEvaluator[ev.evaluator_employee_id][ev.employee_id] = ev;
    });

    var today = getTodayWIB();
    var isOpen = period.status === 'open' && !forceFinalize;
    var pastCutOff = period.cut_off_date ? (today > period.cut_off_date) : false;

    getActiveKorlaps().forEach(function(k) {
      var memberIds = (kmMap[k.id] || []).filter(function(mid) {
        return !!activeEmpMap[mid] && mid !== k.id && periodIncludesLocation(period, activeEmpMap[mid].location_id);
      });
      var total = memberIds.length;
      var evMap = korlapEvalsByEvaluator[k.id] || {};
      var done = 0, onTime = 0, late = 0;
      memberIds.forEach(function(mid) {
        var ev = evMap[mid];
        if (ev) {
          done++;
          if (ev.is_late) late++;
          else onTime++;
        }
      });
      var pending = Math.max(0, total - done);
      var score = null;
      var statusLabel = 'Tanpa Anggota';
      var isWaiting = false;
      if (total > 0) {
        if (done === 0 && isOpen && !pastCutOff) {
          // Belum melewati cut-off & periode masih open: jangan beri skor 1.00 dulu
          score = null;
          statusLabel = 'Menunggu (0/' + total + ')';
          isWaiting = true;
        } else {
          var compRatio = done / total;
          var onTimeRatio = done > 0 ? (onTime / done) : 0;
          score = round2(clamp(1 + 4 * (0.7 * compRatio + 0.3 * compRatio * onTimeRatio), 1.0, 5.0));
          if (pending === 0 && late === 0) statusLabel = 'Tepat Waktu';
          else if (pending === 0 && late > 0) statusLabel = 'Selesai (Terlambat)';
          else if (pastCutOff || !isOpen) statusLabel = 'Terlambat (' + done + '/' + total + ')';
          else statusLabel = 'Proses (' + done + '/' + total + ')';
        }
      }
      result[k.id] = {
        totalMembers: total,
        doneCount: done,
        onTimeCount: onTime,
        lateCount: late,
        pendingCount: pending,
        score: score,
        statusLabel: statusLabel,
        isWaiting: isWaiting
      };
    });
    return result;
  }

  function computeIncidentSummary(empId, period) {
    var list = evalCache.incidents.filter(function(inc) {
      if (inc.employee_id !== empId) return false;
      if (!period) return true;
      return inc.incident_date >= period.start_date && inc.incident_date <= period.end_date;
    });
    var sum = { total: list.length, komplain: 0, teguran: 0, sp: 0, apresiasi: 0, lainnya: 0 };
    list.forEach(function(inc) {
      if (inc.category === 'KOMPLAIN_KLIEN') sum.komplain++;
      else if (inc.category === 'TEGURAN') sum.teguran++;
      else if (inc.category === 'SP') sum.sp++;
      else if (inc.category === 'APRESIASI') sum.apresiasi++;
      else sum.lainnya++;
    });
    return sum;
  }

  function computeTrendForEmp(empId, currentPeriodId) {
    var periodDateMap = {};
    evalCache.periods.forEach(function(p) { periodDateMap[p.id] = p.end_date || p.start_date || ''; });

    var snaps = evalCache.snapshots
      .filter(function(s) { return s.employee_id === empId && s.final_score !== null && s.final_score !== undefined; })
      .sort(function(a, b) {
        var da = periodDateMap[a.period_id] || a.finalized_at || '';
        var db = periodDateMap[b.period_id] || b.finalized_at || '';
        return da < db ? -1 : (da > db ? 1 : 0);
      });

    var last3 = snaps.slice(-3);
    if (last3.length < 2) {
      return {
        direction: 'NONE',
        label: last3.length === 1 ? '1 Periode' : 'Baru',
        scores: last3.map(function(s) { return Number(s.final_score); }),
        delta: 0
      };
    }
    var prev = Number(last3[last3.length - 2].final_score);
    var curr = Number(last3[last3.length - 1].final_score);
    var delta = round2(curr - prev);
    var dir = 'STABIL', lbl = '→ Stabil';
    if (delta >= 0.2) { dir = 'NAIK'; lbl = '↗ Naik'; }
    else if (delta <= -0.2) { dir = 'TURUN'; lbl = '↘ Turun'; }
    return {
      direction: dir,
      label: lbl,
      scores: last3.map(function(s) { return Number(s.final_score); }),
      delta: delta,
      includesCurrent: last3.some(function(s) { return s.period_id === currentPeriodId; })
    };
  }

  function computeRecommendation(finalScore, incSummary, trend) {
    if (finalScore === null || finalScore === undefined || isNaN(finalScore)) return 'DATA_BELUM_LENGKAP';
    if (finalScore < 2.50) return 'EVALUASI_KONTRAK';
    if (incSummary && incSummary.sp >= 2) return 'EVALUASI_KONTRAK';
    if (incSummary && (incSummary.sp >= 1 || incSummary.komplain >= 2)) return 'PEMBINAAN';
    if (finalScore < 3.00) return 'PEMBINAAN';
    if (trend && trend.direction === 'TURUN' && trend.delta <= -0.6) return 'PEMBINAAN';
    if (finalScore >= 4.00) return 'SANGAT_BAIK';
    return 'BAIK';
  }

  // Rumus normalisasi dinamis V2 + HR Adjustment opsional (clamp 1.00 - 5.00)
  function computeDynamicWeightedScore(components, hrAdjustment) {
    var weightedSum = 0;
    var activeWeightSum = 0;
    var weightsUsed = { effective_total: 0, nominal_total: 0, components: {} };
    var filledCount = 0;
    var applicableTotal = 0;
    var missingLabels = [];

    components.forEach(function(c) {
      if (c.excluded) {
        weightsUsed.components[c.key] = { nominal: c.weight, score: null, used: false, excluded: true, exclude_reason: c.excludeReason || null };
        return;
      }
      applicableTotal++;
      weightsUsed.nominal_total += c.weight;
      var hasVal = (c.score !== null && c.score !== undefined && !isNaN(c.score));
      if (hasVal) {
        weightedSum += Number(c.score) * c.weight;
        activeWeightSum += c.weight;
        filledCount++;
        weightsUsed.components[c.key] = { nominal: c.weight, score: round2(Number(c.score)), used: true, excluded: false };
      } else {
        weightsUsed.components[c.key] = { nominal: c.weight, score: null, used: false, excluded: false };
        missingLabels.push(c.shortLabel);
      }
    });

    weightsUsed.effective_total = activeWeightSum;
    Object.keys(weightsUsed.components).forEach(function(k) {
      var item = weightsUsed.components[k];
      item.effective_pct = (item.used && activeWeightSum > 0) ? round2((item.nominal / activeWeightSum) * 100) : 0;
    });

    var baseScore = activeWeightSum > 0 ? round2(weightedSum / activeWeightSum) : null;
    var adj = round2(Number(hrAdjustment) || 0);
    var finalScore = baseScore !== null ? round2(clamp(baseScore + adj, 1.00, 5.00)) : null;

    weightsUsed.base_score = baseScore;
    weightsUsed.hr_adjustment = adj;

    var totalComp = applicableTotal;
    var completenessLabel = '';
    if (totalComp > 0 && filledCount === totalComp) {
      completenessLabel = 'Lengkap (' + filledCount + '/' + totalComp + ')';
    } else if (filledCount === 0) {
      completenessLabel = 'Belum Ada Data (0/' + totalComp + ')';
    } else {
      completenessLabel = 'Parsial (Tanpa ' + missingLabels.join(' & ') + ')';
    }

    return {
      baseScore: baseScore,
      finalScore: finalScore,
      weightsUsed: weightsUsed,
      filledCount: filledCount,
      totalComp: totalComp,
      missingLabels: missingLabels,
      completenessLabel: completenessLabel
    };
  }

  function detectRedFlags(korlapEvals, pejabatEval, memberFbEvals, isKorlap) {
    var flags = [];
    if (!isKorlap) {
      if (korlapEvals.length >= 2) {
        var sA = Number(korlapEvals[0].avg_score);
        var sB = Number(korlapEvals[1].avg_score);
        var diffAB = round2(Math.abs(sA - sB));
        if (diffAB >= 1.5) {
          flags.push('Korlap (' + (korlapEvals[0].evaluator_name || 'A') + ': ' + sA.toFixed(2) + ') vs (' + (korlapEvals[1].evaluator_name || 'B') + ': ' + sB.toFixed(2) + ') Δ' + diffAB.toFixed(2));
        }
      }
      if (korlapEvals.length > 0 && pejabatEval) {
        var kAvg = round2(korlapEvals.reduce(function(acc, x) { return acc + Number(x.avg_score); }, 0) / korlapEvals.length);
        var pSc = Number(pejabatEval.avg_score);
        var diffKP = round2(Math.abs(kAvg - pSc));
        if (diffKP >= 1.5) {
          flags.push('Korlap (' + kAvg.toFixed(2) + ') vs Pejabat (' + pSc.toFixed(2) + ') Δ' + diffKP.toFixed(2));
        }
      }
    } else {
      // Korlap V2: Pejabat vs Feedback Anggota Anonim
      if (pejabatEval && memberFbEvals.length > 0) {
        var pVal = Number(pejabatEval.avg_score);
        var fbAvg = round2(memberFbEvals.reduce(function(acc, x) { return acc + Number(x.avg_score); }, 0) / memberFbEvals.length);
        var diffPF = round2(Math.abs(pVal - fbAvg));
        if (diffPF >= 1.5) {
          flags.push('Pejabat (' + pVal.toFixed(2) + ') vs Feedback Anggota (' + fbAvg.toFixed(2) + ') Δ' + diffPF.toFixed(2));
        }
      }
    }
    return {
      hasRedFlag: flags.length > 0,
      detail: flags.join(' | ')
    };
  }

  function buildEvaluationRows(period, opts) {
    if (!period) return [];
    var isFinal = period.status === 'finalized';
    var finalizing = !!(opts && opts.finalizing);
    var attData = computeAttendanceByEmp(period, finalizing);
    var compMap = computeKorlapComplianceMap(period, finalizing);
    var snapMap = {};
    evalCache.snapshots.forEach(function(s) {
      if (s.period_id === period.id) snapMap[s.employee_id] = s;
    });

    var adjMap = {};
    evalCache.adjustments.forEach(function(a) {
      adjMap[a.employee_id] = a;
    });

    var evalByEmp = {};
    evalCache.evaluations.forEach(function(ev) {
      if (!evalByEmp[ev.employee_id]) evalByEmp[ev.employee_id] = { korlap: [], pejabat: null, memberFb: [], hrdLegacy: null };
      if (ev.evaluator_type === 'KORLAP') evalByEmp[ev.employee_id].korlap.push(ev);
      else if (ev.evaluator_type === 'PEJABAT') evalByEmp[ev.employee_id].pejabat = ev;
      else if (ev.evaluator_type === 'OS_TO_KORLAP') evalByEmp[ev.employee_id].memberFb.push(ev);
      else if (ev.evaluator_type === 'HRD') evalByEmp[ev.employee_id].hrdLegacy = ev;
    });

    var mKorlapMap = getMemberKorlapsMap();
    var emps = getActiveEvaluatableEmployees(period);

    if (isFinal) {
      var empIdSet = {};
      emps.forEach(function(e) { empIdSet[e.id] = true; });
      evalCache.snapshots.forEach(function(s) {
        if (s.period_id === period.id && !empIdSet[s.employee_id]) {
          var found = getEmpById(s.employee_id);
          if (found) { emps.push(found); empIdSet[found.id] = true; }
        }
      });
    }

    return emps.map(function(emp) {
      var raw = evalByEmp[emp.id] || { korlap: [], pejabat: null, memberFb: [], hrdLegacy: null };
      var snap = snapMap[emp.id] || null;
      var adjRec = adjMap[emp.id] || null;
      var incSum = computeIncidentSummary(emp.id, period);
      var trend = computeTrendForEmp(emp.id, period.id);

      if (isFinal && snap) {
        const metadata = evalMetadata(snap);
        var snapAdj = finiteMetric(snap.hr_adjustment, 0);
        return {
          emp: emp,
          isKorlap: !!snap.is_korlap_snapshot,
          isFinalized: true,
          isPartialOpen: false,
          snapshot: snap,
          raw: raw,
          scorePresensi: finiteMetric(snap.score_presensi),
          scoreKorlap: finiteMetric(snap.score_korlap),
          scoreCompliance: finiteMetric(snap.score_korlap_compliance),
          scorePejabat: finiteMetric(snap.score_pejabat),
          scoreMemberFeedback: finiteMetric(snap.score_member_feedback),
          hrAdjustment: snapAdj,
          hrNote: snap.hr_note || '',
          baseScore: metadata.baseScore,
          finalScore: finiteMetric(snap.final_score),
          weightsUsed: metadata.weightsUsed,
          completenessLabel: snap.completeness_label || '-',
          liveStatusLabel: snap.completeness_label || 'Terkunci',
          hasRedFlag: !!snap.has_red_flag,
          redFlagDetail: snap.red_flag_detail || '',
          recommendation: snap.recommendation || 'DATA_BELUM_LENGKAP',
          attMeta: metadata.attMeta,
          incSummary: snap.incident_summary ? metadata.incSummary : incSum,
          trend: trend,
          assignedKorlapIds: mKorlapMap[emp.id] || [],
          complianceMeta: compMap[emp.id] || null
        };
      }

      var isKorlap = !!emp.is_korlap;
      var wp = getEmployeeWorkPattern(emp);
      var isShiftPattern = (wp === 'SHIFT');
      var empTargetShift = (emp.target_shift_days !== null && emp.target_shift_days !== undefined && Number(emp.target_shift_days) > 0)
        ? Math.round(Number(emp.target_shift_days))
        : null;
      var patTarget = isShiftPattern ? empTargetShift : ((attData.targetDaysByPattern && attData.targetDaysByPattern[wp] !== undefined) ? attData.targetDaysByPattern[wp] : attData.targetDays);
      var patFullTarget = isShiftPattern ? empTargetShift : ((attData.fullTargetByPattern && attData.fullTargetByPattern[wp] !== undefined) ? attData.fullTargetByPattern[wp] : patTarget);
      var attMeta = attData.byEmp[emp.id] || {
        hadir: 0, dl: 0, izin: 0, cuti: 0, sakit: 0, terlambat: 0,
        alpa: (!isShiftPattern && attData.periodStarted && patTarget > 0) ? patTarget : 0,
        lupa: 0, piketLembur: 0, totalRecords: 0,
        workPattern: wp, targetShiftDays: empTargetShift, targetDays: patTarget, fullTargetDays: patFullTarget,
        isProRata: attData.isProRata, calcEndDate: attData.calcEndDate,
        score: null
      };
      var scorePresensi = null;
      if (isShiftPattern) {
        // Pola SHIFT (Satpam / 24 jam): tetap masuk bobot Presensi 30% OS / 25% Korlap, tanpa hitung terlambat
        attMeta.workPattern = 'SHIFT';
        attMeta.terlambat = 0;
        attMeta.alpa = 0;
        if (attMeta.score !== null && attMeta.score !== undefined) {
          scorePresensi = attMeta.score;
        } else if (attData.periodStarted && !attData.isOpenBeforeCutoff) {
          scorePresensi = 1.00;
          attMeta.score = 1.00;
        } else {
          scorePresensi = null;
          attMeta.score = null;
        }
      } else if (attMeta.score !== null && attMeta.score !== undefined) {
        scorePresensi = attMeta.score;
      } else if (attData.periodStarted && attData.anyAttInPeriod && patTarget > 0) {
        scorePresensi = 1.00;
        attMeta.score = 1.00;
      }

      var scoreKorlap = raw.korlap.length > 0
        ? round2(raw.korlap.reduce(function(acc, x) { return acc + Number(x.avg_score); }, 0) / raw.korlap.length)
        : null;
      var scorePejabat = raw.pejabat ? Number(raw.pejabat.avg_score) : null;
      var scoreMemberFeedback = raw.memberFb.length > 0
        ? round2(raw.memberFb.reduce(function(acc, x) { return acc + Number(x.avg_score); }, 0) / raw.memberFb.length)
        : null;
      var compInfo = compMap[emp.id] || null;
      var scoreCompliance = (isKorlap && compInfo) ? compInfo.score : null;
      var korlapHasNoMembers = isKorlap && (!compInfo || compInfo.totalMembers === 0);

      var hrAdj = adjRec ? round2(Number(adjRec.adjustment_score) || 0) : 0;
      var hrNote = adjRec ? (adjRec.notes || '') : '';

      // Skema Bobot V2.4 (seluruh pola kerja — 5_HARI, 6_HARI, dan SHIFT — aktif di bobot Presensi):
      // - OS Biasa: Presensi 30% + Korlap 35% + Pejabat 35%
      // - Korlap:   Presensi 25% + Kepatuhan 25% + Pejabat 30% + Feedback Anggota 20%
      var components = isKorlap
        ? [
            { key: 'presensi', shortLabel: 'Presensi', weight: 25, score: scorePresensi },
            { key: 'kepatuhan', shortLabel: 'Kepatuhan', weight: 25, score: scoreCompliance, excluded: korlapHasNoMembers, excludeReason: korlapHasNoMembers ? 'NO_MEMBERS' : null },
            { key: 'pejabat', shortLabel: 'Pejabat', weight: 30, score: scorePejabat },
            { key: 'feedback_anggota', shortLabel: 'Feedback Anggota', weight: 20, score: scoreMemberFeedback, excluded: korlapHasNoMembers && scoreMemberFeedback === null, excludeReason: (korlapHasNoMembers && scoreMemberFeedback === null) ? 'NO_MEMBERS' : null }
          ]
        : [
            { key: 'presensi', shortLabel: 'Presensi', weight: 30, score: scorePresensi },
            { key: 'korlap', shortLabel: 'Korlap', weight: 35, score: scoreKorlap },
            { key: 'pejabat', shortLabel: 'Pejabat', weight: 35, score: scorePejabat }
          ];

      var calc = computeDynamicWeightedScore(components, hrAdj);
      var rf = detectRedFlags(raw.korlap, raw.pejabat, raw.memberFb, isKorlap);

      var liveStatusLabel = calc.missingLabels.length === 0
        ? ('Siap Finalisasi (' + calc.filledCount + '/' + calc.totalComp + ')')
        : ('Menunggu ' + calc.missingLabels.join(', '));

      var isPartialOpen = !isFinal && !finalizing && calc.missingLabels.length > 0;
      var rec = computeRecommendation(calc.finalScore, incSum, trend);

      return {
        emp: emp,
        isKorlap: isKorlap,
        isFinalized: false,
        isPartialOpen: isPartialOpen,
        progressLabel: 'Belum Lengkap (' + calc.filledCount + '/' + calc.totalComp + ' Komponen)',
        snapshot: null,
        raw: raw,
        scorePresensi: scorePresensi,
        scoreKorlap: scoreKorlap,
        scoreCompliance: scoreCompliance,
        scorePejabat: scorePejabat,
        scoreMemberFeedback: scoreMemberFeedback,
        hrAdjustment: hrAdj,
        hrNote: hrNote,
        baseScore: calc.baseScore,
        finalScore: calc.finalScore,
        weightsUsed: calc.weightsUsed,
        completenessLabel: calc.completenessLabel,
        liveStatusLabel: liveStatusLabel,
        hasRedFlag: rf.hasRedFlag,
        redFlagDetail: rf.detail,
        recommendation: rec,
        attMeta: attMeta,
        incSummary: incSum,
        trend: trend,
        assignedKorlapIds: mKorlapMap[emp.id] || [],
        complianceMeta: compInfo
      };
    });
  }

  // ===== LOAD DATA DARI SUPABASE =====
  var evalVersion = 0, detailVersion = 0;

  function loadEvalData(silent) {
    if (!activeCompany || !window.hrCanAccess('eval')) return Promise.resolve();
    var cid = activeCompany.id;
    const version = ++evalVersion;

    return Promise.all([
      hrEvalList('os_eval_periods', 'id,company_id,nama_periode,frequency,start_date,end_date,cut_off_date,target_work_days,status,notes,finalized_at,criteria_snapshot,target_location_ids,holidays', cid).order('start_date', { ascending: false }),
      hrEvalList('os_korlap_members', 'id,company_id,korlap_id,member_id', cid),
      hrEvalList('os_incidents', 'id,company_id,employee_id,location_id,incident_date,category,severity,title,description,reported_by,photo_url,hris_employees(nama_lengkap,jabatan),hris_locations(nama_lokasi)', cid).order('incident_date', { ascending: false }).order('created_at', { ascending: false }),
      hrEvalList('os_eval_snapshots', 'period_id,employee_id,location_id,is_korlap_snapshot,score_presensi,score_korlap,score_korlap_compliance,score_pejabat,score_hrd,final_score,weights_used,completeness_label,has_red_flag,red_flag_detail,recommendation,attendance_meta,incident_summary,finalized_at,score_member_feedback,hr_adjustment,hr_note', cid),
      sb.from('os_eval_criteria').select('id,target_role,code,label,description,sort_order,is_active,created_at').eq('company_id', cid).order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
      hrEvalList('os_public_feedback', 'id,company_id,location_id,service_area,rating,employee_name_hint,comment,status,linked_incident_id,created_at,photo_url,hris_locations(nama_lokasi,kode_lokasi,kota)' + (window.hrCanAction('export_sensitive') ? ',reporter_name,reporter_contact' : ''), cid).order('created_at', { ascending: false })
    ]).then(function(res) {
      if (version !== evalVersion || activeCompany?.id !== cid) return false;
      res.forEach(checkedRows);
      evalCache.periods = res[0].data;
      evalCache.korlapMembers = res[1].data;
      var rawInc = res[2].data;
      evalCache.snapshots = res[3].data;
      evalCache.criteria = res[4].data;
      var rawFb = res[5].data;
      if (typeof window.hrGetAllowedLocationIds === 'function' && window.hrGetAllowedLocationIds()) {
        evalCache.incidents = rawInc.filter(function(x) { return window.hrIsLocationAllowed(x.location_id); });
        evalCache.publicFeedback = rawFb.filter(function(x) { return window.hrIsLocationAllowed(x.location_id); });
      } else {
        evalCache.incidents = rawInc;
        evalCache.publicFeedback = rawFb;
      }

      var ensureP = Promise.resolve();
      if (evalCache.criteria.length === 0) {
        ensureP = sb.rpc('os_hr_ensure_default_criteria', { p_company_id: cid }).then(function(result) {
          if (result.error) throw result.error;
          return sb.from('os_eval_criteria').select('id,target_role,code,label,description,sort_order,is_active,created_at').eq('company_id', cid).order('sort_order', { ascending: true }).order('created_at', { ascending: true });
        }).then(function(cRes) {
          if (version === evalVersion && activeCompany?.id === cid) evalCache.criteria = checkedRows(cRes);
        });
      }

      if (!evalCache.selectedPeriodId || !evalCache.periods.some(function(p) { return p.id === evalCache.selectedPeriodId; })) {
        var openP = evalCache.periods.find(function(p) { return p.status === 'open'; });
        evalCache.selectedPeriodId = openP ? openP.id : (evalCache.periods[0] ? evalCache.periods[0].id : '');
      }

      renderEmpFormKorlapDropdown();
      if (typeof renderEmployees === 'function') renderEmployees();

      return ensureP.then(function() {
        if (version !== evalVersion || activeCompany?.id !== cid) return false;
        return loadSelectedPeriodDetails(silent);
      });
    }).catch(function() {
      if (version === evalVersion) showToast('Gagal memuat data evaluasi.', true);
      return false;
    });
  }

  function loadSelectedPeriodDetails(silent) {
    if (!window.hrCanAccess('eval')) return Promise.resolve(false);
    const version = ++detailVersion;
    if (!activeCompany) return Promise.resolve();
    var period = getSelectedPeriod();
    if (!period) {
      evalCache.evaluations = [];
      evalCache.adjustments = [];
      evalCache.tokens = [];
      evalCache.periodAttendance = [];
      evalCache.loadedPeriodId = '';
      evalCache.loadedCompanyId = activeCompany.id;
      renderEvalPage();
      return Promise.resolve();
    }

    var cid = activeCompany.id;
    return Promise.all([
      hrEvalList('os_evaluations', 'id,period_id,employee_id,evaluator_type,evaluator_employee_id,evaluator_name,scores,avg_score,notes,submitted_at,is_late,criteria_snapshot,photo_url', cid).eq('period_id', period.id),
      hrEvalList('os_eval_tokens', 'id,period_id,location_id,token,pejabat_name,pejabat_jabatan,expires_at,used_at,revoked_at,created_at' + (window.hrCanAction('export_sensitive') ? ',pejabat_wa' : ''), cid).eq('period_id', period.id).order('created_at', { ascending: false }),
      fetchAttendancePages('employee_id, tanggal, jam_masuk, jam_pulang, status',
        q => q.eq('company_id', cid).gte('tanggal', period.start_date).lte('tanggal', period.end_date)),
      hrEvalList('os_eval_adjustments', 'id,period_id,employee_id,adjustment_score,notes', cid).eq('period_id', period.id)
    ]).then(function(res) {
      if (version !== detailVersion || activeCompany?.id !== cid || evalCache.selectedPeriodId !== period.id) return false;
      const [evaluations, tokens, adjustments] = [res[0], res[1], res[3]].map(checkedRows);
      Object.assign(evalCache, {
        evaluations, tokens, adjustments, periodAttendance: res[2],
        loadedCompanyId: cid, loadedPeriodId: period.id
      });
      renderEvalPage();
      if (!silent) showToast('Data evaluasi diperbarui');
      return true;
    }).catch(function() {
      if (version !== detailVersion || activeCompany?.id !== cid) return false;
      evalCache.selectedPeriodId = evalCache.loadedPeriodId || '';
      const select = document.getElementById('eval-period-select');
      if (select) select.value = evalCache.selectedPeriodId;
      showToast('Rincian periode gagal dimuat. Silakan muat ulang.', true);
      return false;
    });
  }

  // ===== RENDER HALAMAN UTAMA EVALUASI (#page-eval) =====
  function renderEvalPage() {
    var root = document.getElementById('page-eval');
    if (!root) return;

    var period = getSelectedPeriod();
    var unassigned = getUnassignedActiveOS(period);
    var rows = buildEvaluationRows(period);
    var newFeedbackCount = evalCache.publicFeedback.filter(function(fb) { return fb.status === 'BARU'; }).length;

    var navBadge = document.getElementById('nav-eval-badge');
    if (navBadge) {
      var rfTotal = rows.filter(function(r) { return r.hasRedFlag; }).length;
      var warnCnt = unassigned.length + rfTotal + newFeedbackCount;
      navBadge.textContent = warnCnt;
      navBadge.classList.toggle('hidden', warnCnt === 0);
    }

    var completeCount = rows.filter(function(r) { return !r.isPartialOpen; }).length;
    var scoredRows = rows.filter(function(r) { return r.finalScore !== null; });
    var avgScore = scoredRows.length > 0
      ? round2(scoredRows.reduce(function(acc, r) { return acc + r.finalScore; }, 0) / scoredRows.length).toFixed(2)
      : '—';

    var compMap = computeKorlapComplianceMap(period);
    var scopedKorlaps = getScopedKorlaps(period, compMap);
    var korlapTotalPairs = 0, korlapDonePairs = 0;
    scopedKorlaps.forEach(function(k) {
      var cm = compMap[k.id];
      if (cm) {
        korlapTotalPairs += cm.totalMembers;
        korlapDonePairs += cm.doneCount;
      }
    });

    var activeLocIds = {};
    getActiveEvaluatableEmployees(period).forEach(function(e) { if (e.location_id) activeLocIds[e.location_id] = true; });
    var totalActiveLocs = Object.keys(activeLocIds).length;
    var pejabatDoneLocs = {};
    evalCache.tokens.forEach(function(t) {
      if (t.used_at && !t.revoked_at && periodIncludesLocation(period, t.location_id)) pejabatDoneLocs[t.location_id] = true;
    });
    var redFlagCount = rows.filter(function(r) { return r.hasRedFlag; }).length;

    var periodOpts = evalCache.periods.map(function(p) {
      var st = p.status === 'finalized' ? 'Terkunci' : 'Terbuka';
      return '<option value="' + escapeHtml(p.id) + '" ' + (period && p.id === period.id ? 'selected' : '') + '>' +
        escapeHtml(p.nama_periode) + ' (' + escapeHtml((FREQ_LABELS[p.frequency] || p.frequency)) + ' • ' + escapeHtml(st) + ')</option>';
    }).join('');

    var unassignedBanner = unassigned.length > 0
      ? '<div class="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/25 p-3.5 px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">' +
          '<div class="flex items-center gap-3">' +
            '<span class="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 font-bold text-sm flex items-center justify-center shrink-0">!</span>' +
            '<div>' +
              '<p class="text-sm font-bold text-amber-900 dark:text-amber-200">' + unassigned.length + ' OS aktif belum punya Korlap</p>' +
              '<p class="text-xs text-amber-800/80 dark:text-amber-300/80">Segera tugaskan Korlap agar penilaian teknis harian dan feedback anonim berjalan optimal.</p>' +
            '</div>' +
          '</div>' +
          '<button onclick="window._hrEvalSwitchSubTab(\'korlap\')" class="self-start sm:self-auto px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 shrink-0 whitespace-nowrap">Lihat & Atur Korlap</button>' +
        '</div>'
      : '';

    var periodHols = getPeriodHolidays(period);
    var holidayBarBadge = period
      ? (period.status === 'open'
          ? '<button type="button" onclick="window._hrEvalOpenHolidaysModal()" title="' + escapeHtml(periodHols.length ? ('Tanggal merah: ' + periodHols.map(formatIndoDate).join(', ')) : 'Atur tanggal merah / libur nasional') + '" class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300 border border-amber-200/80 dark:border-amber-500/30 whitespace-nowrap">📅 ' + (periodHols.length > 0 ? (periodHols.length + ' Tgl Merah') : '+ Tgl Merah') + '</button>'
          : (periodHols.length > 0
              ? '<span title="' + escapeHtml('Tanggal merah: ' + periodHols.map(formatIndoDate).join(', ')) + '" class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700 whitespace-nowrap">📅 ' + periodHols.length + ' Tgl Merah</span>'
              : ''))
      : '';

    var periodBarHtml = period
      ? '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-sm flex flex-col xl:flex-row xl:items-center justify-between gap-3">' +
          '<div class="flex flex-wrap items-center gap-2 min-w-0">' +
            '<select id="eval-period-select" onchange="window._hrEvalSelectPeriod(this.value)" class="px-3.5 py-2 text-sm font-semibold rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 max-w-full sm:max-w-sm">' + periodOpts + '</select>' +
            (period.status === 'finalized'
              ? '<span class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700 whitespace-nowrap">🔒 Finalized • ' + formatIndoDate(period.finalized_at ? period.finalized_at.slice(0, 10) : '') + '</span>'
              : '<span class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/20 whitespace-nowrap">● Open (Aktif)</span>') +
            getPeriodScopeBadgeHtml(period) +
            holidayBarBadge +
            '<span class="text-xs font-mono text-slate-500 whitespace-nowrap">' + formatIndoDate(period.start_date) + ' – ' + formatIndoDate(period.end_date) + ' • Cut-off: <b class="text-slate-800 dark:text-slate-200">' + formatIndoDate(period.cut_off_date) + '</b></span>' +
          '</div>' +
          '<div class="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">' +
            '<button onclick="window._hrEvalOpenLocPrintModal()" class="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap">🖨 Rekap Lokasi (A4)</button>' +
            (period.status === 'open' && window.hrCanAccess('eval', 'finalize_eval')
              ? '<button onclick="window._hrEvalOpenFinalizeModal()" class="px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm whitespace-nowrap">🔒 Finalisasi Periode</button>' +
                '<details class="relative ml-auto sm:ml-3 pl-3 border-l border-slate-300 dark:border-slate-700">' +
                  '<summary aria-label="Opsi periode" title="Opsi periode" class="list-none cursor-pointer rounded-lg px-3 py-1 text-lg font-bold hover:bg-slate-100 dark:hover:bg-slate-800">⋮</summary>' +
                  '<button onclick="window._hrEvalDeletePeriod(\'' + escapeHandlerString(period.id) + '\')" title="Hapus Periode" class="absolute right-0 top-full mt-1 z-30 shadow-lg bg-white dark:bg-slate-900 px-3 py-2 rounded-xl text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 border border-rose-200/70 dark:border-rose-500/20 whitespace-nowrap">Hapus Periode</button></details>'
              : '') +
          '</div>' +
        '</div>'
      : '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center">' +
          '<p class="text-sm font-bold">Belum Ada Periode Penilaian</p>' +
          '<p class="text-xs text-slate-500 mt-1 mb-4">Buat periode fleksibel (2 Mingguan, Bulanan, Triwulanan, atau Custom) untuk mulai mengevaluasi OS & Korlap.</p>' +
          '<button onclick="window._hrEvalOpenNewPeriodModal()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">+ Buka Periode Penilaian Pertama</button>' +
        '</div>';

    var activeCriteriaCount = evalCache.criteria.filter(function(c) { return c.is_active; }).length;
    var scopedTokenCount = evalCache.tokens.filter(function(t) { return !t.revoked_at && periodIncludesLocation(period, t.location_id); }).length;
    var subTabs = [
      { id: 'ringkasan', label: 'Ringkasan & Skor', count: rows.length },
      { id: 'korlap', label: 'Kepatuhan Korlap', count: scopedKorlaps.length },
      { id: 'pejabat', label: 'Link Penilaian Pejabat Lokasi', count: scopedTokenCount },
      { id: 'insiden', label: 'Log Insiden', count: evalCache.incidents.length },
      { id: 'saran', label: 'Saran Publik', count: evalCache.publicFeedback.length, badgeNew: newFeedbackCount },
      { id: 'indikator', label: '⚙ Pengaturan Indikator', count: activeCriteriaCount }
    ];

    var subTabBar = '<div class="inline-flex flex-wrap p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 border border-slate-200/60 dark:border-slate-700/60 gap-1">' +
      subTabs.map(function(t) {
        var act = evalCache.activeSubTab === t.id;
        var extraBadge = (t.badgeNew && t.badgeNew > 0)
          ? ' <span class="inline-flex items-center justify-center px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-rose-600 text-white ml-1">' + t.badgeNew + ' baru</span>'
          : (' <span class="font-mono text-[11px] opacity-70">(' + t.count + ')</span>');
        return '<button onclick="window._hrEvalSwitchSubTab(\'' + escapeHandlerString(t.id) + '\')" class="px-3.5 py-1.5 rounded-lg text-xs sm:text-sm transition-colors ' +
          (act ? 'font-semibold bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm' : 'font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white') + '">' +
          escapeHtml(t.label) + extraBadge + '</button>';
      }).join('') +
    '</div>';

    var bodyContent = '';
    if (evalCache.activeSubTab === 'ringkasan') bodyContent = renderSubTabRingkasan(period, rows);
    else if (evalCache.activeSubTab === 'korlap') bodyContent = renderSubTabKorlap(period, compMap, unassigned);
    else if (evalCache.activeSubTab === 'pejabat') bodyContent = renderSubTabPejabat(period);
    else if (evalCache.activeSubTab === 'insiden') bodyContent = renderSubTabInsiden(period);
    else if (evalCache.activeSubTab === 'saran') bodyContent = renderSubTabSaran();
    else bodyContent = renderSubTabIndikator();

    root.innerHTML =
      '<div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4">' +
        '<div>' +
          '<div class="flex items-center gap-2 text-xs font-bold text-[#0D9488] dark:text-teal-400 mb-1"><span>Evaluasi Kinerja</span></div>' +
          '<h2 class="text-2xl font-extrabold tracking-tight text-[#0F2942] dark:text-white">Penilaian Tenaga OS & Korlap</h2>' +
        '</div>' +
        '<div class="flex items-center gap-2 flex-wrap">' +
          '<button onclick="window._hrEvalRefresh()" class="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-sm">↻ Muat Ulang</button>' +
          (window.hrCanAccess('eval', 'export_sensitive')
            ? '<button type="button" onclick="window.openQuickEval()" class="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-sm">Link Penilaian Khusus</button>'
            : '') +
          '<button onclick="window._hrEvalOpenNewPeriodModal()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors hover:opacity-90 shadow-sm">+ Periode Baru</button>' +
        '</div>' +
      '</div>' +
      unassignedBanner +
      periodBarHtml +
      (period
        ? '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">' +
            '<div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/80 dark:border-slate-800 shadow-sm">' +
              '<span class="text-xs font-medium text-slate-500">Rata-rata Skor ' + (period.status === 'finalized' ? '(Terkunci)' : '(Estimasi)') + '</span>' +
              '<div class="flex items-baseline gap-1.5 mt-2"><span class="text-3xl font-bold font-mono tabular-nums ' + scoreColorCls(parseFloat(avgScore), completeCount < rows.length) + '">' + escapeHtml(avgScore) + '</span><span class="text-xs text-slate-400 font-mono">/ 5.00</span></div>' +
              (period.status === 'finalized' ? '' : '<div class="mt-1 text-xs tabular-nums text-slate-600 dark:text-slate-300">' + escapeHtml(completeCount + '/' + rows.length + ' personel lengkap') + '</div>') +
            '</div>' +
            '<div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/80 dark:border-slate-800 shadow-sm">' +
              '<span class="text-xs font-medium text-slate-500">Progres Korlap</span>' +
              '<div class="flex items-baseline gap-2 mt-2"><span class="text-3xl font-bold font-mono tabular-nums">' + korlapDonePairs + '<span class="text-lg text-slate-400">/' + korlapTotalPairs + '</span></span></div>' +
            '</div>' +
            '<div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/80 dark:border-slate-800 shadow-sm">' +
              '<span class="text-xs font-medium text-slate-500">Pejabat Lokasi Terisi</span>' +
              '<div class="flex items-baseline gap-2 mt-2"><span class="text-3xl font-bold font-mono tabular-nums text-blue-600 dark:text-blue-400">' + Object.keys(pejabatDoneLocs).length + '<span class="text-lg text-slate-400">/' + totalActiveLocs + '</span></span></div>' +
            '</div>' +
            '<div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/80 dark:border-slate-800 shadow-sm">' +
              '<span class="text-xs font-medium text-slate-500">Deteksi Red Flag (Δ≥1.5)</span>' +
              '<div class="flex items-baseline gap-2 mt-2"><span class="text-3xl font-bold font-mono tabular-nums ' + (redFlagCount > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400') + '">' + redFlagCount + '</span><span class="text-xs text-slate-400">personel</span></div>' +
            '</div>' +
          '</div>'
        : '') +
      subTabBar +
      bodyContent;
  }

  // ===== SUB-TAB 1: RINGKASAN & SKOR V2 =====
  function renderSubTabRingkasan(period, rows) {
    if (!period) {
      return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-8 text-center text-sm text-slate-400">Pilih atau buat periode penilaian terlebih dahulu.</div>';
    }

    var f = evalCache.filters;
    var scopedLocs = getPeriodLocations(period);
    if (f.loc && !periodIncludesLocation(period, f.loc)) f.loc = '';
    var locOpts = '<option value="">' + (isPeriodScoped(period) ? 'Semua Lokasi Periode' : 'Semua Lokasi') + '</option>' + scopedLocs.map(function(l) {
      return '<option value="' + escapeHtml(l.id) + '" ' + (f.loc === l.id ? 'selected' : '') + '>' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
    }).join('');

    var filtered = rows.filter(function(r) {
      var q = (f.q || '').toLowerCase();
      if (q && (r.emp.nama_lengkap || '').toLowerCase().indexOf(q) === -1 && (r.emp.nik_ktp || '').indexOf(q) === -1 && (r.emp.jabatan || '').toLowerCase().indexOf(q) === -1) return false;
      if (f.loc && r.emp.location_id !== f.loc) return false;
      if (f.role === 'OS' && r.isKorlap) return false;
      if (f.role === 'KORLAP' && !r.isKorlap) return false;
      if (f.cond === 'RED_FLAG' && !r.hasRedFlag) return false;
      if (f.cond === 'PENDING' && !r.isPartialOpen && r.liveStatusLabel.indexOf('Menunggu') !== 0) return false;
      if ((f.cond === 'PEMBINAAN' || f.cond === 'PEMBINAAN_SP') && (r.isPartialOpen || (r.recommendation !== 'PEMBINAAN' && r.recommendation !== 'PEMBINAAN_SP'))) return false;
      if (f.cond === 'EVALUASI_KONTRAK' && (r.isPartialOpen || r.recommendation !== 'EVALUASI_KONTRAK')) return false;
      return true;
    });

    var bodyHtml = filtered.map(function(r) {
      var e = r.emp;
      var korlapBadge = r.isKorlap
        ? ' <span class="inline-block whitespace-nowrap px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-50 text-[#0D9488] dark:bg-teal-500/20 dark:text-teal-300 border border-teal-200 dark:border-teal-500/30">KORLAP</span>'
        : '';
      var incBadge = (r.incSummary && r.incSummary.total > 0)
        ? ' <span class="inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-[10px] font-semibold ' + ((r.incSummary.komplain + r.incSummary.sp + r.incSummary.teguran) > 0 ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300') + '">' + r.incSummary.total + ' insiden</span>'
        : '';

      var wp = (r.attMeta && r.attMeta.workPattern) ? r.attMeta.workPattern : getEmployeeWorkPattern(e);
      var hadirDl = (Number(r.attMeta && r.attMeta.hadir) || 0) + (Number(r.attMeta && r.attMeta.dl) || 0);
      var lupaCnt = Number(r.attMeta && r.attMeta.lupa) || 0;
      var piketCnt = Number(r.attMeta && r.attMeta.piketLembur) || 0;
      var presCellHtml = '';
      if (wp === 'SHIFT') {
        var shiftTarget = (r.attMeta && r.attMeta.targetDays) ? r.attMeta.targetDays : null;
        var shiftSub = shiftTarget ? ('Shift (' + hadirDl + '/' + shiftTarget + ')') : ('Shift (' + hadirDl + ' hadir)');
        if (r.scorePresensi !== null) {
          presCellHtml =
            '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scorePresensi, r.isPartialOpen) + '">' + r.scorePresensi.toFixed(2) + '</span>' +
            '<div class="text-[10px] text-amber-700 dark:text-amber-300 font-semibold whitespace-nowrap">' + escapeHtml(shiftSub) + '</div>' +
            (lupaCnt > 0 ? '<div class="text-[10px] text-rose-600 dark:text-rose-400 font-mono whitespace-nowrap">Lupa pulang: ' + lupaCnt + 'x</div>' : '');
        } else {
          presCellHtml =
            '<span class="text-[11px] text-amber-600 dark:text-amber-400">Menunggu</span>' +
            '<div class="text-[10px] text-slate-400 whitespace-nowrap">' + escapeHtml(shiftSub) + '</div>';
        }
      } else if (r.scorePresensi !== null) {
        var wpShort = wp === '5_HARI' ? '5H' : '6H';
        var proRataHint = (r.attMeta && r.attMeta.isProRata) ? ('Pro-rata s/d ' + formatIndoDate(r.attMeta.calcEndDate)) : 'Periode penuh';
        presCellHtml =
          '<span title="' + escapeHtml(proRataHint) + '" class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scorePresensi, r.isPartialOpen) + '">' + r.scorePresensi.toFixed(2) + '</span>' +
          '<div class="text-[10px] text-slate-400 font-mono whitespace-nowrap">' + hadirDl + '/' + (r.attMeta.targetDays !== undefined && r.attMeta.targetDays !== null ? r.attMeta.targetDays : '-') + ' hr (' + wpShort + ')</div>' +
          (piketCnt > 0 ? '<div class="text-[10px] text-teal-700 dark:text-teal-300 font-semibold whitespace-nowrap">+' + piketCnt + ' hr piket/lembur</div>' : '');
      } else {
        presCellHtml = '<span class="text-xs text-slate-400">—</span>';
      }

      var col2Html = r.isKorlap
        ? (r.scoreCompliance !== null
            ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scoreCompliance, r.isPartialOpen) + '">' + r.scoreCompliance.toFixed(2) + '</span>' +
              (r.complianceMeta ? '<div class="text-[10px] text-slate-400">' + r.complianceMeta.doneCount + '/' + r.complianceMeta.totalMembers + ' anggota</div>' : '')
            : (r.complianceMeta && r.complianceMeta.isWaiting
                ? '<span class="text-[11px] text-amber-600 dark:text-amber-400">' + escapeHtml(r.complianceMeta.statusLabel) + '</span>'
                : '<span class="text-xs text-slate-400" title="0/0 anggota — dikecualikan dari pembobotan">—</span>'))
        : (r.scoreKorlap !== null
            ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scoreKorlap, r.isPartialOpen) + '">' + r.scoreKorlap.toFixed(2) + '</span>' +
              '<div class="text-[10px] text-slate-400">' + r.raw.korlap.length + ' Korlap</div>'
            : '<span class="text-[11px] text-amber-600 dark:text-amber-400">' + (r.assignedKorlapIds.length ? 'Menunggu' : 'Blm ada Korlap') + '</span>');

      // Kolom Feedback Anggota (Anonim) — khusus Korlap
      var colFbHtml = r.isKorlap
        ? (r.scoreMemberFeedback !== null
            ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scoreMemberFeedback, r.isPartialOpen) + '">' + r.scoreMemberFeedback.toFixed(2) + '</span>' +
              '<div class="text-[10px] text-slate-400">' + r.raw.memberFb.length + ' anonim</div>'
            : (r.complianceMeta && r.complianceMeta.totalMembers === 0
                ? '<span class="text-slate-300 dark:text-slate-600">—</span>'
                : '<span class="text-[11px] text-slate-400">Menunggu</span>'))
        : '<span class="text-slate-300 dark:text-slate-600">—</span>';

      // Kolom Penyesuaian HR Opsional (OS & Korlap)
      var adjCls = r.hrAdjustment > 0
        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200/70'
        : (r.hrAdjustment < 0
            ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200/70'
            : 'bg-slate-50 text-slate-500 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-700');
      var colAdjHtml = !r.isFinalized
        ? '<button onclick="window._hrEvalOpenAdjModal(\'' + escapeHandlerString(e.id) + '\')" title="' + escapeHtml(r.hrNote || 'Penyesuaian opsional HR') + '" class="px-2 py-1 rounded-lg text-xs font-mono font-semibold border hover:opacity-85 ' + adjCls + '">' +
            (r.hrAdjustment !== 0 ? formatSigned(r.hrAdjustment) : '± 0') +
          '</button>'
        : (r.hrAdjustment !== 0
            ? '<span title="' + escapeHtml(r.hrNote || '') + '" class="px-2 py-0.5 rounded-lg text-xs font-mono font-semibold border ' + adjCls + '">' + formatSigned(r.hrAdjustment) + '</span>'
            : '<span class="text-xs font-mono text-slate-400">0</span>');

      var trendCls = r.trend.direction === 'NAIK' ? 'text-emerald-600 dark:text-emerald-400'
        : (r.trend.direction === 'TURUN' ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500');
      var trendNums = r.trend.scores.length ? r.trend.scores.map(function(s) { return s.toFixed(1); }).join(' → ') : '—';

      var statusPill = r.isFinalized
        ? '<div class="text-[10px] text-slate-500 mt-0.5">' + escapeHtml(r.completenessLabel) + '</div>'
        : '<div class="text-[10px] ' + (r.liveStatusLabel.indexOf('Siap') === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400') + ' font-medium mt-0.5">' + escapeHtml(r.liveStatusLabel) + '</div>';

      var redFlagPill = r.hasRedFlag
        ? '<div class="mt-1"><span title="' + escapeHtml(r.redFlagDetail) + '" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white">⚑ RED FLAG</span></div>'
        : '';

      return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
        '<td class="py-3 px-4">' +
          '<div class="font-semibold text-sm">' + escapeHtml(e.nama_lengkap) + korlapBadge + incBadge + '</div>' +
          '<div class="text-xs text-slate-500">' + escapeHtml(e.jabatan || e.kategori) + ' • ' + escapeHtml(getEmpLocName(e)) + '</div>' +
        '</td>' +
        '<td class="py-3 px-4">' + presCellHtml + '</td>' +
        '<td class="py-3 px-4">' + col2Html + '</td>' +
        '<td class="py-3 px-4">' +
          (r.scorePejabat !== null
            ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scorePejabat, r.isPartialOpen) + '">' + r.scorePejabat.toFixed(2) + '</span>'
            : '<span class="text-[11px] text-amber-600 dark:text-amber-400">Menunggu</span>') +
        '</td>' +
        '<td class="py-3 px-4">' + colFbHtml + '</td>' +
        '<td class="py-3 px-4 whitespace-nowrap">' + colAdjHtml + '</td>' +
        '<td class="py-3 px-4">' +
          '<div class="font-mono text-base font-bold tabular-nums ' + scoreColorCls(r.finalScore, r.isPartialOpen) + '">' + escapeHtml(r.finalScore !== null ? r.finalScore.toFixed(2) : '—') + '</div>' +
          (r.isPartialOpen ? '' : statusPill) + redFlagPill +
        '</td>' +
        '<td class="py-3 px-4">' +
          '<div class="mb-1">' + badgeRecommendation(r) + '</div>' +
          '<div class="text-[11px] font-medium ' + trendCls + '">' + escapeHtml(r.trend.label) + ' <span class="font-mono text-[10px] text-slate-400">(' + trendNums + ')</span></div>' +
        '</td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap">' +
          '<div class="inline-flex items-center gap-1.5">' +
            '<button onclick="window._hrEvalOpenDetailModal(\'' + escapeHandlerString(e.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Detail</button>' +
            '<button onclick="window._hrEvalPrintIndividual(\'' + escapeHandlerString(e.id) + '\')" title="Cetak Rapor A4" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors hover:opacity-90">🖨 Rapor</button>' +
          '</div>' +
        '</td>' +
      '</tr>';
    }).join('');

    var hasEvalFilter = !!(f.q || f.loc || f.role !== 'ALL' || f.cond !== 'ALL');
    var emptyRingkasanHtml = (typeof window.hrEmptyStateHtml === 'function')
      ? window.hrEmptyStateHtml({
          colspan: 9,
          title: hasEvalFilter ? 'Tidak ada personel yang sesuai filter' : 'Belum ada personel untuk dievaluasi',
          description: hasEvalFilter ? 'Coba ubah kata kunci pencarian, lokasi, peran, atau kondisi evaluasi.' : 'Pastikan karyawan aktif sudah terdaftar di Master Karyawan.',
          resetOnclick: hasEvalFilter ? 'window._hrEvalResetFilters()' : ''
        })
      : '<tr><td colspan="9" class="py-8 px-4 text-center text-slate-400">Tidak ada personel yang sesuai filter.</td></tr>';

    return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">' +
      '<div class="p-4 border-b border-slate-200/80 dark:border-slate-800 bg-[#F7F9FC]/60 dark:bg-slate-900 flex flex-col lg:flex-row items-stretch lg:items-center gap-2.5">' +
        '<div class="relative flex-1 min-w-0">' +
          '<svg class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M21 21l-4.35-4.35m0 0A7.5 7.5 0 1010.5 18a7.5 7.5 0 006.15-3.35z"/></svg>' +
          '<input id="eval-search-q" value="' + escapeHtml(f.q) + '" oninput="window._hrEvalSetFilter(\'q\', this.value)" placeholder="Cari nama, NIK, atau jabatan..." class="w-full h-10 pl-9 pr-3.5 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-[#1D5BD6]" />' +
        '</div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-3 lg:flex lg:items-center gap-2.5 shrink-0">' +
          '<select onchange="window._hrEvalSetFilter(\'loc\', this.value)" class="h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#1D5BD6]">' + locOpts + '</select>' +
          '<select onchange="window._hrEvalSetFilter(\'role\', this.value)" class="h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#1D5BD6]">' +
            '<option value="ALL" ' + (f.role === 'ALL' ? 'selected' : '') + '>Semua Peran</option>' +
            '<option value="OS" ' + (f.role === 'OS' ? 'selected' : '') + '>Tenaga OS</option>' +
            '<option value="KORLAP" ' + (f.role === 'KORLAP' ? 'selected' : '') + '>Khusus Korlap</option>' +
          '</select>' +
          '<select onchange="window._hrEvalSetFilter(\'cond\', this.value)" class="h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#1D5BD6]">' +
            '<option value="ALL" ' + (f.cond === 'ALL' ? 'selected' : '') + '>Semua Kondisi</option>' +
            '<option value="RED_FLAG" ' + (f.cond === 'RED_FLAG' ? 'selected' : '') + '>⚑ Red Flag (Δ≥1.5)</option>' +
            '<option value="PENDING" ' + (f.cond === 'PENDING' ? 'selected' : '') + '>Menunggu Penilai</option>' +
            '<option value="PEMBINAAN" ' + ((f.cond === 'PEMBINAAN' || f.cond === 'PEMBINAAN_SP') ? 'selected' : '') + '>Perlu Pembinaan</option>' +
            '<option value="EVALUASI_KONTRAK" ' + (f.cond === 'EVALUASI_KONTRAK' ? 'selected' : '') + '>Evaluasi Kontrak / SP</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      '<div class="hr-table-scroll">' +
        '<table class="hr-table-sticky w-full text-left border-collapse text-sm">' +
          '<thead class="sticky top-0 z-10"><tr class="bg-[#F7F9FC] dark:bg-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">' +
            '<th class="py-3.5 px-4">Personel</th><th class="py-3.5 px-4">Presensi</th><th class="py-3.5 px-4">Korlap / Kepatuhan</th><th class="py-3.5 px-4">Pejabat</th><th class="py-3.5 px-4">Feedback Anggota</th><th class="py-3.5 px-4">± HR</th><th class="py-3.5 px-4">Skor Akhir</th><th class="py-3.5 px-4">Rekomendasi &amp; Tren</th><th class="py-3.5 px-4 text-right">Aksi</th>' +
          '</tr></thead>' +
          '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
            (bodyHtml || emptyRingkasanHtml) +
          '</tbody>' +
        '</table>' +
      '</div>' +
      '<div class="px-4 py-3 border-t border-slate-200/80 dark:border-slate-800 bg-[#F7F9FC] dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">' +
        '<span class="tabular-nums">Menampilkan <b>' + filtered.length + '</b> dari <b>' + rows.length + '</b> personel.</span>' +
        '<span class="font-mono tabular-nums">Normalisasi Dinamis • OS (30/35/35) • Korlap (25/25/30/20) • ± Penyesuaian HR Opsional (Clamp 1–5)</span>' +
      '</div>' +
    '</div>';
  }

  // ===== SUB-TAB 2: KEPATUHAN KORLAP & MANAJEMEN ANGGOTA =====
  function renderSubTabKorlap(period, compMap, unassigned) {
    var korlaps = getScopedKorlaps(period, compMap);
    var fbByKorlap = {};
    evalCache.evaluations.forEach(function(ev) {
      if (ev.evaluator_type !== 'OS_TO_KORLAP') return;
      if (!fbByKorlap[ev.employee_id]) fbByKorlap[ev.employee_id] = [];
      fbByKorlap[ev.employee_id].push(Number(ev.avg_score));
    });

    var korlapRows = korlaps.map(function(k) {
      var c = compMap[k.id] || { totalMembers: 0, doneCount: 0, pendingCount: 0, lateCount: 0, score: null, statusLabel: 'Tanpa Anggota', isWaiting: false };
      var pct = c.totalMembers > 0 ? Math.round((c.doneCount / c.totalMembers) * 100) : 0;
      var stCls = c.totalMembers === 0
        ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
        : (c.isWaiting
            ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
            : (c.pendingCount === 0 && c.lateCount === 0
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                : (c.pendingCount === 0 || c.statusLabel.indexOf('Proses') === 0
                    ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                    : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300')));

      var fbList = fbByKorlap[k.id] || [];
      var fbAvg = fbList.length ? round2(fbList.reduce(function(a, b) { return a + b; }, 0) / fbList.length) : null;

      var waNum = formatWaNumber(k.no_hp);
      var waBtn = '';
      if (period && c.pendingCount > 0 && waNum.length >= 9) {
        var waMsg = 'Halo ' + k.nama_lengkap + ',\n\nPengingat penilaian kinerja tenaga OS untuk periode *' + period.nama_periode + '*.\n' +
          'Progres Anda saat ini: *' + c.doneCount + '/' + c.totalMembers + ' anggota selesai* (sisa ' + c.pendingCount + ' anggota belum dinilai).\n' +
          'Batas waktu (cut-off): *' + formatIndoDate(period.cut_off_date) + '*.\n\n' +
          'Mohon segera melengkapi melalui menu Penilaian Anggota di Portal Presensi. Terima kasih.';
        waBtn = '<a href="https://wa.me/' + waNum + '?text=' + encodeURIComponent(waMsg) + '" target="_blank" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300">💬 Ingatkan WA</a>';
      }

      var adjBtn = (period && period.status === 'open')
        ? '<button onclick="window._hrEvalOpenAdjModal(\'' + escapeHandlerString(k.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">± HR</button>'
        : '';

      return '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
        '<td class="py-3 px-4"><div class="font-semibold text-[#0F2942] dark:text-white">' + escapeHtml(k.nama_lengkap) + '</div><div class="text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(getEmpLocName(k)) + ' • <span class="font-mono tabular-nums">' + escapeHtml(k.no_hp || 'No HP belum diisi') + '</span></div></td>' +
        '<td class="py-3 px-4 font-mono tabular-nums text-xs font-bold">' + c.totalMembers + ' org</td>' +
        '<td class="py-3 px-4">' +
          '<div class="flex items-center gap-2"><span class="font-mono text-xs font-bold tabular-nums">' + c.doneCount + '/' + c.totalMembers + '</span><div class="w-20 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full bg-emerald-500" style="width:' + pct + '%"></div></div></div>' +
        '</td>' +
        '<td class="py-3 px-4"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ' + stCls + '">' + escapeHtml(c.statusLabel) + '</span></td>' +
        '<td class="py-3 px-4 font-mono text-xs font-bold tabular-nums ' + scoreColorCls(c.score) + '">' + (c.score !== null ? c.score.toFixed(2) : '—') + '</td>' +
        '<td class="py-3 px-4">' + (fbAvg !== null ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(fbAvg) + '">' + fbAvg.toFixed(2) + '</span> <span class="text-[10px] font-mono tabular-nums text-slate-400">(' + fbList.length + ')</span>' : '<span class="text-xs text-slate-400">—</span>') + '</td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' +
          waBtn +
          '<button onclick="window.openKorlapMembersModal(\'' + escapeHandlerString(k.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Atur Anggota</button>' +
          adjBtn +
        '</div></td>' +
      '</tr>';
    }).join('');

    var unassignedCard = '';
    if (unassigned.length > 0) {
      var uRows = unassigned.map(function(e) {
        return '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
          '<td class="py-2.5 px-4 font-semibold text-sm">' + escapeHtml(e.nama_lengkap) + '</td>' +
          '<td class="py-2.5 px-4 text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(e.jabatan || '-') + '</td>' +
          '<td class="py-2.5 px-4 text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(getEmpLocName(e)) + '</td>' +
          '<td class="py-2.5 px-4 text-right"><button onclick="openEmpModal(\'' + escapeHandlerString(e.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">Pilih Korlap</button></td>' +
        '</tr>';
      }).join('');

      unassignedCard = '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 shadow-sm overflow-hidden">' +
        '<div class="px-5 py-3.5 bg-amber-50/70 dark:bg-amber-950/30 border-b border-amber-200/70 dark:border-amber-800/50 flex items-center justify-between">' +
          '<h3 class="text-sm font-bold text-amber-900 dark:text-amber-200">' + unassigned.length + ' OS Aktif Belum Punya Korlap</h3>' +
          '<span class="text-xs text-amber-700 dark:text-amber-300">Tugaskan via Edit Karyawan atau Atur Anggota Korlap</span>' +
        '</div>' +
        '<div class="hr-table-scroll"><table class="w-full text-left text-sm"><tbody class="divide-y divide-slate-100 dark:divide-slate-800">' + uRows + '</tbody></table></div>' +
      '</div>';
    }

    var emptyKorlapHtml = (typeof window.hrEmptyStateHtml === 'function')
      ? window.hrEmptyStateHtml({
          colspan: 7,
          title: isPeriodScoped(period) ? 'Tidak ada Korlap pada cakupan periode ini' : 'Belum ada karyawan berstatus Korlap',
          description: isPeriodScoped(period) ? 'Cek cakupan lokasi periode atau atur Korlap pada Master Karyawan.' : 'Aktifkan status Korlap di menu 06 Master Karyawan untuk mulai memantau kepatuhan.'
        })
      : '<tr><td colspan="7" class="py-8 px-4 text-center text-slate-400">' + (isPeriodScoped(period) ? 'Tidak ada Korlap pada cakupan lokasi periode ini.' : 'Belum ada karyawan berstatus Korlap. Aktifkan di Master Karyawan.') + '</td></tr>';

    return '<div class="space-y-4">' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">' +
        '<div class="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">' +
          '<div><h3 class="text-sm font-bold text-[#0F2942] dark:text-white">Dashboard Kepatuhan Korlap</h3><p class="text-xs text-slate-500 dark:text-slate-400">Bobot Korlap: Presensi 25% • Kepatuhan Evaluasi 25% • Pejabat 30% • Feedback Anggota Anonim 20%.</p></div>' +
        '</div>' +
        '<div class="hr-table-scroll">' +
          '<table class="hr-table-sticky w-full text-left border-collapse text-sm">' +
            '<thead class="sticky top-0 z-10"><tr class="bg-[#F7F9FC] dark:bg-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">' +
              '<th class="py-3.5 px-4">Korlap</th><th class="py-3.5 px-4">Anggota</th><th class="py-3.5 px-4">Progres Nilai</th><th class="py-3.5 px-4">Ketepatan Waktu</th><th class="py-3.5 px-4">Skor Kepatuhan</th><th class="py-3.5 px-4">Feedback Anonim</th><th class="py-3.5 px-4 text-right">Aksi</th>' +
            '</tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
              (korlapRows || emptyKorlapHtml) +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
      unassignedCard +
    '</div>';
  }

  // ===== SUB-TAB 3: LINK PEJABAT LOKASI =====
  function renderSubTabPejabat(period) {
    if (!period) {
      return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500 dark:text-slate-400">Buat periode penilaian terlebih dahulu untuk membuat link Pejabat Lokasi.</div>';
    }

    var defaultExp = addDaysStr(getTodayWIB(), 7);
    var scopedLocs = getPeriodLocations(period);
    var locOpts = scopedLocs.map(function(l) {
      var cnt = getActiveEvaluatableEmployees(period).filter(function(e) { return e.location_id === l.id; }).length;
      return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ') — ' + cnt + ' personel</option>';
    }).join('');

    var genForm = period.status === 'open'
      ? '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">' +
          '<h3 class="text-sm font-bold text-[#0F2942] dark:text-white mb-1">+ Generate Link Penilaian Pejabat Lokasi</h3>' +
          '<p class="text-xs text-slate-500 dark:text-slate-400 mb-4">Buat tautan penilaian unik tanpa login bagi Pejabat Lokasi untuk mengisi evaluasi kualitas layanan tim OS pada periode ini.</p>' +
          '<form onsubmit="window._hrEvalCreateToken(event)" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">' +
            '<div><label class="' + LBL_CLS + '">Lokasi Penempatan</label><select id="tok-loc" required class="' + INP_CLS + '">' + (locOpts || '<option value="">Belum ada lokasi pada periode ini</option>') + '</select></div>' +
            '<div><label class="' + LBL_CLS + '">Nama Pejabat (Opsional)</label><input id="tok-name" placeholder="Bpk/Ibu ..." class="' + INP_CLS + '" /></div>' +
            '<div><label class="' + LBL_CLS + '">Jabatan (Opsional)</label><input id="tok-jab" placeholder="Kasubag / PIC" class="' + INP_CLS + '" /></div>' +
            '<div><label class="' + LBL_CLS + '">No. WA Pejabat (Opsional)</label><input id="tok-wa" placeholder="08..." class="' + INP_CLS + ' font-mono tabular-nums" /></div>' +
            '<div><label class="' + LBL_CLS + '">Berlaku Sampai</label><input type="date" id="tok-exp" value="' + escapeHtml(defaultExp) + '" required class="' + INP_CLS + ' font-mono tabular-nums" /></div>' +
            '<div class="sm:col-span-2 lg:col-span-5 flex justify-end pt-1"><button type="submit" id="btn-gen-tok" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Generate Link Unik</button></div>' +
          '</form>' +
        '</div>'
      : '';

    var nowMs = Date.now();
    var scopedTokens = evalCache.tokens.filter(function(t) { return periodIncludesLocation(period, t.location_id); });
    window._hrEvalWaDraftMap = {};
    var tokRows = scopedTokens.map(function(t) {
      var loc = getLocById(t.location_id);
      var locName = loc ? (loc.nama_lokasi + ' (' + loc.kota + ')') : '-';
      var url = window.location.origin + '/eval.html?token=' + encodeURIComponent(t.token);
      var isRevoked = !!t.revoked_at;
      var isUsed = !!t.used_at;
      var isExpired = !isUsed && !isRevoked && (new Date(t.expires_at).getTime() < nowMs);
      var isActive = !isRevoked && !isUsed && !isExpired;

      var stHtml = isUsed
        ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 whitespace-nowrap">✓ Sudah Diisi</span><div class="text-[10px] text-slate-400 mt-0.5 font-mono tabular-nums">' + formatDateTimeWIB(t.used_at) + '</div>'
        : (isRevoked
            ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 dark:bg-slate-800 whitespace-nowrap">Dibatalkan</span>'
            : (isExpired
                ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 whitespace-nowrap">Kedaluwarsa</span>'
                : '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300 whitespace-nowrap">Aktif • Menunggu</span>'));

      var waNum = formatWaNumber(t.pejabat_wa);
      var waDraft = 'Yth. ' + (t.pejabat_name || 'Bapak/Ibu Pejabat Penanggung Jawab') + ',\n\n' +
        'Berikut kami kirimkan tautan *Penilaian Kualitas Layanan Tim OS* untuk *' + locName + '* (periode *' + period.nama_periode + '*).\n\n' +
        'Tautan penilaian (tanpa perlu login):\n' + url + '\n\n' +
        'Batas pengisian evaluasi: *' + formatIndoDate(period.cut_off_date) + '*.\nTerima kasih atas kerja samanya.';
      window._hrEvalWaDraftMap[t.id] = waDraft;

      var waBtn = isActive
        ? '<a href="https://wa.me/' + (waNum.length >= 9 ? waNum : '') + '?text=' + encodeURIComponent(waDraft) + '" target="_blank" rel="noopener noreferrer" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300">💬 WA</a>'
        : '';

      return '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
        '<td class="py-3 px-4 font-semibold text-[#0F2942] dark:text-white">' + escapeHtml(locName) + '</td>' +
        '<td class="py-3 px-4"><div class="font-medium text-xs">' + escapeHtml(t.pejabat_name || 'Belum diisi') + (t.pejabat_jabatan ? (' • ' + escapeHtml(t.pejabat_jabatan)) : '') + '</div><div class="text-[11px] font-mono tabular-nums text-slate-400">' + escapeHtml(t.pejabat_wa || '—') + '</div></td>' +
        '<td class="py-3 px-4 font-mono tabular-nums text-xs">' + formatDateTimeWIB(t.expires_at) + '</td>' +
        '<td class="py-3 px-4">' + stHtml + '</td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' +
          (isActive ? '<button type="button" onclick="window._hrEvalCopyLink(\'' + escapeHandlerString(url) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">📋 Salin Link</button>' : '') +
          (isActive ? '<button type="button" onclick="window._hrEvalCopyWaMsg(\'' + escapeHandlerString(t.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-700">Salin Pesan WA Pejabat</button>' : '') +
          waBtn +
          (isActive ? '<button type="button" onclick="window._hrEvalRevokeToken(\'' + escapeHandlerString(t.id) + '\')" class="px-2 py-1 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">Cabut</button>' : '') +
        '</div></td>' +
      '</tr>';
    }).join('');

    var emptyTokHtml = (typeof window.hrEmptyStateHtml === 'function')
      ? window.hrEmptyStateHtml({
          colspan: 5,
          title: 'Belum ada link penilaian Pejabat untuk periode ini',
          description: 'Gunakan formulir di atas untuk membuat tautan penilaian unik tanpa login bagi Pejabat Lokasi.'
        })
      : '<tr><td colspan="5" class="py-8 px-4 text-center text-slate-400">Belum ada link Pejabat yang dibuat untuk periode ini.</td></tr>';

    return '<div class="space-y-4">' +
      genForm +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">' +
        '<div class="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800 font-bold text-sm text-[#0F2942] dark:text-white">Link Penilaian Pejabat Lokasi — ' + escapeHtml(period.nama_periode) + '</div>' +
        '<div class="hr-table-scroll">' +
          '<table class="hr-table-sticky w-full text-left border-collapse text-sm">' +
            '<thead class="sticky top-0 z-10"><tr class="bg-[#F7F9FC] dark:bg-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">' +
              '<th class="py-3.5 px-4">Lokasi</th><th class="py-3.5 px-4">Pejabat / PIC</th><th class="py-3.5 px-4">Berlaku Sampai</th><th class="py-3.5 px-4">Status</th><th class="py-3.5 px-4 text-right">Aksi</th>' +
            '</tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
              (tokRows || emptyTokHtml) +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ===== SUB-TAB 4: LOG INSIDEN REAL-TIME =====
  function renderSubTabInsiden() {
    var activeEmps = (hrCache.employees || []).filter(function(e) { return e.status_kerja === 'AKTIF'; });
    var incLocOpts = '<option value="">Semua Lokasi</option>' + (hrCache.locations || []).map(function(l) {
      return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + (l.kota ? (' (' + escapeHtml(l.kota) + ')') : '') + '</option>';
    }).join('');
    var empOpts = activeEmps.map(function(e) {
      return '<option value="' + escapeHtml(e.id) + '">' + escapeHtml(e.nama_lengkap) + ' — ' + escapeHtml(getEmpLocName(e)) + '</option>';
    }).join('');
    var filterEmpOpts = '<option value="">Semua Karyawan</option>' + (hrCache.employees || []).map(function(e) {
      return '<option value="' + escapeHtml(e.id) + '" ' + (evalCache.incFilter.empId === e.id ? 'selected' : '') + '>' + escapeHtml(e.nama_lengkap) + '</option>';
    }).join('');

    var filtered = evalCache.incidents.filter(function(inc) {
      if (evalCache.incFilter.empId && inc.employee_id !== evalCache.incFilter.empId) return false;
      if (evalCache.incFilter.cat && inc.category !== evalCache.incFilter.cat) return false;
      return true;
    });

    function resolveEvalPhotoUrl(photoUrl) {
      if (typeof window.hrisResolvePhotoUrl === 'function') {
        var r = window.hrisResolvePhotoUrl(photoUrl);
        if (r) return r;
      }
      return (photoUrl && (/^(\/api\/photo\?|https?:\/\/)/i.test(String(photoUrl).trim()))) ? String(photoUrl).trim() : '';
    }

    function renderEvidenceThumbHtml(photoUrl, label, caption) {
      var safeUrl = resolveEvalPhotoUrl(photoUrl);
      if (!safeUrl) return '';
      var cap = caption || label || 'Bukti Foto';
      return '<div class="mt-1.5 inline-flex items-center gap-2">' +
        '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(safeUrl) + '\', \'' + escapeHandlerString(cap) + '\')" class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-[#1D5BD6] text-[11px] font-semibold text-[#1D5BD6] dark:text-blue-400 transition-colors">' +
          '<img src="' + escapeHtml(safeUrl) + '" alt="Bukti" loading="lazy" class="w-6 h-6 rounded object-cover border border-slate-200 dark:border-slate-700" onerror="this.style.display=\'none\'" />' +
          '<span>' + escapeHtml(label || 'Lihat Bukti Foto') + '</span>' +
        '</button>' +
      '</div>';
    }

    var rowsHtml = filtered.map(function(inc) {
      var m = INCIDENT_META[inc.category] || INCIDENT_META.LAINNYA;
      var empName = (inc.hris_employees && inc.hris_employees.nama_lengkap) || (getEmpById(inc.employee_id) ? getEmpById(inc.employee_id).nama_lengkap : '-');
      var locName = (inc.hris_locations && inc.hris_locations.nama_lokasi) || (getLocById(inc.location_id) ? getLocById(inc.location_id).nama_lokasi : '-');
      var capInc = 'Bukti Insiden — ' + empName + ' (' + formatIndoDate(inc.incident_date) + ')';
      return '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
        '<td class="py-3 px-4 font-mono tabular-nums text-xs whitespace-nowrap">' + formatIndoDate(inc.incident_date) + '</td>' +
        '<td class="py-3 px-4"><div class="font-semibold text-[#0F2942] dark:text-white">' + escapeHtml(empName) + '</div><div class="text-[11px] text-slate-500 dark:text-slate-400">Lokasi: ' + escapeHtml(locName) + '</div></td>' +
        '<td class="py-3 px-4 whitespace-nowrap"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ' + m.cls + '">' + escapeHtml(m.label) + '</span></td>' +
        '<td class="py-3 px-4 max-w-md"><button type="button" onclick="window._hrEvalOpenIncidentDrawer(\'' + escapeHandlerString(inc.id) + '\')" class="text-left font-semibold text-xs text-[#0F2942] dark:text-white hover:text-[#1D5BD6] dark:hover:text-blue-400 hover:underline">' + escapeHtml(inc.title) + '</button><div class="text-xs text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">' + escapeHtml(inc.description || '') + '</div>' + renderEvidenceThumbHtml(inc.photo_url, 'Lihat Bukti', capInc) + '</td>' +
        '<td class="py-3 px-4 text-xs text-slate-500 dark:text-slate-400">' + escapeHtml(inc.reported_by || 'HR') + '</td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' +
          '<button type="button" onclick="window._hrEvalOpenIncidentDrawer(\'' + escapeHandlerString(inc.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/15 dark:text-blue-300 border border-blue-200/80 dark:border-blue-500/30 hover:bg-blue-100 dark:hover:bg-blue-500/25 transition-colors">Detail</button>' +
          '<button type="button" onclick="window._hrEvalDeleteIncident(\'' + escapeHandlerString(inc.id) + '\')" title="Hapus" class="px-2 py-1 rounded-lg text-xs text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">✕</button>' +
        '</div></td>' +
      '</tr>';
    }).join('');

    var hasIncFilter = !!(evalCache.incFilter.empId || evalCache.incFilter.cat);
    var emptyIncHtml = (typeof window.hrEmptyStateHtml === 'function')
      ? window.hrEmptyStateHtml({
          colspan: 6,
          title: hasIncFilter ? 'Tidak ada log insiden sesuai filter' : 'Belum ada log insiden / apresiasi tercatat',
          description: hasIncFilter ? 'Coba pilih karyawan atau kategori lain untuk melihat catatan.' : 'Gunakan formulir di atas untuk mencatat komplain klien, teguran, SP, atau apresiasi.',
          resetOnclick: hasIncFilter ? 'window._hrEvalResetIncFilters()' : ''
        })
      : '<tr><td colspan="6" class="py-8 px-4 text-center text-slate-400">Belum ada log insiden / apresiasi tercatat.</td></tr>';

    return '<div class="space-y-4">' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm">' +
        '<h3 class="text-sm font-bold text-[#0F2942] dark:text-white mb-1">+ Catat Insiden / Apresiasi Real-Time</h3>' +
        '<p class="text-xs text-slate-500 dark:text-slate-400 mb-4">Terkait langsung ke profil karyawan (aman saat rotasi lokasi) dan tampil otomatis di samping profil saat evaluasi &amp; rapor cetak.</p>' +
        '<form onsubmit="window._hrEvalAddIncident(event)" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Filter Lokasi</label><select id="inc-loc" onchange="window._hrEvalFilterIncidentEmps(this.value)" class="' + INP_CLS + '">' + incLocOpts + '</select></div>' +
          '<div><label class="' + LBL_CLS + '">Karyawan</label><select id="inc-emp" required class="' + INP_CLS + '">' + (empOpts || '<option value="">Tidak ada karyawan</option>') + '</select></div>' +
          '<div><label class="' + LBL_CLS + '">Tanggal Kejadian</label><input type="date" id="inc-date" value="' + getTodayWIB() + '" required class="' + INP_CLS + ' font-mono tabular-nums" /></div>' +
          '<div><label class="' + LBL_CLS + '">Kategori</label><select id="inc-cat" class="' + INP_CLS + '">' +
            '<option value="KOMPLAIN_KLIEN">Komplain Klien</option>' +
            '<option value="TEGURAN">Teguran Lisan/Tertulis</option>' +
            '<option value="SP">Surat Peringatan (SP)</option>' +
            '<option value="APRESIASI">Apresiasi / Pujian</option>' +
            '<option value="LAINNYA">Catatan Lainnya</option>' +
          '</select></div>' +
          '<div><label class="' + LBL_CLS + '">Pelapor / Sumber</label><input id="inc-rep" placeholder="Pejabat / Korlap / HR" class="' + INP_CLS + '" /></div>' +
          '<div class="sm:col-span-1 lg:col-span-2"><label class="' + LBL_CLS + '">Judul Singkat</label><input id="inc-title" required placeholder="Contoh: Komplain area lobby kurang bersih / Pujian bantu tamu" class="' + INP_CLS + '" /></div>' +
          '<div class="sm:col-span-1 lg:col-span-3"><label class="' + LBL_CLS + '">Kronologi / Keterangan</label><input id="inc-desc" placeholder="Detail singkat kejadian & tindak lanjut" class="' + INP_CLS + '" /></div>' +
          '<div class="sm:col-span-2 lg:col-span-3"><label class="' + LBL_CLS + '">Bukti Foto (Opsional, otomatis dikompres)</label><input id="inc-photo" type="file" accept="image/*" class="block w-full text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-xl file:border file:border-slate-200 dark:file:border-slate-700 file:text-xs file:font-semibold file:bg-[#F7F9FC] dark:file:bg-slate-800 file:text-[#0F2942] dark:file:text-slate-100" /></div>' +
          '<div class="sm:col-span-2 lg:col-span-2 flex items-end justify-end pt-1"><button id="btn-inc-save" type="submit" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Catatan</button></div>' +
        '</form>' +
      '</div>' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">' +
        '<div class="p-4 border-b border-slate-200/80 dark:border-slate-800 bg-[#F7F9FC]/60 dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center gap-2.5">' +
          '<select onchange="window._hrEvalSetIncFilter(\'empId\', this.value)" class="h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#1D5BD6]">' + filterEmpOpts + '</select>' +
          '<select onchange="window._hrEvalSetIncFilter(\'cat\', this.value)" class="h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#1D5BD6]">' +
            '<option value="">Semua Kategori</option>' +
            Object.keys(INCIDENT_META).map(function(k) { return '<option value="' + k + '" ' + (evalCache.incFilter.cat === k ? 'selected' : '') + '>' + INCIDENT_META[k].label + '</option>'; }).join('') +
          '</select>' +
        '</div>' +
        '<div class="hr-table-scroll">' +
          '<table class="hr-table-sticky w-full text-left border-collapse text-sm">' +
            '<thead class="sticky top-0 z-10"><tr class="bg-[#F7F9FC] dark:bg-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">' +
              '<th class="py-3.5 px-4">Tanggal</th><th class="py-3.5 px-4">Karyawan &amp; Lokasi</th><th class="py-3.5 px-4">Kategori</th><th class="py-3.5 px-4">Detail Kejadian</th><th class="py-3.5 px-4">Pelapor</th><th class="py-3.5 px-4 text-right">Aksi</th>' +
            '</tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
              (rowsHtml || emptyIncHtml) +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ===== SUB-TAB SARAN PUBLIK (QR CODE 360°) & POSTER QR =====
  var FB_STATUS_META = {
    BARU: { label: 'Baru', cls: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200 dark:border-rose-500/30' },
    DITINJAU: { label: 'Ditinjau', cls: 'bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/15 dark:text-blue-300 border-blue-200 dark:border-blue-500/30' },
    JADI_INSIDEN: { label: 'Jadi Insiden', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30' },
    DIABAIKAN: { label: 'Diabaikan', cls: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-700' }
  };

  function buildPublicQrUrl(loc) {
    if (!loc) return '';
    var code = (loc.kode_lokasi || loc.id || '').trim();
    var slugQ = (activeCompany && activeCompany.slug) ? ('&c=' + encodeURIComponent(activeCompany.slug)) : '';
    return window.location.origin + '/saran.html?loc=' + encodeURIComponent(code) + slugQ;
  }

  function renderSubTabSaran() {
    var f = evalCache.fbFilter || { loc: '', status: 'ALL' };
    var locOpts = '<option value="">Semua Lokasi</option>' + (hrCache.locations || []).map(function(l) {
      return '<option value="' + escapeHtml(l.id) + '" ' + (f.loc === l.id ? 'selected' : '') + '>' + escapeHtml(l.nama_lokasi) + (l.kota ? (' (' + escapeHtml(l.kota) + ')') : '') + '</option>';
    }).join('');

    var filtered = (evalCache.publicFeedback || []).filter(function(fb) {
      if (f.loc && fb.location_id !== f.loc) return false;
      if (f.status !== 'ALL' && fb.status !== f.status) return false;
      return true;
    });

    var newCnt = (evalCache.publicFeedback || []).filter(function(x) { return x.status === 'BARU'; }).length;

    var rowsHtml = filtered.map(function(fb) {
      var st = FB_STATUS_META[fb.status] || FB_STATUS_META.BARU;
      var locName = (fb.hris_locations && fb.hris_locations.nama_lokasi) || (getLocById(fb.location_id) ? getLocById(fb.location_id).nama_lokasi : '-');
      var ratingNum = Number(fb.rating) || 0;
      var ratingCls = ratingNum >= 4
        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
        : (ratingNum === 3
            ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
            : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200 dark:border-rose-500/30');

      var metaBits = [];
      if (fb.employee_name_hint) metaBits.push('Petugas: <b>' + escapeHtml(fb.employee_name_hint) + '</b>');
      if (fb.reporter_name) metaBits.push('Pelapor: ' + escapeHtml(fb.reporter_name));
      if (fb.reporter_contact) metaBits.push('WA: <span class="font-mono tabular-nums">' + escapeHtml(fb.reporter_contact) + '</span>');

      var fbSafePhoto = (typeof window.hrisResolvePhotoUrl === 'function')
        ? window.hrisResolvePhotoUrl(fb.photo_url)
        : (fb.photo_url && (/^(\/api\/photo\?|https?:\/\/)/i.test(String(fb.photo_url).trim())) ? String(fb.photo_url).trim() : '');
      var fbCap = 'Lampiran Saran Publik — ' + locName + ' (' + formatDateTimeWIB(fb.created_at) + ')';
      var fbPhotoHtml = fbSafePhoto
        ? '<div class="mt-1.5"><button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(fbSafePhoto) + '\', \'' + escapeHandlerString(fbCap) + '\')" class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-[#1D5BD6] text-[11px] font-semibold text-[#1D5BD6] dark:text-blue-400 transition-colors">' +
            '<img src="' + escapeHtml(fbSafePhoto) + '" alt="Foto saran" loading="lazy" class="w-6 h-6 rounded object-cover border border-slate-200 dark:border-slate-700" onerror="this.style.display=\'none\'" />' +
            '<span>Lihat Lampiran Foto</span>' +
          '</button></div>'
        : '';

      var actionsHtml = '<button type="button" onclick="window._hrEvalOpenFeedbackDrawer(\'' + escapeHandlerString(fb.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-blue-50 text-[#1D5BD6] dark:bg-blue-500/15 dark:text-blue-300 border border-blue-200/80 dark:border-blue-500/30 hover:bg-blue-100 dark:hover:bg-blue-500/25 transition-colors">Detail</button>';
      if (fb.status !== 'JADI_INSIDEN') {
        actionsHtml += '<button type="button" onclick="window._hrEvalOpenFeedbackToIncidentModal(\'' + escapeHandlerString(fb.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white whitespace-nowrap">+ Log Insiden</button>';
      }
      if (fb.status === 'BARU') {
        actionsHtml += '<button type="button" onclick="window._hrEvalSetFeedbackStatus(\'' + escapeHandlerString(fb.id) + '\', \'DITINJAU\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 whitespace-nowrap">Ditinjau</button>';
      }
      if (fb.status === 'BARU' || fb.status === 'DITINJAU') {
        actionsHtml += '<button type="button" onclick="window._hrEvalSetFeedbackStatus(\'' + escapeHandlerString(fb.id) + '\', \'DIABAIKAN\')" class="px-2.5 py-1 rounded-lg text-xs font-medium text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap">Abaikan</button>';
      }

      return '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
        '<td class="py-3 px-4 font-mono tabular-nums text-xs whitespace-nowrap">' + formatDateTimeWIB(fb.created_at) + '</td>' +
        '<td class="py-3 px-4">' +
          '<button type="button" onclick="window._hrEvalOpenFeedbackDrawer(\'' + escapeHandlerString(fb.id) + '\')" class="text-left font-semibold text-xs text-[#0F2942] dark:text-white hover:text-[#1D5BD6] dark:hover:text-blue-400 hover:underline">' + escapeHtml(locName) + '</button>' +
          '<div><span class="inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-teal-50 text-[#0D9488] dark:bg-teal-500/15 dark:text-teal-300 border border-teal-200/70 dark:border-teal-500/30">' + escapeHtml(fb.service_area) + '</span></div>' +
        '</td>' +
        '<td class="py-3 px-4 whitespace-nowrap"><span class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-mono tabular-nums font-bold border ' + ratingCls + '">' + ratingNum + ' / 5</span></td>' +
        '<td class="py-3 px-4 max-w-md">' +
          (String(fb.comment || '').trim()
            ? '<div class="text-xs text-slate-800 dark:text-slate-200 leading-relaxed line-clamp-2">' + escapeHtml(fb.comment) + '</div>'
            : '<div class="text-xs italic text-slate-400">(Tanpa komentar tertulis)</div>') +
          (metaBits.length ? '<div class="text-[11px] text-slate-500 dark:text-slate-400 mt-1">' + metaBits.join(' • ') + '</div>' : '') +
          fbPhotoHtml +
        '</td>' +
        '<td class="py-3 px-4 whitespace-nowrap"><span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap ' + st.cls + '">' + escapeHtml(st.label) + '</span></td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' + actionsHtml + '</div></td>' +
      '</tr>';
    }).join('');

    var hasFbFilter = !!(f.loc || (f.status && f.status !== 'ALL'));
    var emptyFbHtml = (typeof window.hrEmptyStateHtml === 'function')
      ? window.hrEmptyStateHtml({
          colspan: 6,
          title: hasFbFilter ? 'Tidak ada saran publik sesuai filter' : 'Belum ada masukan publik masuk',
          description: hasFbFilter ? 'Coba pilih lokasi atau status tinjauan lain.' : 'Cetak Poster QR Lokasi untuk mulai mengumpulkan feedback 360° dari pengguna area.',
          resetOnclick: hasFbFilter ? 'window._hrEvalResetFbFilters()' : ''
        })
      : '<tr><td colspan="6" class="py-8 px-4 text-center text-slate-400">Belum ada masukan publik masuk. Cetak Poster QR untuk mulai mengumpulkan feedback lokasi.</td></tr>';

    return '<div class="space-y-4">' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">' +
        '<div>' +
          '<h3 class="text-sm font-bold text-[#0F2942] dark:text-white">Kotak Saran Publik (QR Code 360°) ' + (newCnt > 0 ? '<span class="ml-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold font-mono tabular-nums bg-rose-600 text-white">' + newCnt + ' Baru</span>' : '') + '</h3>' +
          '<p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Masukan dari tamu/pengguna lokasi <b>tidak otomatis</b> memotong skor evaluasi. HR memverifikasi masukan valid sebelum menjadikannya Log Insiden (Komplain Klien / Apresiasi).</p>' +
        '</div>' +
        '<button onclick="window._hrEvalOpenQrPosterModal()" class="self-start sm:self-auto px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors shadow-sm whitespace-nowrap shrink-0">🖨 Buat / Cetak Poster QR Lokasi</button>' +
      '</div>' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">' +
        '<div class="p-4 border-b border-slate-200/80 dark:border-slate-800 bg-[#F7F9FC]/60 dark:bg-slate-900 flex flex-col sm:flex-row sm:items-center gap-2.5">' +
          '<select onchange="window._hrEvalSetFbFilter(\'loc\', this.value)" class="h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#1D5BD6]">' + locOpts + '</select>' +
          '<select onchange="window._hrEvalSetFbFilter(\'status\', this.value)" class="h-10 px-3 text-sm rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[#0F2942] dark:text-slate-100 focus:outline-none focus:border-[#1D5BD6]">' +
            '<option value="ALL" ' + (f.status === 'ALL' ? 'selected' : '') + '>Semua Status</option>' +
            '<option value="BARU" ' + (f.status === 'BARU' ? 'selected' : '') + '>Baru (Belum Ditinjau)</option>' +
            '<option value="DITINJAU" ' + (f.status === 'DITINJAU' ? 'selected' : '') + '>Ditinjau</option>' +
            '<option value="JADI_INSIDEN" ' + (f.status === 'JADI_INSIDEN' ? 'selected' : '') + '>Jadi Log Insiden</option>' +
            '<option value="DIABAIKAN" ' + (f.status === 'DIABAIKAN' ? 'selected' : '') + '>Diabaikan (Spam)</option>' +
          '</select>' +
        '</div>' +
        '<div class="hr-table-scroll">' +
          '<table class="hr-table-sticky w-full text-left border-collapse text-sm">' +
            '<thead class="sticky top-0 z-10"><tr class="bg-[#F7F9FC] dark:bg-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">' +
              '<th class="py-3.5 px-4">Waktu</th><th class="py-3.5 px-4">Lokasi &amp; Area</th><th class="py-3.5 px-4">Rating</th><th class="py-3.5 px-4">Masukan Publik</th><th class="py-3.5 px-4">Status</th><th class="py-3.5 px-4 text-right">Aksi HR</th>' +
            '</tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
              (rowsHtml || emptyFbHtml) +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  window._hrEvalResetFilters = function() {
    evalCache.filter = { q: '', loc: '', role: 'ALL', cond: 'ALL' };
    renderEvalPage();
  };

  window._hrEvalResetIncFilters = function() {
    evalCache.incFilter = { empId: '', cat: '' };
    renderEvalPage();
  };

  window._hrEvalResetFbFilters = function() {
    evalCache.fbFilter = { loc: '', status: 'ALL' };
    renderEvalPage();
  };

  function canAccessEvalRow(row) {
    return row && window.hrCanAccess('eval') && window.hrIsLocationAllowed(row.location_id) &&
      (!row.company_id || row.company_id === activeCompany.id);
  }

  window._hrEvalOpenIncidentDrawer = function(incId) {
    if (!window.hrDrawer) return;
    var inc = (evalCache.incidents || []).find(function(x) { return x.id === incId; });
    if (!canAccessEvalRow(inc)) return;

    var m = INCIDENT_META[inc.category] || INCIDENT_META.LAINNYA;
    var empObj = getEmpById(inc.employee_id);
    var empName = (inc.hris_employees && inc.hris_employees.nama_lengkap) || (empObj ? empObj.nama_lengkap : '-');
    var locName = (inc.hris_locations && inc.hris_locations.nama_lokasi) || (getLocById(inc.location_id) ? getLocById(inc.location_id).nama_lokasi : '-');
    var safePhoto = (typeof window.hrisResolvePhotoUrl === 'function')
      ? window.hrisResolvePhotoUrl(inc.photo_url)
      : (inc.photo_url && (/^(\/api\/photo\?|https?:\/\/)/i.test(String(inc.photo_url).trim())) ? String(inc.photo_url).trim() : '');
    var capPhoto = 'Bukti Insiden — ' + empName + ' (' + formatIndoDate(inc.incident_date) + ')';

    var bodyHtml =
      '<div class="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Tanggal Kejadian</span><span class="font-mono tabular-nums text-xs font-bold text-[#0F2942] dark:text-white">' + formatIndoDate(inc.incident_date) + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Karyawan</span><span class="text-xs font-bold text-[#0F2942] dark:text-white text-right">' + escapeHtml(empName) + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Lokasi Kejadian</span><span class="text-xs font-semibold text-[#0F2942] dark:text-slate-200 text-right">' + escapeHtml(locName) + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Pelapor / Sumber</span><span class="text-xs text-[#0F2942] dark:text-slate-200 text-right">' + escapeHtml(inc.reported_by || 'HR') + '</span></div>' +
      '</div>' +

      '<div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">' +
        '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">Laporan &amp; Kronologi Utuh</p>' +
        '<p class="text-sm font-bold text-[#0F2942] dark:text-white">' + escapeHtml(inc.title || '-') + '</p>' +
        '<p class="text-sm text-slate-700 dark:text-slate-300 whitespace-pre-line leading-relaxed">' + (inc.description ? escapeHtml(inc.description) : '<span class="italic text-slate-400">(Tidak ada uraian tambahan)</span>') + '</p>' +
      '</div>' +

      '<div>' +
        '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">Foto Bukti Kejadian</p>' +
        (safePhoto
          ? '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(safePhoto) + '\', \'' + escapeHandlerString(capPhoto) + '\')" class="group relative block w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 text-left">' +
              '<img src="' + escapeHtml(safePhoto) + '" alt="Bukti insiden" loading="lazy" class="w-full max-h-72 object-cover group-hover:scale-[1.01] transition-transform duration-150" />' +
              '<span class="absolute bottom-2.5 right-2.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#0F2942]/85 text-white">Perbesar Foto ↗</span>' +
            '</button>'
          : '<div class="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 bg-[#F7F9FC] dark:bg-slate-800/40 p-5 text-center text-xs text-slate-500 dark:text-slate-400">Tidak ada foto bukti pada log insiden ini.</div>') +
      '</div>';

    var footerHtml =
      '<button type="button" onclick="window.hrDrawer.close()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Tutup</button>' +
      '<button type="button" onclick="window.hrDrawer.close(); window._hrEvalDeleteIncident(\'' + escapeHandlerString(inc.id) + '\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-rose-600 hover:bg-rose-700 text-white transition-colors shadow-sm">Hapus Catatan</button>';

    window.hrDrawer.open({
      title: inc.title || 'Detail Log Insiden',
      subtitle: empName + ' • ' + locName,
      badgeHtml: '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ' + m.cls + '">' + escapeHtml(m.label) + '</span>',
      bodyHtml: bodyHtml,
      footerHtml: footerHtml,
      widthClass: 'max-w-xl'
    });
  };

  window._hrEvalOpenFeedbackDrawer = function(fbId) {
    if (!window.hrDrawer) return;
    var fb = (evalCache.publicFeedback || []).find(function(x) { return x.id === fbId; });
    if (!canAccessEvalRow(fb)) return;

    var st = FB_STATUS_META[fb.status] || FB_STATUS_META.BARU;
    var locName = (fb.hris_locations && fb.hris_locations.nama_lokasi) || (getLocById(fb.location_id) ? getLocById(fb.location_id).nama_lokasi : '-');
    var ratingNum = Number(fb.rating) || 0;
    var ratingCls = ratingNum >= 4
      ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
      : (ratingNum === 3
          ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border-amber-200 dark:border-amber-500/30'
          : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200 dark:border-rose-500/30');

    var safePhoto = (typeof window.hrisResolvePhotoUrl === 'function')
      ? window.hrisResolvePhotoUrl(fb.photo_url)
      : (fb.photo_url && (/^(\/api\/photo\?|https?:\/\/)/i.test(String(fb.photo_url).trim())) ? String(fb.photo_url).trim() : '');
    var capPhoto = 'Bukti Saran Publik — ' + locName + ' (' + formatDateTimeWIB(fb.created_at) + ')';

    var linkedInc = fb.incident_id ? (evalCache.incidents || []).find(function(x) { return x.id === fb.incident_id; }) : null;
    var followPhoto = (linkedInc && linkedInc.photo_url)
      ? ((typeof window.hrisResolvePhotoUrl === 'function') ? window.hrisResolvePhotoUrl(linkedInc.photo_url) : linkedInc.photo_url)
      : '';

    var bodyHtml =
      '<div class="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Waktu Masuk</span><span class="font-mono tabular-nums text-xs font-bold text-[#0F2942] dark:text-white">' + formatDateTimeWIB(fb.created_at) + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Lokasi Penempatan</span><span class="text-xs font-bold text-[#0F2942] dark:text-white text-right">' + escapeHtml(locName) + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Area Layanan</span><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-teal-50 text-[#0D9488] dark:bg-teal-500/15 dark:text-teal-300 border border-teal-200/70 dark:border-teal-500/30">' + escapeHtml(fb.service_area || '-') + '</span></div>' +
        '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Rating Kepuasan</span><span class="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-mono tabular-nums font-bold border ' + ratingCls + '">' + ratingNum + ' / 5</span></div>' +
        (fb.employee_name_hint ? '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Petugas Disebut</span><span class="text-xs font-semibold text-[#0F2942] dark:text-slate-200 text-right">' + escapeHtml(fb.employee_name_hint) + '</span></div>' : '') +
        (fb.reporter_name ? '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Nama Pelapor</span><span class="text-xs text-[#0F2942] dark:text-slate-200 text-right">' + escapeHtml(fb.reporter_name) + '</span></div>' : '') +
        (fb.reporter_contact ? '<div class="px-4 py-2.5 flex items-center justify-between gap-3"><span class="text-xs text-slate-500 dark:text-slate-400">Kontak / WA</span><span class="font-mono tabular-nums text-xs text-[#0F2942] dark:text-slate-200">' + escapeHtml(fb.reporter_contact) + '</span></div>' : '') +
      '</div>' +

      '<div class="rounded-xl border border-slate-200 dark:border-slate-800 p-4">' +
        '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">Teks Masukan / Laporan Utuh</p>' +
        '<p class="text-sm text-[#0F2942] dark:text-slate-200 whitespace-pre-line leading-relaxed">' + (String(fb.comment || '').trim() ? escapeHtml(fb.comment) : '<span class="italic text-slate-400">(Tanpa komentar tertulis)</span>') + '</p>' +
      '</div>' +

      '<div>' +
        '<p class="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">Foto Bukti Kejadian</p>' +
        (safePhoto
          ? '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(safePhoto) + '\', \'' + escapeHandlerString(capPhoto) + '\')" class="group relative block w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 text-left">' +
              '<img src="' + escapeHtml(safePhoto) + '" alt="Lampiran saran publik" loading="lazy" class="w-full max-h-72 object-cover group-hover:scale-[1.01] transition-transform duration-150" />' +
              '<span class="absolute bottom-2.5 right-2.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#0F2942]/85 text-white">Perbesar Foto ↗</span>' +
            '</button>'
          : '<div class="rounded-xl border border-dashed border-slate-200 dark:border-slate-700 bg-[#F7F9FC] dark:bg-slate-800/40 p-5 text-center text-xs text-slate-500 dark:text-slate-400">Tidak ada lampiran foto pada masukan publik ini.</div>') +
      '</div>' +

      (linkedInc
        ? '<div class="rounded-xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 space-y-2">' +
            '<p class="text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">Tindak Lanjut: Log Insiden Terkait</p>' +
            '<p class="text-xs font-bold text-[#0F2942] dark:text-white">' + escapeHtml(linkedInc.title || '-') + '</p>' +
            (linkedInc.description ? '<p class="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line">' + escapeHtml(linkedInc.description) + '</p>' : '') +
            (followPhoto && followPhoto !== safePhoto
              ? '<button type="button" onclick="window.hrPreviewPhoto(\'' + escapeHandlerString(followPhoto) + '\', \'Foto Tindak Lanjut — ' + escapeHandlerString(linkedInc.title || locName) + '\')" class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-700 text-[#1D5BD6] dark:text-blue-400">Lihat Foto Tindak Lanjut ↗</button>'
              : '') +
          '</div>'
        : '');

    var footerHtml = '<button type="button" onclick="window.hrDrawer.close()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Tutup</button>';
    if (fb.status === 'BARU' || fb.status === 'DITINJAU') {
      footerHtml += '<button type="button" onclick="window.hrDrawer.close(); window._hrEvalSetFeedbackStatus(\'' + escapeHandlerString(fb.id) + '\', \'DIABAIKAN\')" class="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors">Abaikan</button>';
    }
    if (fb.status === 'BARU') {
      footerHtml += '<button type="button" onclick="window.hrDrawer.close(); window._hrEvalSetFeedbackStatus(\'' + escapeHandlerString(fb.id) + '\', \'DITINJAU\')" class="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white dark:bg-slate-800 text-[#0F2942] dark:text-slate-100 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors">Tandai Ditinjau</button>';
    }
    if (fb.status !== 'JADI_INSIDEN') {
      footerHtml += '<button type="button" onclick="window.hrDrawer.close(); window._hrEvalOpenFeedbackToIncidentModal(\'' + escapeHandlerString(fb.id) + '\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors shadow-sm">+ Jadikan Log Insiden</button>';
    }

    window.hrDrawer.open({
      title: 'Saran Publik — ' + locName,
      subtitle: (fb.service_area || 'Layanan') + ' • ' + formatDateTimeWIB(fb.created_at),
      badgeHtml: '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold border ' + st.cls + '">' + escapeHtml(st.label) + '</span>',
      bodyHtml: bodyHtml,
      footerHtml: footerHtml,
      widthClass: 'max-w-xl'
    });
  };

  window._hrEvalSetFbFilter = function(k, v) {
    evalCache.fbFilter[k] = v;
    renderEvalPage();
  };

  window._hrEvalSetFeedbackStatus = function(fbId, nextStatus) {
    var fb = evalCache.publicFeedback.find(function(row) { return row.id === fbId; });
    if (!canAccessEvalRow(fb) || !['DITINJAU', 'DIABAIKAN'].includes(nextStatus)) return;
    sb.from('os_public_feedback')
      .update({ status: nextStatus })
      .eq('id', fbId)
      .eq('company_id', activeCompany.id)
      .then(function(r) {
        if (r.error) showToast('Gagal ubah status: ' + r.error.message, true);
        else loadEvalData(true).then(function() { showToast('Status saran diperbarui'); });
      });
  };

  window._hrEvalOpenFeedbackToIncidentModal = function(fbId) {
    var fb = (evalCache.publicFeedback || []).find(function(x) { return x.id === fbId; });
    if (!canAccessEvalRow(fb)) return;
    var locName = (fb.hris_locations && fb.hris_locations.nama_lokasi) || (getLocById(fb.location_id) ? getLocById(fb.location_id).nama_lokasi : '-');
    var locEmps = (hrCache.employees || []).filter(function(e) { return e.status_kerja === 'AKTIF' && e.location_id === fb.location_id; });
    var otherEmps = (hrCache.employees || []).filter(function(e) { return e.status_kerja === 'AKTIF' && e.location_id !== fb.location_id; });

    var empOpts = '';
    if (locEmps.length) {
      empOpts += '<optgroup label="Personel di ' + escapeHtml(locName) + '">' + locEmps.map(function(e) {
        return '<option value="' + escapeHtml(e.id) + '">' + escapeHtml(e.nama_lengkap) + ' (' + escapeHtml(e.jabatan || e.kategori) + ')</option>';
      }).join('') + '</optgroup>';
    }
    if (otherEmps.length) {
      empOpts += '<optgroup label="Lokasi Lainnya">' + otherEmps.map(function(e) {
        return '<option value="' + escapeHtml(e.id) + '">' + escapeHtml(e.nama_lengkap) + ' — ' + escapeHtml(getEmpLocName(e)) + '</option>';
      }).join('') + '</optgroup>';
    }

    var defCat = Number(fb.rating) >= 4 ? 'APRESIASI' : 'KOMPLAIN_KLIEN';
    var defDate = getDateWIB(fb.created_at) || getTodayWIB();
    var defTitle = '[' + fb.service_area + '] Masukan QR Publik (Rating ' + fb.rating + '/5)';
    var defRep = fb.reporter_name ? ('QR Publik — ' + fb.reporter_name) : 'QR Publik (Anonim)';
    var fbPhotoSafe = (typeof window.hrisResolvePhotoUrl === 'function')
      ? window.hrisResolvePhotoUrl(fb.photo_url)
      : (fb.photo_url || '');

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold">Konversi Saran Publik ke Log Insiden</h3><p class="text-xs text-slate-500">Lokasi: <b>' + escapeHtml(locName) + '</b> • Area: ' + escapeHtml(fb.service_area) + ' • Rating: ' + escapeHtml(fb.rating) + '/5</p></div>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5 mb-4">' +
        '<div class="text-slate-700 dark:text-slate-200">"' + escapeHtml(fb.comment) + '"</div>' +
        (fb.employee_name_hint ? '<div class="text-[11px] font-semibold text-[#1D5BD6] dark:text-blue-400">Petunjuk nama petugas dari pelapor: ' + escapeHtml(fb.employee_name_hint) + '</div>' : '') +
        (fbPhotoSafe ? '<div class="pt-1"><a href="' + escapeHtml(fbPhotoSafe) + '" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-2 text-[11px] font-semibold text-[#1D5BD6] hover:underline"><img src="' + escapeHtml(fbPhotoSafe) + '" alt="Lampiran" class="w-10 h-10 rounded-lg object-cover border border-slate-200" /><span>Foto lampiran akan ikut disimpan ke Log Insiden</span></a></div>' : '') +
      '</div>' +
      '<form onsubmit="window._hrEvalSubmitFeedbackToIncident(event, \'' + escapeHandlerString(fb.id) + '\')" class="space-y-3.5">' +
        '<div><label class="' + LBL_CLS + '">Pilih Karyawan Terkait</label><select id="fb-inc-emp" required class="' + INP_CLS + '">' + (empOpts || '<option value="">Belum ada karyawan aktif</option>') + '</select></div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Kategori Log</label><select id="fb-inc-cat" class="' + INP_CLS + '">' +
            '<option value="KOMPLAIN_KLIEN" ' + (defCat === 'KOMPLAIN_KLIEN' ? 'selected' : '') + '>Komplain Klien</option>' +
            '<option value="APRESIASI" ' + (defCat === 'APRESIASI' ? 'selected' : '') + '>Apresiasi / Pujian</option>' +
            '<option value="TEGURAN">Teguran Lisan/Tertulis</option>' +
            '<option value="LAINNYA">Catatan Lainnya</option>' +
          '</select></div>' +
          '<div><label class="' + LBL_CLS + '">Tanggal Kejadian</label><input type="date" id="fb-inc-date" value="' + escapeHtml(defDate) + '" required class="' + INP_CLS + '" /></div>' +
        '</div>' +
        '<div><label class="' + LBL_CLS + '">Judul Singkat</label><input id="fb-inc-title" value="' + escapeHtml(defTitle) + '" required class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Kronologi / Keterangan</label><textarea id="fb-inc-desc" rows="2" class="' + INP_CLS + '">' + escapeHtml(fb.comment) + '</textarea></div>' +
        '<div><label class="' + LBL_CLS + '">Sumber / Pelapor</label><input id="fb-inc-rep" value="' + escapeHtml(defRep) + '" class="' + INP_CLS + '" /></div>' +
        '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="submit" id="btn-fb-inc-save" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white">Simpan ke Log Insiden</button>' +
        '</div>' +
      '</form>'
    );
  };

  window._hrEvalSubmitFeedbackToIncident = function(ev, fbId) {
    ev.preventDefault();
    var fb = (evalCache.publicFeedback || []).find(function(x) { return x.id === fbId; });
    if (!canAccessEvalRow(fb)) return;
    var empId = document.getElementById('fb-inc-emp').value;
    if (!empId) { showToast('Pilih karyawan terkait terlebih dahulu.', true); return; }
    if (!canAccessEvalRow(getEmpById(empId))) return;
    var cat = document.getElementById('fb-inc-cat').value;
    var sev = cat === 'APRESIASI' ? 'POSITIF' : (cat === 'SP' ? 'TINGGI' : 'SEDANG');
    var btn = document.getElementById('btn-fb-inc-save');
    btn.disabled = true; btn.textContent = 'Menyimpan...';

    sb.auth.getUser().then(function(uRes) {
      var uid = (uRes.data && uRes.data.user) ? uRes.data.user.id : null;
      var baseRow = {
        company_id: activeCompany.id,
        employee_id: empId,
        location_id: fb.location_id,
        incident_date: document.getElementById('fb-inc-date').value || getTodayWIB(),
        category: cat,
        severity: sev,
        title: document.getElementById('fb-inc-title').value.trim(),
        description: document.getElementById('fb-inc-desc').value.trim() || null,
        reported_by: document.getElementById('fb-inc-rep').value.trim() || 'QR Publik',
        created_by: uid
      };
      var rowWithPhoto = fb.photo_url ? Object.assign({}, baseRow, { photo_url: fb.photo_url }) : baseRow;
      return sb.from('os_incidents').insert([rowWithPhoto]).select('id').single().then(function(incRes) {
        if (fb.photo_url && incRes.error && String(incRes.error.message || '').toLowerCase().indexOf('photo_url') !== -1) {
          return sb.from('os_incidents').insert([baseRow]).select('id').single();
        }
        return incRes;
      });
    }).then(function(incRes) {
      if (incRes.error) throw incRes.error;
      return sb.from('os_public_feedback')
        .update({ status: 'JADI_INSIDEN', linked_incident_id: incRes.data.id })
        .eq('id', fbId)
        .eq('company_id', activeCompany.id);
    }).then(function(updRes) {
      if (updRes.error) throw updRes.error;
      closeModal();
      loadEvalData(true).then(function() { showToast('Berhasil disimpan ke Log Insiden'); });
    }).catch(function(err) {
      btn.disabled = false; btn.textContent = 'Simpan ke Log Insiden';
      showToast('Gagal menyimpan: ' + (err && err.message ? err.message : 'Error'), true);
    });
  };

  window._hrEvalOpenQrPosterModal = function() {
    var locs = hrCache.locations || [];
    if (!locs.length) {
      showToast('Tambahkan minimal 1 lokasi penempatan terlebih dahulu.', true);
      return;
    }
    var locOpts = locs.map(function(l) {
      return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + (l.kota ? (' (' + escapeHtml(l.kota) + ')') : '') + ' — ' + escapeHtml(l.kode_lokasi || '-') + '</option>';
    }).join('');

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold">🖨 Buat &amp; Cetak Poster QR Feedback Lokasi</h3><p class="text-xs text-slate-500">QR Code statis siap ditempel di lobi, meja layanan, atau area operasional klien.</p></div>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<div class="space-y-4">' +
        '<div><label class="' + LBL_CLS + '">Pilih Lokasi Penempatan</label><select id="qr-loc-select" onchange="window._hrEvalRenderQrPreview()" class="' + INP_CLS + '">' + locOpts + '</select></div>' +
        '<div class="p-5 rounded-2xl bg-[#F7F9FC] dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 flex flex-col items-center text-center space-y-3">' +
          '<div id="qr-preview-box" class="bg-white p-3 border border-slate-300 inline-flex items-center justify-center min-w-[224px] min-h-[224px]"></div>' +
          '<div id="qr-preview-url" class="text-[11px] font-mono text-slate-500 break-all max-w-full"></div>' +
        '</div>' +
        '<div class="flex flex-wrap justify-between items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="window._hrEvalCopyQrUrl()" class="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50">📋 Salin Tautan</button>' +
          '<div class="flex gap-2">' +
            '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Tutup</button>' +
            '<button type="button" onclick="window._hrEvalPrintQrPoster()" class="px-4 py-2 rounded-xl text-sm font-bold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white">🖨 Cetak Poster QR (A4)</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    );
    setTimeout(function() { window._hrEvalRenderQrPreview(); }, 30);
  };

  window._hrEvalRenderQrPreview = function() {
    var sel = document.getElementById('qr-loc-select');
    var box = document.getElementById('qr-preview-box');
    var urlEl = document.getElementById('qr-preview-url');
    if (!sel || !box) return;
    var loc = getLocById(sel.value);
    if (!loc) return;
    var url = buildPublicQrUrl(loc);
    if (urlEl) urlEl.textContent = url;
    box.innerHTML = '';
    if (typeof QRCode === 'undefined') {
      box.innerHTML = '<div class="text-xs text-rose-600 p-4">Library QRCode belum termuat. Periksa koneksi internet lalu muat ulang halaman.</div>';
      return;
    }
    new QRCode(box, {
      text: url,
      width: 200,
      height: 200,
      colorDark: '#0F172A',
      colorLight: '#FFFFFF',
      correctLevel: QRCode.CorrectLevel.H
    });
  };

  window._hrEvalCopyQrUrl = function() {
    var sel = document.getElementById('qr-loc-select');
    var loc = sel ? getLocById(sel.value) : null;
    if (!loc) return;
    window._hrEvalCopyLink(buildPublicQrUrl(loc));
  };

  window._hrEvalPrintQrPoster = function() {
    var sel = document.getElementById('qr-loc-select');
    var box = document.getElementById('qr-preview-box');
    if (!sel || !box) return;
    var loc = getLocById(sel.value);
    if (!loc) return;

    var qrSrc = '';
    var cvs = box.querySelector('canvas');
    var img = box.querySelector('img');
    if (cvs && cvs.toDataURL) qrSrc = cvs.toDataURL('image/png');
    else if (img && img.src) qrSrc = img.src;
    if (!qrSrc) {
      showToast('QR Code belum siap dicetak.', true);
      return;
    }

    var b = (activeCompany && activeCompany.branding) || {};
    var compName = String(b.company_name || 'PERUSAHAAN').trim().toUpperCase();
    var locTitle = loc.nama_lokasi + (loc.kota ? (' — ' + loc.kota) : '');
    var url = buildPublicQrUrl(loc);

    var w = window.open('', '_blank', 'width=860,height=760');
    if (!w) { showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak poster.', true); return; }

    var html = '<!DOCTYPE html><html lang="id"><head><meta name="robots" content="noindex, nofollow" /><meta charset="UTF-8" /><title>Poster QR Feedback — ' + escapeHtml(loc.nama_lokasi) + '</title>' +
      '<style>' +
        '@page{size:A4 portrait;margin:14mm;}' +
        '*{box-sizing:border-box;font-family:Arial,Helvetica,sans-serif;}' +
        'body{margin:0;background:#E2E8F0;color:#0F172A;}' +
        '.toolbar{background:#0F2942;color:#FFFFFF;padding:10px 18px;display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #1D5BD6;font-size:12px;}' +
        '.toolbar button{background:#1D5BD6;color:#FFFFFF;border:none;padding:8px 16px;font-weight:700;cursor:pointer;font-size:12px;}' +
        '.poster{width:210mm;min-height:297mm;margin:14px auto;background:#FFFFFF;padding:18mm 18mm;border:2px solid #0F2942;display:flex;flex-direction:column;justify-content:space-between;text-align:center;}' +
        '.top-bar{border-bottom:3px double #0F2942;padding-bottom:12px;}' +
        '.top-bar img{max-height:56px;max-width:180px;object-fit:contain;margin-bottom:6px;}' +
        '.comp{font-size:15pt;font-weight:700;letter-spacing:0.05em;color:#0F2942;}' +
        '.headline{font-size:24pt;font-weight:700;color:#0F2942;margin:18px 0 8px;line-height:1.2;}' +
        '.subhead{font-size:13pt;color:#334155;margin:0 0 18px;line-height:1.4;}' +
        '.loc-box{display:inline-block;border:2px solid #0F2942;background:#F8FAFC;padding:8px 22px;font-size:13pt;font-weight:700;color:#0F2942;margin-bottom:22px;}' +
        '.qr-frame{display:inline-block;padding:16px;border:3px solid #0F2942;background:#FFFFFF;margin:0 auto;}' +
        '.qr-frame img{width:260px;height:260px;display:block;}' +
        '.steps{width:100%;border-collapse:collapse;margin-top:24px;}' +
        '.steps td{border:1px solid #334155;padding:10px 8px;width:33.33%;font-size:10.5pt;background:#F8FAFC;}' +
        '.steps strong{display:block;font-size:11.5pt;color:#0F2942;margin-bottom:3px;}' +
        '.areas{margin-top:16px;font-size:10.5pt;color:#334155;font-weight:700;letter-spacing:0.02em;}' +
        '.foot{border-top:1px solid #94A3B8;padding-top:10px;margin-top:18px;font-size:9pt;color:#475569;}' +
        '@media print{body{background:#FFFFFF !important;-webkit-print-color-adjust:exact;print-color-adjust:exact;}.toolbar{display:none !important;}.poster{width:auto;min-height:268mm;margin:0;border:2px solid #0F2942;}}' +
      '</style></head><body>' +
      '<div class="toolbar"><span>Pratinjau Poster QR A4 — ' + escapeHtml(loc.nama_lokasi) + '</span><button onclick="window.print()">Cetak Poster / Simpan PDF</button></div>' +
      '<div class="poster">' +
        '<div class="top-bar">' +
          (b.logo_url ? '<div><img src="' + escapeHtml(b.logo_url) + '" alt="Logo" /></div>' : '') +
          '<div class="comp">' + escapeHtml(compName) + '</div>' +
        '</div>' +
        '<div>' +
          '<div class="headline">BANTU KAMI MENINGKATKAN LAYANAN</div>' +
          '<div class="subhead">Sampaikan saran, komplain, atau apresiasi Anda terhadap kinerja petugas kami.<br>Cukup pindai QR Code di bawah ini (kurang dari 20 detik, tanpa login).</div>' +
          '<div class="loc-box">LOKASI: ' + escapeHtml(locTitle.toUpperCase()) + '</div>' +
          '<div><div class="qr-frame"><img src="' + escapeHtml(qrSrc) + '" alt="QR Code Kotak Saran" /></div></div>' +
          '<table class="steps"><tr>' +
            '<td><strong>1. Buka Kamera HP</strong>Arahkan kamera atau pemindai QR ke kode di atas.</td>' +
            '<td><strong>2. Pilih Area &amp; Nilai</strong>Pilih area layanan dan beri tingkat kepuasan 1–5.</td>' +
            '<td><strong>3. Kirim Masukan</strong>Masukan Anda langsung ditinjau tim Manajemen &amp; HR.</td>' +
          '</tr></table>' +
          '<div class="areas">Area Layanan: Kebersihan • Keamanan • Pelayanan / Front Office • Driver / Umum</div>' +
        '</div>' +
        '<div class="foot">' +
          'Tautan langsung: <b>' + escapeHtml(url) + '</b> • Kode Lokasi: <b>' + escapeHtml(loc.kode_lokasi || '-') + '</b>' +
        '</div>' +
      '</div>' +
      '</body></html>';
    w.document.open();
    w.document.write(html);
    w.document.close();
  };

  // ===== SUB-TAB 5 (BARU V2): PENGATURAN INDIKATOR PENILAIAN CUSTOM =====
  function renderSubTabIndikator() {
    var activeRole = evalCache.activeCriteriaRole || 'korlap_to_os';
    var roleMeta = CRITERIA_ROLES.find(function(r) { return r.key === activeRole; }) || CRITERIA_ROLES[0];
    var list = evalCache.criteria
      .filter(function(c) { return c.target_role === activeRole; })
      .sort(function(a, b) { return (a.sort_order - b.sort_order) || (a.created_at < b.created_at ? -1 : 1); });

    var activeCount = list.filter(function(c) { return c.is_active; }).length;
    var nextOrder = list.length ? (Math.max.apply(null, list.map(function(c) { return c.sort_order || 0; })) + 1) : 1;

    var roleTabs = CRITERIA_ROLES.map(function(r) {
      var cnt = evalCache.criteria.filter(function(c) { return c.target_role === r.key && c.is_active; }).length;
      var act = r.key === activeRole;
      return '<button onclick="window._hrEvalSetCriteriaRole(\'' + r.key + '\')" class="px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ' +
        (act ? 'bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white border-[#1D5BD6]' : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800') + '">' +
        escapeHtml(r.label) + ' <span class="font-mono opacity-75">(' + cnt + ')</span></button>';
    }).join('');

    var rowsHtml = list.map(function(c, idx) {
      return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 ' + (!c.is_active ? 'opacity-55' : '') + '">' +
        '<td class="py-3 px-4 font-mono text-xs font-bold whitespace-nowrap">' +
          '<div class="inline-flex items-center gap-1">' +
            '<span class="w-5 text-center">' + escapeHtml((c.sort_order || idx + 1)) + '</span>' +
            '<button onclick="window._hrEvalMoveCriteria(\'' + escapeHandlerString(c.id) + '\', -1)" ' + (idx === 0 ? 'disabled' : '') + ' title="Naikkan urutan" class="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[10px] disabled:opacity-30">↑</button>' +
            '<button onclick="window._hrEvalMoveCriteria(\'' + escapeHandlerString(c.id) + '\', 1)" ' + (idx === list.length - 1 ? 'disabled' : '') + ' title="Turunkan urutan" class="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[10px] disabled:opacity-30">↓</button>' +
          '</div>' +
        '</td>' +
        '<td class="py-3 px-4">' +
          '<div class="font-semibold text-sm">' + escapeHtml(c.label) + '</div>' +
          '<div class="text-xs text-slate-500 mt-0.5">' + escapeHtml(c.description || '—') + '</div>' +
          '<div class="text-[10px] font-mono text-slate-400 mt-0.5">kode: ' + escapeHtml(c.code) + '</div>' +
        '</td>' +
        '<td class="py-3 px-4 whitespace-nowrap">' +
          (c.is_active
            ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">Aktif</span>'
            : '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">Nonaktif</span>') +
        '</td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' +
          '<button onclick="window._hrEvalOpenEditCriteriaModal(\'' + escapeHandlerString(c.id) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Edit</button>' +
          '<button onclick="window._hrEvalToggleCriteria(\'' + escapeHandlerString(c.id) + '\', ' + (!c.is_active) + ')" class="px-2.5 py-1 rounded-lg text-xs font-semibold ' + (c.is_active ? 'text-amber-700 bg-amber-50 dark:bg-amber-500/15 dark:text-amber-300' : 'text-emerald-700 bg-emerald-50 dark:bg-emerald-500/15 dark:text-emerald-300') + '">' + (c.is_active ? 'Nonaktifkan' : 'Aktifkan') + '</button>' +
        '</div></td>' +
      '</tr>';
    }).join('');

    return '<div class="space-y-4">' +
      '<div class="flex flex-wrap gap-2">' + roleTabs + '</div>' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 shadow-sm">' +
        '<div class="flex flex-wrap items-start justify-between gap-2 mb-4">' +
          '<div>' +
            '<h3 class="text-sm font-bold">+ Tambah Indikator — ' + escapeHtml(roleMeta.label) + '</h3>' +
            '<p class="text-xs text-slate-500 mt-0.5">' + escapeHtml(roleMeta.desc) + '</p>' +
          '</div>' +
          '<span class="text-[11px] text-slate-500 bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded-lg">Perubahan berlaku untuk periode baru (arsip lama aman via snapshot)</span>' +
        '</div>' +
        '<form onsubmit="window._hrEvalAddCriteria(event)" class="grid grid-cols-1 sm:grid-cols-12 gap-3">' +
          '<div class="sm:col-span-4"><label class="' + LBL_CLS + '">Nama Indikator</label><input id="cr-label" required placeholder="Contoh: Kerapian Seragam & APD" class="' + INP_CLS + '" /></div>' +
          '<div class="sm:col-span-6"><label class="' + LBL_CLS + '">Deskripsi Singkat (Panduan Penilai)</label><input id="cr-desc" placeholder="Penjelasan singkat apa yang dinilai..." class="' + INP_CLS + '" /></div>' +
          '<div class="sm:col-span-2"><label class="' + LBL_CLS + '">Urutan</label><input type="number" id="cr-order" value="' + nextOrder + '" min="1" required class="' + INP_CLS + ' font-mono" /></div>' +
          '<div class="sm:col-span-12 flex justify-end"><button type="submit" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Indikator</button></div>' +
        '</form>' +
      '</div>' +
      (activeCount === 0 ? '<div class="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">Peringatan: Tidak ada indikator aktif pada jalur ini. Sistem akan menggunakan indikator default hingga minimal 1 indikator diaktifkan.</div>' : '') +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">' +
        '<div class="hr-table-scroll">' +
          '<table class="hr-table-sticky w-full text-left border-collapse text-sm">' +
            '<thead class="sticky top-0 z-10"><tr class="bg-[#F7F9FC] dark:bg-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">' +
              '<th class="py-3.5 px-4">Urutan</th><th class="py-3.5 px-4">Indikator &amp; Panduan</th><th class="py-3.5 px-4">Status</th><th class="py-3.5 px-4 text-right">Aksi</th>' +
            '</tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
              (rowsHtml || (typeof window.hrEmptyStateHtml === 'function'
                ? window.hrEmptyStateHtml({
                    colspan: 4,
                    title: 'Belum ada indikator pada jalur ini',
                    description: 'Gunakan formulir "+ Tambah Indikator" di atas untuk menambahkan kriteria penilaian.'
                  })
                : '<tr><td colspan="4" class="py-8 px-4 text-center text-slate-400">Belum ada indikator pada jalur ini.</td></tr>')) +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  window._hrEvalSetCriteriaRole = function(role) {
    evalCache.activeCriteriaRole = role;
    renderEvalPage();
  };

  window._hrEvalAddCriteria = function(ev) {
    ev.preventDefault();
    var role = evalCache.activeCriteriaRole;
    var label = document.getElementById('cr-label').value.trim();
    var desc = document.getElementById('cr-desc').value.trim();
    var order = parseInt(document.getElementById('cr-order').value, 10) || 1;
    if (!label) return;

    var baseCode = slugifyCode(label);
    var code = baseCode;
    var exists = function(cd) {
      return evalCache.criteria.some(function(c) { return c.target_role === role && c.code === cd; });
    };
    var n = 2;
    while (exists(code)) { code = baseCode + '_' + n; n++; }

    sb.from('os_eval_criteria').insert([{
      company_id: activeCompany.id,
      target_role: role,
      code: code,
      label: label,
      description: desc || null,
      sort_order: order,
      is_active: true
    }]).then(function(r) {
      if (r.error) showToast('Gagal tambah indikator: ' + r.error.message, true);
      else loadEvalData(true).then(function() { showToast('Indikator baru ditambahkan'); });
    });
  };

  window._hrEvalOpenEditCriteriaModal = function(id) {
    var c = evalCache.criteria.find(function(x) { return x.id === id; });
    if (!c) return;
    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<h3 class="text-base font-bold">Edit Indikator Penilaian</h3>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<form onsubmit="window._hrEvalSaveEditCriteria(event, \'' + escapeHandlerString(c.id) + '\')" class="space-y-4">' +
        '<div><label class="' + LBL_CLS + '">Nama Indikator</label><input id="ecr-label" value="' + escapeHtml(c.label) + '" required class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Deskripsi Singkat</label><input id="ecr-desc" value="' + escapeHtml(c.description || '') + '" class="' + INP_CLS + '" /></div>' +
        '<div><label class="' + LBL_CLS + '">Urutan Tampil</label><input type="number" id="ecr-order" value="' + escapeHtml((c.sort_order || 1)) + '" min="1" required class="' + INP_CLS + ' font-mono" /></div>' +
        '<div class="flex justify-end gap-2 pt-2">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="submit" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan</button>' +
        '</div>' +
      '</form>'
    );
  };

  window._hrEvalSaveEditCriteria = function(ev, id) {
    ev.preventDefault();
    sb.from('os_eval_criteria').update({
      label: document.getElementById('ecr-label').value.trim(),
      description: document.getElementById('ecr-desc').value.trim() || null,
      sort_order: parseInt(document.getElementById('ecr-order').value, 10) || 1,
      updated_at: new Date().toISOString()
    }).eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal: ' + r.error.message, true);
      else { closeModal(); loadEvalData(true).then(function() { showToast('Indikator diperbarui'); }); }
    });
  };

  window._hrEvalToggleCriteria = function(id, nextActive) {
    sb.from('os_eval_criteria').update({
      is_active: !!nextActive,
      updated_at: new Date().toISOString()
    }).eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal: ' + r.error.message, true);
      else loadEvalData(true).then(function() { showToast(nextActive ? 'Indikator diaktifkan' : 'Indikator dinonaktifkan'); });
    });
  };

  window._hrEvalMoveCriteria = function(id, dir) {
    var role = evalCache.activeCriteriaRole;
    var list = evalCache.criteria
      .filter(function(c) { return c.target_role === role; })
      .sort(function(a, b) { return (a.sort_order - b.sort_order) || (a.created_at < b.created_at ? -1 : 1); });
    var idx = list.findIndex(function(c) { return c.id === id; });
    var swapIdx = idx + dir;
    if (idx < 0 || swapIdx < 0 || swapIdx >= list.length) return;

    var cur = list[idx], target = list[swapIdx];
    var oCur = cur.sort_order || (idx + 1);
    var oTgt = target.sort_order || (swapIdx + 1);
    if (oCur === oTgt) { oCur = idx + 1; oTgt = swapIdx + 1; }

    Promise.all([
      sb.from('os_eval_criteria').update({ sort_order: oTgt, updated_at: new Date().toISOString() }).eq('id', cur.id).eq('company_id', activeCompany.id),
      sb.from('os_eval_criteria').update({ sort_order: oCur, updated_at: new Date().toISOString() }).eq('id', target.id).eq('company_id', activeCompany.id)
    ]).then(function() {
      loadEvalData(true);
    });
  };

  // ===== MODAL PENYESUAIAN HR OPSIONAL (+/- POIN + CATATAN) =====
  window._hrEvalOpenAdjModal = function(empId) {
    var period = getSelectedPeriod();
    var emp = getEmpById(empId);
    if (!period || !emp || period.status !== 'open') return;

    var rows = buildEvaluationRows(period);
    var r = rows.find(function(x) { return x.emp.id === empId; });
    var curAdj = r ? r.hrAdjustment : 0;
    var curNote = r ? (r.hrNote || '') : '';
    var baseSc = r && r.baseScore !== null ? r.baseScore : null;

    var presets = [-0.50, -0.25, 0, 0.25, 0.50];
    var presetBtns = presets.map(function(v) {
      return '<button type="button" onclick="window._hrEvalPickAdjPreset(' + v + ')" class="flex-1 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-slate-400 text-xs font-mono font-bold">' + (v > 0 ? '+' + v.toFixed(2) : v.toFixed(2)) + '</button>';
    }).join('');

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold">Penyesuaian Skor HR (Opsional)</h3><p class="text-xs text-slate-500">' + escapeHtml(emp.nama_lengkap) + ' • ' + escapeHtml(period.nama_periode) + '</p></div>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<form onsubmit="window._hrEvalSaveAdj(event, \'' + escapeHandlerString(emp.id) + '\')" class="space-y-4">' +
        '<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 flex items-center justify-between text-xs">' +
          '<span class="text-slate-500">Skor Dasar (Sebelum Penyesuaian)</span>' +
          '<span class="font-mono font-bold text-sm">' + (baseSc !== null ? baseSc.toFixed(2) : '—') + ' / 5.00</span>' +
        '</div>' +
        '<div>' +
          '<label class="' + LBL_CLS + '">Pilihan Cepat Penyesuaian</label>' +
          '<div class="flex gap-2 mb-2.5">' + presetBtns + '</div>' +
          '<label class="' + LBL_CLS + '">Nilai Penyesuaian (-2.00 s/d +2.00)</label>' +
          '<input type="number" step="0.05" min="-2" max="2" id="adj-val" value="' + curAdj.toFixed(2) + '" required class="' + INP_CLS + ' font-mono font-bold" />' +
          '<p class="text-[11px] text-slate-500 mt-1">Default 0.00 (tidak mengubah kelengkapan rapor). Skor akhir otomatis dibatasi pada rentang 1.00 – 5.00.</p>' +
        '</div>' +
        '<div>' +
          '<label class="' + LBL_CLS + '">Catatan / Alasan Penyesuaian HR</label>' +
          '<textarea id="adj-note" rows="2" placeholder="Wajib diisi jika nilai penyesuaian ≠ 0 (misal: Potongan SP1 / Bonus inisiatif lembur darurat)..." class="' + INP_CLS + '">' + escapeHtml(curNote) + '</textarea>' +
        '</div>' +
        '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="submit" id="btn-adj-save" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Penyesuaian</button>' +
        '</div>' +
      '</form>'
    );
  };

  window._hrEvalPickAdjPreset = function(val) {
    var el = document.getElementById('adj-val');
    if (el) el.value = Number(val).toFixed(2);
  };

  window._hrEvalSaveAdj = function(ev, empId) {
    ev.preventDefault();
    var period = getSelectedPeriod();
    if (!period || period.status !== 'open') return;
    var val = round2(parseFloat(document.getElementById('adj-val').value));
    if (isNaN(val) || val < -2 || val > 2) { showToast('Penyesuaian harus antara -2.00 sampai +2.00.', true); return; }
    var note = document.getElementById('adj-note').value.trim();
    if (val !== 0 && note.length < 3) { showToast('Isi alasan/catatan singkat jika memberi penyesuaian skor.', true); return; }

    var btn = document.getElementById('btn-adj-save');
    btn.disabled = true; btn.textContent = 'Menyimpan...';

    sb.auth.getUser().then(function(uRes) {
      var uid = (uRes.data && uRes.data.user) ? uRes.data.user.id : null;
      if (val === 0 && !note) {
        return sb.from('os_eval_adjustments')
          .delete()
          .eq('company_id', activeCompany.id)
          .eq('period_id', period.id)
          .eq('employee_id', empId);
      }
      return sb.from('os_eval_adjustments').upsert([{
        company_id: activeCompany.id,
        period_id: period.id,
        employee_id: empId,
        adjustment_score: val,
        notes: note || null,
        updated_by: uid,
        updated_at: new Date().toISOString()
      }], { onConflict: 'period_id,employee_id' });
    }).then(function(r) {
      if (r.error) {
        btn.disabled = false; btn.textContent = 'Simpan Penyesuaian';
        showToast('Gagal: ' + r.error.message, true);
        return;
      }
      closeModal();
      loadSelectedPeriodDetails(true).then(function() { showToast('Penyesuaian HR tersimpan'); });
    });
  };

  // ===== MODAL PERIODE FLEKSIBEL =====
  window._hrEvalOpenNewPeriodModal = function() {
    var today = getTodayWIB();
    var ym = today.slice(0, 7);
    var parts = ym.split('-');
    var lastD = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10), 0).getDate();
    var startDef = ym + '-01';
    var endDef = ym + '-' + String(lastD).padStart(2, '0');
    var cutDef = addDaysStr(endDef, 3);
    var monthName = new Date(startDef + 'T00:00:00').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
    var allLocs = hrCache.locations || [];
    var allEvalEmps = getActiveEvaluatableEmployees();

    var locChecklistHtml = allLocs.length
      ? allLocs.map(function(l) {
          var cnt = allEvalEmps.filter(function(e) { return e.location_id === l.id; }).length;
          return '<label class="flex items-center justify-between gap-2 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer">' +
            '<span class="flex items-center gap-2.5 min-w-0">' +
              '<input type="checkbox" value="' + escapeHtml(l.id) + '" onchange="window._hrEvalUpdatePeriodLocCount()" class="ep-loc-chk rounded shrink-0" />' +
              '<span class="text-xs font-semibold truncate">' + escapeHtml(l.nama_lokasi) + (l.kota ? (' <span class="font-normal text-slate-500">(' + escapeHtml(l.kota) + ')</span>') : '') + '</span>' +
            '</span>' +
            '<span class="text-[11px] font-mono text-slate-400 shrink-0">' + cnt + ' org</span>' +
          '</label>';
        }).join('')
      : '<div class="p-3 text-center text-xs text-slate-400">Belum ada data lokasi penempatan.</div>';

    evalCache.periodHolidaysDraft = (typeof window.hrGetCompanyNationalHolidays === 'function')
      ? window.hrGetCompanyNationalHolidays(startDef, endDef)
      : [];

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<h3 class="text-base font-bold">+ Buka Periode Penilaian Baru</h3>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<form onsubmit="window._hrEvalSavePeriod(event)" class="space-y-4">' +
        '<div><label class="' + LBL_CLS + '">Frekuensi Penilaian</label>' +
          '<select id="ep-freq" onchange="window._hrEvalPresetFreq()" class="' + INP_CLS + '">' +
            '<option value="MONTHLY" selected>Bulanan</option>' +
            '<option value="BIWEEKLY">2 Mingguan</option>' +
            '<option value="QUARTERLY">Triwulanan</option>' +
            '<option value="CUSTOM">Custom (Rentang Tanggal Bebas)</option>' +
          '</select>' +
        '</div>' +
        '<div><label class="' + LBL_CLS + '">Nama Periode</label><input id="ep-nama" value="Evaluasi ' + escapeHtml(monthName) + '" required class="' + INP_CLS + '" /></div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-3 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Tanggal Mulai</label><input type="date" id="ep-start" value="' + startDef + '" required class="' + INP_CLS + '" /></div>' +
          '<div><label class="' + LBL_CLS + '">Tanggal Selesai</label><input type="date" id="ep-end" value="' + endDef + '" required class="' + INP_CLS + '" /></div>' +
          '<div><label class="' + LBL_CLS + '">Cut-Off Penilaian</label><input type="date" id="ep-cut" value="' + cutDef + '" required class="' + INP_CLS + '" /></div>' +
        '</div>' +
        '<div class="space-y-2">' +
          '<label class="' + LBL_CLS + '">Cakupan Lokasi</label>' +
          '<div class="grid grid-cols-2 gap-2.5">' +
            '<label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 cursor-pointer text-xs font-semibold">' +
              '<input type="radio" name="ep-scope" value="ALL" checked onchange="window._hrEvalTogglePeriodScope()" />' +
              '<span>Semua Lokasi</span>' +
            '</label>' +
            '<label class="flex items-center gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/60 cursor-pointer text-xs font-semibold">' +
              '<input type="radio" name="ep-scope" value="SPECIFIC" onchange="window._hrEvalTogglePeriodScope()" />' +
              '<span>Pilih Lokasi Tertentu</span>' +
            '</label>' +
          '</div>' +
          '<div id="ep-loc-box" class="hidden rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">' +
            '<div class="px-3 py-2 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-[11px]">' +
              '<span id="ep-loc-count" class="font-semibold text-slate-600 dark:text-slate-300">0 lokasi dipilih</span>' +
              '<div class="flex gap-2">' +
                '<button type="button" onclick="window._hrEvalSelectAllPeriodLocs(true)" class="font-semibold text-[#1D5BD6] dark:text-blue-400 hover:underline">Pilih Semua</button>' +
                '<button type="button" onclick="window._hrEvalSelectAllPeriodLocs(false)" class="font-medium text-slate-500 hover:underline">Kosongkan</button>' +
              '</div>' +
            '</div>' +
            '<div class="max-h-40 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">' + locChecklistHtml + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="space-y-2 p-3 rounded-xl bg-slate-50/80 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700">' +
          '<label class="' + LBL_CLS + '">Tanggal Merah / Libur Nasional (Opsional)</label>' +
          '<div class="flex gap-2">' +
            '<input type="date" id="ep-hol-input" class="flex-1 px-3 py-2 text-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700" />' +
            '<button type="button" onclick="window._hrEvalAddDraftHoliday()" class="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap">+ Tambah</button>' +
          '</div>' +
          '<div id="ep-hol-chips" class="flex flex-wrap gap-1.5 pt-1"><span class="text-[11px] text-slate-400">Belum ada tanggal merah ditambahkan.</span></div>' +
          '<p class="text-[11px] text-slate-500">Tanggal merah otomatis mengurangi target hari kerja untuk pola 5 Hari &amp; 6 Hari Kerja (tidak memengaruhi pola Shift).</p>' +
        '</div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Target Hari Kerja Manual (Opsional)</label><input type="number" id="ep-workdays" min="1" placeholder="Otomatis per pola kerja (5/6 hari)" class="' + INP_CLS + ' font-mono" /></div>' +
          '<div><label class="' + LBL_CLS + '">Catatan Periode (Opsional)</label><input id="ep-notes" placeholder="Misal: Evaluasi jelang perpanjangan kontrak" class="' + INP_CLS + '" /></div>' +
        '</div>' +
        '<p class="text-[11px] text-slate-500">Daftar indikator aktif saat ini otomatis di-snapshot ke periode ini agar arsip laporan tetap konsisten.</p>' +
        '<div class="flex justify-end gap-2 pt-2">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="submit" id="btn-ep-save" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Buka Periode</button>' +
        '</div>' +
      '</form>'
    );
    window._hrEvalRenderHolidayChips();
  };

  window._hrEvalRenderHolidayChips = function() {
    var box = document.getElementById('ep-hol-chips');
    if (!box) return;
    var list = (evalCache.periodHolidaysDraft || []).slice().sort();
    evalCache.periodHolidaysDraft = list;
    if (!list.length) {
      box.innerHTML = '<span class="text-[11px] text-slate-400">Belum ada tanggal merah ditambahkan.</span>';
      return;
    }
    box.innerHTML = list.map(function(d) {
      return '<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 dark:bg-amber-500/20 dark:text-amber-200 border border-amber-200 dark:border-amber-500/30 whitespace-nowrap">' +
        '<span>' + escapeHtml(formatIndoDate(d)) + '</span>' +
        '<button type="button" onclick="window._hrEvalRemoveDraftHoliday(\'' + escapeHandlerString(d) + '\')" class="text-amber-700 dark:text-amber-300 hover:text-rose-600 font-bold leading-none">✕</button>' +
      '</span>';
    }).join('');
  };

  window._hrEvalAddDraftHoliday = function() {
    var inp = document.getElementById('ep-hol-input');
    if (!inp || !inp.value) { showToast('Pilih tanggal terlebih dahulu.', true); return; }
    var val = inp.value.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return;
    if (evalCache.periodHolidaysDraft.indexOf(val) !== -1) {
      showToast('Tanggal tersebut sudah ada di daftar.', true);
      return;
    }
    evalCache.periodHolidaysDraft.push(val);
    inp.value = '';
    window._hrEvalRenderHolidayChips();
  };

  window._hrEvalRemoveDraftHoliday = function(ymd) {
    evalCache.periodHolidaysDraft = (evalCache.periodHolidaysDraft || []).filter(function(d) { return d !== ymd; });
    window._hrEvalRenderHolidayChips();
  };

  window._hrEvalOpenHolidaysModal = function() {
    var period = getSelectedPeriod();
    if (!period || period.status !== 'open') return;
    evalCache.periodHolidaysDraft = getPeriodHolidays(period);
    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold">📅 Tanggal Merah / Libur Nasional</h3><p class="text-xs text-slate-500 mt-0.5">' + escapeHtml(period.nama_periode) + ' (' + formatIndoDate(period.start_date) + ' – ' + formatIndoDate(period.end_date) + ')</p></div>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<div class="space-y-4">' +
        '<div class="flex gap-2">' +
          '<input type="date" id="ep-hol-input" min="' + escapeHtml(period.start_date) + '" max="' + escapeHtml(period.end_date) + '" class="flex-1 px-3 py-2 text-sm rounded-xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />' +
          '<button type="button" onclick="window._hrEvalAddDraftHoliday()" class="px-4 py-2 rounded-xl text-xs font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white whitespace-nowrap">+ Tambah</button>' +
        '</div>' +
        '<div id="ep-hol-chips" class="flex flex-wrap gap-1.5 min-h-[36px] p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700"></div>' +
        '<p class="text-[11px] text-slate-500 leading-relaxed">Daftar tanggal merah di atas akan otomatis mengurangi target hari kerja untuk karyawan berpola <b>5 Hari Kerja</b> dan <b>6 Hari Kerja</b>. Pola <b>Shift / Security</b> tidak dipengaruhi kalender libur.</p>' +
        '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="button" id="btn-hol-save" onclick="window._hrEvalSavePeriodHolidays()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Tanggal Merah</button>' +
        '</div>' +
      '</div>'
    );
    window._hrEvalRenderHolidayChips();
  };

  window._hrEvalSavePeriodHolidays = function() {
    var period = getSelectedPeriod();
    if (!period || period.status !== 'open') return;
    var btn = document.getElementById('btn-hol-save');
    if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
    var hols = (evalCache.periodHolidaysDraft || []).slice().sort();
    sb.from('os_eval_periods')
      .update({ holidays: hols })
      .eq('id', period.id)
      .eq('company_id', activeCompany.id)
      .then(function(r) {
        if (btn) { btn.disabled = false; btn.textContent = 'Simpan Tanggal Merah'; }
        if (r.error) { showToast('Gagal menyimpan: ' + r.error.message, true); return; }
        period.holidays = hols;
        closeModal();
        renderEvalPage();
        showToast('Tanggal merah periode diperbarui (' + hols.length + ' tanggal)');
      });
  };

  window._hrEvalTogglePeriodScope = function() {
    var checked = document.querySelector('input[name="ep-scope"]:checked');
    var box = document.getElementById('ep-loc-box');
    if (!box) return;
    box.classList.toggle('hidden', !checked || checked.value !== 'SPECIFIC');
    window._hrEvalUpdatePeriodLocCount();
  };

  window._hrEvalSelectAllPeriodLocs = function(selectAll) {
    document.querySelectorAll('.ep-loc-chk').forEach(function(cb) { cb.checked = !!selectAll; });
    window._hrEvalUpdatePeriodLocCount();
  };

  window._hrEvalUpdatePeriodLocCount = function() {
    var cnt = document.querySelectorAll('.ep-loc-chk:checked').length;
    var el = document.getElementById('ep-loc-count');
    if (el) el.textContent = cnt + ' lokasi dipilih';
  };

  window._hrEvalPresetFreq = function() {
    var freq = document.getElementById('ep-freq').value;
    var today = getTodayWIB();
    var p = today.split('-');
    var y = parseInt(p[0], 10), m = parseInt(p[1], 10), d = parseInt(p[2], 10);
    var start = today, end = today, nama = '';

    if (freq === 'BIWEEKLY') {
      if (d <= 15) {
        start = p[0] + '-' + p[1] + '-01';
        end = p[0] + '-' + p[1] + '-15';
        nama = 'Evaluasi 2 Mingguan (1–15 ' + new Date(start + 'T00:00:00').toLocaleDateString('id-ID', { month: 'short', year: 'numeric' }) + ')';
      } else {
        var lastD = new Date(y, m, 0).getDate();
        start = p[0] + '-' + p[1] + '-16';
        end = p[0] + '-' + p[1] + '-' + String(lastD).padStart(2, '0');
        nama = 'Evaluasi 2 Mingguan (16–' + lastD + ' ' + new Date(start + 'T00:00:00').toLocaleDateString('id-ID', { month: 'short', year: 'numeric' }) + ')';
      }
    } else if (freq === 'MONTHLY') {
      var ld = new Date(y, m, 0).getDate();
      start = p[0] + '-' + p[1] + '-01';
      end = p[0] + '-' + p[1] + '-' + String(ld).padStart(2, '0');
      nama = 'Evaluasi ' + new Date(start + 'T00:00:00').toLocaleDateString('id-ID', { month: 'long', year: 'numeric' });
    } else if (freq === 'QUARTERLY') {
      var qIdx = Math.floor((m - 1) / 3);
      var qStartM = qIdx * 3 + 1;
      var qEndM = qStartM + 2;
      var qLastD = new Date(y, qEndM, 0).getDate();
      start = y + '-' + String(qStartM).padStart(2, '0') + '-01';
      end = y + '-' + String(qEndM).padStart(2, '0') + '-' + String(qLastD).padStart(2, '0');
      nama = 'Evaluasi Triwulan ' + (qIdx + 1) + ' ' + y;
    } else {
      start = addDaysStr(today, -14);
      end = today;
      nama = 'Evaluasi Custom (' + formatIndoDate(start) + ' – ' + formatIndoDate(end) + ')';
    }
    document.getElementById('ep-start').value = start;
    document.getElementById('ep-end').value = end;
    document.getElementById('ep-cut').value = addDaysStr(end, 3);
    document.getElementById('ep-nama').value = nama;
    if (typeof window.hrGetCompanyNationalHolidays === 'function') {
      evalCache.periodHolidaysDraft = window.hrGetCompanyNationalHolidays(start, end);
      window._hrEvalRenderHolidayChips();
    }
  };

  window._hrEvalSavePeriod = function(ev) {
    ev.preventDefault();
    var start = document.getElementById('ep-start').value;
    var end = document.getElementById('ep-end').value;
    if (end < start) { showToast('Tanggal selesai tidak boleh lebih awal dari tanggal mulai.', true); return; }

    var scopeRadio = document.querySelector('input[name="ep-scope"]:checked');
    var scopeMode = scopeRadio ? scopeRadio.value : 'ALL';
    var targetLocationIds = null;
    if (scopeMode === 'SPECIFIC') {
      targetLocationIds = [];
      document.querySelectorAll('.ep-loc-chk:checked').forEach(function(cb) {
        if (cb.value) targetLocationIds.push(cb.value);
      });
      if (targetLocationIds.length === 0) {
        showToast('Pilih minimal 1 lokasi untuk cakupan periode tertentu.', true);
        return;
      }
    }

    var wd = parseInt(document.getElementById('ep-workdays').value, 10);
    var hols = (evalCache.periodHolidaysDraft || []).slice().sort();
    var btn = document.getElementById('btn-ep-save');
    btn.disabled = true; btn.textContent = 'Menyimpan...';

    sb.auth.getUser().then(function(uRes) {
      var uid = (uRes.data && uRes.data.user) ? uRes.data.user.id : null;
      return sb.from('os_eval_periods').insert([{
        company_id: activeCompany.id,
        nama_periode: document.getElementById('ep-nama').value.trim(),
        frequency: document.getElementById('ep-freq').value,
        start_date: start,
        end_date: end,
        cut_off_date: document.getElementById('ep-cut').value,
        target_work_days: (!isNaN(wd) && wd > 0) ? wd : null,
        target_location_ids: targetLocationIds,
        holidays: hols,
        notes: document.getElementById('ep-notes').value.trim() || null,
        status: 'open',
        created_by: uid
      }]).select('id').single();
    }).then(function(r) {
      btn.disabled = false; btn.textContent = 'Buka Periode';
      if (r.error) { showToast('Gagal: ' + r.error.message, true); return; }
      evalCache.selectedPeriodId = r.data.id;
      closeModal();
      loadEvalData(true).then(function() { showToast('Periode penilaian berhasil dibuka'); });
    });
  };

  window._hrEvalDeletePeriod = function(pid) {
    var p = evalCache.periods.find(function(x) { return x.id === pid; });
    if (!window.hrCanAccess('eval', 'finalize_eval') || !p || p.status !== 'open') return;
    if (!confirm('Hapus periode "' + p.nama_periode + '" beserta seluruh data evaluasi & link pejabat pada periode ini?')) return;
    var typed = prompt('Penghapusan tidak dapat dibatalkan. Ketik nama periode "' + p.nama_periode + '" untuk menghapusnya.');
    if (typed === null) return;
    if (typed.trim() !== p.nama_periode.trim()) {
      showToast('Nama periode tidak cocok. Penghapusan dibatalkan.', true);
      return;
    }
    sb.from('os_eval_periods').delete({ count: 'exact' }).eq('status', 'open').eq('id', pid).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal hapus: ' + r.error.message, true);
      else if (r.count === 0) { loadEvalData(true); showToast('Periode tidak dihapus. Periksa kembali status dan izin Anda.', true); }
      else { evalCache.selectedPeriodId = ''; loadEvalData(true); showToast('Periode dihapus'); }
    });
  };

  // ===== MODAL FINALISASI PERIODE (KUNCI SNAPSHOT AUDIT TRAIL V2) =====
  window._hrEvalOpenFinalizeModal = function() {
    if (!window.hrCanAccess('eval', 'finalize_eval')) {
      showToast('Anda tidak memiliki izin melakukan Finalisasi Periode Evaluasi.', true);
      return;
    }
    var period = getSelectedPeriod();
    if (!period || period.status !== 'open') return;
    var rows = buildEvaluationRows(period, { finalizing: true });
    var fullCnt = rows.filter(function(r) { return r.completenessLabel.indexOf('Lengkap') === 0; }).length;
    var partCnt = rows.filter(function(r) { return r.completenessLabel.indexOf('Parsial') === 0; }).length;
    var emptyCnt = rows.length - fullCnt - partCnt;
    var rfCnt = rows.filter(function(r) { return r.hasRedFlag; }).length;

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<h3 class="text-base font-bold">🔒 Finalisasi & Kunci Snapshot Periode</h3>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<div class="space-y-4 text-sm">' +
        '<p class="text-slate-600 dark:text-slate-300">Anda akan memfinalisasi periode <b>' + escapeHtml(period.nama_periode) + '</b>. Setelah difinalisasi:</p>' +
        '<ul class="list-disc pl-5 text-xs text-slate-600 dark:text-slate-400 space-y-1">' +
          '<li>Korlap, Pejabat Lokasi, dan Anggota OS <b>tidak lagi dapat</b> mengirim atau mengubah nilai pada periode ini.</li>' +
          '<li>Skor akhir (termasuk penyesuaian HR opsional jika ada, di-clamp 1.00–5.00) <b>dikunci permanen</b> sebagai snapshot audit trail.</li>' +
          '<li>Hasil final otomatis masuk ke riwayat <b>Tren 3 Periode</b>.</li>' +
        '</ul>' +
        '<div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">' +
          '<div class="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-center"><div class="text-lg font-bold font-mono text-emerald-700 dark:text-emerald-300">' + fullCnt + '</div><div class="text-[11px] text-emerald-700 dark:text-emerald-300">Lengkap</div></div>' +
          '<div class="p-3 rounded-xl bg-amber-50 dark:bg-amber-500/15 text-center"><div class="text-lg font-bold font-mono text-amber-700 dark:text-amber-300">' + partCnt + '</div><div class="text-[11px] text-amber-700 dark:text-amber-300">Parsial</div></div>' +
          '<div class="p-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-center"><div class="text-lg font-bold font-mono">' + emptyCnt + '</div><div class="text-[11px] text-slate-500">Tanpa Data</div></div>' +
          '<div class="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 text-center"><div class="text-lg font-bold font-mono text-rose-700 dark:text-rose-300">' + rfCnt + '</div><div class="text-[11px] text-rose-700 dark:text-rose-300">Red Flag</div></div>' +
        '</div>' +
        '<div class="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="button" id="btn-do-finalize" onclick="window._hrEvalConfirmFinalize()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700">Ya, Finalisasi & Kunci Skor</button>' +
        '</div>' +
      '</div>'
    );
  };

  window._hrEvalConfirmFinalize = function() {
    if (!window.hrCanAccess('eval', 'finalize_eval')) {
      showToast('Anda tidak memiliki izin melakukan Finalisasi Periode Evaluasi.', true);
      return;
    }
    var period = getSelectedPeriod();
    if (!period || period.status !== 'open') return;
    var btn = document.getElementById('btn-do-finalize');
    btn.disabled = true; btn.textContent = 'Mengunci Snapshot...';

    var rows = buildEvaluationRows(period, { finalizing: true });
    var nowIso = new Date().toISOString();

    sb.auth.getUser().then(function(uRes) {
      var uid = (uRes.data && uRes.data.user) ? uRes.data.user.id : null;
      var snapRows = rows.map(function(r) {
        return {
          company_id: activeCompany.id,
          period_id: period.id,
          employee_id: r.emp.id,
          location_id: r.emp.location_id || null,
          is_korlap_snapshot: r.isKorlap,
          score_presensi: r.scorePresensi,
          score_korlap: r.scoreKorlap,
          score_korlap_compliance: r.scoreCompliance,
          score_pejabat: r.scorePejabat,
          score_member_feedback: r.scoreMemberFeedback,
          score_hrd: null,
          hr_adjustment: r.hrAdjustment || 0,
          hr_note: r.hrNote || null,
          final_score: r.finalScore,
          weights_used: r.weightsUsed,
          completeness_label: r.completenessLabel,
          has_red_flag: r.hasRedFlag,
          red_flag_detail: r.redFlagDetail || null,
          recommendation: r.recommendation,
          attendance_meta: r.attMeta,
          incident_summary: r.incSummary,
          finalized_at: nowIso,
          finalized_by: uid
        };
      });

      var pUpsert = snapRows.length > 0
        ? sb.from('os_eval_snapshots').upsert(snapRows, { onConflict: 'period_id,employee_id' })
        : Promise.resolve({ error: null });

      return pUpsert.then(function(sRes) {
        if (sRes.error) throw sRes.error;
        return sb.from('os_eval_periods').update({
          status: 'finalized',
          finalized_at: nowIso,
          finalized_by: uid,
          updated_at: nowIso
        }).eq('id', period.id).eq('company_id', activeCompany.id).select('id').single();
      });
    }).then(function(pRes) {
      if (pRes.error) throw pRes.error;
      if (typeof window.hrLogAudit === 'function') {
        window.hrLogAudit('EVALUASI', 'FINALIZE_PERIOD', period.nama_periode, {
          period_id: period.id,
          employees_count: rows.length
        });
      }
      closeModal();
      loadEvalData(true).then(function() { showToast('Periode berhasil difinalisasi & snapshot terkunci'); });
    }).catch(function(err) {
      btn.disabled = false; btn.textContent = 'Ya, Finalisasi & Kunci Skor';
      showToast('Gagal finalisasi: ' + (err && err.message ? err.message : 'Error'), true);
    });
  };

  // ===== MODAL PILIH ANGGOTA BINAAN KORLAP =====
  window.openKorlapMembersModal = function(korlapId) {
    var korlap = getEmpById(korlapId);
    if (!korlap) return;
    if (!korlap.is_korlap) {
      showToast('Aktifkan status Korlap karyawan ini terlebih dahulu.', true);
      return;
    }
    var curMap = {};
    evalCache.korlapMembers.forEach(function(km) {
      if (km.korlap_id === korlapId) curMap[km.member_id] = true;
    });
    evalCache.memberModal = { korlapId: korlapId, selectedSet: curMap };

    var locOpts = '<option value="">Semua Lokasi</option>' + (hrCache.locations || []).map(function(l) {
      return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
    }).join('');

    var jabs = {};
    (hrCache.employees || []).forEach(function(e) {
      if (e.status_kerja === 'AKTIF' && e.jabatan) jabs[e.jabatan.trim()] = true;
    });
    var jabOpts = '<option value="">Semua Bidang / Jabatan</option>' + Object.keys(jabs).sort().map(function(j) {
      return '<option value="' + escapeHtml(j) + '">' + escapeHtml(j) + '</option>';
    }).join('');

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-3 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold">Pilih Anggota Binaan Korlap</h3><p class="text-xs text-slate-500">Korlap: <b>' + escapeHtml(korlap.nama_lengkap) + '</b> (' + escapeHtml(getEmpLocName(korlap)) + ')</p></div>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<div class="space-y-3">' +
        '<div class="grid grid-cols-1 sm:grid-cols-3 gap-2">' +
          '<input id="km-search" oninput="window._hrEvalRenderMemberList()" placeholder="Cari nama OS..." class="' + INP_CLS + '" />' +
          '<select id="km-loc" onchange="window._hrEvalRenderMemberList()" class="' + INP_CLS + '">' + locOpts + '</select>' +
          '<select id="km-jab" onchange="window._hrEvalRenderMemberList()" class="' + INP_CLS + '">' + jabOpts + '</select>' +
        '</div>' +
        '<div class="flex flex-wrap items-center justify-between gap-2 text-xs">' +
          '<span id="km-count-info" class="font-semibold text-slate-600 dark:text-slate-300">0 anggota dipilih</span>' +
          '<div class="flex gap-2">' +
            '<button type="button" onclick="window._hrEvalSelectAllVisibleMembers(true)" class="px-2.5 py-1 rounded-lg font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">✓ Pilih Semua yang Tampil</button>' +
            '<button type="button" onclick="window._hrEvalSelectAllVisibleMembers(false)" class="px-2.5 py-1 rounded-lg font-medium border border-slate-200 dark:border-slate-700">Lepas yang Tampil</button>' +
          '</div>' +
        '</div>' +
        '<div id="km-list" class="max-h-72 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl divide-y divide-slate-100 dark:divide-slate-800"></div>' +
        '<p class="text-[11px] text-slate-500">Aturan: Nama Korlap sendiri disembunyikan. Maksimal <b>2 Korlap</b> dapat memegang 1 tenaga OS yang sama.</p>' +
        '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="button" id="btn-km-save" onclick="window._hrEvalSaveKorlapMembers()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Simpan Anggota</button>' +
        '</div>' +
      '</div>'
    );
    window._hrEvalRenderMemberList();
  };

  function getFilteredCandidatesForKorlap(korlapId) {
    var q = ((document.getElementById('km-search') && document.getElementById('km-search').value) || '').toLowerCase();
    var locId = (document.getElementById('km-loc') && document.getElementById('km-loc').value) || '';
    var jab = (document.getElementById('km-jab') && document.getElementById('km-jab').value) || '';

    return (hrCache.employees || []).filter(function(e) {
      if (e.status_kerja !== 'AKTIF') return false;
      if (e.id === korlapId) return false;
      if (e.kategori !== 'OS' && !e.is_korlap) return false;
      if (locId && e.location_id !== locId) return false;
      if (jab && String(e.jabatan || '').trim() !== jab) return false;
      if (q && (e.nama_lengkap || '').toLowerCase().indexOf(q) === -1 && (e.jabatan || '').toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
  }

  window._hrEvalRenderMemberList = function() {
    var korlapId = evalCache.memberModal.korlapId;
    var sel = evalCache.memberModal.selectedSet;
    var mMap = getMemberKorlapsMap();
    var candidates = getFilteredCandidatesForKorlap(korlapId);

    var selectedTotal = Object.keys(sel).filter(function(k) { return sel[k]; }).length;
    var cntEl = document.getElementById('km-count-info');
    if (cntEl) cntEl.textContent = selectedTotal + ' anggota dipilih (' + candidates.length + ' tampil)';

    var html = candidates.map(function(e) {
      var otherKorlapIds = (mMap[e.id] || []).filter(function(kid) { return kid !== korlapId; });
      var otherNames = otherKorlapIds.map(function(kid) {
        var ko = getEmpById(kid);
        return ko ? ko.nama_lengkap : 'Korlap lain';
      });
      var isBlocked = otherKorlapIds.length >= 2 && !sel[e.id];
      var isChecked = !!sel[e.id];

      var holderBadge = '';
      if (otherKorlapIds.length >= 2) {
        holderBadge = '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">Maks 2 Korlap: ' + escapeHtml(otherNames.join(', ')) + '</span>';
      } else if (otherKorlapIds.length === 1) {
        holderBadge = '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">Sudah dipegang: ' + escapeHtml(otherNames[0]) + '</span>';
      }

      return '<label class="flex items-center justify-between gap-3 px-3.5 py-2.5 ' + (isBlocked ? 'opacity-55 bg-slate-50 dark:bg-slate-800/40 cursor-not-allowed' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer') + '">' +
        '<div class="flex items-center gap-3 min-w-0">' +
          '<input type="checkbox" ' + (isChecked ? 'checked' : '') + ' ' + (isBlocked ? 'disabled' : '') + ' onchange="window._hrEvalToggleMember(\'' + escapeHandlerString(e.id) + '\', this.checked)" class="rounded shrink-0" />' +
          '<div class="min-w-0">' +
            '<div class="text-sm font-semibold truncate">' + escapeHtml(e.nama_lengkap) + '</div>' +
            '<div class="text-[11px] text-slate-500 truncate">' + escapeHtml(e.jabatan || 'Tenaga OS') + ' • ' + escapeHtml(getEmpLocName(e)) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="shrink-0 text-right">' + holderBadge + '</div>' +
      '</label>';
    }).join('');

    var listEl = document.getElementById('km-list');
    if (listEl) listEl.innerHTML = html || '<div class="p-6 text-center text-xs text-slate-400">Tidak ada karyawan aktif sesuai filter.</div>';
  };

  window._hrEvalToggleMember = function(empId, checked) {
    if (checked) evalCache.memberModal.selectedSet[empId] = true;
    else delete evalCache.memberModal.selectedSet[empId];
    window._hrEvalRenderMemberList();
  };

  window._hrEvalSelectAllVisibleMembers = function(selectAll) {
    var korlapId = evalCache.memberModal.korlapId;
    var mMap = getMemberKorlapsMap();
    var candidates = getFilteredCandidatesForKorlap(korlapId);
    candidates.forEach(function(e) {
      var otherCount = (mMap[e.id] || []).filter(function(kid) { return kid !== korlapId; }).length;
      if (selectAll) {
        if (otherCount < 2) evalCache.memberModal.selectedSet[e.id] = true;
      } else {
        delete evalCache.memberModal.selectedSet[e.id];
      }
    });
    window._hrEvalRenderMemberList();
  };

  window._hrEvalSaveKorlapMembers = function() {
    var korlapId = evalCache.memberModal.korlapId;
    var sel = evalCache.memberModal.selectedSet;
    var existingIds = evalCache.korlapMembers.filter(function(km) { return km.korlap_id === korlapId; }).map(function(km) { return km.member_id; });
    var newIds = Object.keys(sel).filter(function(k) { return sel[k]; });

    var toAdd = newIds.filter(function(id) { return existingIds.indexOf(id) === -1; });
    var toDel = existingIds.filter(function(id) { return newIds.indexOf(id) === -1; });

    var btn = document.getElementById('btn-km-save');
    btn.disabled = true; btn.textContent = 'Menyimpan...';

    var ops = [];
    if (toDel.length > 0) {
      ops.push(sb.from('os_korlap_members').delete().eq('company_id', activeCompany.id).eq('korlap_id', korlapId).in('member_id', toDel));
    }
    if (toAdd.length > 0) {
      var rows = toAdd.map(function(mid) {
        return { company_id: activeCompany.id, korlap_id: korlapId, member_id: mid };
      });
      ops.push(sb.from('os_korlap_members').insert(rows));
    }

    Promise.all(ops).then(function(results) {
      var err = results.find(function(r) { return r && r.error; });
      if (err) {
        btn.disabled = false; btn.textContent = 'Simpan Anggota';
        showToast('Gagal simpan: ' + err.error.message, true);
        return;
      }
      closeModal();
      loadEvalData(true).then(function() { showToast('Anggota binaan Korlap diperbarui (' + newIds.length + ' orang)'); });
    });
  };

  // ===== MODAL DETAIL EVALUASI V2 + LOG INSIDEN DI SAMPING PROFIL =====
  window._hrEvalOpenDetailModal = function(empId) {
    var period = getSelectedPeriod();
    if (!period) return;
    var rows = buildEvaluationRows(period);
    var r = rows.find(function(x) { return x.emp.id === empId; });
    if (!r) return;
    var e = r.emp;

    function detailPhotoHtml(url, label) {
      var safeUrl = (typeof window.hrisResolvePhotoUrl === 'function')
        ? window.hrisResolvePhotoUrl(url)
        : (url && (/^(\/api\/photo\?|https?:\/\/)/i.test(String(url).trim())) ? String(url).trim() : '');
      if (!safeUrl) return '';
      return '<div class="mt-1.5">' +
        '<a href="' + escapeHtml(safeUrl) + '" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-[#1D5BD6] text-[11px] font-semibold text-[#1D5BD6] dark:text-blue-400">' +
          '<img src="' + escapeHtml(safeUrl) + '" alt="Bukti" loading="lazy" class="w-6 h-6 rounded object-cover border border-slate-200 dark:border-slate-700" onerror="this.style.display=\'none\'" />' +
          '<span>' + escapeHtml(label || 'Lihat Bukti Foto') + '</span>' +
        '</a>' +
      '</div>';
    }

    var empIncidents = evalCache.incidents.filter(function(inc) { return inc.employee_id === empId; }).slice(0, 8);
    var incHtml = empIncidents.length
      ? empIncidents.map(function(inc) {
          var m = INCIDENT_META[inc.category] || INCIDENT_META.LAINNYA;
          var locName = (inc.hris_locations && inc.hris_locations.nama_lokasi) || (getLocById(inc.location_id) ? getLocById(inc.location_id).nama_lokasi : '-');
          return '<div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 space-y-1">' +
            '<div class="flex items-center justify-between gap-2">' +
              '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold border ' + m.cls + '">' + escapeHtml(m.label) + '</span>' +
              '<span class="font-mono text-[10px] text-slate-400">' + formatIndoDate(inc.incident_date) + '</span>' +
            '</div>' +
            '<div class="text-xs font-bold">' + escapeHtml(inc.title) + '</div>' +
            (inc.description ? '<div class="text-[11px] text-slate-500">' + escapeHtml(inc.description) + '</div>' : '') +
            detailPhotoHtml(inc.photo_url, 'Lihat Bukti Kejadian') +
            '<div class="text-[10px] text-slate-400">Lokasi: ' + escapeHtml(locName) + ' • Oleh: ' + escapeHtml(inc.reported_by || 'HR') + '</div>' +
          '</div>';
        }).join('')
      : '<div class="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 text-center text-xs text-slate-400">Belum ada catatan insiden atau apresiasi.</div>';

    var rawNotesHtml = '';
    if (r.raw.korlap.length > 0) {
      r.raw.korlap.forEach(function(ev) {
        rawNotesHtml += '<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700">' +
          '<div class="flex justify-between text-xs"><span class="font-bold">Korlap: ' + escapeHtml(ev.evaluator_name || '-') + '</span><span class="font-mono font-bold">' + Number(ev.avg_score).toFixed(2) + ' / 5.00</span></div>' +
          '<div class="text-[11px] font-mono text-slate-500 mt-1 leading-relaxed">' + formatScoresInline(ev) + '</div>' +
          (ev.notes ? '<div class="text-xs text-slate-700 dark:text-slate-300 mt-1.5 italic">"' + escapeHtml(ev.notes) + '"</div>' : '') +
          detailPhotoHtml(ev.photo_url, 'Bukti Foto Korlap') +
        '</div>';
      });
    }
    if (r.raw.pejabat) {
      rawNotesHtml += '<div class="p-3 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200/70 dark:border-blue-800/50">' +
        '<div class="flex justify-between text-xs"><span class="font-bold">Pejabat: ' + escapeHtml(r.raw.pejabat.evaluator_name || '-') + '</span><span class="font-mono font-bold">' + Number(r.raw.pejabat.avg_score).toFixed(2) + ' / 5.00</span></div>' +
        '<div class="text-[11px] font-mono text-slate-500 mt-1 leading-relaxed">' + formatScoresInline(r.raw.pejabat) + '</div>' +
        (r.raw.pejabat.notes ? '<div class="text-xs text-slate-700 dark:text-slate-300 mt-1.5 italic">"' + escapeHtml(r.raw.pejabat.notes) + '"</div>' : '') +
        detailPhotoHtml(r.raw.pejabat.photo_url, 'Bukti Foto Pejabat') +
      '</div>';
    }
    if (r.raw.memberFb.length > 0) {
      var fbNotes = r.raw.memberFb.filter(function(x) { return !!x.notes; }).map(function(x, i) {
        return '<li class="text-xs text-slate-700 dark:text-slate-300 italic">Anonim #' + (i + 1) + ' (' + Number(x.avg_score).toFixed(2) + '): "' + escapeHtml(x.notes) + '"</li>';
      }).join('');
      rawNotesHtml += '<div class="p-3 rounded-xl bg-teal-50/70 dark:bg-teal-950/20 border border-teal-200 dark:border-teal-800/50">' +
        '<div class="flex justify-between text-xs"><span class="font-bold text-[#0F2942] dark:text-teal-200">Feedback Anggota Anonim (' + r.raw.memberFb.length + ' responden)</span><span class="font-mono font-bold">' + (r.scoreMemberFeedback !== null ? r.scoreMemberFeedback.toFixed(2) : '-') + ' / 5.00</span></div>' +
        (fbNotes ? '<ul class="list-disc pl-4 mt-1.5 space-y-1">' + fbNotes + '</ul>' : '<div class="text-[11px] text-slate-600 dark:text-slate-400 mt-1">Tidak ada catatan teks tambahan.</div>') +
      '</div>';
    }
    if (r.hrAdjustment !== 0 || r.hrNote) {
      rawNotesHtml += '<div class="p-3 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-800/50">' +
        '<div class="flex justify-between text-xs"><span class="font-bold">Penyesuaian HR (Opsional)</span><span class="font-mono font-bold">' + formatSigned(r.hrAdjustment) + ' poin</span></div>' +
        (r.hrNote ? '<div class="text-xs text-slate-700 dark:text-slate-300 mt-1 italic">"' + escapeHtml(r.hrNote) + '"</div>' : '') +
      '</div>';
    }

    var compTbl = '';
    var comps = (r.weightsUsed && r.weightsUsed.components) || {};
    var compNames = {
      presensi: 'Presensi',
      korlap: 'Penilaian Korlap',
      kepatuhan: 'Kepatuhan Evaluasi Anggota',
      pejabat: 'Pejabat Lokasi',
      feedback_anggota: 'Feedback Anggota (Anonim)',
      hrd: 'Penilaian HRD (V1)'
    };
    Object.keys(comps).forEach(function(k) {
      var c = comps[k];
      var exLbl = (k === 'presensi' || c.exclude_reason === 'SHIFT') ? '— (Pola Shift)' : '— (0 anggota)';
      var scoreCell = c.score !== null
        ? Number(c.score).toFixed(2)
        : (c.excluded ? exLbl : (r.isFinalized ? 'Tidak Terisi' : 'Menunggu'));
      compTbl += '<tr class="border-b border-slate-100 dark:border-slate-800 text-xs">' +
        '<td class="py-2 font-medium">' + escapeHtml(compNames[k] || k) + '</td>' +
        '<td class="py-2 font-mono text-right">' + (c.excluded ? '—' : (finiteMetric(c.nominal, 0) + '%')) + '</td>' +
        '<td class="py-2 font-mono text-right">' + (c.used ? (finiteMetric(c.effective_pct, 0) + '%') : '—') + '</td>' +
        '<td class="py-2 font-mono font-bold text-right tabular-nums ' + scoreColorCls(c.score, r.isPartialOpen) + '">' + scoreCell + '</td>' +
      '</tr>';
    });
    if (r.hrAdjustment !== 0) {
      compTbl += '<tr class="border-b border-slate-100 dark:border-slate-800 text-xs bg-amber-50/40 dark:bg-amber-950/20">' +
        '<td class="py-2 font-semibold" colspan="3">Penyesuaian HR (Opsional)</td>' +
        '<td class="py-2 font-mono font-bold text-right ' + (r.hrAdjustment > 0 ? 'text-emerald-600' : 'text-rose-600') + '">' + formatSigned(r.hrAdjustment) + '</td>' +
      '</tr>';
    }

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-extrabold text-[#0F2942] dark:text-white">' + escapeHtml(e.nama_lengkap) + (r.isKorlap ? ' <span class="text-xs font-bold text-[#0D9488]">(KORLAP)</span>' : '') + '</h3>' +
        '<p class="text-xs text-slate-600 dark:text-slate-300">' + escapeHtml(e.jabatan || e.kategori) + ' • ' + escapeHtml(getEmpLocName(e)) + ' • ' + escapeHtml(period.nama_periode) + '</p></div>' +
        '<button onclick="closeModal()" class="p-1 text-slate-500 hover:text-[#0F2942]">✕</button>' +
      '</div>' +
      (r.hasRedFlag ? '<div class="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300"><b>⚑ Peringatan Red Flag (Selisih ≥ 1.5 poin):</b> ' + escapeHtml(r.redFlagDetail) + '</div>' : '') +
      '<div class="grid grid-cols-1 md:grid-cols-5 gap-4">' +
        '<div class="md:col-span-3 space-y-3">' +
          '<div class="p-3.5 rounded-xl bg-[#F7F9FC] dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 flex flex-wrap gap-2 items-center justify-between">' +
            '<div><div class="text-[11px] text-slate-600 dark:text-slate-300 uppercase font-bold">Skor Akhir ' + (r.isFinalized ? '(Terkunci)' : '(Estimasi)') + '</div>' +
            '<div class="text-2xl font-extrabold font-mono tabular-nums ' + scoreColorCls(r.finalScore, r.isPartialOpen) + '">' + escapeHtml(r.finalScore !== null ? r.finalScore.toFixed(2) : '—') + ' <span class="text-xs font-sans font-semibold text-slate-600 dark:text-slate-300">' + (r.isPartialOpen ? '' : escapeHtml(scorePredicate(r.finalScore))) + '</span></div>' +
            (r.isPartialOpen ? '' : '<div class="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">' + escapeHtml(r.isFinalized ? r.completenessLabel : r.liveStatusLabel) + '</div>') +
            '</div>' +
            '<div class="text-right">' + badgeRecommendation(r) + '<div class="text-[11px] text-slate-600 dark:text-slate-300 mt-1">' + escapeHtml(r.trend.label) + '</div></div>' +
          '</div>' +
          '<table class="w-full text-left"><thead><tr class="text-[10px] uppercase text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700"><th class="pb-1.5">Komponen</th><th class="pb-1.5 text-right">Bobot</th><th class="pb-1.5 text-right">Efektif</th><th class="pb-1.5 text-right">Skor</th></tr></thead><tbody>' + compTbl + '</tbody></table>' +
          '<div class="space-y-2"><div class="text-xs font-bold text-[#0F2942] dark:text-white">Catatan Penilai & Masukan (Rahasia HR)</div>' + (rawNotesHtml || '<div class="text-xs text-slate-500">Belum ada penilaian masuk.</div>') + '</div>' +
        '</div>' +
        '<div class="md:col-span-2 space-y-2.5">' +
          '<div class="flex items-center justify-between"><span class="text-xs font-bold text-[#0F2942] dark:text-white">Riwayat Insiden & Apresiasi</span><button onclick="closeModal(); window._hrEvalSwitchSubTab(\'insiden\')" class="text-[11px] font-bold text-[#1D5BD6] dark:text-blue-400 hover:underline">+ Catat</button></div>' +
          '<div class="space-y-2 max-h-72 overflow-y-auto">' + incHtml + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="flex flex-wrap justify-between items-center gap-2 pt-4 mt-4 border-t border-slate-100 dark:border-slate-800">' +
        '<div>' + (!r.isFinalized ? '<button onclick="window._hrEvalOpenAdjModal(\'' + escapeHandlerString(e.id) + '\')" class="px-3.5 py-2 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800">± Penyesuaian HR</button>' : '') + '</div>' +
        '<div class="flex gap-2">' +
          '<button onclick="closeModal()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300">Tutup</button>' +
          '<button onclick="window._hrEvalPrintIndividual(\'' + escapeHandlerString(e.id) + '\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">🖨 Cetak Rapor A4</button>' +
        '</div>' +
      '</div>'
    );
  };

  // ===== CETAK PDF / PRINT A4 FORMAL (TATA NASKAH DINAS, 100% CLIENT-SIDE) =====
  function buildFormalKopHtml(b) {
    var compName = String((b && b.company_name) || 'PERUSAHAAN').trim();
    var rawSub = String((b && b.app_subtitle) || '').trim();
    var subLine = (rawSub && rawSub.toLowerCase() !== compName.toLowerCase() && !/^[.\-_—–\s]+$/.test(rawSub))
      ? rawSub
      : '';
    var subHtml = subLine ? ('<div class="kop-sub">' + escapeHtml(subLine) + '</div>') : '';

    if (b && b.logo_url) {
      return '<div class="kop kop-with-logo">' +
        '<div class="kop-logo"><img src="' + escapeHtml(b.logo_url) + '" alt="Logo" /></div>' +
        '<div class="kop-text">' +
          '<div class="kop-company">' + escapeHtml(compName.toUpperCase()) + '</div>' +
          subHtml +
        '</div>' +
      '</div>';
    }
    return '<div class="kop kop-center">' +
      '<div class="kop-company">' + escapeHtml(compName.toUpperCase()) + '</div>' +
      subHtml +
    '</div>';
  }

  function buildSigNameHtml(name) {
    var clean = String(name || '').trim();
    if (clean) return '<div class="sig-name">' + escapeHtml(clean) + '</div>';
    return '<div class="sig-blank">( ............................ )</div>';
  }

  function openPrintWindow(title, bodyHtml) {
    var w = window.open('', '_blank', 'width=920,height=740');
    if (!w) { showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak PDF.', true); return; }
    var html = '<!DOCTYPE html><html lang="id"><head><meta name="robots" content="noindex, nofollow" /><meta charset="UTF-8" /><title>' + escapeHtml(title) + '</title>' +
      '<style>' +
        '@page{size:A4 portrait;margin:15mm 16mm;}' +
        '*{box-sizing:border-box;font-family:Arial,Helvetica,sans-serif;}' +
        'body{margin:0;color:#0F172A;background:#E2E8F0;font-size:10pt;line-height:1.45;}' +
        '.num{font-variant-numeric:tabular-nums;}' +
        '.toolbar{background:#0F2942;color:#FFFFFF;padding:10px 18px;display:flex;justify-content:space-between;align-items:center;border-bottom:2px solid #1D5BD6;font-size:12px;}' +
        '.toolbar button{background:#1D5BD6;color:#FFFFFF;border:none;padding:7px 16px;font-weight:700;cursor:pointer;font-size:12px;}' +
        '.sheet{width:210mm;min-height:297mm;margin:16px auto;background:#FFFFFF;padding:15mm 16mm;border:1px solid #94A3B8;}' +
        '.kop{border-bottom:3px double #0F172A;padding-bottom:8px;margin-bottom:14px;}' +
        '.kop-with-logo{display:flex;align-items:center;gap:14px;}' +
        '.kop-logo{flex-shrink:0;}' +
        '.kop-logo img{max-height:48px;max-width:120px;object-fit:contain;display:block;}' +
        '.kop-center{text-align:center;}' +
        '.kop-company{font-size:13.5pt;font-weight:700;color:#0F172A;letter-spacing:0.04em;line-height:1.25;}' +
        '.kop-sub{font-size:9.5pt;color:#334155;margin-top:2px;}' +
        '.doc-head{text-align:center;margin:0 0 12px;}' +
        '.doc-title{font-size:12.5pt;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#0F172A;margin:0;}' +
        '.doc-sub{font-size:9.5pt;color:#334155;margin-top:3px;}' +
        '.draft-strip{border:1.5px solid #92400E;background:#FFFBEB;color:#78350F;text-align:center;font-weight:700;font-size:9pt;letter-spacing:0.05em;padding:5px 10px;margin:0 0 12px;}' +
        '.alert-strip{border:1px solid #991B1B;background:#FEF2F2;color:#7F1D1D;font-size:9pt;padding:6px 9px;margin:10px 0;}' +
        'h2{font-size:9.8pt;font-weight:700;margin:14px 0 6px;text-transform:uppercase;letter-spacing:0.03em;color:#0F172A;border-bottom:1px solid #334155;padding-bottom:2px;}' +
        'table{width:100%;border-collapse:collapse;margin-top:4px;font-size:9.2pt;}' +
        'th,td{border:1px solid #334155;padding:5px 7px;text-align:left;vertical-align:top;}' +
        'th{background:#F1F5F9;font-size:8.5pt;font-weight:700;text-transform:uppercase;letter-spacing:0.03em;color:#0F172A;}' +
        '.tbl-meta td{padding:4px 7px;font-size:9.3pt;}' +
        '.tbl-meta .lbl{background:#F8FAFC;font-weight:700;color:#1E293B;width:22%;}' +
        '.tbl-meta .val{width:28%;}' +
        '.tbl-kpi th{text-align:center;font-size:8.3pt;}' +
        '.tbl-kpi td{text-align:center;font-size:11pt;font-weight:700;padding:7px 6px;}' +
        '.sub-note{font-size:8.3pt;color:#475569;font-weight:400;display:block;margin-top:2px;}' +
        '.footnote{font-size:8.5pt;color:#475569;margin:5px 0 0;}' +
        '.notes-list{margin:4px 0 0 18px;padding:0;font-size:9.3pt;}' +
        '.notes-list li{margin-bottom:4px;}' +
        '.ev-thumb-wrap{margin-top:5px;break-inside:avoid;page-break-inside:avoid;}' +
        '.ev-thumb{max-width:140px;max-height:100px;object-fit:cover;border:1px solid #94A3B8;display:block;margin-top:3px;}' +
        '.ev-thumb-cap{font-size:7.8pt;color:#475569;margin-top:2px;}' +
        '.empty-note{font-size:9.2pt;color:#475569;margin:4px 0;font-style:italic;}' +
        '.role-tag{font-size:8pt;font-weight:700;text-transform:uppercase;color:#0F172A;border:1px solid #334155;padding:1px 4px;margin-left:4px;}' +
        '.sig-wrap{margin-top:22px;break-inside:avoid;page-break-inside:avoid;}' +
        '.sig-date{text-align:right;font-size:9.5pt;color:#0F172A;margin-bottom:10px;}' +
        '.sig-grid{display:table;width:100%;table-layout:fixed;}' +
        '.sig-cell{display:table-cell;text-align:center;vertical-align:top;padding:0 8px;font-size:9.5pt;color:#0F172A;}' +
        '.sig-role{min-height:28px;line-height:1.35;}' +
        '.sig-space{height:64px;}' +
        '.sig-name{font-weight:700;text-decoration:underline;color:#0F172A;}' +
        '.sig-blank{color:#334155;letter-spacing:0.04em;}' +
        '@media print{body{background:#FFFFFF !important;color:#0F172A !important;-webkit-print-color-adjust:exact;print-color-adjust:exact;}.toolbar{display:none !important;}.sheet{width:auto;min-height:auto;margin:0;padding:0;border:none;}}' +
      '</style></head><body>' +
      '<div class="toolbar"><span>Pratinjau Dokumen Resmi A4 — ' + escapeHtml(title) + '</span><button onclick="window.print()">Cetak / Simpan PDF</button></div>' +
      '<div class="sheet">' + bodyHtml + '</div>' +
      '</body></html>';
    w.document.open();
    w.document.write(html);
    w.document.close();
  }

  function resolvePrintPhotoUrl(url) {
    if (typeof window.hrisResolvePhotoUrl === 'function') {
      return window.hrisResolvePhotoUrl(url, { absolute: true });
    }
    var u = String(url || '').trim();
    if (!u) return '';
    if (u.indexOf('/api/photo?') === 0) return window.location.origin + u;
    if (/^https?:\/\//i.test(u)) return u;
    return '';
  }

  window._hrEvalPrintIndividual = function(empId) {
    var period = getSelectedPeriod();
    if (!period) return;
    var rows = buildEvaluationRows(period);
    var r = rows.find(function(x) { return x.emp.id === empId; });
    if (!r) return;

    var e = r.emp;
    var b = (activeCompany && activeCompany.branding) || {};
    var empLoc = getLocById(e.location_id);
    var printCity = (empLoc && empLoc.kota) ? empLoc.kota : '';
    var dateLine = printCity
      ? (escapeHtml(printCity) + ', ' + formatIndoDate(getTodayWIB()))
      : ('Tanggal Cetak: ' + formatIndoDate(getTodayWIB()));

    var compNames = {
      presensi: 'Presensi / Kehadiran',
      korlap: 'Penilaian Koordinator Lapangan',
      kepatuhan: 'Kepatuhan Evaluasi Anggota',
      pejabat: 'Penilaian Pejabat Lokasi',
      feedback_anggota: 'Feedback Anggota (Anonim)',
      hrd: 'Penilaian HRD (V1)'
    };
    var comps = (r.weightsUsed && r.weightsUsed.components) || {};
    var compRows = Object.keys(comps).map(function(k) {
      var c = comps[k];
      var exLbl = (k === 'presensi' || c.exclude_reason === 'SHIFT') ? '— (Pola Shift)' : '— (0 anggota)';
      var scTxt = c.score !== null
        ? Number(c.score).toFixed(2)
        : (c.excluded ? exLbl : (r.isFinalized ? 'Tidak Terisi' : 'Menunggu'));
      return '<tr>' +
        '<td>' + escapeHtml(compNames[k] || k) + '</td>' +
        '<td class="num" style="text-align:right;">' + (c.excluded ? '—' : (finiteMetric(c.nominal, 0) + '%')) + '</td>' +
        '<td class="num" style="text-align:right;">' + (c.used ? (finiteMetric(c.effective_pct, 0) + '%') : '0%') + '</td>' +
        '<td class="num" style="text-align:right;font-weight:700;">' + scTxt + '</td>' +
      '</tr>';
    }).join('');
    if (r.hrAdjustment !== 0) {
      compRows += '<tr style="background:#F8FAFC;"><td colspan="3"><b>Penyesuaian HR (Opsional)</b>' + (r.hrNote ? (' — ' + escapeHtml(r.hrNote)) : '') + '</td><td class="num" style="text-align:right;font-weight:700;">' + formatSigned(r.hrAdjustment) + '</td></tr>';
    }
    compRows += '<tr style="background:#F1F5F9;"><td colspan="3" style="font-weight:700;">SKOR AKHIR EVALUASI (SKALA 1.00 – 5.00)</td><td class="num" style="text-align:right;font-weight:700;font-size:10.5pt;">' + escapeHtml(r.finalScore !== null ? r.finalScore.toFixed(2) : '—') + '</td></tr>';

    // Metrik kehadiran inti operasional OS (objektif untuk Shift vs 5/6 Hari Kerja)
    var att = r.attMeta || {};
    var wp = att.workPattern || getEmployeeWorkPattern(e);
    var isShiftPrint = (wp === 'SHIFT');
    var hadirDlCnt = (Number(att.hadir) || 0) + (Number(att.dl) || 0);
    var terlambatCnt = Number(att.terlambat) || 0;
    var izinSakitCnt = (Number(att.izin) || 0) + (Number(att.cuti) || 0) + (Number(att.sakit) || 0);
    var alpaCnt = (att.alpa !== undefined && att.alpa !== null)
      ? Number(att.alpa)
      : (r.isFinalized ? Math.max(0, (Number(att.targetDays) || 0) - (hadirDlCnt + izinSakitCnt)) : 0);
    var lupaCnt = Number(att.lupa) || 0;
    var piketCnt = Number(att.piketLembur) || 0;
    var isOpenZeroAtt = !r.isFinalized && (hadirDlCnt + terlambatCnt + izinSakitCnt + alpaCnt) === 0;
    var walkSub = isOpenZeroAtt ? '<span class="sub-note">(Periode berjalan)</span>' : '';

    var attSectionHtml = '';
    if (isShiftPrint) {
      var tsVal = (att.targetDays && Number(att.targetDays) > 0) ? Number(att.targetDays) : null;
      var shiftSubLbl = tsVal ? ('Target efektif: ' + tsVal + ' shift') : 'Jadwal dinamis (fleksibel)';
      attSectionHtml =
        '<table class="tbl-kpi"><thead><tr>' +
          '<th style="width:34%;">Pola Kerja</th>' +
          '<th style="width:22%;">Total Kehadiran</th>' +
          '<th style="width:22%;">Izin / Sakit</th>' +
          '<th style="width:22%;">Lupa Pulang</th>' +
        '</tr></thead><tbody><tr>' +
          '<td>Shift / Dinamis<span class="sub-note">' + escapeHtml(shiftSubLbl) + '</span></td>' +
          '<td class="num">Shift (' + hadirDlCnt + (tsVal ? ('/' + tsVal) : ' hadir') + ')' + walkSub + '</td>' +
          '<td class="num">' + izinSakitCnt + ' hr</td>' +
          '<td class="num">' + lupaCnt + 'x</td>' +
        '</tr></tbody></table>' +
        '<p class="footnote">* Personel berpola <b>Shift / Jadwal Dinamis</b> tetap masuk bobot Presensi (' + (r.isKorlap ? '25%' : '30%') + ') tanpa perhitungan keterlambatan kalender; ' +
          (tsVal ? ('dihitung pro-rata terhadap target ' + tsVal + ' shift efektif (penalti -0.15/lupa pulang).') : 'skor mulai 5.00 dikurangi penalti -0.25 per kejadian lupa presensi pulang.') +
        '</p>';
    } else {
      var wpDesc = wp === '5_HARI' ? '5 Hari Kerja (Senin–Jumat)' : '6 Hari Kerja (Senin–Sabtu)';
      var holCount = getPeriodHolidays(period).length;
      attSectionHtml =
        '<table class="tbl-kpi"><thead><tr>' +
          '<th style="width:25%;">Hadir / DL</th>' +
          '<th style="width:25%;">Terlambat</th>' +
          '<th style="width:25%;">Izin / Sakit</th>' +
          '<th style="width:25%;">Alpa (Tanpa Keterangan)</th>' +
        '</tr></thead><tbody><tr>' +
          '<td class="num">' + hadirDlCnt + ' hr' + (piketCnt > 0 ? '<span class="sub-note">(+' + piketCnt + ' hr piket/lembur)</span>' : walkSub) + '</td>' +
          '<td class="num">' + terlambatCnt + ' hr' + walkSub + '</td>' +
          '<td class="num">' + izinSakitCnt + ' hr' + walkSub + '</td>' +
          '<td class="num">' + alpaCnt + ' hr' + walkSub + '</td>' +
        '</tr></tbody></table>' +
        '<p class="footnote">* Pola Kerja: <b>' + escapeHtml(wpDesc) + '</b>' +
          (att.targetDays ? (' • Target hari kerja efektif: <b>' + att.targetDays + ' hr</b>' + (att.isProRata ? (' (pro-rata s/d ' + escapeHtml(formatIndoDate(att.calcEndDate)) + ')') : '')) : '') +
          (holCount > 0 ? (' • Dikecualikan ' + holCount + ' tanggal merah') : '') +
          (piketCnt > 0 ? (' • Termasuk <b>+' + piketCnt + ' hr piket/lembur</b> akhir pekan/libur') : '') +
          (lupaCnt > 0 ? (' • Tercatat <b>' + lupaCnt + 'x</b> lupa presensi pulang') : '') +
        '.</p>';
    }

    var notesList = [];
    r.raw.korlap.forEach(function(ev) {
      var kPhoto = resolvePrintPhotoUrl(ev.photo_url);
      if (ev.notes || kPhoto) {
        notesList.push(
          '<li><b>Korlap (' + escapeHtml(ev.evaluator_name || '-') + '):</b> ' + escapeHtml(ev.notes || 'Lampiran bukti dokumentasi evaluasi') +
          (kPhoto ? '<div class="ev-thumb-wrap"><img class="ev-thumb" src="' + escapeHtml(kPhoto) + '" alt="Bukti Korlap" /><div class="ev-thumb-cap">Dokumentasi penilaian Korlap</div></div>' : '') +
          '</li>'
        );
      }
    });
    if (r.raw.pejabat) {
      var pPhoto = resolvePrintPhotoUrl(r.raw.pejabat.photo_url);
      if (r.raw.pejabat.notes || pPhoto) {
        notesList.push(
          '<li><b>Pejabat Lokasi (' + escapeHtml(r.raw.pejabat.evaluator_name || '-') + '):</b> ' + escapeHtml(r.raw.pejabat.notes || 'Lampiran bukti dokumentasi evaluasi') +
          (pPhoto ? '<div class="ev-thumb-wrap"><img class="ev-thumb" src="' + escapeHtml(pPhoto) + '" alt="Bukti Pejabat" /><div class="ev-thumb-cap">Dokumentasi penilaian Pejabat Lokasi</div></div>' : '') +
          '</li>'
        );
      }
    }
    if (r.raw.memberFb.length > 0) {
      var anonIdx = 0;
      r.raw.memberFb.forEach(function(ev) {
        if (ev.notes) { anonIdx++; notesList.push('<li><b>Masukan Anggota Anonim #' + anonIdx + ':</b> ' + escapeHtml(ev.notes) + '</li>'); }
      });
    }
    if (r.hrNote) notesList.push('<li><b>Catatan HR:</b> ' + escapeHtml(r.hrNote) + '</li>');

    var empIncs = evalCache.incidents.filter(function(inc) {
      return inc.employee_id === empId && inc.incident_date >= period.start_date && inc.incident_date <= period.end_date;
    });
    var incTable = empIncs.length
      ? '<table><thead><tr><th style="width:18%;">Tanggal</th><th style="width:24%;">Kategori</th><th>Uraian / Keterangan</th></tr></thead><tbody>' +
          empIncs.map(function(i) {
            var m = INCIDENT_META[i.category] || INCIDENT_META.LAINNYA;
            var incPhoto = resolvePrintPhotoUrl(i.photo_url);
            var thumbHtml = incPhoto
              ? '<div class="ev-thumb-wrap"><img class="ev-thumb" src="' + escapeHtml(incPhoto) + '" alt="Bukti Insiden" /><div class="ev-thumb-cap">Bukti foto kejadian</div></div>'
              : '';
            return '<tr><td class="num">' + formatIndoDate(i.incident_date) + '</td><td>' + escapeHtml(m.label) + '</td><td><b>' + escapeHtml(i.title) + '</b>' + (i.description ? (' — ' + escapeHtml(i.description)) : '') + thumbHtml + '</td></tr>';
          }).join('') + '</tbody></table>'
      : '<p class="empty-note">Tidak terdapat catatan insiden maupun apresiasi pada periode ini.</p>';

    // Penandatangan dinamis (Korlap vs Tenaga OS) + HR dari Pengaturan Perusahaan
    var hrSigTitle = String(b.hr_signatory_title || '').trim() || 'HRD / Operasional';
    var hrSigName = String(b.hr_signatory_name || '').trim();
    var leftRole = r.isKorlap ? 'Pejabat / Penanggung Jawab Lokasi' : 'Penilai / Koordinator Lapangan';
    var leftName = r.isKorlap
      ? ((r.raw.pejabat && r.raw.pejabat.evaluator_name) ? r.raw.pejabat.evaluator_name : '')
      : ((r.raw.korlap[0] && r.raw.korlap[0].evaluator_name) ? r.raw.korlap[0].evaluator_name : '');
    var rightRole = r.isKorlap ? 'Koordinator Lapangan' : 'Tenaga Outsourcing';

    var draftBanner = period.status === 'open'
      ? '<div class="draft-strip">DRAFT / ESTIMASI — PERIODE BELUM DIFINALISASI</div>'
      : '';

    var body =
      buildFormalKopHtml(b) +
      '<div class="doc-head">' +
        '<h1 class="doc-title">RAPOR EVALUASI KINERJA PERSONEL</h1>' +
        '<div class="doc-sub">' + escapeHtml(period.nama_periode) + ' (' + formatIndoDate(period.start_date) + ' – ' + formatIndoDate(period.end_date) + ') • Penempatan: ' + escapeHtml(getEmpLocName(e)) + '</div>' +
      '</div>' +
      draftBanner +
      '<table class="tbl-meta"><tbody>' +
        '<tr>' +
          '<td class="lbl">Nama Lengkap</td><td class="val"><b>' + escapeHtml(e.nama_lengkap) + '</b></td>' +
          '<td class="lbl">Skor Akhir</td><td class="val num"><b>' + (r.finalScore !== null ? (r.finalScore.toFixed(2) + ' / 5.00') : '—') + '</b></td>' +
        '</tr>' +
        '<tr>' +
          '<td class="lbl">NIK</td><td class="val num">' + escapeHtml(e.nik_ktp || e.nik_karyawan || '-') + '</td>' +
          '<td class="lbl">Predikat Nilai</td><td class="val"><b>' + escapeHtml(r.isPartialOpen ? r.progressLabel : scorePredicate(r.finalScore)) + '</b></td>' +
        '</tr>' +
        '<tr>' +
          '<td class="lbl">Jabatan / Peran</td><td class="val">' + escapeHtml(e.jabatan || e.kategori) + ' (' + (r.isKorlap ? 'Koordinator Lapangan' : 'Tenaga OS') + ')</td>' +
          '<td class="lbl">Tindak Lanjut</td><td class="val"><b>' + escapeHtml(followUpActionLabel(r.recommendation, r.isPartialOpen, r.finalScore)) + '</b></td>' +
        '</tr>' +
        '<tr>' +
          '<td class="lbl">Lokasi Penempatan</td><td class="val">' + escapeHtml(getEmpLocName(e)) + '</td>' +
          '<td class="lbl">Kelengkapan &amp; Tren</td><td class="val">' + escapeHtml(r.isFinalized ? r.completenessLabel : r.liveStatusLabel) + ' • ' + escapeHtml(r.trend.label) + (r.trend.scores.length ? (' (' + r.trend.scores.map(function(s) { return s.toFixed(2); }).join(' → ') + ')') : '') + '</td>' +
        '</tr>' +
      '</tbody></table>' +
      (r.hasRedFlag ? '<div class="alert-strip"><b>Catatan Anomali Penilaian (Selisih ≥ 1.50 poin):</b> ' + escapeHtml(r.redFlagDetail) + '</div>' : '') +
      '<h2>I. Rincian Komponen Penilaian (Normalisasi Dinamis)</h2>' +
      '<table><thead><tr><th>Komponen Penilaian</th><th style="width:18%;text-align:right;">Bobot Standar</th><th style="width:18%;text-align:right;">Bobot Efektif</th><th style="width:18%;text-align:right;">Skor (1–5)</th></tr></thead><tbody>' + compRows + '</tbody></table>' +
      '<h2>II. Ringkasan Kehadiran Periode</h2>' +
      attSectionHtml +
      '<h2>III. Catatan Evaluasi &amp; Pembinaan</h2>' +
      (notesList.length ? '<ul class="notes-list">' + notesList.join('') + '</ul>' : '<p class="empty-note">Tidak terdapat catatan evaluasi tambahan pada periode ini.</p>') +
      '<h2>IV. Log Insiden &amp; Apresiasi Periode</h2>' + incTable +
      '<div class="sig-wrap">' +
        '<div class="sig-date">' + dateLine + '</div>' +
        '<div class="sig-grid">' +
          '<div class="sig-cell"><div class="sig-role">' + escapeHtml(leftRole) + '</div><div class="sig-space"></div>' + buildSigNameHtml(leftName) + '</div>' +
          '<div class="sig-cell"><div class="sig-role">' + escapeHtml(hrSigTitle) + '</div><div class="sig-space"></div>' + buildSigNameHtml(hrSigName) + '</div>' +
          '<div class="sig-cell"><div class="sig-role">' + escapeHtml(rightRole) + '</div><div class="sig-space"></div>' + buildSigNameHtml(e.nama_lengkap) + '</div>' +
        '</div>' +
      '</div>';

    openPrintWindow('Rapor_' + e.nama_lengkap + '_' + period.nama_periode, body);
  };

  window._hrEvalOpenLocPrintModal = function() {
    var period = getSelectedPeriod();
    if (!period) return;
    var scopedLocs = getPeriodLocations(period);
    var allLbl = isPeriodScoped(period) ? 'Semua Lokasi Periode (Gabungan)' : 'Semua Lokasi (Gabungan)';
    var locOpts = '<option value="ALL">' + allLbl + '</option>' + scopedLocs.map(function(l) {
      return '<option value="' + escapeHtml(l.id) + '">' + escapeHtml(l.nama_lokasi) + ' (' + escapeHtml(l.kota) + ')</option>';
    }).join('');
    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<h3 class="text-base font-bold">🖨 Cetak Rekap Kualitas Layanan per Lokasi (A4)</h3>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<div class="space-y-4">' +
        '<p class="text-xs text-slate-500">Format dokumen resmi A4 untuk lampiran pelaporan berkala kepada instansi / klien (otomatis mengecualikan catatan internal HR seperti Teguran/SP).</p>' +
        '<div><label class="' + LBL_CLS + '">Pilih Lokasi Penempatan</label><select id="pr-loc-id" class="' + INP_CLS + '">' + locOpts + '</select></div>' +
        '<div class="flex justify-end gap-2 pt-2">' +
          '<button onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button onclick="window._hrEvalPrintLocationRecap()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-[#0F2942] hover:bg-[#163A5F] dark:bg-[#1E3A5F] dark:hover:bg-[#274B7A] text-white transition-colors">Buka Pratinjau A4</button>' +
        '</div>' +
      '</div>'
    );
  };

  window._hrEvalPrintLocationRecap = function() {
    var period = getSelectedPeriod();
    var locId = document.getElementById('pr-loc-id').value;
    closeModal();
    if (!period) return;

    var rows = buildEvaluationRows(period).filter(function(r) {
      return locId === 'ALL' || r.emp.location_id === locId;
    });
    var locObj = locId !== 'ALL' ? getLocById(locId) : null;
    var locLabel = locObj
      ? (locObj.nama_lokasi + (locObj.kota ? (' — ' + locObj.kota) : ''))
      : (isPeriodScoped(period) ? ('Cakupan Periode: ' + getPeriodTargetLocNames(period).join(', ')) : 'Seluruh Lokasi Penempatan');
    var b = (activeCompany && activeCompany.branding) || {};

    var scored = rows.filter(function(r) { return r.finalScore !== null; });
    var avgFinal = scored.length ? round2(scored.reduce(function(a, r) { return a + r.finalScore; }, 0) / scored.length).toFixed(2) : '—';
    var presScored = rows.filter(function(r) { return r.scorePresensi !== null; });
    var avgPres = presScored.length ? round2(presScored.reduce(function(a, r) { return a + r.scorePresensi; }, 0) / presScored.length).toFixed(2) : '—';

    // FILTER KETAT LAMPIRAN KLIEN: HANYA KOMPLAIN_KLIEN & APRESIASI (JANGAN tampilkan TEGURAN/SP internal)
    var empIdSet = {};
    rows.forEach(function(r) { empIdSet[r.emp.id] = true; });
    var clientServiceLogs = evalCache.incidents.filter(function(inc) {
      if (!empIdSet[inc.employee_id]) return false;
      if (inc.incident_date < period.start_date || inc.incident_date > period.end_date) return false;
      return inc.category === 'KOMPLAIN_KLIEN' || inc.category === 'APRESIASI';
    });
    var totalApresiasi = clientServiceLogs.filter(function(i) { return i.category === 'APRESIASI'; }).length;
    var totalKomplain = clientServiceLogs.filter(function(i) { return i.category === 'KOMPLAIN_KLIEN'; }).length;

    var trHtml = rows.map(function(r, i) {
      var pred = r.isPartialOpen ? r.progressLabel : scorePredicate(r.finalScore);
      var followUp = followUpActionLabel(r.recommendation, r.isPartialOpen, r.finalScore);
      var rWp = (r.attMeta && r.attMeta.workPattern) ? r.attMeta.workPattern : getEmployeeWorkPattern(r.emp);
      var rHadir = (Number(r.attMeta && r.attMeta.hadir) || 0) + (Number(r.attMeta && r.attMeta.dl) || 0);
      var rAttLbl = rWp === 'SHIFT' ? ('Shift (' + rHadir + ' hr)') : (rHadir + ' hr');
      return '<tr>' +
        '<td class="num" style="text-align:center;">' + (i + 1) + '</td>' +
        '<td><b>' + escapeHtml(r.emp.nama_lengkap) + '</b>' + (r.isKorlap ? '<span class="role-tag">KORLAP</span>' : '') + '</td>' +
        '<td>' + escapeHtml(r.emp.jabatan || 'Tenaga OS') + '</td>' +
        '<td class="num" style="text-align:center;">' + escapeHtml(rAttLbl) + '</td>' +
        '<td class="num" style="text-align:right;font-weight:700;">' + escapeHtml(r.finalScore !== null ? r.finalScore.toFixed(2) : '—') + '</td>' +
        '<td>' + escapeHtml(pred) + '</td>' +
        '<td><b>' + escapeHtml(followUp) + '</b></td>' +
      '</tr>';
    }).join('');

    var serviceLogHtml = clientServiceLogs.length
      ? '<table><thead><tr><th style="width:6%;text-align:center;">No</th><th style="width:16%;">Tanggal</th><th style="width:22%;">Personel</th><th style="width:18%;">Kategori</th><th>Uraian / Keterangan</th></tr></thead><tbody>' +
          clientServiceLogs.map(function(inc, idx) {
            var empName = (inc.hris_employees && inc.hris_employees.nama_lengkap) || (getEmpById(inc.employee_id) ? getEmpById(inc.employee_id).nama_lengkap : '-');
            var catLbl = inc.category === 'APRESIASI' ? 'Apresiasi' : 'Komplain Klien';
            return '<tr>' +
              '<td class="num" style="text-align:center;">' + (idx + 1) + '</td>' +
              '<td class="num">' + formatIndoDate(inc.incident_date) + '</td>' +
              '<td>' + escapeHtml(empName) + '</td>' +
              '<td><b>' + escapeHtml(catLbl) + '</b></td>' +
              '<td><b>' + escapeHtml(inc.title) + '</b>' + (inc.description ? (' — ' + escapeHtml(inc.description)) : '') + '</td>' +
            '</tr>';
          }).join('') +
        '</tbody></table>'
      : '<p class="empty-note">Tidak terdapat catatan komplain klien maupun apresiasi khusus pada periode ini.</p>';

    var tokUsed = locId !== 'ALL' ? evalCache.tokens.find(function(t) { return t.location_id === locId && t.used_at; }) : null;
    var pejabatName = (tokUsed && tokUsed.pejabat_name) ? tokUsed.pejabat_name : '';
    var hrSigTitle = String(b.hr_signatory_title || '').trim() || 'HRD / Operasional';
    var hrSigName = String(b.hr_signatory_name || '').trim();
    var printCity = (locObj && locObj.kota) ? locObj.kota : '';
    var dateLine = printCity
      ? (escapeHtml(printCity) + ', ' + formatIndoDate(getTodayWIB()))
      : ('Tanggal Laporan: ' + formatIndoDate(getTodayWIB()));

    var draftBanner = period.status === 'open'
      ? '<div class="draft-strip">DRAFT / ESTIMASI — PERIODE BELUM DIFINALISASI</div>'
      : '';

    var body =
      buildFormalKopHtml(b) +
      '<div class="doc-head">' +
        '<h1 class="doc-title">LAPORAN REKAPITULASI KUALITAS LAYANAN OUTSOURCING</h1>' +
        '<div class="doc-sub">' + escapeHtml(locLabel) + ' • ' + escapeHtml(period.nama_periode) + ' (' + formatIndoDate(period.start_date) + ' – ' + formatIndoDate(period.end_date) + ')</div>' +
      '</div>' +
      draftBanner +
      '<table class="tbl-kpi"><thead><tr>' +
        '<th style="width:25%;">Total Personel</th>' +
        '<th style="width:25%;">Rata-rata Skor Kualitas</th>' +
        '<th style="width:25%;">Indeks Kehadiran</th>' +
        '<th style="width:25%;">Apresiasi / Komplain Klien</th>' +
      '</tr></thead><tbody><tr>' +
        '<td class="num">' + rows.length + ' orang</td>' +
        '<td class="num">' + avgFinal + ' / 5.00</td>' +
        '<td class="num">' + avgPres + ' / 5.00</td>' +
        '<td class="num">' + totalApresiasi + ' / ' + totalKomplain + '</td>' +
      '</tr></tbody></table>' +
      '<h2>I. Rekapitulasi Penilaian Personel</h2>' +
      '<table><thead><tr>' +
        '<th style="width:5%;text-align:center;">No</th>' +
        '<th>Nama Personel</th>' +
        '<th style="width:18%;">Bidang / Jabatan</th>' +
        '<th style="width:12%;text-align:center;">Kehadiran</th>' +
        '<th style="width:11%;text-align:right;">Skor Akhir</th>' +
        '<th style="width:14%;">Predikat</th>' +
        '<th style="width:18%;">Tindak Lanjut</th>' +
      '</tr></thead><tbody>' +
        (trHtml || '<tr><td colspan="7" style="text-align:center;color:#475569;">Tidak ada personel pada lokasi ini.</td></tr>') +
      '</tbody></table>' +
      '<p class="footnote">Keterangan: Skala penilaian 1.00 – 5.00 berdasarkan gabungan objektivitas presensi, supervisi operasional, dan umpan balik Pejabat Lokasi.</p>' +
      '<h2>II. Catatan Layanan Periode (Komplain Klien &amp; Apresiasi)</h2>' +
      serviceLogHtml +
      '<div class="sig-wrap">' +
        '<div class="sig-date">' + dateLine + '</div>' +
        '<div class="sig-grid">' +
          '<div class="sig-cell"><div class="sig-role">Disusun Oleh,<br>' + escapeHtml(hrSigTitle) + '</div><div class="sig-space"></div>' + buildSigNameHtml(hrSigName) + '</div>' +
          '<div class="sig-cell"><div class="sig-role">Mengetahui,<br>Pejabat / Penanggung Jawab Lokasi</div><div class="sig-space"></div>' + buildSigNameHtml(pejabatName) + '</div>' +
        '</div>' +
      '</div>';

    openPrintWindow('Rekap_Layanan_' + locLabel + '_' + period.nama_periode, body);
  };

  // ===== HANDLER TOKEN & INSIDEN =====
  window._hrEvalCreateToken = function(ev) {
    ev.preventDefault();
    var period = getSelectedPeriod();
    if (!period || period.status !== 'open') return;
    var locId = document.getElementById('tok-loc').value;
    var expDate = document.getElementById('tok-exp').value;
    if (!locId || !expDate) return;

    var btn = document.getElementById('btn-gen-tok');
    btn.disabled = true; btn.textContent = 'Membuat...';

    sb.auth.getUser().then(function(uRes) {
      var uid = (uRes.data && uRes.data.user) ? uRes.data.user.id : null;
      return sb.from('os_eval_tokens').insert([{
        company_id: activeCompany.id,
        period_id: period.id,
        location_id: locId,
        pejabat_name: document.getElementById('tok-name').value.trim() || null,
        pejabat_jabatan: document.getElementById('tok-jab').value.trim() || null,
        pejabat_wa: document.getElementById('tok-wa').value.trim() || null,
        expires_at: expDate + 'T23:59:59+07:00',
        created_by: uid
      }]).select('token').single();
    }).then(function(r) {
      btn.disabled = false; btn.textContent = 'Generate Link Unik';
      if (r.error) { showToast('Gagal buat link: ' + r.error.message, true); return; }
      var url = window.location.origin + '/eval.html?token=' + encodeURIComponent(r.data.token);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).catch(function() {});
      }
      loadSelectedPeriodDetails(true).then(function() { showToast('Link Pejabat dibuat & disalin ke clipboard'); });
    });
  };

  window._hrEvalCopyLink = function(url) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function() { showToast('Link disalin ke clipboard'); });
    } else {
      prompt('Salin tautan penilaian ini:', url);
    }
  };

  window._hrEvalCopyWaMsg = function(tokId) {
    var msg = (window._hrEvalWaDraftMap && window._hrEvalWaDraftMap[tokId]) ? window._hrEvalWaDraftMap[tokId] : '';
    if (!msg) return;
    var onDone = function() {
      if (typeof window.hrToast === 'function') window.hrToast('Pesan WA Pejabat disalin ke clipboard', 'success');
      else showToast('Pesan WA Pejabat disalin ke clipboard');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(msg).then(onDone).catch(function() {
        prompt('Salin pesan WA Pejabat ini:', msg);
      });
    } else {
      prompt('Salin pesan WA Pejabat ini:', msg);
    }
  };

  window._hrEvalRevokeToken = function(tokId) {
    if (!confirm('Batalkan / nonaktifkan link penilaian ini?')) return;
    sb.from('os_eval_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', tokId).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal: ' + r.error.message, true);
      else loadSelectedPeriodDetails(true).then(function() { showToast('Link dinonaktifkan'); });
    });
  };

  window._hrEvalFilterIncidentEmps = function(locId) {
    var sel = document.getElementById('inc-emp');
    if (!sel) return;
    var activeEmps = (hrCache.employees || []).filter(function(e) {
      if (e.status_kerja !== 'AKTIF') return false;
      if (locId && e.location_id !== locId) return false;
      return true;
    });
    sel.innerHTML = activeEmps.length
      ? activeEmps.map(function(e) {
          return '<option value="' + escapeHtml(e.id) + '">' + escapeHtml(e.nama_lengkap) + ' — ' + escapeHtml(getEmpLocName(e)) + '</option>';
        }).join('')
      : '<option value="">Tidak ada karyawan di lokasi ini</option>';
  };

  window._hrEvalAddIncident = function(ev) {
    ev.preventDefault();
    var empId = document.getElementById('inc-emp').value;
    if (!empId) { showToast('Pilih karyawan terlebih dahulu.', true); return; }
    var emp = getEmpById(empId);
    var cat = document.getElementById('inc-cat').value;
    var sev = cat === 'APRESIASI' ? 'POSITIF' : (cat === 'SP' ? 'TINGGI' : 'SEDANG');
    var photoInp = document.getElementById('inc-photo');
    var photoFile = (photoInp && photoInp.files && photoInp.files[0]) ? photoInp.files[0] : null;
    var btn = document.getElementById('btn-inc-save');
    if (btn) { btn.disabled = true; btn.textContent = photoFile ? 'Mengunggah foto...' : 'Menyimpan...'; }

    var uploadPromise = Promise.resolve(null);
    if (photoFile && typeof window.hrisUploadPhoto === 'function') {
      uploadPromise = window.hrisUploadPhoto({
        file: photoFile, category: 'insiden', companySlug: activeCompany.slug,
        proof: { target: empId },
        labels: { lokasi: 'LOG_INSIDEN', tipe: cat, namaKaryawan: emp?.nama_lengkap || 'Insiden' }
      }).then(function(upRes) {
        return (upRes && upRes.url) ? upRes.url : null;
      });
    }

    uploadPromise.then(function(photoUrl) {
      if (btn) btn.textContent = 'Menyimpan...';
      return sb.auth.getUser().then(function(uRes) {
        var uid = (uRes.data && uRes.data.user) ? uRes.data.user.id : null;
        var baseRow = {
          company_id: activeCompany.id,
          employee_id: empId,
          location_id: emp ? emp.location_id : null,
          incident_date: document.getElementById('inc-date').value || getTodayWIB(),
          category: cat,
          severity: sev,
          title: document.getElementById('inc-title').value.trim(),
          description: document.getElementById('inc-desc').value.trim() || null,
          reported_by: document.getElementById('inc-rep').value.trim() || 'HR',
          created_by: uid
        };
        var rowWithPhoto = photoUrl ? Object.assign({}, baseRow, { photo_url: photoUrl }) : baseRow;
        return sb.from('os_incidents').insert([rowWithPhoto]).then(function(insRes) {
          if (photoUrl && insRes.error && String(insRes.error.message || '').toLowerCase().indexOf('photo_url') !== -1) {
            // Kompatibilitas bila kolom photo_url belum ditambahkan via sql/os_evidence_photos_r2.sql
            return sb.from('os_incidents').insert([baseRow]).then(function(retryRes) {
              if (!retryRes.error) retryRes._photoColMissing = true;
              return retryRes;
            });
          }
          return insRes;
        });
      });
    }).then(function(r) {
      if (btn) { btn.disabled = false; btn.textContent = 'Simpan Catatan'; }
      if (r.error) { showToast('Gagal simpan: ' + r.error.message, true); return; }
      loadEvalData(true);
      showToast(r._photoColMissing
        ? 'Catatan tersimpan (jalankan sql/os_evidence_photos_r2.sql agar foto bukti tersimpan di DB)'
        : 'Catatan insiden tersimpan');
    }).catch(function(err) {
      if (btn) { btn.disabled = false; btn.textContent = 'Simpan Catatan'; }
      showToast('Gagal upload foto: ' + ((err && err.message) || 'Coba lagi'), true);
    });
  };

  window._hrEvalDeleteIncident = function(id) {
    if (!canAccessEvalRow(evalCache.incidents.find(function(row) { return row.id === id; }))) return;
    if (!confirm('Hapus catatan insiden ini?')) return;
    sb.from('os_incidents').delete().eq('id', id).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal hapus: ' + r.error.message, true);
      else { loadEvalData(true); showToast('Catatan insiden dihapus'); }
    });
  };

  // ===== HANDLER FILTER & NAVIGASI INTERNAL =====
  window._hrEvalRefresh = function() { loadEvalData(false); };
  window._hrEvalSelectPeriod = function(pid) { evalCache.selectedPeriodId = pid; loadSelectedPeriodDetails(true); };
  window._hrEvalSwitchSubTab = function(tab) { evalCache.activeSubTab = tab; renderEvalPage(); };
  window._hrEvalSetFilter = function(k, v) {
    var pos = null;
    if (k === 'q') {
      var el = document.getElementById('eval-search-q');
      if (el) pos = el.selectionStart;
    }
    evalCache.filters[k] = v;
    renderEvalPage();
    if (k === 'q') {
      var elAfter = document.getElementById('eval-search-q');
      if (elAfter) {
        elAfter.focus();
        var p = pos !== null ? pos : elAfter.value.length;
        try { elAfter.setSelectionRange(p, p); } catch (e) {}
      }
    }
  };
  window._hrEvalSetIncFilter = function(k, v) { evalCache.incFilter[k] = v; renderEvalPage(); };

  // ===== HOOK INTEGRASI MASTER KARYAWAN =====
  function renderEmpFormKorlapDropdown() {
    var sel = document.getElementById('f-korlap');
    if (!sel) return;
    var cur = sel.value;
    var korlaps = getActiveKorlaps();
    sel.innerHTML = '<option value="">-- Belum Ada / Opsional --</option>' + korlaps.map(function(k) {
      return '<option value="' + escapeHtml(k.id) + '">' + escapeHtml(k.nama_lengkap) + ' (' + escapeHtml(getEmpLocName(k)) + ')</option>';
    }).join('');
    sel.value = cur;
  }

  window.getEmpKorlapBadgeHtml = function(emp) {
    if (!emp) return '';
    if (emp.is_korlap) {
      var cnt = evalCache.korlapMembers.filter(function(km) { return km.korlap_id === emp.id; }).length;
      return ' <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-50 text-[#0D9488] dark:bg-teal-500/20 dark:text-teal-300 border border-teal-200 dark:border-teal-500/30">KORLAP (' + cnt + ')</span>';
    }
    var mMap = getMemberKorlapsMap();
    var kIds = mMap[emp.id] || [];
    if (emp.kategori === 'OS' && emp.status_kerja === 'AKTIF' && kIds.length === 0 && evalCache.loadedCompanyId) {
      return ' <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">Tanpa Korlap</span>';
    }
    return '';
  };

  window.getEmpModalKorlapHtml = function(emp) {
    var korlaps = getActiveKorlaps().filter(function(k) { return k.id !== emp.id; });
    var curKorlapIds = (getMemberKorlapsMap()[emp.id] || []);
    var k1 = curKorlapIds[0] || '';
    var k2 = curKorlapIds[1] || '';
    function mkOpts(selected) {
      return '<option value="">-- Tidak Ada --</option>' + korlaps.map(function(k) {
        return '<option value="' + escapeHtml(k.id) + '" ' + (selected === k.id ? 'selected' : '') + '>' + escapeHtml(k.nama_lengkap) + ' (' + escapeHtml(getEmpLocName(k)) + ')</option>';
      }).join('');
    }
    var memberCount = evalCache.korlapMembers.filter(function(km) { return km.korlap_id === emp.id; }).length;

    return '<div class="p-3.5 rounded-xl bg-teal-50/50 dark:bg-teal-950/20 border border-teal-200 dark:border-teal-800/50 space-y-2.5">' +
      '<div class="flex flex-wrap items-center justify-between gap-2">' +
        '<label class="flex items-center gap-2 text-xs font-bold text-[#0F2942] dark:text-teal-200 cursor-pointer">' +
          '<input type="checkbox" id="me-is-korlap" ' + (emp.is_korlap ? 'checked' : '') + ' /> Jadikan Koordinator Lapangan (Korlap)' +
        '</label>' +
        (emp.is_korlap ? '<button type="button" onclick="window.openKorlapMembersModal(\'' + escapeHandlerString(emp.id) + '\')" class="px-3 py-1 rounded-xl text-xs font-bold bg-[#0D9488] text-white hover:bg-teal-700">Atur Anggota (' + memberCount + ')</button>' : '') +
      '</div>' +
      '<div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">' +
        '<div><label class="' + LBL_CLS + '">Korlap Penilai 1 (Opsional)</label><select id="me-korlap-1" class="' + INP_CLS + '">' + mkOpts(k1) + '</select></div>' +
        '<div><label class="' + LBL_CLS + '">Korlap Penilai 2 (Opsional, Maks 2)</label><select id="me-korlap-2" class="' + INP_CLS + '">' + mkOpts(k2) + '</select></div>' +
      '</div>' +
    '</div>';
  };

  window.onHrEmployeeAdded = function(newEmpId) {
    var sel = document.getElementById('f-korlap');
    var korlapId = sel ? sel.value : '';
    if (!korlapId || !newEmpId || korlapId === newEmpId) return Promise.resolve();
    return sb.from('os_korlap_members').insert([{
      company_id: activeCompany.id,
      korlap_id: korlapId,
      member_id: newEmpId
    }]).then(function() { return loadEvalData(true); });
  };

  window.onHrEmployeeSaved = function(empId, wasKorlap, isNowKorlap) {
    var k1El = document.getElementById('me-korlap-1');
    var k2El = document.getElementById('me-korlap-2');
    var desired = [];
    if (k1El && k1El.value && k1El.value !== empId) desired.push(k1El.value);
    if (k2El && k2El.value && k2El.value !== empId && desired.indexOf(k2El.value) === -1) desired.push(k2El.value);

    var existing = (getMemberKorlapsMap()[empId] || []);
    var toDel = existing.filter(function(kid) { return desired.indexOf(kid) === -1; });
    var toAdd = desired.filter(function(kid) { return existing.indexOf(kid) === -1; });

    var ops = [];
    if (toDel.length > 0) {
      ops.push(sb.from('os_korlap_members').delete().eq('company_id', activeCompany.id).eq('member_id', empId).in('korlap_id', toDel));
    }
    if (toAdd.length > 0) {
      ops.push(sb.from('os_korlap_members').insert(toAdd.map(function(kid) {
        return { company_id: activeCompany.id, korlap_id: kid, member_id: empId };
      })));
    }

    return Promise.all(ops).then(function() {
      return loadEvalData(true);
    }).then(function() {
      if (!wasKorlap && isNowKorlap) {
        setTimeout(function() { window.openKorlapMembersModal(empId); }, 120);
      }
    });
  };

  window.hrEvalOnDataLoaded = function() {
    loadEvalData(true);
  };

  window.hrEvalOnPageOpen = function() {
    if (!activeCompany) return;
    if (evalCache.loadedCompanyId !== activeCompany.id) loadEvalData(true);
    else renderEvalPage();
  };
})();
