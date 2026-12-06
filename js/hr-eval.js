// ===== MODUL PENILAIAN TENAGA OUTSOURCING (OS) & KORLAP — ADMIN / HR =====
(function() {
  var FREQ_LABELS = {
    BIWEEKLY: '2 Mingguan',
    MONTHLY: 'Bulanan',
    QUARTERLY: 'Triwulanan',
    CUSTOM: 'Custom'
  };

  var INCIDENT_META = {
    KOMPLAIN_KLIEN: { label: 'Komplain Klien', cls: 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border-rose-200/70 dark:border-rose-500/20' },
    TEGURAN: { label: 'Teguran', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border-amber-200/70 dark:border-amber-500/20' },
    SP: { label: 'Surat Peringatan (SP)', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-500/25 dark:text-rose-200 border-rose-300 dark:border-rose-500/30' },
    APRESIASI: { label: 'Apresiasi', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border-emerald-200/70 dark:border-emerald-500/20' },
    LAINNYA: { label: 'Lainnya', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border-slate-200 dark:border-slate-700' }
  };

  var HRD_INDICATORS = [
    { key: 'kepemimpinan', label: 'Kepemimpinan & Pengawasan Tim', desc: 'Kemampuan mengarahkan anggota & menjaga disiplin lapangan' },
    { key: 'komunikasi_laporan', label: 'Komunikasi & Pelaporan ke HR', desc: 'Kecepatan eskalasi masalah & ketertiban administrasi' },
    { key: 'problem_solving', label: 'Penanganan Masalah Lapangan', desc: 'Inisiatif menyelesaikan komplain klien & penggantian shift' }
  ];

  var evalCache = {
    loadedCompanyId: null,
    periods: [],
    selectedPeriodId: '',
    activeSubTab: 'ringkasan', // ringkasan | korlap | pejabat | insiden
    korlapMembers: [],
    evaluations: [],
    tokens: [],
    incidents: [],
    periodAttendance: [],
    snapshots: [],
    filters: { q: '', loc: '', role: 'ALL', cond: 'ALL' },
    incFilter: { empId: '', cat: '' },
    memberModal: { korlapId: null, selectedSet: {} },
    hrdForm: { empId: null, scores: {}, notes: '' }
  };

  // ===== HELPER MATEMATIKA & FORMAT =====
  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function countWorkDaysMonSat(startYmd, endYmd) {
    if (!startYmd || !endYmd || endYmd < startYmd) return 1;
    var count = 0;
    var cur = startYmd;
    var guard = 0;
    while (cur <= endYmd && guard < 400) {
      var p = cur.split('-');
      var dt = new Date(Date.UTC(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10)));
      if (dt.getUTCDay() !== 0) count++; // Senin - Sabtu
      cur = addDaysStr(cur, 1);
      guard++;
    }
    return Math.max(1, count);
  }

  function getSelectedPeriod() {
    return evalCache.periods.find(function(p) { return p.id === evalCache.selectedPeriodId; }) || null;
  }

  function getActiveEvaluatableEmployees() {
    return (hrCache.employees || []).filter(function(e) {
      return e.status_kerja === 'AKTIF' && (e.kategori === 'OS' || !!e.is_korlap);
    });
  }

  function getActiveKorlaps() {
    return (hrCache.employees || []).filter(function(e) {
      return e.status_kerja === 'AKTIF' && !!e.is_korlap;
    });
  }

  function getMemberKorlapsMap() {
    var map = {}; // { member_id: [korlap_id, ...] }
    evalCache.korlapMembers.forEach(function(km) {
      if (!map[km.member_id]) map[km.member_id] = [];
      map[km.member_id].push(km.korlap_id);
    });
    return map;
  }

  function getKorlapMembersMap() {
    var map = {}; // { korlap_id: [member_id, ...] }
    evalCache.korlapMembers.forEach(function(km) {
      if (!map[km.korlap_id]) map[km.korlap_id] = [];
      map[km.korlap_id].push(km.member_id);
    });
    return map;
  }

  function getUnassignedActiveOS() {
    var mMap = getMemberKorlapsMap();
    return (hrCache.employees || []).filter(function(e) {
      return e.status_kerja === 'AKTIF' && e.kategori === 'OS' && !e.is_korlap && (!mMap[e.id] || mMap[e.id].length === 0);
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
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' }) +
      ' ' + d.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
  }

  function scoreColorCls(sc) {
    if (sc === null || sc === undefined || isNaN(sc)) return 'text-slate-400';
    if (sc >= 4.0) return 'text-emerald-600 dark:text-emerald-400';
    if (sc >= 3.0) return 'text-slate-900 dark:text-slate-100';
    if (sc >= 2.5) return 'text-amber-600 dark:text-amber-400';
    return 'text-rose-600 dark:text-rose-400';
  }

  function scorePredicate(sc) {
    if (sc === null || sc === undefined || isNaN(sc)) return '-';
    if (sc >= 4.5) return 'Sangat Baik';
    if (sc >= 3.8) return 'Baik';
    if (sc >= 3.0) return 'Cukup';
    if (sc >= 2.2) return 'Kurang';
    return 'Sangat Kurang';
  }

  function badgeRecommendation(rec) {
    if (rec === 'PERTAHANKAN') {
      return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/20">Pertahankan</span>';
    }
    if (rec === 'PEMBINAAN_SP') {
      return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border border-amber-200/70 dark:border-amber-500/20">Perlu Pembinaan / SP</span>';
    }
    if (rec === 'EVALUASI_KONTRAK') {
      return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300 border border-rose-200/70 dark:border-rose-500/20">Evaluasi Kontrak</span>';
    }
    return '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">Menunggu Data</span>';
  }

  function recommendationLabel(rec) {
    if (rec === 'PERTAHANKAN') return 'Pertahankan';
    if (rec === 'PEMBINAAN_SP') return 'Perlu Pembinaan / SP';
    if (rec === 'EVALUASI_KONTRAK') return 'Evaluasi Kontrak';
    return 'Menunggu Data';
  }

  // ===== KALKULASI RUMUS DINAMIS, KEPATUHAN KORLAP, RED FLAG, & TREN =====
  function computeAttendanceByEmp(period) {
    var byEmp = {};
    if (!period) return byEmp;
    var emp24 = {};
    (hrCache.employees || []).forEach(function(e) { emp24[e.id] = !!e.is_shift_24h; });

    evalCache.periodAttendance.forEach(function(a) {
      if (!byEmp[a.employee_id]) {
        byEmp[a.employee_id] = { hadir: 0, dl: 0, izin: 0, cuti: 0, sakit: 0, lupa: 0, totalRecords: 0 };
      }
      var m = byEmp[a.employee_id];
      m.totalRecords++;
      if (a.status === 'DINAS_LUAR') m.dl++;
      else if (a.status === 'IZIN') m.izin++;
      else if (a.status === 'CUTI') m.cuti++;
      else if (a.status === 'SAKIT') m.sakit++;
      else m.hadir++;
      if (isLupaPulang(a, emp24[a.employee_id])) m.lupa++;
    });

    var targetDays = period.target_work_days || countWorkDaysMonSat(period.start_date, period.end_date);
    var today = getTodayWIB();
    var periodStarted = today >= period.start_date;

    Object.keys(byEmp).forEach(function(empId) {
      var m = byEmp[empId];
      m.targetDays = targetDays;
      if (!periodStarted) {
        m.score = null;
        return;
      }
      var effDays = m.hadir + m.dl + m.cuti + (m.sakit * 0.75) + (m.izin * 0.5);
      var ratio = clamp(effDays / Math.max(1, targetDays), 0, 1);
      var penalty = Math.min(1.0, m.lupa * 0.15);
      m.score = round2(clamp(1 + (4 * ratio) - penalty, 1.0, 5.0));
    });

    return { byEmp: byEmp, targetDays: targetDays, periodStarted: periodStarted, anyAttInPeriod: evalCache.periodAttendance.length > 0 };
  }

  function computeKorlapComplianceMap(period) {
    var result = {}; // { korlapId: { totalMembers, doneCount, onTimeCount, lateCount, pendingCount, score, statusLabel } }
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
    var pastCutOff = today > period.cut_off_date;

    getActiveKorlaps().forEach(function(k) {
      var memberIds = (kmMap[k.id] || []).filter(function(mid) { return !!activeEmpMap[mid] && mid !== k.id; });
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
      if (total > 0) {
        var compRatio = done / total;
        var onTimeRatio = done > 0 ? (onTime / done) : 0;
        score = round2(clamp(1 + 4 * (0.7 * compRatio + 0.3 * compRatio * onTimeRatio), 1.0, 5.0));
        if (pending === 0 && late === 0) statusLabel = 'Tepat Waktu';
        else if (pending === 0 && late > 0) statusLabel = 'Selesai (Terlambat)';
        else if (pastCutOff) statusLabel = 'Terlambat (' + done + '/' + total + ')';
        else statusLabel = 'Proses (' + done + '/' + total + ')';
      }
      result[k.id] = {
        totalMembers: total,
        doneCount: done,
        onTimeCount: onTime,
        lateCount: late,
        pendingCount: pending,
        score: score,
        statusLabel: statusLabel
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
    // Urutkan periode berdasarkan end_date ASC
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
    if (finalScore < 2.75) return 'EVALUASI_KONTRAK';
    if (incSummary && incSummary.sp >= 2) return 'EVALUASI_KONTRAK';
    if (incSummary && (incSummary.sp >= 1 || incSummary.komplain >= 2)) return 'PEMBINAAN_SP';
    if (finalScore < 3.80) return 'PEMBINAAN_SP';
    if (trend && trend.direction === 'TURUN' && trend.delta <= -0.6) return 'PEMBINAAN_SP';
    return 'PERTAHANKAN';
  }

  // Rumus normalisasi dinamis: Σ(Skor_i × Bobot_i) / Σ(Bobot Komponen Terisi)
  function computeDynamicWeightedScore(components) {
    var weightedSum = 0;
    var activeWeightSum = 0;
    var weightsUsed = { effective_total: 0, nominal_total: 0, components: {} };
    var filledCount = 0;
    var missingLabels = [];

    components.forEach(function(c) {
      weightsUsed.nominal_total += c.weight;
      var hasVal = (c.score !== null && c.score !== undefined && !isNaN(c.score));
      if (hasVal) {
        weightedSum += Number(c.score) * c.weight;
        activeWeightSum += c.weight;
        filledCount++;
        weightsUsed.components[c.key] = { nominal: c.weight, score: round2(Number(c.score)), used: true };
      } else {
        weightsUsed.components[c.key] = { nominal: c.weight, score: null, used: false };
        missingLabels.push(c.shortLabel);
      }
    });

    weightsUsed.effective_total = activeWeightSum;
    // Hitung bobot efektif persentase per komponen
    Object.keys(weightsUsed.components).forEach(function(k) {
      var item = weightsUsed.components[k];
      item.effective_pct = (item.used && activeWeightSum > 0) ? round2((item.nominal / activeWeightSum) * 100) : 0;
    });

    var finalScore = activeWeightSum > 0 ? round2(weightedSum / activeWeightSum) : null;
    var totalComp = components.length;
    var completenessLabel = '';
    if (filledCount === totalComp) {
      completenessLabel = 'Lengkap (' + filledCount + '/' + totalComp + ')';
    } else if (filledCount === 0) {
      completenessLabel = 'Belum Ada Data (0/' + totalComp + ')';
    } else {
      completenessLabel = 'Parsial (Tanpa ' + missingLabels.join(' & ') + ')';
    }

    return {
      finalScore: finalScore,
      weightsUsed: weightsUsed,
      filledCount: filledCount,
      totalComp: totalComp,
      missingLabels: missingLabels,
      completenessLabel: completenessLabel
    };
  }

  function detectRedFlags(korlapEvals, pejabatEval, hrdEval, isKorlap) {
    var flags = [];
    if (!isKorlap) {
      // Korlap A vs Korlap B
      if (korlapEvals.length >= 2) {
        var sA = Number(korlapEvals[0].avg_score);
        var sB = Number(korlapEvals[1].avg_score);
        var diffAB = round2(Math.abs(sA - sB));
        if (diffAB >= 1.5) {
          flags.push('Korlap (' + (korlapEvals[0].evaluator_name || 'A') + ': ' + sA.toFixed(2) + ') vs (' + (korlapEvals[1].evaluator_name || 'B') + ': ' + sB.toFixed(2) + ') Δ' + diffAB.toFixed(2));
        }
      }
      // Korlap vs Pejabat
      if (korlapEvals.length > 0 && pejabatEval) {
        var kAvg = round2(korlapEvals.reduce(function(acc, x) { return acc + Number(x.avg_score); }, 0) / korlapEvals.length);
        var pSc = Number(pejabatEval.avg_score);
        var diffKP = round2(Math.abs(kAvg - pSc));
        if (diffKP >= 1.5) {
          flags.push('Korlap (' + kAvg.toFixed(2) + ') vs Pejabat (' + pSc.toFixed(2) + ') Δ' + diffKP.toFixed(2));
        }
      }
    } else {
      // Korlap: Pejabat vs HRD
      if (pejabatEval && hrdEval) {
        var pVal = Number(pejabatEval.avg_score);
        var hVal = Number(hrdEval.avg_score);
        var diffPH = round2(Math.abs(pVal - hVal));
        if (diffPH >= 1.5) {
          flags.push('Pejabat (' + pVal.toFixed(2) + ') vs HRD (' + hVal.toFixed(2) + ') Δ' + diffPH.toFixed(2));
        }
      }
    }
    return {
      hasRedFlag: flags.length > 0,
      detail: flags.join(' | ')
    };
  }

  // Menghasilkan daftar baris evaluasi (dari snapshot jika finalized, atau live calc jika open)
  function buildEvaluationRows(period) {
    if (!period) return [];
    var isFinal = period.status === 'finalized';
    var attData = computeAttendanceByEmp(period);
    var compMap = computeKorlapComplianceMap(period);
    var snapMap = {};
    evalCache.snapshots.forEach(function(s) {
      if (s.period_id === period.id) snapMap[s.employee_id] = s;
    });

    // Kelompokkan raw evaluations per employee_id
    var evalByEmp = {};
    evalCache.evaluations.forEach(function(ev) {
      if (!evalByEmp[ev.employee_id]) evalByEmp[ev.employee_id] = { korlap: [], pejabat: null, hrd: null };
      if (ev.evaluator_type === 'KORLAP') evalByEmp[ev.employee_id].korlap.push(ev);
      else if (ev.evaluator_type === 'PEJABAT') evalByEmp[ev.employee_id].pejabat = ev;
      else if (ev.evaluator_type === 'HRD') evalByEmp[ev.employee_id].hrd = ev;
    });

    var mKorlapMap = getMemberKorlapsMap();
    var emps = getActiveEvaluatableEmployees();

    // Jika finalized, sertakan juga karyawan yang ada di snapshot walau sudah resign setelah periode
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
      var raw = evalByEmp[emp.id] || { korlap: [], pejabat: null, hrd: null };
      var snap = snapMap[emp.id] || null;
      var incSum = computeIncidentSummary(emp.id, period);
      var trend = computeTrendForEmp(emp.id, period.id);

      if (isFinal && snap) {
        return {
          emp: emp,
          isKorlap: !!snap.is_korlap_snapshot,
          isFinalized: true,
          snapshot: snap,
          raw: raw,
          scorePresensi: snap.score_presensi !== null ? Number(snap.score_presensi) : null,
          scoreKorlap: snap.score_korlap !== null ? Number(snap.score_korlap) : null,
          scoreCompliance: snap.score_korlap_compliance !== null ? Number(snap.score_korlap_compliance) : null,
          scorePejabat: snap.score_pejabat !== null ? Number(snap.score_pejabat) : null,
          scoreHrd: snap.score_hrd !== null ? Number(snap.score_hrd) : null,
          finalScore: snap.final_score !== null ? Number(snap.final_score) : null,
          weightsUsed: snap.weights_used || {},
          completenessLabel: snap.completeness_label || '-',
          liveStatusLabel: snap.completeness_label || 'Terkunci',
          hasRedFlag: !!snap.has_red_flag,
          redFlagDetail: snap.red_flag_detail || '',
          recommendation: snap.recommendation || 'DATA_BELUM_LENGKAP',
          attMeta: snap.attendance_meta || {},
          incSummary: snap.incident_summary || incSum,
          trend: trend,
          assignedKorlapIds: mKorlapMap[emp.id] || [],
          complianceMeta: compMap[emp.id] || null
        };
      }

      // Perhitungan LIVE (periode masih open — TIDAK mengunci fallback)
      var isKorlap = !!emp.is_korlap;
      var attMeta = attData.byEmp[emp.id] || { hadir: 0, dl: 0, izin: 0, cuti: 0, sakit: 0, lupa: 0, totalRecords: 0, targetDays: attData.targetDays, score: null };
      var scorePresensi = null;
      if (attMeta.score !== null && attMeta.score !== undefined) {
        scorePresensi = attMeta.score;
      } else if (attData.periodStarted && attData.anyAttInPeriod) {
        // Perusahaan sudah memiliki data presensi di periode ini, namun karyawan 0 kehadiran
        scorePresensi = 1.00;
        attMeta.score = 1.00;
      }

      var scoreKorlap = raw.korlap.length > 0
        ? round2(raw.korlap.reduce(function(acc, x) { return acc + Number(x.avg_score); }, 0) / raw.korlap.length)
        : null;
      var scorePejabat = raw.pejabat ? Number(raw.pejabat.avg_score) : null;
      var scoreHrd = raw.hrd ? Number(raw.hrd.avg_score) : null;
      var compInfo = compMap[emp.id] || null;
      var scoreCompliance = (isKorlap && compInfo) ? compInfo.score : null;

      var components = isKorlap
        ? [
            { key: 'presensi', shortLabel: 'Presensi', weight: 20, score: scorePresensi },
            { key: 'kepatuhan', shortLabel: 'Kepatuhan', weight: 20, score: scoreCompliance },
            { key: 'pejabat', shortLabel: 'Pejabat', weight: 30, score: scorePejabat },
            { key: 'hrd', shortLabel: 'HRD', weight: 30, score: scoreHrd }
          ]
        : [
            { key: 'presensi', shortLabel: 'Presensi', weight: 30, score: scorePresensi },
            { key: 'korlap', shortLabel: 'Korlap', weight: 35, score: scoreKorlap },
            { key: 'pejabat', shortLabel: 'Pejabat', weight: 35, score: scorePejabat }
          ];

      var calc = computeDynamicWeightedScore(components);
      var rf = detectRedFlags(raw.korlap, raw.pejabat, raw.hrd, isKorlap);

      // Selama periode open, tampilkan status menunggu yang jelas (jangan kunci fallback)
      var liveStatusLabel = '';
      if (calc.missingLabels.length === 0) {
        liveStatusLabel = 'Siap Finalisasi (' + calc.filledCount + '/' + calc.totalComp + ')';
      } else {
        liveStatusLabel = 'Menunggu ' + calc.missingLabels.join(', ');
      }

      var rec = computeRecommendation(calc.finalScore, incSum, trend);

      return {
        emp: emp,
        isKorlap: isKorlap,
        isFinalized: false,
        snapshot: null,
        raw: raw,
        scorePresensi: scorePresensi,
        scoreKorlap: scoreKorlap,
        scoreCompliance: scoreCompliance,
        scorePejabat: scorePejabat,
        scoreHrd: scoreHrd,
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
  function loadEvalData(silent) {
    if (!activeCompany) return Promise.resolve();
    var cid = activeCompany.id;
    evalCache.loadedCompanyId = cid;

    return Promise.all([
      sb.from('os_eval_periods').select('*').eq('company_id', cid).order('start_date', { ascending: false }),
      sb.from('os_korlap_members').select('*').eq('company_id', cid),
      sb.from('os_incidents').select('*, hris_employees(nama_lengkap, jabatan), hris_locations(nama_lokasi)').eq('company_id', cid).order('incident_date', { ascending: false }).order('created_at', { ascending: false }),
      sb.from('os_eval_snapshots').select('*').eq('company_id', cid)
    ]).then(function(res) {
      evalCache.periods = (res[0] && res[0].data) || [];
      evalCache.korlapMembers = (res[1] && res[1].data) || [];
      evalCache.incidents = (res[2] && res[2].data) || [];
      evalCache.snapshots = (res[3] && res[3].data) || [];

      if (!evalCache.selectedPeriodId || !evalCache.periods.some(function(p) { return p.id === evalCache.selectedPeriodId; })) {
        var openP = evalCache.periods.find(function(p) { return p.status === 'open'; });
        evalCache.selectedPeriodId = openP ? openP.id : (evalCache.periods[0] ? evalCache.periods[0].id : '');
      }

      // Sinkronkan dropdown Korlap di form Master Karyawan & badge karyawan
      renderEmpFormKorlapDropdown();
      if (typeof renderEmployees === 'function') renderEmployees();

      return loadSelectedPeriodDetails(silent);
    });
  }

  function loadSelectedPeriodDetails(silent) {
    if (!activeCompany) return Promise.resolve();
    var period = getSelectedPeriod();
    if (!period) {
      evalCache.evaluations = [];
      evalCache.tokens = [];
      evalCache.periodAttendance = [];
      renderEvalPage();
      return Promise.resolve();
    }

    var cid = activeCompany.id;
    return Promise.all([
      sb.from('os_evaluations').select('*').eq('company_id', cid).eq('period_id', period.id),
      sb.from('os_eval_tokens').select('*').eq('company_id', cid).eq('period_id', period.id).order('created_at', { ascending: false }),
      sb.from('hris_attendance')
        .select('employee_id, tanggal, jam_masuk, jam_pulang, status')
        .eq('company_id', cid)
        .gte('tanggal', period.start_date)
        .lte('tanggal', period.end_date)
    ]).then(function(res) {
      evalCache.evaluations = (res[0] && res[0].data) || [];
      evalCache.tokens = (res[1] && res[1].data) || [];
      evalCache.periodAttendance = (res[2] && res[2].data) || [];
      renderEvalPage();
      if (!silent) showToast('Data evaluasi diperbarui');
    });
  }

  // ===== RENDER HALAMAN UTAMA EVALUASI (#page-eval) =====
  function renderEvalPage() {
    var root = document.getElementById('page-eval');
    if (!root) return;

    var period = getSelectedPeriod();
    var unassigned = getUnassignedActiveOS();
    var rows = buildEvaluationRows(period);

    // Update badge sidebar jika ada unassigned atau red flag
    var navBadge = document.getElementById('nav-eval-badge');
    if (navBadge) {
      var rfTotal = rows.filter(function(r) { return r.hasRedFlag; }).length;
      var warnCnt = unassigned.length + rfTotal;
      navBadge.textContent = warnCnt;
      navBadge.classList.toggle('hidden', warnCnt === 0);
    }

    // Hitung KPI
    var scoredRows = rows.filter(function(r) { return r.finalScore !== null; });
    var avgScore = scoredRows.length > 0
      ? round2(scoredRows.reduce(function(acc, r) { return acc + r.finalScore; }, 0) / scoredRows.length).toFixed(2)
      : '—';

    var compMap = computeKorlapComplianceMap(period);
    var korlapTotalPairs = 0, korlapDonePairs = 0;
    Object.keys(compMap).forEach(function(kid) {
      korlapTotalPairs += compMap[kid].totalMembers;
      korlapDonePairs += compMap[kid].doneCount;
    });

    var activeLocIds = {};
    getActiveEvaluatableEmployees().forEach(function(e) { if (e.location_id) activeLocIds[e.location_id] = true; });
    var totalActiveLocs = Object.keys(activeLocIds).length;
    var pejabatDoneLocs = {};
    evalCache.tokens.forEach(function(t) { if (t.used_at && !t.revoked_at) pejabatDoneLocs[t.location_id] = true; });
    var redFlagCount = rows.filter(function(r) { return r.hasRedFlag; }).length;

    var periodOpts = evalCache.periods.map(function(p) {
      var st = p.status === 'finalized' ? '🔒 Terkunci' : '● Terbuka';
      return '<option value="' + p.id + '" ' + (period && p.id === period.id ? 'selected' : '') + '>' +
        esc(p.nama_periode) + ' (' + (FREQ_LABELS[p.frequency] || p.frequency) + ' • ' + st + ')</option>';
    }).join('');

    var unassignedBanner = unassigned.length > 0
      ? '<div class="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/25 p-3.5 px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">' +
          '<div class="flex items-center gap-3">' +
            '<span class="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300 font-bold text-sm flex items-center justify-center shrink-0">!</span>' +
            '<div>' +
              '<p class="text-sm font-bold text-amber-900 dark:text-amber-200">' + unassigned.length + ' OS aktif belum punya Korlap</p>' +
              '<p class="text-xs text-amber-800/80 dark:text-amber-300/80">Segera tugaskan Korlap agar penilaian teknis harian mereka dapat tercatat.</p>' +
            '</div>' +
          '</div>' +
          '<button onclick="window._hrEvalSwitchSubTab(\'korlap\')" class="self-start sm:self-auto px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 shrink-0">Lihat & Atur Korlap</button>' +
        '</div>'
      : '';

    var periodBarHtml = period
      ? '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">' +
          '<div class="flex flex-wrap items-center gap-2.5">' +
            '<select id="eval-period-select" onchange="window._hrEvalSelectPeriod(this.value)" class="px-3.5 py-2 text-sm font-semibold rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 max-w-md">' + periodOpts + '</select>' +
            (period.status === 'finalized'
              ? '<span class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700">🔒 Finalized • ' + formatIndoDate(period.finalized_at ? period.finalized_at.slice(0, 10) : '') + '</span>'
              : '<span class="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/20">● Open (Aktif)</span>') +
            '<span class="text-xs font-mono text-slate-500">' + formatIndoDate(period.start_date) + ' – ' + formatIndoDate(period.end_date) + ' • Cut-off: <b class="text-slate-800 dark:text-slate-200">' + formatIndoDate(period.cut_off_date) + '</b></span>' +
          '</div>' +
          '<div class="flex flex-wrap items-center gap-2">' +
            (period.status === 'open'
              ? '<button onclick="window._hrEvalOpenFinalizeModal()" class="px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm">🔒 Finalisasi Periode</button>' +
                '<button onclick="window._hrEvalDeletePeriod(\'' + period.id + '\')" title="Hapus Periode" class="px-2.5 py-2 rounded-xl text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10 border border-rose-200/70 dark:border-rose-500/20">Hapus</button>'
              : '') +
            '<button onclick="window._hrEvalOpenLocPrintModal()" class="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">🖨 Rekap Lokasi (A4)</button>' +
          '</div>' +
        '</div>'
      : '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center">' +
          '<p class="text-sm font-bold">Belum Ada Periode Penilaian</p>' +
          '<p class="text-xs text-slate-500 mt-1 mb-4">Buat periode fleksibel (2 Mingguan, Bulanan, Triwulanan, atau Custom) untuk mulai mengevaluasi OS & Korlap.</p>' +
          '<button onclick="window._hrEvalOpenNewPeriodModal()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">+ Buka Periode Penilaian Pertama</button>' +
        '</div>';

    var subTabs = [
      { id: 'ringkasan', label: 'Ringkasan & Skor', count: rows.length },
      { id: 'korlap', label: 'Kepatuhan Korlap', count: getActiveKorlaps().length },
      { id: 'pejabat', label: 'Link Pejabat Lokasi', count: evalCache.tokens.filter(function(t) { return !t.revoked_at; }).length },
      { id: 'insiden', label: 'Log Insiden', count: evalCache.incidents.length }
    ];

    var subTabBar = '<div class="inline-flex flex-wrap p-1 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 border border-slate-200/60 dark:border-slate-700/60 gap-1">' +
      subTabs.map(function(t) {
        var act = evalCache.activeSubTab === t.id;
        return '<button onclick="window._hrEvalSwitchSubTab(\'' + t.id + '\')" class="px-3.5 py-1.5 rounded-lg text-xs sm:text-sm transition-colors ' +
          (act ? 'font-semibold bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm' : 'font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white') + '">' +
          esc(t.label) + ' <span class="font-mono text-[11px] opacity-70">(' + t.count + ')</span></button>';
      }).join('') +
    '</div>';

    var bodyContent = '';
    if (evalCache.activeSubTab === 'ringkasan') bodyContent = renderSubTabRingkasan(period, rows);
    else if (evalCache.activeSubTab === 'korlap') bodyContent = renderSubTabKorlap(period, compMap, unassigned);
    else if (evalCache.activeSubTab === 'pejabat') bodyContent = renderSubTabPejabat(period);
    else bodyContent = renderSubTabInsiden(period);

    root.innerHTML =
      '<div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4">' +
        '<div>' +
          '<div class="flex items-center gap-2 text-xs font-medium text-slate-500 mb-1"><span class="font-mono text-slate-400">05</span><span>/</span><span>Evaluasi Kinerja</span></div>' +
          '<h2 class="text-2xl font-bold tracking-tight">Penilaian Tenaga OS & Korlap</h2>' +
        '</div>' +
        '<div class="flex items-center gap-2 flex-wrap">' +
          '<button onclick="window._hrEvalRefresh()" class="px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 shadow-sm">↻ Muat Ulang</button>' +
          '<button onclick="window._hrEvalOpenNewPeriodModal()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 shadow-sm">+ Periode Baru</button>' +
        '</div>' +
      '</div>' +
      unassignedBanner +
      periodBarHtml +
      (period
        ? '<div class="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">' +
            '<div class="bg-white dark:bg-slate-900 rounded-2xl p-4 border border-slate-200/80 dark:border-slate-800 shadow-sm">' +
              '<span class="text-xs font-medium text-slate-500">Rata-rata Skor ' + (period.status === 'finalized' ? '(Terkunci)' : '(Estimasi)') + '</span>' +
              '<div class="flex items-baseline gap-1.5 mt-2"><span class="text-3xl font-bold font-mono tabular-nums ' + scoreColorCls(parseFloat(avgScore)) + '">' + avgScore + '</span><span class="text-xs text-slate-400 font-mono">/ 5.00</span></div>' +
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

  // ===== SUB-TAB 1: RINGKASAN & SKOR =====
  function renderSubTabRingkasan(period, rows) {
    if (!period) {
      return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-8 text-center text-sm text-slate-400">Pilih atau buat periode penilaian terlebih dahulu.</div>';
    }

    var f = evalCache.filters;
    var locOpts = '<option value="">Semua Lokasi</option>' + (hrCache.locations || []).map(function(l) {
      return '<option value="' + l.id + '" ' + (f.loc === l.id ? 'selected' : '') + '>' + esc(l.nama_lokasi) + ' (' + esc(l.kota) + ')</option>';
    }).join('');

    var filtered = rows.filter(function(r) {
      var q = (f.q || '').toLowerCase();
      if (q && (r.emp.nama_lengkap || '').toLowerCase().indexOf(q) === -1 && (r.emp.nik_ktp || '').indexOf(q) === -1 && (r.emp.jabatan || '').toLowerCase().indexOf(q) === -1) return false;
      if (f.loc && r.emp.location_id !== f.loc) return false;
      if (f.role === 'OS' && r.isKorlap) return false;
      if (f.role === 'KORLAP' && !r.isKorlap) return false;
      if (f.cond === 'RED_FLAG' && !r.hasRedFlag) return false;
      if (f.cond === 'PENDING' && r.liveStatusLabel.indexOf('Menunggu') !== 0) return false;
      if (f.cond === 'PEMBINAAN_SP' && r.recommendation !== 'PEMBINAAN_SP') return false;
      if (f.cond === 'EVALUASI_KONTRAK' && r.recommendation !== 'EVALUASI_KONTRAK') return false;
      return true;
    });

    var bodyHtml = filtered.map(function(r) {
      var e = r.emp;
      var korlapBadge = r.isKorlap
        ? ' <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-500/30">KORLAP</span>'
        : '';
      var incBadge = (r.incSummary && r.incSummary.total > 0)
        ? ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold ' + ((r.incSummary.komplain + r.incSummary.sp + r.incSummary.teguran) > 0 ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300') + '">' + r.incSummary.total + ' insiden</span>'
        : '';

      var col2Html = r.isKorlap
        ? (r.scoreCompliance !== null
            ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scoreCompliance) + '">' + r.scoreCompliance.toFixed(2) + '</span>' +
              (r.complianceMeta ? '<div class="text-[10px] text-slate-400">' + r.complianceMeta.doneCount + '/' + r.complianceMeta.totalMembers + ' anggota</div>' : '')
            : '<span class="text-xs text-slate-400">Tanpa anggota</span>')
        : (r.scoreKorlap !== null
            ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scoreKorlap) + '">' + r.scoreKorlap.toFixed(2) + '</span>' +
              '<div class="text-[10px] text-slate-400">' + r.raw.korlap.length + ' Korlap</div>'
            : '<span class="text-[11px] text-amber-600 dark:text-amber-400">' + (r.assignedKorlapIds.length ? 'Menunggu' : 'Blm ada Korlap') + '</span>');

      var colHrdHtml = r.isKorlap
        ? (r.scoreHrd !== null
            ? '<div class="flex items-center gap-1.5"><span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scoreHrd) + '">' + r.scoreHrd.toFixed(2) + '</span>' +
              (!r.isFinalized ? '<button onclick="window._hrEvalOpenHrdModal(\'' + e.id + '\')" class="text-[10px] underline text-slate-500 hover:text-slate-900 dark:hover:text-white">Ubah</button>' : '') + '</div>'
            : (!r.isFinalized
                ? '<button onclick="window._hrEvalOpenHrdModal(\'' + e.id + '\')" class="px-2 py-1 rounded-lg text-[11px] font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">Nilai HRD</button>'
                : '<span class="text-xs text-slate-400">—</span>'))
        : '<span class="text-slate-300 dark:text-slate-600">—</span>';

      var trendCls = r.trend.direction === 'NAIK' ? 'text-emerald-600 dark:text-emerald-400'
        : (r.trend.direction === 'TURUN' ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500');
      var trendNums = r.trend.scores.length ? r.trend.scores.map(function(s) { return s.toFixed(1); }).join(' → ') : '—';

      var statusPill = r.isFinalized
        ? '<div class="text-[10px] text-slate-500 mt-0.5">' + esc(r.completenessLabel) + '</div>'
        : '<div class="text-[10px] ' + (r.liveStatusLabel.indexOf('Siap') === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400') + ' font-medium mt-0.5">' + esc(r.liveStatusLabel) + '</div>';

      var redFlagPill = r.hasRedFlag
        ? '<div class="mt-1"><span title="' + esc(r.redFlagDetail) + '" class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-600 text-white">⚑ RED FLAG</span></div>'
        : '';

      return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
        '<td class="py-3 px-4">' +
          '<div class="font-semibold text-sm">' + esc(e.nama_lengkap) + korlapBadge + incBadge + '</div>' +
          '<div class="text-xs text-slate-500">' + esc(e.jabatan || e.kategori) + ' • ' + esc(getEmpLocName(e)) + '</div>' +
        '</td>' +
        '<td class="py-3 px-4">' +
          (r.scorePresensi !== null
            ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scorePresensi) + '">' + r.scorePresensi.toFixed(2) + '</span><div class="text-[10px] text-slate-400 font-mono">' + ((r.attMeta.hadir || 0) + (r.attMeta.dl || 0)) + '/' + (r.attMeta.targetDays || '-') + ' hr</div>'
            : '<span class="text-xs text-slate-400">—</span>') +
        '</td>' +
        '<td class="py-3 px-4">' + col2Html + '</td>' +
        '<td class="py-3 px-4">' +
          (r.scorePejabat !== null
            ? '<span class="font-mono text-xs font-bold tabular-nums ' + scoreColorCls(r.scorePejabat) + '">' + r.scorePejabat.toFixed(2) + '</span>'
            : '<span class="text-[11px] text-amber-600 dark:text-amber-400">Menunggu</span>') +
        '</td>' +
        '<td class="py-3 px-4">' + colHrdHtml + '</td>' +
        '<td class="py-3 px-4">' +
          '<div class="font-mono text-base font-bold tabular-nums ' + scoreColorCls(r.finalScore) + '">' + (r.finalScore !== null ? r.finalScore.toFixed(2) : '—') + '</div>' +
          statusPill + redFlagPill +
        '</td>' +
        '<td class="py-3 px-4">' +
          '<div class="mb-1">' + badgeRecommendation(r.recommendation) + '</div>' +
          '<div class="text-[11px] font-medium ' + trendCls + '">' + esc(r.trend.label) + ' <span class="font-mono text-[10px] text-slate-400">(' + trendNums + ')</span></div>' +
        '</td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap">' +
          '<div class="inline-flex items-center gap-1.5">' +
            '<button onclick="window._hrEvalOpenDetailModal(\'' + e.id + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Detail</button>' +
            '<button onclick="window._hrEvalPrintIndividual(\'' + e.id + '\')" title="Cetak Rapor A4" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90">🖨 Rapor</button>' +
          '</div>' +
        '</td>' +
      '</tr>';
    }).join('');

    return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden">' +
      '<div class="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2.5">' +
        '<input id="eval-search-q" value="' + esc(f.q) + '" oninput="window._hrEvalSetFilter(\'q\', this.value)" placeholder="Cari nama, NIK, atau jabatan..." class="flex-1 min-w-[180px] px-3.5 py-2 text-sm rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700" />' +
        '<select onchange="window._hrEvalSetFilter(\'loc\', this.value)" class="px-3 py-2 text-sm rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">' + locOpts + '</select>' +
        '<select onchange="window._hrEvalSetFilter(\'role\', this.value)" class="px-3 py-2 text-sm rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">' +
          '<option value="ALL" ' + (f.role === 'ALL' ? 'selected' : '') + '>Semua Peran</option>' +
          '<option value="OS" ' + (f.role === 'OS' ? 'selected' : '') + '>Tenaga OS</option>' +
          '<option value="KORLAP" ' + (f.role === 'KORLAP' ? 'selected' : '') + '>Khusus Korlap</option>' +
        '</select>' +
        '<select onchange="window._hrEvalSetFilter(\'cond\', this.value)" class="px-3 py-2 text-sm rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">' +
          '<option value="ALL" ' + (f.cond === 'ALL' ? 'selected' : '') + '>Semua Kondisi</option>' +
          '<option value="RED_FLAG" ' + (f.cond === 'RED_FLAG' ? 'selected' : '') + '>⚑ Red Flag (Δ≥1.5)</option>' +
          '<option value="PENDING" ' + (f.cond === 'PENDING' ? 'selected' : '') + '>Menunggu Penilai</option>' +
          '<option value="PEMBINAAN_SP" ' + (f.cond === 'PEMBINAAN_SP' ? 'selected' : '') + '>Perlu Pembinaan / SP</option>' +
          '<option value="EVALUASI_KONTRAK" ' + (f.cond === 'EVALUASI_KONTRAK' ? 'selected' : '') + '>Evaluasi Kontrak</option>' +
        '</select>' +
      '</div>' +
      '<div class="overflow-x-auto">' +
        '<table class="w-full text-left border-collapse text-sm">' +
          '<thead><tr class="border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-[11px] font-semibold uppercase tracking-wider text-slate-500">' +
            '<th class="py-3 px-4">Personel</th><th class="py-3 px-4">Presensi</th><th class="py-3 px-4">Korlap / Kepatuhan</th><th class="py-3 px-4">Pejabat</th><th class="py-3 px-4">HRD (Korlap)</th><th class="py-3 px-4">Skor Akhir</th><th class="py-3 px-4">Rekomendasi & Tren</th><th class="py-3 px-4 text-right">Aksi</th>' +
          '</tr></thead>' +
          '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
            (bodyHtml || '<tr><td colspan="8" class="py-8 px-4 text-center text-slate-400">Tidak ada personel yang sesuai filter.</td></tr>') +
          '</tbody>' +
        '</table>' +
      '</div>' +
      '<div class="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">' +
        '<span>Menampilkan <b>' + filtered.length + '</b> dari <b>' + rows.length + '</b> personel.</span>' +
        '<span class="font-mono">Rumus Dinamis: Σ(Skor × Bobot) / Σ(Bobot Terisi) • OS (30/35/35) • Korlap (20/20/30/30)</span>' +
      '</div>' +
    '</div>';
  }

  // ===== SUB-TAB 2: KEPATUHAN KORLAP & MANAJEMEN ANGGOTA =====
  function renderSubTabKorlap(period, compMap, unassigned) {
    var korlaps = getActiveKorlaps();
    var korlapRows = korlaps.map(function(k) {
      var c = compMap[k.id] || { totalMembers: 0, doneCount: 0, pendingCount: 0, lateCount: 0, score: null, statusLabel: 'Tanpa Anggota' };
      var pct = c.totalMembers > 0 ? Math.round((c.doneCount / c.totalMembers) * 100) : 0;
      var stCls = c.totalMembers === 0
        ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
        : (c.pendingCount === 0 && c.lateCount === 0
            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
            : (c.pendingCount === 0 ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300' : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'));

      var waNum = formatWaNumber(k.no_hp);
      var waBtn = '';
      if (period && c.pendingCount > 0 && waNum.length >= 9) {
        var waMsg = 'Halo ' + k.nama_lengkap + ',\n\nPengingat penilaian kinerja tenaga OS untuk periode *' + period.nama_periode + '*.\n' +
          'Progres Anda saat ini: *' + c.doneCount + '/' + c.totalMembers + ' anggota selesai* (sisa ' + c.pendingCount + ' anggota belum dinilai).\n' +
          'Batas waktu (cut-off): *' + formatIndoDate(period.cut_off_date) + '*.\n\n' +
          'Mohon segera melengkapi melalui menu Penilaian Anggota di Portal Presensi. Terima kasih.';
        waBtn = '<a href="https://wa.me/' + waNum + '?text=' + encodeURIComponent(waMsg) + '" target="_blank" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300">💬 Ingatkan WA</a>';
      }

      var hrdBtn = (period && period.status === 'open')
        ? '<button onclick="window._hrEvalOpenHrdModal(\'' + k.id + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-900 dark:bg-white text-white dark:text-slate-900">Nilai HRD</button>'
        : '';

      return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
        '<td class="py-3 px-4"><div class="font-semibold">' + esc(k.nama_lengkap) + '</div><div class="text-xs text-slate-500">' + esc(getEmpLocName(k)) + ' • ' + esc(k.no_hp || 'No HP belum diisi') + '</div></td>' +
        '<td class="py-3 px-4 font-mono text-xs font-bold">' + c.totalMembers + ' org</td>' +
        '<td class="py-3 px-4">' +
          '<div class="flex items-center gap-2"><span class="font-mono text-xs font-bold tabular-nums">' + c.doneCount + '/' + c.totalMembers + '</span><div class="w-20 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden"><div class="h-full bg-emerald-500" style="width:' + pct + '%"></div></div></div>' +
        '</td>' +
        '<td class="py-3 px-4"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ' + stCls + '">' + esc(c.statusLabel) + '</span></td>' +
        '<td class="py-3 px-4 font-mono text-xs font-bold tabular-nums ' + scoreColorCls(c.score) + '">' + (c.score !== null ? c.score.toFixed(2) : '—') + '</td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' +
          waBtn +
          '<button onclick="window.openKorlapMembersModal(\'' + k.id + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700">Atur Anggota</button>' +
          hrdBtn +
        '</div></td>' +
      '</tr>';
    }).join('');

    var unassignedCard = '';
    if (unassigned.length > 0) {
      var uRows = unassigned.map(function(e) {
        return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
          '<td class="py-2.5 px-4 font-semibold text-sm">' + esc(e.nama_lengkap) + '</td>' +
          '<td class="py-2.5 px-4 text-xs text-slate-500">' + esc(e.jabatan || '-') + '</td>' +
          '<td class="py-2.5 px-4 text-xs text-slate-500">' + esc(getEmpLocName(e)) + '</td>' +
          '<td class="py-2.5 px-4 text-right"><button onclick="openEmpModal(\'' + e.id + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">Pilih Korlap</button></td>' +
        '</tr>';
      }).join('');

      unassignedCard = '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800/60 shadow-sm overflow-hidden">' +
        '<div class="px-5 py-3.5 bg-amber-50/70 dark:bg-amber-950/30 border-b border-amber-200/70 dark:border-amber-800/50 flex items-center justify-between">' +
          '<h3 class="text-sm font-bold text-amber-900 dark:text-amber-200">' + unassigned.length + ' OS Aktif Belum Punya Korlap</h3>' +
          '<span class="text-xs text-amber-700 dark:text-amber-300">Tugaskan via Edit Karyawan atau Atur Anggota Korlap</span>' +
        '</div>' +
        '<div class="overflow-x-auto"><table class="w-full text-left text-sm"><tbody class="divide-y divide-slate-100 dark:divide-slate-800">' + uRows + '</tbody></table></div>' +
      '</div>';
    }

    return '<div class="space-y-4">' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden">' +
        '<div class="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">' +
          '<div><h3 class="text-sm font-bold">Dashboard Kepatuhan Korlap</h3><p class="text-xs text-slate-500">Aktifkan status Korlap melalui menu <b>Master Karyawan → Detail / Edit</b>.</p></div>' +
        '</div>' +
        '<div class="overflow-x-auto">' +
          '<table class="w-full text-left border-collapse text-sm">' +
            '<thead><tr class="border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-[11px] font-semibold uppercase tracking-wider text-slate-500">' +
              '<th class="py-3 px-4">Korlap</th><th class="py-3 px-4">Anggota</th><th class="py-3 px-4">Progres Nilai</th><th class="py-3 px-4">Ketepatan Waktu</th><th class="py-3 px-4">Skor Kepatuhan</th><th class="py-3 px-4 text-right">Aksi</th>' +
            '</tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
              (korlapRows || '<tr><td colspan="6" class="py-8 px-4 text-center text-slate-400">Belum ada karyawan berstatus Korlap. Aktifkan di Master Karyawan.</td></tr>') +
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
      return '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-8 text-center text-sm text-slate-400">Buat periode penilaian terlebih dahulu untuk membuat link Pejabat Lokasi.</div>';
    }

    var defaultExp = addDaysStr(getTodayWIB(), 7);
    var locOpts = (hrCache.locations || []).map(function(l) {
      var cnt = getActiveEvaluatableEmployees().filter(function(e) { return e.location_id === l.id; }).length;
      return '<option value="' + l.id + '">' + esc(l.nama_lokasi) + ' (' + esc(l.kota) + ') — ' + cnt + ' personel</option>';
    }).join('');

    var genForm = period.status === 'open'
      ? '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 shadow-sm">' +
          '<h3 class="text-sm font-bold mb-1">+ Generate Link Penilaian Pejabat Lokasi</h3>' +
          '<p class="text-xs text-slate-500 mb-4">Pejabat dapat menilai langsung tanpa login. Link otomatis nonaktif setelah disubmit.</p>' +
          '<form onsubmit="window._hrEvalCreateToken(event)" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">' +
            '<div><label class="' + LBL_CLS + '">Lokasi Penempatan</label><select id="tok-loc" required class="' + INP_CLS + '">' + (locOpts || '<option value="">Belum ada lokasi</option>') + '</select></div>' +
            '<div><label class="' + LBL_CLS + '">Nama Pejabat (Opsional)</label><input id="tok-name" placeholder="Bpk/Ibu ..." class="' + INP_CLS + '" /></div>' +
            '<div><label class="' + LBL_CLS + '">Jabatan (Opsional)</label><input id="tok-jab" placeholder="Kasubag / PIC" class="' + INP_CLS + '" /></div>' +
            '<div><label class="' + LBL_CLS + '">No. WA Pejabat (Opsional)</label><input id="tok-wa" placeholder="08..." class="' + INP_CLS + ' font-mono" /></div>' +
            '<div><label class="' + LBL_CLS + '">Berlaku Sampai</label><input type="date" id="tok-exp" value="' + defaultExp + '" required class="' + INP_CLS + '" /></div>' +
            '<div class="sm:col-span-2 lg:col-span-5 flex justify-end pt-1"><button type="submit" id="btn-gen-tok" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">Generate Link Unik</button></div>' +
          '</form>' +
        '</div>'
      : '';

    var nowMs = Date.now();
    var tokRows = evalCache.tokens.map(function(t) {
      var loc = getLocById(t.location_id);
      var locName = loc ? (loc.nama_lokasi + ' (' + loc.kota + ')') : '-';
      var url = window.location.origin + '/eval.html?token=' + encodeURIComponent(t.token);
      var isRevoked = !!t.revoked_at;
      var isUsed = !!t.used_at;
      var isExpired = !isUsed && !isRevoked && (new Date(t.expires_at).getTime() < nowMs);
      var isActive = !isRevoked && !isUsed && !isExpired;

      var stHtml = isUsed
        ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">✓ Sudah Diisi</span><div class="text-[10px] text-slate-400 mt-0.5 font-mono">' + formatDateTimeWIB(t.used_at) + '</div>'
        : (isRevoked
            ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 dark:bg-slate-800">Dibatalkan</span>'
            : (isExpired
                ? '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">Kedaluwarsa</span>'
                : '<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">Aktif • Menunggu</span>'));

      var waNum = formatWaNumber(t.pejabat_wa);
      var waDraft = 'Yth. ' + (t.pejabat_name || 'Bapak/Ibu Pejabat Penanggung Jawab') + ',\n\n' +
        'Mohon kesediaan Bapak/Ibu untuk mengisi penilaian singkat kualitas layanan tenaga outsourcing di *' + locName + '* ' +
        'untuk periode *' + period.nama_periode + '*.\n\n' +
        'Tautan penilaian (tanpa login, cukup 1 menit):\n' + url + '\n\n' +
        'Batas pengisian: *' + formatIndoDate(period.cut_off_date) + '*.\nTerima kasih atas kerja samanya.';

      var waBtn = isActive
        ? '<a href="https://wa.me/' + (waNum.length >= 9 ? waNum : '') + '?text=' + encodeURIComponent(waDraft) + '" target="_blank" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300">💬 WA</a>'
        : '';

      return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
        '<td class="py-3 px-4 font-semibold">' + esc(locName) + '</td>' +
        '<td class="py-3 px-4"><div class="font-medium text-xs">' + esc(t.pejabat_name || 'Belum diisi') + (t.pejabat_jabatan ? (' • ' + esc(t.pejabat_jabatan)) : '') + '</div><div class="text-[11px] font-mono text-slate-400">' + esc(t.pejabat_wa || '—') + '</div></td>' +
        '<td class="py-3 px-4 font-mono text-xs">' + formatDateTimeWIB(t.expires_at) + '</td>' +
        '<td class="py-3 px-4">' + stHtml + '</td>' +
        '<td class="py-3 px-4 text-right whitespace-nowrap"><div class="inline-flex items-center gap-1.5">' +
          (isActive ? '<button onclick="window._hrEvalCopyLink(\'' + esc(url) + '\')" class="px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">📋 Salin Link</button>' : '') +
          waBtn +
          (isActive ? '<button onclick="window._hrEvalRevokeToken(\'' + t.id + '\')" class="px-2 py-1 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">Cabut</button>' : '') +
        '</div></td>' +
      '</tr>';
    }).join('');

    return '<div class="space-y-4">' +
      genForm +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden">' +
        '<div class="px-5 py-4 border-b border-slate-100 dark:border-slate-800 font-bold text-sm">Daftar Link Pejabat — ' + esc(period.nama_periode) + '</div>' +
        '<div class="overflow-x-auto">' +
          '<table class="w-full text-left border-collapse text-sm">' +
            '<thead><tr class="border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-[11px] font-semibold uppercase tracking-wider text-slate-500">' +
              '<th class="py-3 px-4">Lokasi</th><th class="py-3 px-4">Pejabat / PIC</th><th class="py-3 px-4">Berlaku Sampai</th><th class="py-3 px-4">Status</th><th class="py-3 px-4 text-right">Aksi</th>' +
            '</tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
              (tokRows || '<tr><td colspan="5" class="py-8 px-4 text-center text-slate-400">Belum ada link Pejabat yang dibuat untuk periode ini.</td></tr>') +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  // ===== SUB-TAB 4: LOG INSIDEN REAL-TIME =====
  function renderSubTabInsiden() {
    var activeEmps = (hrCache.employees || []).filter(function(e) { return e.status_kerja === 'AKTIF'; });
    var empOpts = activeEmps.map(function(e) {
      return '<option value="' + e.id + '">' + esc(e.nama_lengkap) + ' — ' + esc(getEmpLocName(e)) + '</option>';
    }).join('');
    var filterEmpOpts = '<option value="">Semua Karyawan</option>' + (hrCache.employees || []).map(function(e) {
      return '<option value="' + e.id + '" ' + (evalCache.incFilter.empId === e.id ? 'selected' : '') + '>' + esc(e.nama_lengkap) + '</option>';
    }).join('');

    var filtered = evalCache.incidents.filter(function(inc) {
      if (evalCache.incFilter.empId && inc.employee_id !== evalCache.incFilter.empId) return false;
      if (evalCache.incFilter.cat && inc.category !== evalCache.incFilter.cat) return false;
      return true;
    });

    var rowsHtml = filtered.map(function(inc) {
      var m = INCIDENT_META[inc.category] || INCIDENT_META.LAINNYA;
      var empName = (inc.hris_employees && inc.hris_employees.nama_lengkap) || (getEmpById(inc.employee_id) ? getEmpById(inc.employee_id).nama_lengkap : '-');
      var locName = (inc.hris_locations && inc.hris_locations.nama_lokasi) || (getLocById(inc.location_id) ? getLocById(inc.location_id).nama_lokasi : '-');
      return '<tr class="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">' +
        '<td class="py-3 px-4 font-mono text-xs whitespace-nowrap">' + formatIndoDate(inc.incident_date) + '</td>' +
        '<td class="py-3 px-4"><div class="font-semibold">' + esc(empName) + '</div><div class="text-[11px] text-slate-400">Lokasi kejadian: ' + esc(locName) + '</div></td>' +
        '<td class="py-3 px-4 whitespace-nowrap"><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold border ' + m.cls + '">' + esc(m.label) + '</span></td>' +
        '<td class="py-3 px-4"><div class="font-semibold text-xs">' + esc(inc.title) + '</div><div class="text-xs text-slate-500 mt-0.5">' + esc(inc.description || '') + '</div></td>' +
        '<td class="py-3 px-4 text-xs text-slate-500">' + esc(inc.reported_by || 'HR') + '</td>' +
        '<td class="py-3 px-4 text-right"><button onclick="window._hrEvalDeleteIncident(\'' + inc.id + '\')" class="px-2 py-1 rounded-lg text-xs text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">✕</button></td>' +
      '</tr>';
    }).join('');

    return '<div class="space-y-4">' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-5 shadow-sm">' +
        '<h3 class="text-sm font-bold mb-1">+ Catat Insiden / Apresiasi Real-Time</h3>' +
        '<p class="text-xs text-slate-500 mb-4">Terkait langsung ke profil karyawan (aman saat rotasi lokasi) dan tampil otomatis di samping profil saat evaluasi.</p>' +
        '<form onsubmit="window._hrEvalAddIncident(event)" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Karyawan</label><select id="inc-emp" required class="' + INP_CLS + '">' + empOpts + '</select></div>' +
          '<div><label class="' + LBL_CLS + '">Tanggal Kejadian</label><input type="date" id="inc-date" value="' + getTodayWIB() + '" required class="' + INP_CLS + '" /></div>' +
          '<div><label class="' + LBL_CLS + '">Kategori</label><select id="inc-cat" class="' + INP_CLS + '">' +
            '<option value="KOMPLAIN_KLIEN">Komplain Klien</option>' +
            '<option value="TEGURAN">Teguran Lisan/Tertulis</option>' +
            '<option value="SP">Surat Peringatan (SP)</option>' +
            '<option value="APRESIASI">Apresiasi / Pujian</option>' +
            '<option value="LAINNYA">Catatan Lainnya</option>' +
          '</select></div>' +
          '<div><label class="' + LBL_CLS + '">Pelapor / Sumber</label><input id="inc-rep" placeholder="Pejabat / Korlap / HR" class="' + INP_CLS + '" /></div>' +
          '<div class="sm:col-span-2"><label class="' + LBL_CLS + '">Judul Singkat</label><input id="inc-title" required placeholder="Contoh: Komplain area lobby kurang bersih / Pujian bantu tamu" class="' + INP_CLS + '" /></div>' +
          '<div class="sm:col-span-2"><label class="' + LBL_CLS + '">Kronologi / Keterangan</label><input id="inc-desc" placeholder="Detail singkat kejadian & tindak lanjut" class="' + INP_CLS + '" /></div>' +
          '<div class="sm:col-span-2 lg:col-span-4 flex justify-end pt-1"><button type="submit" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">Simpan Catatan</button></div>' +
        '</form>' +
      '</div>' +
      '<div class="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden">' +
        '<div class="p-4 border-b border-slate-100 dark:border-slate-800 flex flex-wrap gap-2.5">' +
          '<select onchange="window._hrEvalSetIncFilter(\'empId\', this.value)" class="px-3 py-2 text-sm rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">' + filterEmpOpts + '</select>' +
          '<select onchange="window._hrEvalSetIncFilter(\'cat\', this.value)" class="px-3 py-2 text-sm rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">' +
            '<option value="">Semua Kategori</option>' +
            Object.keys(INCIDENT_META).map(function(k) { return '<option value="' + k + '" ' + (evalCache.incFilter.cat === k ? 'selected' : '') + '>' + INCIDENT_META[k].label + '</option>'; }).join('') +
          '</select>' +
        '</div>' +
        '<div class="overflow-x-auto">' +
          '<table class="w-full text-left border-collapse text-sm">' +
            '<thead><tr class="border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-[11px] font-semibold uppercase tracking-wider text-slate-500">' +
              '<th class="py-3 px-4">Tanggal</th><th class="py-3 px-4">Karyawan & Lokasi</th><th class="py-3 px-4">Kategori</th><th class="py-3 px-4">Detail Kejadian</th><th class="py-3 px-4">Pelapor</th><th class="py-3 px-4 text-right">Hapus</th>' +
            '</tr></thead>' +
            '<tbody class="divide-y divide-slate-100 dark:divide-slate-800">' +
              (rowsHtml || '<tr><td colspan="6" class="py-8 px-4 text-center text-slate-400">Belum ada log insiden / apresiasi tercatat.</td></tr>') +
            '</tbody>' +
          '</table>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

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
        '<div><label class="' + LBL_CLS + '">Nama Periode</label><input id="ep-nama" value="Evaluasi ' + esc(monthName) + '" required class="' + INP_CLS + '" /></div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-3 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Tanggal Mulai</label><input type="date" id="ep-start" value="' + startDef + '" required class="' + INP_CLS + '" /></div>' +
          '<div><label class="' + LBL_CLS + '">Tanggal Selesai</label><input type="date" id="ep-end" value="' + endDef + '" required class="' + INP_CLS + '" /></div>' +
          '<div><label class="' + LBL_CLS + '">Cut-Off Penilaian</label><input type="date" id="ep-cut" value="' + cutDef + '" required class="' + INP_CLS + '" /></div>' +
        '</div>' +
        '<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">' +
          '<div><label class="' + LBL_CLS + '">Target Hari Kerja (Opsional)</label><input type="number" id="ep-workdays" min="1" placeholder="Otomatis hitung Senin–Sabtu" class="' + INP_CLS + ' font-mono" /></div>' +
          '<div><label class="' + LBL_CLS + '">Catatan Periode (Opsional)</label><input id="ep-notes" placeholder="Misal: Evaluasi jelang perpanjangan kontrak" class="' + INP_CLS + '" /></div>' +
        '</div>' +
        '<div class="flex justify-end gap-2 pt-2">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="submit" id="btn-ep-save" class="px-4 py-2 rounded-xl text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">Buka Periode</button>' +
        '</div>' +
      '</form>'
    );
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
  };

  window._hrEvalSavePeriod = function(ev) {
    ev.preventDefault();
    var start = document.getElementById('ep-start').value;
    var end = document.getElementById('ep-end').value;
    if (end < start) { showToast('Tanggal selesai tidak boleh lebih awal dari tanggal mulai.', true); return; }
    var wd = parseInt(document.getElementById('ep-workdays').value, 10);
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
        notes: document.getElementById('ep-notes').value.trim() || null,
        status: 'open',
        created_by: uid
      }]).select().single();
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
    if (!p || !confirm('Hapus periode "' + p.nama_periode + '" beserta seluruh data evaluasi & link pejabat pada periode ini?')) return;
    sb.from('os_eval_periods').delete().eq('id', pid).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal hapus: ' + r.error.message, true);
      else { evalCache.selectedPeriodId = ''; loadEvalData(true); showToast('Periode dihapus'); }
    });
  };

  // ===== MODAL FINALISASI PERIODE (KUNCI SNAPSHOT AUDIT TRAIL) =====
  window._hrEvalOpenFinalizeModal = function() {
    var period = getSelectedPeriod();
    if (!period || period.status !== 'open') return;
    var rows = buildEvaluationRows(period);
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
        '<p class="text-slate-600 dark:text-slate-300">Anda akan memfinalisasi periode <b>' + esc(period.nama_periode) + '</b>. Setelah difinalisasi:</p>' +
        '<ul class="list-disc pl-5 text-xs text-slate-600 dark:text-slate-400 space-y-1">' +
          '<li>Korlap dan Pejabat Lokasi <b>tidak lagi dapat</b> mengirim atau mengubah nilai pada periode ini.</li>' +
          '<li>Skor akhir dihitung dengan rumus normalisasi dinamis dan <b>dikunci permanen</b> sebagai snapshot audit trail beserta bobot efektif dan label kelengkapannya.</li>' +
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
    var period = getSelectedPeriod();
    if (!period || period.status !== 'open') return;
    var btn = document.getElementById('btn-do-finalize');
    btn.disabled = true; btn.textContent = 'Mengunci Snapshot...';

    var rows = buildEvaluationRows(period);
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
          score_hrd: r.scoreHrd,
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
        }).eq('id', period.id).eq('company_id', activeCompany.id);
      });
    }).then(function(pRes) {
      if (pRes.error) throw pRes.error;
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
      return '<option value="' + l.id + '">' + esc(l.nama_lokasi) + ' (' + esc(l.kota) + ')</option>';
    }).join('');

    var jabs = {};
    (hrCache.employees || []).forEach(function(e) {
      if (e.status_kerja === 'AKTIF' && e.jabatan) jabs[e.jabatan.trim()] = true;
    });
    var jabOpts = '<option value="">Semua Bidang / Jabatan</option>' + Object.keys(jabs).sort().map(function(j) {
      return '<option value="' + esc(j) + '">' + esc(j) + '</option>';
    }).join('');

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-3 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold">Pilih Anggota Binaan Korlap</h3><p class="text-xs text-slate-500">Korlap: <b>' + esc(korlap.nama_lengkap) + '</b> (' + esc(getEmpLocName(korlap)) + ')</p></div>' +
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
            '<button type="button" onclick="window._hrEvalSelectAllVisibleMembers(true)" class="px-2.5 py-1 rounded-lg font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">✓ Pilih Semua yang Tampil</button>' +
            '<button type="button" onclick="window._hrEvalSelectAllVisibleMembers(false)" class="px-2.5 py-1 rounded-lg font-medium border border-slate-200 dark:border-slate-700">Lepas yang Tampil</button>' +
          '</div>' +
        '</div>' +
        '<div id="km-list" class="max-h-72 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl divide-y divide-slate-100 dark:divide-slate-800"></div>' +
        '<p class="text-[11px] text-slate-500">Aturan: Nama Korlap sendiri disembunyikan. Maksimal <b>2 Korlap</b> dapat memegang 1 tenaga OS yang sama.</p>' +
        '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="button" id="btn-km-save" onclick="window._hrEvalSaveKorlapMembers()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">Simpan Anggota</button>' +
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
      if (e.id === korlapId) return false; // Sembunyikan diri sendiri!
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
        holderBadge = '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">Maks 2 Korlap: ' + esc(otherNames.join(', ')) + '</span>';
      } else if (otherKorlapIds.length === 1) {
        holderBadge = '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">Sudah dipegang: ' + esc(otherNames[0]) + '</span>';
      }

      return '<label class="flex items-center justify-between gap-3 px-3.5 py-2.5 ' + (isBlocked ? 'opacity-55 bg-slate-50 dark:bg-slate-800/40 cursor-not-allowed' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer') + '">' +
        '<div class="flex items-center gap-3 min-w-0">' +
          '<input type="checkbox" ' + (isChecked ? 'checked' : '') + ' ' + (isBlocked ? 'disabled' : '') + ' onchange="window._hrEvalToggleMember(\'' + e.id + '\', this.checked)" class="rounded shrink-0" />' +
          '<div class="min-w-0">' +
            '<div class="text-sm font-semibold truncate">' + esc(e.nama_lengkap) + '</div>' +
            '<div class="text-[11px] text-slate-500 truncate">' + esc(e.jabatan || 'Tenaga OS') + ' • ' + esc(getEmpLocName(e)) + '</div>' +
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

  // ===== MODAL PENILAIAN HRD UNTUK KORLAP =====
  window._hrEvalOpenHrdModal = function(korlapId) {
    var period = getSelectedPeriod();
    var emp = getEmpById(korlapId);
    if (!period || !emp || period.status !== 'open') return;

    var existing = evalCache.evaluations.find(function(ev) {
      return ev.evaluator_type === 'HRD' && ev.employee_id === korlapId;
    });
    evalCache.hrdForm = {
      empId: korlapId,
      scores: existing && existing.scores ? Object.assign({}, existing.scores) : {},
      notes: existing ? (existing.notes || '') : ''
    };
    renderHrdModalContent(emp, period);
  };

  function renderHrdModalContent(emp, period) {
    var st = evalCache.hrdForm;
    var reqNote = HRD_INDICATORS.some(function(i) { var v = st.scores[i.key]; return v === 1 || v === 2 || v === 5; });

    var indHtml = HRD_INDICATORS.map(function(ind) {
      var cur = st.scores[ind.key] || 0;
      var btns = '';
      for (var n = 1; n <= 5; n++) {
        var actCls = cur === n
          ? (n <= 2 ? 'bg-rose-600 border-rose-600 text-white' : (n === 3 ? 'bg-amber-600 border-amber-600 text-white' : (n === 5 ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-slate-900 dark:bg-white border-slate-900 dark:border-white text-white dark:text-slate-900')))
          : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300';
        btns += '<button type="button" onclick="window._hrEvalSetHrdScore(\'' + ind.key + '\',' + n + ')" class="flex-1 py-2 rounded-xl border font-mono font-bold text-sm ' + actCls + '">' + n + '</button>';
      }
      return '<div class="space-y-1.5">' +
        '<div><div class="text-xs font-bold">' + esc(ind.label) + '</div><div class="text-[11px] text-slate-500">' + esc(ind.desc) + '</div></div>' +
        '<div class="flex gap-2">' + btns + '</div>' +
      '</div>';
    }).join('');

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold">Penilaian HRD untuk Korlap</h3><p class="text-xs text-slate-500">' + esc(emp.nama_lengkap) + ' • ' + esc(period.nama_periode) + '</p></div>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<div class="space-y-4">' +
        indHtml +
        '<div>' +
          '<label class="' + LBL_CLS + '">Catatan Evaluasi HRD ' + (reqNote ? '<span class="text-rose-600">(Wajib karena ada skor 1, 2, atau 5)</span>' : '(Opsional)') + '</label>' +
          '<textarea id="hrd-note" rows="2" oninput="window._hrEvalSetHrdNote(this.value)" class="' + INP_CLS + '" placeholder="Catatan pembinaan / apresiasi HRD...">' + esc(st.notes) + '</textarea>' +
        '</div>' +
        '<div class="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">' +
          '<button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button type="button" id="btn-hrd-save" onclick="window._hrEvalSaveHrd()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">Simpan Nilai HRD</button>' +
        '</div>' +
      '</div>'
    );
  }

  window._hrEvalSetHrdScore = function(key, val) {
    evalCache.hrdForm.scores[key] = val;
    var emp = getEmpById(evalCache.hrdForm.empId);
    var period = getSelectedPeriod();
    if (emp && period) renderHrdModalContent(emp, period);
  };

  window._hrEvalSetHrdNote = function(val) {
    evalCache.hrdForm.notes = val;
  };

  window._hrEvalSaveHrd = function() {
    var st = evalCache.hrdForm;
    var period = getSelectedPeriod();
    if (!period || !st.empId) return;
    var s1 = st.scores.kepemimpinan, s2 = st.scores.komunikasi_laporan, s3 = st.scores.problem_solving;
    if (!(s1 >= 1 && s2 >= 1 && s3 >= 1)) { showToast('Lengkapi semua 3 indikator penilaian HRD.', true); return; }
    var reqNote = (s1 === 1 || s1 === 2 || s1 === 5 || s2 === 1 || s2 === 2 || s2 === 5 || s3 === 1 || s3 === 2 || s3 === 5);
    var notes = String(st.notes || '').trim();
    if (reqNote && notes.length < 3) { showToast('Wajib isi catatan singkat karena ada skor 1, 2, atau 5.', true); return; }

    var avg = round2((s1 + s2 + s3) / 3);
    var btn = document.getElementById('btn-hrd-save');
    btn.disabled = true; btn.textContent = 'Menyimpan...';

    sb.auth.getUser().then(function(uRes) {
      var user = uRes.data && uRes.data.user;
      var payload = {
        company_id: activeCompany.id,
        period_id: period.id,
        employee_id: st.empId,
        evaluator_type: 'HRD',
        evaluator_user_id: user ? user.id : null,
        evaluator_name: user ? user.email : 'Admin HR',
        scores: { kepemimpinan: s1, komunikasi_laporan: s2, problem_solving: s3 },
        avg_score: avg,
        notes: notes || null,
        submitted_at: new Date().toISOString(),
        is_late: getTodayWIB() > period.cut_off_date,
        updated_at: new Date().toISOString()
      };
      var existing = evalCache.evaluations.find(function(ev) {
        return ev.evaluator_type === 'HRD' && ev.employee_id === st.empId;
      });
      if (existing) {
        return sb.from('os_evaluations').update(payload).eq('id', existing.id).eq('company_id', activeCompany.id);
      }
      return sb.from('os_evaluations').insert([payload]);
    }).then(function(r) {
      if (r.error) {
        btn.disabled = false; btn.textContent = 'Simpan Nilai HRD';
        showToast('Gagal: ' + r.error.message, true);
        return;
      }
      closeModal();
      loadSelectedPeriodDetails(true).then(function() { showToast('Penilaian HRD tersimpan'); });
    });
  };

  // ===== MODAL DETAIL EVALUASI + LOG INSIDEN DI SAMPING PROFIL =====
  window._hrEvalOpenDetailModal = function(empId) {
    var period = getSelectedPeriod();
    if (!period) return;
    var rows = buildEvaluationRows(period);
    var r = rows.find(function(x) { return x.emp.id === empId; });
    if (!r) return;
    var e = r.emp;

    var empIncidents = evalCache.incidents.filter(function(inc) { return inc.employee_id === empId; }).slice(0, 8);
    var incHtml = empIncidents.length
      ? empIncidents.map(function(inc) {
          var m = INCIDENT_META[inc.category] || INCIDENT_META.LAINNYA;
          var locName = (inc.hris_locations && inc.hris_locations.nama_lokasi) || (getLocById(inc.location_id) ? getLocById(inc.location_id).nama_lokasi : '-');
          return '<div class="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700 space-y-1">' +
            '<div class="flex items-center justify-between gap-2">' +
              '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold border ' + m.cls + '">' + esc(m.label) + '</span>' +
              '<span class="font-mono text-[10px] text-slate-400">' + formatIndoDate(inc.incident_date) + '</span>' +
            '</div>' +
            '<div class="text-xs font-bold">' + esc(inc.title) + '</div>' +
            (inc.description ? '<div class="text-[11px] text-slate-500">' + esc(inc.description) + '</div>' : '') +
            '<div class="text-[10px] text-slate-400">Lokasi: ' + esc(locName) + ' • Oleh: ' + esc(inc.reported_by || 'HR') + '</div>' +
          '</div>';
        }).join('')
      : '<div class="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 text-center text-xs text-slate-400">Belum ada catatan insiden atau apresiasi.</div>';

    var rawNotesHtml = '';
    if (r.raw.korlap.length > 0) {
      r.raw.korlap.forEach(function(ev) {
        var sc = ev.scores || {};
        rawNotesHtml += '<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700">' +
          '<div class="flex justify-between text-xs"><span class="font-bold">Korlap: ' + esc(ev.evaluator_name || '-') + '</span><span class="font-mono font-bold">' + Number(ev.avg_score).toFixed(2) + ' / 5.00</span></div>' +
          '<div class="text-[11px] font-mono text-slate-500 mt-1">Disiplin: ' + (sc.kedisiplinan || '-') + ' • Teknis: ' + (sc.kualitas_teknis || '-') + ' • SOP: ' + (sc.kepatuhan_sop || '-') + ' • Tim: ' + (sc.kerjasama || '-') + '</div>' +
          (ev.notes ? '<div class="text-xs text-slate-700 dark:text-slate-300 mt-1.5 italic">"' + esc(ev.notes) + '"</div>' : '') +
        '</div>';
      });
    }
    if (r.raw.pejabat) {
      var psc = r.raw.pejabat.scores || {};
      rawNotesHtml += '<div class="p-3 rounded-xl bg-blue-50/60 dark:bg-blue-950/20 border border-blue-200/70 dark:border-blue-800/50">' +
        '<div class="flex justify-between text-xs"><span class="font-bold">Pejabat: ' + esc(r.raw.pejabat.evaluator_name || '-') + '</span><span class="font-mono font-bold">' + Number(r.raw.pejabat.avg_score).toFixed(2) + ' / 5.00</span></div>' +
        '<div class="text-[11px] font-mono text-slate-500 mt-1">Etika: ' + (psc.etika_sikap || '-') + ' • Kualitas: ' + (psc.kualitas_kerja || '-') + ' • Responsif: ' + (psc.responsif || '-') + '</div>' +
        (r.raw.pejabat.notes ? '<div class="text-xs text-slate-700 dark:text-slate-300 mt-1.5 italic">"' + esc(r.raw.pejabat.notes) + '"</div>' : '') +
      '</div>';
    }
    if (r.raw.hrd) {
      var hsc = r.raw.hrd.scores || {};
      rawNotesHtml += '<div class="p-3 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200/70 dark:border-indigo-800/50">' +
        '<div class="flex justify-between text-xs"><span class="font-bold">HRD: ' + esc(r.raw.hrd.evaluator_name || 'Admin HR') + '</span><span class="font-mono font-bold">' + Number(r.raw.hrd.avg_score).toFixed(2) + ' / 5.00</span></div>' +
        '<div class="text-[11px] font-mono text-slate-500 mt-1">Pimpin: ' + (hsc.kepemimpinan || '-') + ' • Laporan: ' + (hsc.komunikasi_laporan || '-') + ' • Solusi: ' + (hsc.problem_solving || '-') + '</div>' +
        (r.raw.hrd.notes ? '<div class="text-xs text-slate-700 dark:text-slate-300 mt-1.5 italic">"' + esc(r.raw.hrd.notes) + '"</div>' : '') +
      '</div>';
    }

    var compTbl = '';
    var comps = (r.weightsUsed && r.weightsUsed.components) || {};
    var compNames = { presensi: 'Presensi', korlap: 'Penilaian Korlap', kepatuhan: 'Kepatuhan Evaluasi Korlap', pejabat: 'Pejabat Lokasi', hrd: 'Penilaian HRD' };
    Object.keys(comps).forEach(function(k) {
      var c = comps[k];
      compTbl += '<tr class="border-b border-slate-100 dark:border-slate-800 text-xs">' +
        '<td class="py-2 font-medium">' + esc(compNames[k] || k) + '</td>' +
        '<td class="py-2 font-mono text-right">' + c.nominal + '%</td>' +
        '<td class="py-2 font-mono text-right">' + (c.used ? (c.effective_pct + '%') : '—') + '</td>' +
        '<td class="py-2 font-mono font-bold text-right ' + scoreColorCls(c.score) + '">' + (c.score !== null ? Number(c.score).toFixed(2) : 'Kosong') + '</td>' +
      '</tr>';
    });

    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<div><h3 class="text-base font-bold">' + esc(e.nama_lengkap) + (r.isKorlap ? ' <span class="text-xs font-semibold text-indigo-600">(KORLAP)</span>' : '') + '</h3>' +
        '<p class="text-xs text-slate-500">' + esc(e.jabatan || e.kategori) + ' • ' + esc(getEmpLocName(e)) + ' • ' + esc(period.nama_periode) + '</p></div>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      (r.hasRedFlag ? '<div class="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300"><b>⚑ Peringatan Red Flag (Selisih ≥ 1.5 poin):</b> ' + esc(r.redFlagDetail) + '</div>' : '') +
      '<div class="grid grid-cols-1 md:grid-cols-5 gap-4">' +
        '<div class="md:col-span-3 space-y-3">' +
          '<div class="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700 flex items-center justify-between">' +
            '<div><div class="text-[11px] text-slate-500 uppercase font-semibold">Skor Akhir ' + (r.isFinalized ? '(Terkunci)' : '(Estimasi)') + '</div>' +
            '<div class="text-2xl font-bold font-mono tabular-nums ' + scoreColorCls(r.finalScore) + '">' + (r.finalScore !== null ? r.finalScore.toFixed(2) : '—') + ' <span class="text-xs font-sans font-semibold text-slate-500">' + scorePredicate(r.finalScore) + '</span></div>' +
            '<div class="text-[11px] text-slate-500 mt-0.5">' + esc(r.isFinalized ? r.completenessLabel : r.liveStatusLabel) + '</div></div>' +
            '<div class="text-right">' + badgeRecommendation(r.recommendation) + '<div class="text-[11px] text-slate-500 mt-1">' + esc(r.trend.label) + '</div></div>' +
          '</div>' +
          '<table class="w-full text-left"><thead><tr class="text-[10px] uppercase text-slate-400 border-b border-slate-200 dark:border-slate-700"><th class="pb-1.5">Komponen</th><th class="pb-1.5 text-right">Bobot</th><th class="pb-1.5 text-right">Efektif</th><th class="pb-1.5 text-right">Skor</th></tr></thead><tbody>' + compTbl + '</tbody></table>' +
          '<div class="space-y-2"><div class="text-xs font-bold">Catatan Penilai (Rahasia HR)</div>' + (rawNotesHtml || '<div class="text-xs text-slate-400">Belum ada penilaian masuk.</div>') + '</div>' +
        '</div>' +
        '<div class="md:col-span-2 space-y-2.5">' +
          '<div class="flex items-center justify-between"><span class="text-xs font-bold">Riwayat Insiden & Apresiasi</span><button onclick="closeModal(); window._hrEvalSwitchSubTab(\'insiden\')" class="text-[11px] font-semibold text-orange-600 hover:underline">+ Catat</button></div>' +
          '<div class="space-y-2 max-h-72 overflow-y-auto">' + incHtml + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="flex justify-end gap-2 pt-4 mt-4 border-t border-slate-100 dark:border-slate-800">' +
        '<button onclick="closeModal()" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300">Tutup</button>' +
        '<button onclick="window._hrEvalPrintIndividual(\'' + e.id + '\')" class="px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">🖨 Cetak Rapor A4</button>' +
      '</div>'
    );
  };

  // ===== CETAK PDF / PRINT A4 100% CLIENT-SIDE =====
  function openPrintWindow(title, bodyHtml) {
    var w = window.open('', '_blank', 'width=900,height=720');
    if (!w) { showToast('Pop-up diblokir browser. Izinkan pop-up untuk mencetak PDF.', true); return; }
    var html = '<!DOCTYPE html><html lang="id"><head><meta name="robots" content="noindex, nofollow" /><meta charset="UTF-8" /><title>' + esc(title) + '</title>' +
      '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;600;700&display=swap" rel="stylesheet">' +
      '<style>' +
        '@page{size:A4 portrait;margin:14mm;}' +
        '*{box-sizing:border-box;font-family:Inter,Arial,sans-serif;}' +
        'body{margin:0;color:#0F172A;background:#F1F5F9;font-size:11.5px;line-height:1.45;}' +
        '.mono{font-family:"JetBrains Mono",monospace;font-variant-numeric:tabular-nums;}' +
        '.toolbar{background:#0F172A;color:#FFF;padding:10px 18px;display:flex;justify-content:space-between;align-items:center;}' +
        '.toolbar button{background:#FFF;color:#0F172A;border:none;padding:7px 14px;border-radius:8px;font-weight:700;cursor:pointer;font-size:12px;}' +
        '.sheet{width:210mm;min-height:297mm;margin:16px auto;background:#FFF;padding:14mm;box-shadow:0 4px 20px rgba(0,0,0,.1);}' +
        '.kop{display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #0F172A;padding-bottom:10px;margin-bottom:14px;}' +
        '.kop img{max-height:42px;max-width:140px;object-fit:contain;}' +
        'h1{font-size:16px;margin:0;letter-spacing:-0.01em;}' +
        'h2{font-size:12px;margin:14px 0 6px;text-transform:uppercase;letter-spacing:.05em;color:#334155;border-bottom:1px solid #E2E8F0;padding-bottom:3px;}' +
        'table{width:100%;border-collapse:collapse;margin-top:6px;}' +
        'th,td{border:1px solid #CBD5E1;padding:6px 8px;text-align:left;vertical-align:top;}' +
        'th{background:#F8FAFC;font-size:10px;text-transform:uppercase;letter-spacing:.04em;color:#475569;}' +
        '.grid-2{display:grid;grid-template-columns:1fr 1fr;gap:10px;}' +
        '.grid-4{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:10px 0;}' +
        '.box{border:1px solid #CBD5E1;border-radius:6px;padding:8px 10px;}' +
        '.badge{display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:700;border:1px solid #CBD5E1;}' +
        '.b-ok{background:#ECFDF5;color:#065F46;border-color:#A7F3D0;}' +
        '.b-warn{background:#FFFBEB;color:#92400E;border-color:#FDE68A;}' +
        '.b-bad{background:#FEF2F2;color:#991B1B;border-color:#FECACA;}' +
        '.sigs{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-top:26px;text-align:center;page-break-inside:avoid;}' +
        '.sigs-2{grid-template-columns:repeat(2,1fr);}' +
        '.sig-space{height:58px;}' +
        '.sig-line{border-top:1px solid #0F172A;padding-top:4px;font-weight:700;}' +
        '@media print{body{background:#FFF;}.toolbar{display:none;}.sheet{width:auto;min-height:auto;margin:0;padding:0;box-shadow:none;}}' +
      '</style></head><body>' +
      '<div class="toolbar"><span>Pratinjau Cetak A4 — ' + esc(title) + '</span><button onclick="window.print()">🖨 Cetak / Simpan PDF</button></div>' +
      '<div class="sheet">' + bodyHtml + '</div>' +
      '</body></html>';
    w.document.open();
    w.document.write(html);
    w.document.close();
  }

  window._hrEvalPrintIndividual = function(empId) {
    var period = getSelectedPeriod();
    if (!period) return;
    var rows = buildEvaluationRows(period);
    var r = rows.find(function(x) { return x.emp.id === empId; });
    if (!r) return;

    var e = r.emp;
    var b = (activeCompany && activeCompany.branding) || {};
    var compName = b.company_name || 'Portal HRIS';
    var logoHtml = b.logo_url ? '<img src="' + esc(b.logo_url) + '" alt="Logo" />' : '<div style="font-weight:800;font-size:15px;">' + esc(compName) + '</div>';

    var recCls = r.recommendation === 'PERTAHANKAN' ? 'b-ok' : (r.recommendation === 'EVALUASI_KONTRAK' ? 'b-bad' : 'b-warn');
    var compNames = { presensi: 'Presensi / Kehadiran', korlap: 'Penilaian Korlap', kepatuhan: 'Kepatuhan Evaluasi Anggota', pejabat: 'Penilaian Pejabat Lokasi', hrd: 'Penilaian HRD' };
    var comps = (r.weightsUsed && r.weightsUsed.components) || {};
    var compRows = Object.keys(comps).map(function(k) {
      var c = comps[k];
      return '<tr><td>' + esc(compNames[k] || k) + '</td><td class="mono">' + c.nominal + '%</td><td class="mono">' + (c.used ? (c.effective_pct + '%') : '0%') + '</td><td class="mono" style="font-weight:700;">' + (c.score !== null ? Number(c.score).toFixed(2) : 'Tidak Terisi') + '</td></tr>';
    }).join('');

    var notesList = [];
    r.raw.korlap.forEach(function(ev) {
      if (ev.notes) notesList.push('<li><b>Korlap (' + esc(ev.evaluator_name || '-') + '):</b> ' + esc(ev.notes) + '</li>');
    });
    if (r.raw.pejabat && r.raw.pejabat.notes) notesList.push('<li><b>Pejabat Lokasi (' + esc(r.raw.pejabat.evaluator_name || '-') + '):</b> ' + esc(r.raw.pejabat.notes) + '</li>');
    if (r.raw.hrd && r.raw.hrd.notes) notesList.push('<li><b>HRD:</b> ' + esc(r.raw.hrd.notes) + '</li>');

    var empIncs = evalCache.incidents.filter(function(inc) {
      return inc.employee_id === empId && inc.incident_date >= period.start_date && inc.incident_date <= period.end_date;
    });
    var incTable = empIncs.length
      ? '<table><thead><tr><th>Tanggal</th><th>Kategori</th><th>Keterangan</th></tr></thead><tbody>' +
          empIncs.map(function(i) {
            var m = INCIDENT_META[i.category] || INCIDENT_META.LAINNYA;
            return '<tr><td class="mono">' + formatIndoDate(i.incident_date) + '</td><td>' + esc(m.label) + '</td><td><b>' + esc(i.title) + '</b>' + (i.description ? (' — ' + esc(i.description)) : '') + '</td></tr>';
          }).join('') + '</tbody></table>'
      : '<p style="color:#64748B;margin:4px 0;">Tidak ada catatan insiden pada periode ini.</p>';

    var evaluatorSigName = r.isKorlap
      ? ((r.raw.pejabat && r.raw.pejabat.evaluator_name) || 'Pejabat Lokasi')
      : ((r.raw.korlap[0] && r.raw.korlap[0].evaluator_name) || 'Koordinator Lapangan');

    var body =
      '<div class="kop">' +
        '<div>' + logoHtml + '<div style="font-size:10px;color:#64748B;margin-top:2px;">' + esc(compName) + '</div></div>' +
        '<div style="text-align:right;"><h1>RAPOR EVALUASI KINERJA</h1><div style="font-size:11px;color:#475569;">' + esc(period.nama_periode) + ' (' + formatIndoDate(period.start_date) + ' – ' + formatIndoDate(period.end_date) + ')</div></div>' +
      '</div>' +
      '<div class="grid-2">' +
        '<div class="box">' +
          '<div style="font-size:10px;color:#64748B;text-transform:uppercase;font-weight:700;">Identitas Personel</div>' +
          '<div style="font-size:14px;font-weight:800;margin-top:3px;">' + esc(e.nama_lengkap) + '</div>' +
          '<div class="mono" style="font-size:10.5px;color:#475569;">NIK: ' + esc(e.nik_ktp || e.nik_karyawan || '-') + '</div>' +
          '<div style="margin-top:4px;">Jabatan: <b>' + esc(e.jabatan || e.kategori) + '</b> ' + (r.isKorlap ? '(KORLAP)' : '(Tenaga OS)') + '</div>' +
          '<div>Penempatan: <b>' + esc(getEmpLocName(e)) + '</b></div>' +
        '</div>' +
        '<div class="box" style="display:flex;flex-direction:column;justify-content:space-between;">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;">' +
            '<div><div style="font-size:10px;color:#64748B;text-transform:uppercase;font-weight:700;">Skor Akhir</div>' +
            '<div class="mono" style="font-size:26px;font-weight:800;line-height:1.1;margin-top:2px;">' + (r.finalScore !== null ? r.finalScore.toFixed(2) : '—') + '<span style="font-size:12px;color:#64748B;"> / 5.00</span></div></div>' +
            '<span class="badge ' + recCls + '">' + esc(recommendationLabel(r.recommendation)) + '</span>' +
          '</div>' +
          '<div style="font-size:10.5px;color:#475569;margin-top:6px;">Predikat: <b>' + scorePredicate(r.finalScore) + '</b> • Kelengkapan: <b>' + esc(r.isFinalized ? r.completenessLabel : r.liveStatusLabel) + '</b><br>Tren 3 Periode: <b>' + esc(r.trend.label) + '</b> (' + (r.trend.scores.length ? r.trend.scores.map(function(s) { return s.toFixed(2); }).join(' → ') : '-') + ')</div>' +
        '</div>' +
      '</div>' +
      (r.hasRedFlag ? '<div class="box" style="margin-top:10px;background:#FEF2F2;border-color:#FECACA;color:#991B1B;"><b>Catatan Anomali (Red Flag):</b> ' + esc(r.redFlagDetail) + '</div>' : '') +
      '<h2>1. Rincian Komponen Penilaian (Normalisasi Dinamis)</h2>' +
      '<table><thead><tr><th>Komponen</th><th>Bobot Standar</th><th>Bobot Efektif</th><th>Skor (1–5)</th></tr></thead><tbody>' + compRows + '</tbody></table>' +
      '<h2>2. Ringkasan Kehadiran Periode</h2>' +
      '<div class="grid-4">' +
        '<div class="box"><div style="font-size:10px;color:#64748B;">Hadir + DL</div><div class="mono" style="font-size:15px;font-weight:700;">' + ((r.attMeta.hadir || 0) + (r.attMeta.dl || 0)) + ' hr</div></div>' +
        '<div class="box"><div style="font-size:10px;color:#64748B;">Izin / Cuti</div><div class="mono" style="font-size:15px;font-weight:700;">' + ((r.attMeta.izin || 0) + (r.attMeta.cuti || 0)) + ' hr</div></div>' +
        '<div class="box"><div style="font-size:10px;color:#64748B;">Sakit</div><div class="mono" style="font-size:15px;font-weight:700;">' + (r.attMeta.sakit || 0) + ' hr</div></div>' +
        '<div class="box"><div style="font-size:10px;color:#64748B;">Lupa Pulang</div><div class="mono" style="font-size:15px;font-weight:700;">' + (r.attMeta.lupa || 0) + 'x</div></div>' +
      '</div>' +
      '<h2>3. Catatan Evaluasi & Pembinaan</h2>' +
      (notesList.length ? '<ul style="margin:4px 0 0 16px;padding:0;">' + notesList.join('') + '</ul>' : '<p style="color:#64748B;margin:4px 0;">Tidak ada catatan tambahan.</p>') +
      '<h2>4. Log Insiden & Apresiasi Periode</h2>' + incTable +
      '<div style="text-align:right;font-size:10.5px;color:#475569;margin-top:16px;">Dicetak pada: ' + formatIndoDate(getTodayWIB()) + '</div>' +
      '<div class="sigs">' +
        '<div><div>Penilai / Korlap</div><div class="sig-space"></div><div class="sig-line">' + esc(evaluatorSigName) + '</div></div>' +
        '<div><div>HRD / Operasional</div><div class="sig-space"></div><div class="sig-line">Admin HRD ' + esc(compName) + '</div></div>' +
        '<div><div>Tenaga OS / Korlap</div><div class="sig-space"></div><div class="sig-line">' + esc(e.nama_lengkap) + '</div></div>' +
      '</div>';

    openPrintWindow('Rapor_' + e.nama_lengkap + '_' + period.nama_periode, body);
  };

  window._hrEvalOpenLocPrintModal = function() {
    var period = getSelectedPeriod();
    if (!period) return;
    var locOpts = '<option value="ALL">Semua Lokasi (Gabungan)</option>' + (hrCache.locations || []).map(function(l) {
      return '<option value="' + l.id + '">' + esc(l.nama_lokasi) + ' (' + esc(l.kota) + ')</option>';
    }).join('');
    openModal(
      '<div class="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">' +
        '<h3 class="text-base font-bold">🖨 Cetak Rekap Kualitas Layanan per Lokasi (A4)</h3>' +
        '<button onclick="closeModal()" class="p-1 text-slate-400">✕</button>' +
      '</div>' +
      '<div class="space-y-4">' +
        '<p class="text-xs text-slate-500">Format laporan profesional untuk lampiran pelaporan bulanan kepada instansi / klien.</p>' +
        '<div><label class="' + LBL_CLS + '">Pilih Lokasi Penempatan</label><select id="pr-loc-id" class="' + INP_CLS + '">' + locOpts + '</select></div>' +
        '<div class="flex justify-end gap-2 pt-2">' +
          '<button onclick="closeModal()" class="px-4 py-2 rounded-xl text-sm font-medium text-slate-600 dark:text-slate-300">Batal</button>' +
          '<button onclick="window._hrEvalPrintLocationRecap()" class="px-4 py-2 rounded-xl text-sm font-semibold bg-slate-900 dark:bg-white text-white dark:text-slate-900">Buka Pratinjau A4</button>' +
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
    var locLabel = locObj ? (locObj.nama_lokasi + ' — ' + locObj.kota) : 'Seluruh Lokasi Penempatan';
    var b = (activeCompany && activeCompany.branding) || {};
    var compName = b.company_name || 'Portal HRIS';
    var logoHtml = b.logo_url ? '<img src="' + esc(b.logo_url) + '" alt="Logo" />' : '<div style="font-weight:800;font-size:15px;">' + esc(compName) + '</div>';

    var scored = rows.filter(function(r) { return r.finalScore !== null; });
    var avgFinal = scored.length ? round2(scored.reduce(function(a, r) { return a + r.finalScore; }, 0) / scored.length).toFixed(2) : '—';
    var presScored = rows.filter(function(r) { return r.scorePresensi !== null; });
    var avgPres = presScored.length ? round2(presScored.reduce(function(a, r) { return a + r.scorePresensi; }, 0) / presScored.length).toFixed(2) : '—';

    var totalApresiasi = 0, totalKomplain = 0;
    rows.forEach(function(r) {
      if (r.incSummary) {
        totalApresiasi += (r.incSummary.apresiasi || 0);
        totalKomplain += (r.incSummary.komplain || 0) + (r.incSummary.sp || 0);
      }
    });

    var trHtml = rows.map(function(r, i) {
      var recCls = r.recommendation === 'PERTAHANKAN' ? 'b-ok' : (r.recommendation === 'EVALUASI_KONTRAK' ? 'b-bad' : 'b-warn');
      return '<tr>' +
        '<td class="mono">' + (i + 1) + '</td>' +
        '<td><b>' + esc(r.emp.nama_lengkap) + '</b>' + (r.isKorlap ? ' <span class="badge">KORLAP</span>' : '') + '</td>' +
        '<td>' + esc(r.emp.jabatan || 'Tenaga OS') + '</td>' +
        '<td class="mono">' + ((r.attMeta.hadir || 0) + (r.attMeta.dl || 0)) + ' hr</td>' +
        '<td class="mono" style="font-weight:700;">' + (r.finalScore !== null ? r.finalScore.toFixed(2) : '—') + '</td>' +
        '<td>' + scorePredicate(r.finalScore) + '</td>' +
        '<td><span class="badge ' + recCls + '">' + esc(recommendationLabel(r.recommendation)) + '</span></td>' +
      '</tr>';
    }).join('');

    var tokUsed = locId !== 'ALL' ? evalCache.tokens.find(function(t) { return t.location_id === locId && t.used_at; }) : null;
    var pejabatSig = (tokUsed && tokUsed.pejabat_name) ? tokUsed.pejabat_name : 'Pejabat / Penanggung Jawab Lokasi';

    var body =
      '<div class="kop">' +
        '<div>' + logoHtml + '<div style="font-size:10px;color:#64748B;margin-top:2px;">' + esc(compName) + '</div></div>' +
        '<div style="text-align:right;"><h1>LAPORAN KUALITAS LAYANAN OUTSOURCING</h1><div style="font-size:11px;color:#475569;">' + esc(locLabel) + '</div><div style="font-size:10.5px;color:#64748B;">' + esc(period.nama_periode) + ' (' + formatIndoDate(period.start_date) + ' – ' + formatIndoDate(period.end_date) + ')</div></div>' +
      '</div>' +
      '<div class="grid-4">' +
        '<div class="box"><div style="font-size:10px;color:#64748B;">Total Personel</div><div class="mono" style="font-size:18px;font-weight:800;">' + rows.length + ' org</div></div>' +
        '<div class="box"><div style="font-size:10px;color:#64748B;">Rata-rata Kualitas</div><div class="mono" style="font-size:18px;font-weight:800;">' + avgFinal + ' / 5</div></div>' +
        '<div class="box"><div style="font-size:10px;color:#64748B;">Indeks Kehadiran</div><div class="mono" style="font-size:18px;font-weight:800;">' + avgPres + ' / 5</div></div>' +
        '<div class="box"><div style="font-size:10px;color:#64748B;">Apresiasi / Komplain</div><div class="mono" style="font-size:18px;font-weight:800;">' + totalApresiasi + ' / ' + totalKomplain + '</div></div>' +
      '</div>' +
      '<h2>Rekapitulasi Penilaian Personel</h2>' +
      '<table><thead><tr><th>No</th><th>Nama Personel</th><th>Bidang / Jabatan</th><th>Kehadiran</th><th>Skor Akhir</th><th>Predikat</th><th>Status / Rekomendasi</th></tr></thead><tbody>' +
        (trHtml || '<tr><td colspan="7" style="text-align:center;color:#64748B;">Tidak ada personel di lokasi ini.</td></tr>') +
      '</tbody></table>' +
      '<div style="font-size:10px;color:#64748B;margin-top:8px;">Skala penilaian 1.00 – 5.00 berdasarkan gabungan objektivitas presensi, supervisi operasional, dan umpan balik pejabat lokasi.</div>' +
      '<div style="text-align:right;font-size:10.5px;color:#475569;margin-top:16px;">Tanggal Laporan: ' + formatIndoDate(getTodayWIB()) + '</div>' +
      '<div class="sigs sigs-2">' +
        '<div><div>Disusun Oleh,<br>Manajemen Operasional / HRD</div><div class="sig-space"></div><div class="sig-line">' + esc(compName) + '</div></div>' +
        '<div><div>Mengetahui,<br>Pejabat / Penanggung Jawab Instansi</div><div class="sig-space"></div><div class="sig-line">' + esc(pejabatSig) + '</div></div>' +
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
      }]).select().single();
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

  window._hrEvalRevokeToken = function(tokId) {
    if (!confirm('Batalkan / nonaktifkan link penilaian ini?')) return;
    sb.from('os_eval_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', tokId).eq('company_id', activeCompany.id).then(function(r) {
      if (r.error) showToast('Gagal: ' + r.error.message, true);
      else loadSelectedPeriodDetails(true).then(function() { showToast('Link dinonaktifkan'); });
    });
  };

  window._hrEvalAddIncident = function(ev) {
    ev.preventDefault();
    var empId = document.getElementById('inc-emp').value;
    var emp = getEmpById(empId);
    var cat = document.getElementById('inc-cat').value;
    var sev = cat === 'APRESIASI' ? 'POSITIF' : (cat === 'SP' ? 'TINGGI' : 'SEDANG');

    sb.auth.getUser().then(function(uRes) {
      var uid = (uRes.data && uRes.data.user) ? uRes.data.user.id : null;
      return sb.from('os_incidents').insert([{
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
      }]);
    }).then(function(r) {
      if (r.error) showToast('Gagal simpan: ' + r.error.message, true);
      else { loadEvalData(true); showToast('Catatan insiden tersimpan'); }
    });
  };

  window._hrEvalDeleteIncident = function(id) {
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

  // ===== HOOK INTEGRASI MASTER KARYAWAN (DIPANGGIL RINGAN DARI hr.js) =====
  function renderEmpFormKorlapDropdown() {
    var sel = document.getElementById('f-korlap');
    if (!sel) return;
    var cur = sel.value;
    var korlaps = getActiveKorlaps();
    sel.innerHTML = '<option value="">-- Belum Ada / Opsional --</option>' + korlaps.map(function(k) {
      return '<option value="' + k.id + '">' + esc(k.nama_lengkap) + ' (' + esc(getEmpLocName(k)) + ')</option>';
    }).join('');
    sel.value = cur;
  }

  window.getEmpKorlapBadgeHtml = function(emp) {
    if (!emp) return '';
    if (emp.is_korlap) {
      var cnt = evalCache.korlapMembers.filter(function(km) { return km.korlap_id === emp.id; }).length;
      return ' <span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">KORLAP (' + cnt + ')</span>';
    }
    var mMap = getMemberKorlapsMap();
    var kIds = mMap[emp.id] || [];
    if (emp.kategori === 'OS' && emp.status_kerja === 'AKTIF' && kIds.length === 0 && evalCache.loadedCompanyId) {
      return ' <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">Tanpa Korlap</span>';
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
        return '<option value="' + k.id + '" ' + (selected === k.id ? 'selected' : '') + '>' + esc(k.nama_lengkap) + ' (' + esc(getEmpLocName(k)) + ')</option>';
      }).join('');
    }
    var memberCount = evalCache.korlapMembers.filter(function(km) { return km.korlap_id === emp.id; }).length;

    return '<div class="p-3 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200/70 dark:border-indigo-800/50 space-y-2.5">' +
      '<div class="flex flex-wrap items-center justify-between gap-2">' +
        '<label class="flex items-center gap-2 text-xs font-semibold text-indigo-700 dark:text-indigo-300 cursor-pointer">' +
          '<input type="checkbox" id="me-is-korlap" ' + (emp.is_korlap ? 'checked' : '') + ' /> Jadikan Koordinator Lapangan (Korlap)' +
        '</label>' +
        (emp.is_korlap ? '<button type="button" onclick="window.openKorlapMembersModal(\'' + emp.id + '\')" class="px-2.5 py-1 rounded-lg text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700">Atur Anggota (' + memberCount + ')</button>' : '') +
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
      // Jika HR baru mengaktifkan status Korlap, langsung buka modal pilih anggota binaan!
      if (!wasKorlap && isNowKorlap) {
        setTimeout(function() { window.openKorlapMembersModal(empId); }, 120);
      }
    });
  };

  // Entry point dari hr.js saat loadHrData() atau showHrPage('eval')
  window.hrEvalOnDataLoaded = function() {
    loadEvalData(true);
  };

  window.hrEvalOnPageOpen = function() {
    if (!activeCompany) return;
    if (evalCache.loadedCompanyId !== activeCompany.id) loadEvalData(true);
    else renderEvalPage();
  };
})();
