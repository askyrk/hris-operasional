// ===== MODUL EVALUASI PORTAL KARYAWAN V2 =====
// 1) Mode Korlap -> Anggota OS (dinamis, sticky banner, badge merah, popup pasca absen pulang)
// 2) Mode Anggota OS -> Korlap (kartu ringan non-intrusif, upward feedback anonim, dinamis)
(function() {
  var FALLBACK_KORLAP_CRITERIA = [
    { code: 'kedisiplinan', label: 'Kedisiplinan & Kehadiran', description: 'Ketepatan hadir, seragam, sikap kerja' },
    { code: 'kualitas_teknis', label: 'Kualitas Kerja Teknis', description: 'Kerapian, hasil kerja harian sesuai target' },
    { code: 'kepatuhan_sop', label: 'Kepatuhan SOP & Instruksi', description: 'Mengikuti prosedur, keselamatan & arahan' },
    { code: 'kerjasama', label: 'Kerja Sama & Inisiatif', description: 'Koordinasi tim & kecepatan tanggap' }
  ];

  var FALLBACK_MEMBER_CRITERIA = [
    { code: 'kejelasan_arahan', label: 'Kejelasan Arahan Kerja', description: 'Petunjuk tugas & jadwal jelas dan adil' },
    { code: 'dukungan_kendala', label: 'Dukungan & Respon Kendala', description: 'Cepat membantu saat ada kendala lapangan' },
    { code: 'sikap_komunikasi', label: 'Sikap & Komunikasi', description: 'Sopan, menghargai anggota, dan objektif' }
  ];

  var state = {
    session: null,
    // Korlap -> Anggota
    korlapData: null,
    selectedPeriodId: '',
    filterMode: 'ALL',
    // Anggota -> Korlap (Upward Feedback Anonim)
    memberData: null,
    selectedFbPeriodId: '',
    // Modal aktif (mode: 'KORLAP_TO_OS' | 'OS_TO_KORLAP')
    modal: null, // { mode, periodId, targetId, targetName, targetSub, criteria, scores, notes }
    clockOutReminderQueued: false,
    stylesInjected: false
  };

  function injectStyles() {
    if (state.stylesInjected || document.getElementById('korlap-eval-style')) return;
    state.stylesInjected = true;
    var css = [
      '.ke-sticky-banner{position:sticky;top:0;z-index:45;background:#E11D48;color:#FFFFFF;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;border-bottom:1px solid #BE123C;}',
      '.ke-sticky-banner strong{font-size:14px;font-weight:800;display:block;line-height:1.3;}',
      '.ke-sticky-banner span{font-size:12px;opacity:.95;display:block;margin-top:2px;}',
      '.ke-sticky-btn{background:#FFFFFF;color:#BE123C;font-size:14px;font-weight:800;min-height:44px;padding:10px 14px;border-radius:12px;white-space:nowrap;flex-shrink:0;}',
      '.ke-menu-btn{width:100%;min-height:54px;padding:14px 16px;font-size:15px;font-weight:700;margin-bottom:10px;background:#FFFFFF;border:1.5px solid #E2E8F0;border-radius:12px;color:#0F2942;text-align:left;display:flex;justify-content:space-between;align-items:center;gap:8px;box-shadow:0 1px 2px rgba(15,41,66,.03);}',
      '.ke-menu-btn.ke-has-pending{border-color:#FDA4AF;background:#FFF1F2;}',
      '.ke-badge-red{display:inline-flex;align-items:center;justify-content:center;min-width:24px;height:24px;padding:0 8px;border-radius:9999px;background:#E11D48;color:#FFFFFF;font-size:12px;font-weight:800;font-variant-numeric:tabular-nums;}',
      '.ke-badge-ok{display:inline-flex;align-items:center;padding:4px 10px;border-radius:9999px;background:#D1FAE5;color:#065F46;font-size:12px;font-weight:700;}',
      '.ke-panel{background:#FFFFFF;border:1.5px solid #E2E8F0;border-radius:16px;padding:16px;margin-bottom:14px;box-shadow:0 1px 4px rgba(15,41,66,.04);}',
      '.ke-fb-card{background:#FFFFFF;border:1.5px solid #CBD5E1;border-left:4px solid #0D9488;border-radius:16px;padding:15px 16px;margin-bottom:14px;box-shadow:0 1px 4px rgba(15,41,66,.04);}',
      '.ke-fb-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:8px;}',
      '.ke-fb-pill{display:inline-block;padding:4px 10px;border-radius:9999px;background:#CCFBF1;color:#115E59;font-size:11px;font-weight:800;letter-spacing:.02em;}',
      '.ke-fb-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:11px 12px;background:#F7F9FC;border:1px solid #E2E8F0;border-radius:12px;margin-top:8px;}',
      '.ke-fb-row.done{background:#ECFDF5;border-color:#A7F3D0;}',
      '.ke-fb-btn{min-height:44px;padding:10px 14px;border-radius:12px;font-size:14px;font-weight:700;white-space:nowrap;flex-shrink:0;background:#1D5BD6;color:#FFFFFF;}',
      '.ke-fb-btn.done{background:#FFFFFF;color:#065F46;border:1.5px solid #6EE7B7;}',
      '.ke-prog-wrap{background:#E2E8F0;height:8px;border-radius:9999px;overflow:hidden;margin:8px 0 14px;}',
      '.ke-prog-bar{background:#059669;height:100%;transition:width .25s ease;}',
      '.ke-tabs{display:flex;gap:8px;margin-bottom:12px;}',
      '.ke-tab{flex:1;min-height:42px;padding:8px 10px;border-radius:12px;font-size:13px;font-weight:700;background:#F1F5F9;color:#475569;text-align:center;}',
      '.ke-tab.active{background:#0F2942;color:#FFFFFF;}',
      '.ke-member-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px;border:1px solid #E2E8F0;border-radius:12px;margin-bottom:8px;background:#F7F9FC;}',
      '.ke-member-row.done{background:#ECFDF5;border-color:#A7F3D0;}',
      '.ke-btn-rate{min-height:44px;padding:10px 14px;border-radius:12px;font-size:14px;font-weight:800;white-space:nowrap;flex-shrink:0;}',
      '.ke-btn-rate.pending{background:#1D5BD6;color:#FFFFFF;}',
      '.ke-btn-rate.done{background:#FFFFFF;color:#065F46;border:1.5px solid #6EE7B7;}',
      '.ke-modal-bg{position:fixed;inset:0;z-index:998;background:rgba(15,41,66,.78);display:flex;align-items:flex-end;justify-content:center;padding:0;}',
      '@media(min-width:520px){.ke-modal-bg{align-items:center;padding:16px;}}',
      '.ke-modal-card{width:100%;max-width:460px;max-height:92vh;overflow-y:auto;background:#FFFFFF;color:#0F2942;border-radius:18px 18px 0 0;padding:20px 16px 24px;box-shadow:0 12px 32px rgba(15,41,66,.26);}',
      '@media(min-width:520px){.ke-modal-card{border-radius:16px;}}',
      '.ke-ind-box{margin-bottom:16px;}',
      '.ke-ind-title{font-size:15px;font-weight:800;color:#0F2942;}',
      '.ke-ind-hint{font-size:13px;color:#475569;margin:2px 0 8px;line-height:1.4;}',
      '.ke-score-row{display:flex;gap:8px;}',
      '.ke-score-btn{flex:1;min-height:50px;padding:12px 0;border-radius:12px;border:1.5px solid #CBD5E1;background:#F7F9FC;color:#0F2942;font-size:17px;font-weight:800;font-variant-numeric:tabular-nums;}',
      '.ke-score-btn.s-1,.ke-score-btn.s-2{background:#E11D48;border-color:#E11D48;color:#FFFFFF;}',
      '.ke-score-btn.s-3{background:#D97706;border-color:#D97706;color:#FFFFFF;}',
      '.ke-score-btn.s-4{background:#1D5BD6;border-color:#1D5BD6;color:#FFFFFF;}',
      '.ke-score-btn.s-5{background:#059669;border-color:#059669;color:#FFFFFF;}',
      '.ke-textarea{width:100%;padding:12px 14px;border:1.5px solid #CBD5E1;border-radius:12px;font-family:inherit;font-size:15px;color:#0F2942;resize:vertical;min-height:76px;}',
      '.ke-textarea.req-missing{border-color:#E11D48;background:#FFF1F2;}',
      '.ke-note-warn{font-size:13px;font-weight:700;color:#BE123C;margin-top:5px;}',
      '.ke-popup-bg{position:fixed;inset:0;z-index:1000;background:rgba(15,41,66,.80);display:flex;align-items:center;justify-content:center;padding:18px;}',
      '.ke-popup-card{width:100%;max-width:360px;background:#FFFFFF;border-radius:16px;padding:24px 20px;text-align:center;border:1px solid #E2E8F0;box-shadow:0 12px 32px rgba(15,41,66,.26);}'
    ].join('');
    var s = document.createElement('style');
    s.id = 'korlap-eval-style';
    s.textContent = css;
    document.head.appendChild(s);
  }

  function formatShortDate(ymd) {
    if (!ymd) return '-';
    var d = new Date(String(ymd).slice(0, 10) + 'T00:00:00');
    return isNaN(d.getTime()) ? '-' : d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function ensureBaseContainers() {
    if (!document.getElementById('ke-modal-root')) {
      var modalRoot = document.createElement('div');
      modalRoot.id = 'ke-modal-root';
      document.body.appendChild(modalRoot);
    }
  }

  function ensureKorlapContainers() {
    ensureBaseContainers();
    if (!document.getElementById('ke-sticky-banner')) {
      var banner = document.createElement('div');
      banner.id = 'ke-sticky-banner';
      banner.className = 'ke-sticky-banner hidden';
      document.body.insertBefore(banner, document.body.firstChild);
    }
    if (!document.getElementById('ke-menu-wrap')) {
      var viewEmp = document.getElementById('view-emp');
      if (viewEmp) {
        var wrap = document.createElement('div');
        wrap.id = 'ke-menu-wrap';
        wrap.innerHTML =
          '<button id="ke-menu-btn" type="button" class="ke-menu-btn" onclick="window._keTogglePanel()">' +
            '<span style="display:flex;align-items:center;gap:8px;"><span>Penilaian Anggota (Korlap)</span><span id="ke-menu-badge"></span></span>' +
            '<span id="ke-menu-arrow">▾</span>' +
          '</button>' +
          '<div id="ke-panel" class="ke-panel hidden"></div>';
        var histBtn = viewEmp.querySelector('.menu-btn');
        if (histBtn) viewEmp.insertBefore(wrap, histBtn);
        else viewEmp.appendChild(wrap);
      }
    }
  }

  function ensureMemberFeedbackContainer() {
    ensureBaseContainers();
    if (!document.getElementById('ke-member-fb-wrap')) {
      var viewEmp = document.getElementById('view-emp');
      if (viewEmp) {
        var wrap = document.createElement('div');
        wrap.id = 'ke-member-fb-wrap';
        var histBtn = viewEmp.querySelector('.menu-btn');
        if (histBtn) viewEmp.insertBefore(wrap, histBtn);
        else viewEmp.appendChild(wrap);
      }
    }
  }

  // ===== 1. RENDER KORLAP -> ANGGOTA OS =====
  function getKorlapEvalMap(periodId) {
    var map = {};
    var evals = (state.korlapData && state.korlapData.evaluations) || [];
    evals.forEach(function(ev) {
      if (ev.period_id === periodId) map[ev.employee_id] = ev;
    });
    return map;
  }

  function renderKorlapBannerAndMenu() {
    var d = state.korlapData;
    if (!d || !d.is_korlap) return;
    ensureKorlapContainers();

    var pending = Number(d.pending_count) || 0;
    var banner = document.getElementById('ke-sticky-banner');
    var menuBtn = document.getElementById('ke-menu-btn');
    var menuBadge = document.getElementById('ke-menu-badge');

    if (pending > 0) {
      var firstPeriod = (d.periods && d.periods[0]) || null;
      var cutInfo = firstPeriod ? ('Batas: ' + formatShortDate(firstPeriod.cut_off_date)) : 'Segera lengkapi';
      banner.innerHTML =
        '<div><strong>' + pending + ' anggota belum dinilai</strong><span>' + escapeHtml(cutInfo) + ' • Tidak menghalangi presensi</span></div>' +
        '<button type="button" class="ke-sticky-btn" onclick="window._keOpenPanelFromReminder()">Nilai Sekarang</button>';
      banner.classList.remove('hidden');
      menuBtn.classList.add('ke-has-pending');
      menuBadge.innerHTML = '<span class="ke-badge-red">' + pending + '</span>';
    } else {
      banner.classList.add('hidden');
      menuBtn.classList.remove('ke-has-pending');
      var hasOpen = d.periods && d.periods.length > 0;
      menuBadge.innerHTML = hasOpen ? '<span class="ke-badge-ok">Lengkap ✓</span>' : '';
    }
  }

  function renderKorlapPanel() {
    var panel = document.getElementById('ke-panel');
    var d = state.korlapData;
    if (!panel || !d || !d.is_korlap) return;

    var periods = d.periods || [];
    var allMembers = [...new Map((d.members || []).filter(m=>m.id && m.id!==d.korlap_id).map(m=>[m.id,m])).values()];

    if (!periods.length) {
      panel.innerHTML = '<div style="text-align:center;padding:12px 4px;font-size:13px;color:#6B7280;">Belum ada periode penilaian yang sedang dibuka oleh HR.</div>';
      return;
    }

    if (!state.selectedPeriodId || !periods.some(function(p) { return p.id === state.selectedPeriodId; })) {
      state.selectedPeriodId = periods[0].id;
    }

    var activePeriod = periods.find(function(p) { return p.id === state.selectedPeriodId; }) || periods[0];
    var targetLocs = Array.isArray(activePeriod.target_location_ids) && activePeriod.target_location_ids.length
      ? activePeriod.target_location_ids
      : null;
    var members = targetLocs
      ? allMembers.filter(function(m) { return !!m.location_id && targetLocs.indexOf(m.location_id) !== -1; })
      : allMembers;
    var evalMap = getKorlapEvalMap(activePeriod.id);
    var total = members.length;
    var doneCount = 0;
    members.forEach(function(m) { if (evalMap[m.id]) doneCount++; });
    var pct = total > 0 ? Math.round((doneCount / total) * 100) : 100;

    var periodSelectHtml = periods.length > 1
      ? '<div style="margin-bottom:10px;"><label>Pilih Periode Penilaian</label><select onchange="window._keChangePeriod(this.value)">' +
          periods.map(function(p) {
            return '<option value="' + escapeHtml(p.id) + '" ' + (p.id === activePeriod.id ? 'selected' : '') + '>' + escapeHtml(p.nama_periode) + ' (Batas: ' + formatShortDate(p.cut_off_date) + ')</option>';
          }).join('') +
        '</select></div>'
      : '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">' +
          '<strong style="font-size:13px;">' + escapeHtml(activePeriod.nama_periode) + '</strong>' +
          '<span style="font-size:11px;font-weight:700;color:#B91C1C;">Batas: ' + formatShortDate(activePeriod.cut_off_date) + '</span>' +
        '</div>';

    periodSelectHtml += '<p style="margin-bottom:8px;font-size:12px">Anggota Binaan Korlap · ' +
      (targetLocs ? 'Lokasi terpilih dalam periode' : 'Seluruh lokasi') + '</p>';
    if (!members.length) {
      panel.innerHTML = periodSelectHtml +
        '<div style="text-align:center;padding:14px 6px;font-size:13px;color:#6B7280;">' + (targetLocs && allMembers.length ? 'Tidak ada anggota binaan Anda di lokasi cakupan periode ini.' : 'Belum ada anggota OS yang ditugaskan ke Anda. Hubungi HR untuk pengaturan anggota binaan.') + '</div>';
      return;
    }

    var filtered = members.filter(function(m) {
      var isDone = !!evalMap[m.id];
      if (state.filterMode === 'PENDING') return !isDone;
      if (state.filterMode === 'DONE') return isDone;
      return true;
    });

    var rowsHtml = filtered.map(function(m) {
      var ev = evalMap[m.id];
      var isDone = !!ev;
      return '<div class="ke-member-row ' + (isDone ? 'done' : '') + '">' +
        '<div style="min-width:0;">' +
          '<div style="font-size:14px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(m.nama_lengkap) + '</div>' +
          '<div style="font-size:11px;color:#6B7280;margin-top:2px;">' + escapeHtml(m.jabatan || 'Tenaga OS') + ' • ' + escapeHtml(m.location_name || '-') + '</div>' +
          (isDone ? '<div style="font-size:11px;font-weight:700;color:#166534;margin-top:3px;">Nilai tersimpan: ' + Number(ev.avg_score).toFixed(2) + ' / 5.00' + (ev.is_late ? ' (Telat)' : '') + '</div>' : '') +
        '</div>' +
        '<button type="button" class="ke-btn-rate ' + (isDone ? 'done' : 'pending') + '" onclick="window._keOpenKorlapForm(\'' + escapeHandlerString(m.id) + '\')">' +
          (isDone ? 'Ubah' : 'Nilai') +
        '</button>' +
      '</div>';
    }).join('');

    panel.innerHTML =
      periodSelectHtml +
      '<div style="display:flex;justify-content:space-between;font-size:12px;color:#4B5563;">' +
        '<span>Progres: <b>' + doneCount + ' / ' + total + '</b> anggota</span>' +
        '<span style="font-weight:700;color:' + (doneCount === total ? '#166534' : '#B91C1C') + ';">' + pct + '%</span>' +
      '</div>' +
      '<div class="ke-prog-wrap"><div class="ke-prog-bar" style="width:' + pct + '%;"></div></div>' +
      '<div class="ke-tabs">' +
        '<button type="button" class="ke-tab ' + (state.filterMode === 'ALL' ? 'active' : '') + '" onclick="window._keSetFilter(\'ALL\')">Semua (' + total + ')</button>' +
        '<button type="button" class="ke-tab ' + (state.filterMode === 'PENDING' ? 'active' : '') + '" onclick="window._keSetFilter(\'PENDING\')">Belum (' + (total - doneCount) + ')</button>' +
        '<button type="button" class="ke-tab ' + (state.filterMode === 'DONE' ? 'active' : '') + '" onclick="window._keSetFilter(\'DONE\')">Selesai (' + doneCount + ')</button>' +
      '</div>' +
      (rowsHtml || '<div style="text-align:center;padding:12px;font-size:13px;color:#6B7280;">Tidak ada anggota pada filter ini.</div>') +
      '<div style="font-size:11px;color:#6B7280;margin-top:8px;line-height:1.4;">Catatan: Skor dan komentar Anda bersifat rahasia untuk HR dan tidak ditampilkan pada akun anggota OS.</div>';
  }

  // ===== 2. RENDER KARTU RINGAN NON-INTRUSIF: ANGGOTA OS -> KORLAP (ANONIM) =====
  function getMemberEvalMap(periodId) {
    var map = {};
    var evals = (state.memberData && state.memberData.evaluations) || [];
    evals.forEach(function(ev) {
      if (ev.period_id === periodId) map[ev.korlap_id] = ev;
    });
    return map;
  }

  function renderMemberFeedbackCard() {
    var d = state.memberData;
    var wrap = document.getElementById('ke-member-fb-wrap');
    if (!d || !d.has_korlap || !d.periods || !d.periods.length || !d.korlaps || !d.korlaps.length) {
      if (wrap) wrap.innerHTML = '';
      return;
    }
    ensureMemberFeedbackContainer();
    wrap = document.getElementById('ke-member-fb-wrap');

    var periods = d.periods;
    if (!state.selectedFbPeriodId || !periods.some(function(p) { return p.id === state.selectedFbPeriodId; })) {
      state.selectedFbPeriodId = periods[0].id;
    }
    var activeP = periods.find(function(p) { return p.id === state.selectedFbPeriodId; }) || periods[0];
    var evalMap = getMemberEvalMap(activeP.id);
    var fbTargetLocs = Array.isArray(activeP.target_location_ids) && activeP.target_location_ids.length
      ? activeP.target_location_ids
      : null;
    var empLocInScope = !fbTargetLocs || (!!d.employee_location_id && fbTargetLocs.indexOf(d.employee_location_id) !== -1);
    var scopedKorlaps = fbTargetLocs && !empLocInScope
      ? d.korlaps.filter(function(k) { return !!k.location_id && fbTargetLocs.indexOf(k.location_id) !== -1; })
      : d.korlaps;

    var periodPick = periods.length > 1
      ? '<div style="margin-bottom:8px;"><select onchange="window._keChangeFbPeriod(this.value)" style="padding:7px 10px;font-size:12px;">' +
          periods.map(function(p) {
            return '<option value="' + escapeHtml(p.id) + '" ' + (p.id === activeP.id ? 'selected' : '') + '>' + escapeHtml(p.nama_periode) + '</option>';
          }).join('') +
        '</select></div>'
      : '';

    var rows = scopedKorlaps.map(function(k) {
      var ev = evalMap[k.id];
      var isDone = !!ev;
      return '<div class="ke-fb-row ' + (isDone ? 'done' : '') + '">' +
        '<div style="min-width:0;">' +
          '<div style="font-size:13px;font-weight:800;color:#0F172A;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + escapeHtml(k.nama_lengkap) + '</div>' +
          '<div style="font-size:11px;color:#64748B;">' + (isDone ? ('Terkirim ✓ (Rata-rata ' + Number(ev.avg_score).toFixed(2) + ')') : 'Koordinator Lapangan Anda') + '</div>' +
        '</div>' +
        '<button type="button" class="ke-fb-btn ' + (isDone ? 'done' : '') + '" onclick="window._keOpenMemberFbForm(\'' + escapeHandlerString(k.id) + '\')">' +
          (isDone ? 'Ubah' : 'Beri Masukan') +
        '</button>' +
      '</div>';
    }).join('');

    wrap.innerHTML =
      '<div class="ke-fb-card">' +
        '<div class="ke-fb-head">' +
          '<div>' +
            '<span class="ke-fb-pill">MASUKAN ANONIM • ' + escapeHtml(activeP.nama_periode) + '</span>' +
            '<div style="font-size:14px;font-weight:800;color:#0F172A;margin-top:4px;">Evaluasi Kinerja Korlap</div>' +
            '<div style="font-size:11px;color:#475569;margin-top:2px;line-height:1.4;">Identitas Anda dirahasiakan. Korlap tidak dapat melihat siapa yang mengirim nilai.</div>' +
          '</div>' +
        '</div>' +
        periodPick +
        rows +
      '</div>';
  }

  // ===== 3. MODAL FORM DINAMIS BERSAMA (KORLAP_TO_OS & OS_TO_KORLAP) =====
  function modalNeedsNote() {
    var m = state.modal;
    if (!m || !m.criteria) return false;
    return m.criteria.some(function(ind) {
      var v = m.scores[ind.code];
      return v === 1 || v === 2;
    });
  }

  window.keOpenPhoto = async function(event) {
    const url = window.hrisResolvePhotoUrl(state.modal?.photoUrl);
    if (!url.startsWith('/api/photo?')) return;
    event.preventDefault();
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const response = await fetch(url, { method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nik: state.session.nik, session_token: state.session.token }) });
      if (!response.ok || !tab) throw new Error();
      const blob = URL.createObjectURL(await response.blob());
      tab.location.replace(blob);
      setTimeout(() => URL.revokeObjectURL(blob), 60000);
    } catch {
      tab?.close();
      alert('Foto tidak tersedia atau akses ditolak.');
    }
  };

  function renderFormModal() {
    var root = document.getElementById('ke-modal-root');
    if (!root) return;
    var m = state.modal;
    if (!m) {
      root.innerHTML = '';
      return;
    }

    var savedPhoto = window.hrisResolvePhotoUrl(m.photoUrl);
    var isAnon = m.mode === 'OS_TO_KORLAP';
    var reqNote = modalNeedsNote();
    var noteMissing = reqNote && String(m.notes || '').trim().length < 3;

    var indsHtml = m.criteria.map(function(ind) {
      var cur = m.scores[ind.code] || 0;
      var btns = '';
      for (var n = 1; n <= 5; n++) {
        btns += '<button type="button" class="ke-score-btn ' + (cur === n ? ('s-' + n) : '') + '" onclick="window._keSetScore(\'' + escapeHandlerString(ind.code) + '\',' + n + ')">' + n + '</button>';
      }
      return '<div class="ke-ind-box">' +
        '<div class="ke-ind-title">' + escapeHtml(ind.label) + '</div>' +
        (ind.description ? '<div class="ke-ind-hint">' + escapeHtml(ind.description) + '</div>' : '<div style="height:5px;"></div>') +
        '<div class="ke-score-row">' + btns + '</div>' +
      '</div>';
    }).join('');

    root.innerHTML =
      '<div class="ke-modal-bg" onclick="if(event.target===this) window._keCloseForm()">' +
        '<div class="ke-modal-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding-bottom:12px;margin-bottom:14px;border-bottom:1px solid #E2E8F0;">' +
            '<div>' +
              '<div style="font-size:12px;font-weight:800;color:' + (isAnon ? '#0D9488' : '#1D5BD6') + ';text-transform:uppercase;">' + escapeHtml(m.kicker) + '</div>' +
              '<div style="font-size:18px;font-weight:800;color:#0F2942;margin-top:2px;">' + escapeHtml(m.targetName) + '</div>' +
              '<div style="font-size:14px;color:#475569;">' + escapeHtml(m.targetSub) + '</div>' +
            '</div>' +
            '<button type="button" onclick="window._keCloseForm()" style="background:#F1F5F9;color:#0F2942;min-height:40px;padding:8px 12px;border-radius:10px;font-weight:700;font-size:13px;flex-shrink:0;">Tutup</button>' +
          '</div>' +
          (isAnon ? '<div style="font-size:13px;color:#115E59;background:#F0FDFA;border:1px solid #99F6E4;border-radius:12px;padding:10px 12px;margin-bottom:12px;">🔒 <b>Anonim:</b> Nama Anda tidak akan ditampilkan ke Korlap.</div>' : '') +
          '<div style="font-size:13px;color:#475569;background:#F7F9FC;border:1px solid #E2E8F0;border-radius:12px;padding:9px 12px;margin-bottom:14px;">' +
            'Skala: <b>1</b> Sangat Kurang • <b>2</b> Kurang • <b>3</b> Cukup • <b>4</b> Baik • <b>5</b> Sangat Baik' +
          '</div>' +
          '<div id="ke-form-err" class="alert alert-err hidden" style="margin-bottom:12px;font-size:14px;"></div>' +
          indsHtml +
          '<div style="margin-top:10px;">' +
            '<label>Catatan Singkat ' + (reqNote ? '<span style="color:#E11D48;">(WAJIB karena ada skor 1 atau 2)</span>' : '(Opsional)') + '</label>' +
            '<textarea id="ke-note-input" class="ke-textarea ' + (noteMissing ? 'req-missing' : '') + '" oninput="window._keSetNote(this.value)" placeholder="Tuliskan masukan atau alasan singkat...">' + escapeHtml(m.notes || '') + '</textarea>' +
            (reqNote ? '<div class="ke-note-warn">Wajib mengisi minimal 3 karakter untuk skor 1 atau 2.</div>' : '') +
          '</div>' +
          (!isAnon
            ? '<div style="margin-top:14px;padding:12px;border-radius:12px;background:#F7F9FC;border:1px solid #CBD5E1;">' +
                '<label for="ke-photo-input" style="display:block;font-size:13px;font-weight:700;color:#0F2942;margin-bottom:6px;">Bukti Foto / Dokumentasi (Opsional)</label>' +
                '<input id="ke-photo-input" type="file" accept="image/*" onchange="window._keSelectPhoto(this)" style="width:100%;font-size:13px;color:#334155;" />' +
                (m.photoFileName
                  ? '<div style="margin-top:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:#0F2942;">' +
                      '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">📎 ' + escapeHtml(m.photoFileName) + '</span>' +
                      '<button type="button" onclick="window._keClearPhoto()" style="background:none;color:#E11D48;font-weight:700;font-size:12px;padding:2px 6px;">Hapus</button>' +
                    '</div>'
                  : (savedPhoto
                      ? '<div style="margin-top:6px;font-size:12px;color:#0D9488;font-weight:700;">✓ Foto bukti tersimpan · <a onclick="window.keOpenPhoto(event)" href="' + escapeHtml(savedPhoto) + '" target="_blank" rel="noopener noreferrer" style="color:#1D5BD6;text-decoration:underline;">Lihat Foto</a></div>'
                      : '<div style="margin-top:4px;font-size:11px;color:#64748B;">Foto otomatis dikompres sebelum dikirim. Tidak wajib diisi.</div>')) +
              '</div>'
            : '') +
          '<div style="display:flex;gap:10px;margin-top:18px;">' +
            '<button type="button" onclick="window._keCloseForm()" style="flex:1;min-height:52px;padding:12px;border-radius:12px;background:#F1F5F9;color:#0F2942;font-weight:700;font-size:15px;">Batal</button>' +
            '<button type="button" id="ke-btn-save" onclick="window._keSubmitForm()" style="flex:2;min-height:52px;padding:12px;border-radius:12px;background:#1D5BD6;color:#FFFFFF;font-weight:800;font-size:15px;">' + (isAnon ? 'KIRIM MASUKAN ANONIM' : 'SIMPAN PENILAIAN') + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function showClockOutReminderPopup() {
    var d = state.korlapData;
    if (!d || !d.is_korlap || (d.pending_count || 0) <= 0) return;
    var root = document.getElementById('ke-modal-root');
    if (!root) return;
    root.innerHTML =
      '<div class="ke-popup-bg">' +
        '<div class="ke-popup-card">' +
          '<div style="width:54px;height:54px;border-radius:14px;background:#FFE4E6;color:#E11D48;font-size:24px;font-weight:800;display:flex;align-items:center;justify-content:center;margin:0 auto 14px;">!</div>' +
          '<div style="font-size:18px;font-weight:800;color:#0F2942;">Pengingat Penilaian Korlap</div>' +
          '<p style="font-size:14px;color:#475569;line-height:1.5;margin:8px 0 20px;">Presensi pulang Anda sudah tercatat. Masih ada <b>' + escapeHtml(Number(d.pending_count)) + ' anggota</b> yang belum Anda nilai pada periode aktif.</p>' +
          '<button type="button" onclick="window._keOpenPanelFromReminder()" style="width:100%;min-height:52px;padding:13px;border-radius:12px;background:#E11D48;color:#FFFFFF;font-size:15px;font-weight:800;margin-bottom:10px;">Isi Penilaian Sekarang</button>' +
          '<button type="button" onclick="window._keDismissPopup()" style="width:100%;min-height:48px;padding:12px;border-radius:12px;background:#F1F5F9;color:#0F2942;font-size:14px;font-weight:700;">Nanti Saja</button>' +
        '</div>' +
      '</div>';
  }

  function fetchKorlapTasks(prefetched) {
    if (prefetched && prefetched.ok) {
      state.korlapData = prefetched;
      if (prefetched.is_korlap) {
        injectStyles();
        renderKorlapBannerAndMenu();
        renderKorlapPanel();
      }
      return Promise.resolve(prefetched);
    }
    if (!state.session) return Promise.resolve(null);
    return sb.rpc('os_korlap_get_tasks', {
      p_nik: state.session.nik,
      p_pin: state.session.token,
      p_company_slug: tenantContext.slug,
      p_domain: tenantContext.domain
    }).then(function(res) {
      var d = res.data;
      if (res.error || !d || !d.ok) return null;
      state.korlapData = d;
      if (d.is_korlap) {
        injectStyles();
        renderKorlapBannerAndMenu();
        renderKorlapPanel();
      }
      return d;
    }).catch(function() { return null; });
  }

  function fetchMemberTasks(prefetched) {
    if (prefetched && prefetched.ok) {
      state.memberData = prefetched;
      if (prefetched.has_korlap && prefetched.periods && prefetched.periods.length > 0) {
        injectStyles();
        renderMemberFeedbackCard();
      }
      return Promise.resolve(prefetched);
    }
    if (!state.session) return Promise.resolve(null);
    return sb.rpc('os_member_get_korlap_tasks', {
      p_nik: state.session.nik,
      p_pin: state.session.token,
      p_company_slug: tenantContext.slug,
      p_domain: tenantContext.domain
    }).then(function(res) {
      var d = res.data;
      if (res.error || !d || !d.ok) return null;
      state.memberData = d;
      if (d.has_korlap && d.periods && d.periods.length > 0) {
        injectStyles();
        renderMemberFeedbackCard();
      } else {
        renderMemberFeedbackCard();
      }
      return d;
    }).catch(function() { return null; });
  }

  // ===== HANDLER GLOBAL =====
  window._keTogglePanel = function() {
    var p = document.getElementById('ke-panel');
    var arr = document.getElementById('ke-menu-arrow');
    if (!p) return;
    p.classList.toggle('hidden');
    if (arr) arr.textContent = p.classList.contains('hidden') ? '▾' : '▴';
    if (!p.classList.contains('hidden')) renderKorlapPanel();
  };

  window._keOpenPanelFromReminder = function() {
    window._keDismissPopup();
    var p = document.getElementById('ke-panel');
    var arr = document.getElementById('ke-menu-arrow');
    if (p) {
      p.classList.remove('hidden');
      if (arr) arr.textContent = '▴';
      renderKorlapPanel();
      p.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  window._keDismissPopup = function() {
    var root = document.getElementById('ke-modal-root');
    if (root && !state.modal) root.innerHTML = '';
  };

  window._keChangePeriod = function(pid) {
    state.selectedPeriodId = pid;
    renderKorlapPanel();
  };

  window._keChangeFbPeriod = function(pid) {
    state.selectedFbPeriodId = pid;
    renderMemberFeedbackCard();
  };

  window._keSetFilter = function(mode) {
    state.filterMode = mode;
    renderKorlapPanel();
  };

  window._keOpenKorlapForm = function(empId) {
    var d = state.korlapData;
    if (!d) return;
    var member = (d.members || []).find(function(m) { return m.id === empId; });
    var period = (d.periods || []).find(function(p) { return p.id === state.selectedPeriodId; });
    if (!member || !period) return;
    var existing = getKorlapEvalMap(period.id)[empId];
    var criteria = (Array.isArray(period.criteria) && period.criteria.length > 0) ? period.criteria : FALLBACK_KORLAP_CRITERIA;

    state.modal = {
      mode: 'KORLAP_TO_OS',
      periodId: period.id,
      targetId: member.id,
      kicker: period.nama_periode,
      targetName: member.nama_lengkap,
      targetSub: (member.jabatan || 'Tenaga OS') + ' • ' + (member.location_name || '-'),
      criteria: criteria,
      scores: existing && existing.scores ? Object.assign({}, existing.scores) : {},
      notes: existing ? (existing.notes || '') : '',
      photoUrl: existing ? (existing.photo_url || '') : '',
      photoFile: null,
      photoFileName: ''
    };
    renderFormModal();
  };

  window._keOpenMemberFbForm = function(korlapId) {
    var d = state.memberData;
    if (!d) return;
    var korlap = (d.korlaps || []).find(function(k) { return k.id === korlapId; });
    var period = (d.periods || []).find(function(p) { return p.id === state.selectedFbPeriodId; });
    if (!korlap || !period) return;
    var existing = getMemberEvalMap(period.id)[korlapId];
    var criteria = (Array.isArray(period.criteria) && period.criteria.length > 0) ? period.criteria : FALLBACK_MEMBER_CRITERIA;

    state.modal = {
      mode: 'OS_TO_KORLAP',
      periodId: period.id,
      targetId: korlap.id,
      kicker: 'Masukan Anonim • ' + period.nama_periode,
      targetName: korlap.nama_lengkap,
      targetSub: 'Koordinator Lapangan • ' + (korlap.location_name || '-'),
      criteria: criteria,
      scores: existing && existing.scores ? Object.assign({}, existing.scores) : {},
      notes: existing ? (existing.notes || '') : ''
    };
    renderFormModal();
  };

  window._keCloseForm = function() {
    state.modal = null;
    renderFormModal();
  };

  window._keSetScore = function(code, val) {
    if (!state.modal) return;
    state.modal.scores[code] = val;
    renderFormModal();
  };

  window._keSetNote = function(val) {
    if (!state.modal) return;
    state.modal.notes = val;
    var inp = document.getElementById('ke-note-input');
    if (inp) {
      var missing = modalNeedsNote() && String(val || '').trim().length < 3;
      inp.classList.toggle('req-missing', missing);
    }
  };

  window._keSelectPhoto = function(inp) {
    if (!state.modal) return;
    var file = (inp && inp.files && inp.files[0]) ? inp.files[0] : null;
    state.modal.photoFile = file;
    state.modal.photoFileName = file ? file.name : '';
    renderFormModal();
  };

  window._keClearPhoto = function() {
    if (!state.modal) return;
    state.modal.photoFile = null;
    state.modal.photoFileName = '';
    renderFormModal();
  };

  function isEvalPhotoSignatureMismatch(err) {
    if (!err) return false;
    var code = String(err.code || '').toUpperCase();
    var msg = String(err.message || '').toLowerCase();
    return code === 'PGRST202' || msg.indexOf('p_photo_url') !== -1 || msg.indexOf('could not find the function') !== -1;
  }

  window._keSubmitForm = function() {
    var m = state.modal;
    if (!m) return;
    var errEl = document.getElementById('ke-form-err');
    function showErr(msg) {
      if (!errEl) return;
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }
    if (errEl) errEl.classList.add('hidden');

    var allValid = m.criteria.every(function(ind) {
      var v = m.scores[ind.code];
      return v >= 1 && v <= 5;
    });
    if (!allValid) {
      showErr('Mohon tap angka 1–5 untuk semua ' + m.criteria.length + ' indikator.');
      return;
    }

    var notesTrim = String(m.notes || '').trim();
    if (modalNeedsNote() && notesTrim.length < 3) {
      showErr('Wajib mengisi catatan singkat jika memberi skor 1 atau 2.');
      var inp = document.getElementById('ke-note-input');
      if (inp) inp.focus();
      return;
    }

    var cleanScores = {};
    m.criteria.forEach(function(ind) { cleanScores[ind.code] = m.scores[ind.code]; });

    var btn = document.getElementById('ke-btn-save');
    var isAnon = m.mode === 'OS_TO_KORLAP';
    if (btn) { btn.disabled = true; btn.textContent = (!isAnon && m.photoFile) ? 'Mengunggah foto...' : 'Menyimpan...'; }

    var uploadPromise = Promise.resolve(m.photoUrl || null);
    if (!isAnon && m.photoFile && typeof window.hrisUploadPhoto === 'function') {
      uploadPromise = window.hrisUploadPhoto({
        file: m.photoFile, category: 'evaluasi', companySlug: state.session.data.company.slug,
        proof: { nik: state.session.nik, session_token: state.session.token, target: m.targetId },
        labels: { lokasi: 'EVALUASI_KORLAP', tipe: 'EVALUASI', namaKaryawan: m.targetName || 'Anggota' }
      }).then(function(r) {
        return (r && r.url) ? r.url : (m.photoUrl || null);
      }).catch(function() {
        // Foto opsional — jangan blokir penyimpanan skor penilaian
        return m.photoUrl || null;
      });
    }

    uploadPromise.then(function(finalPhotoUrl) {
      if (btn) btn.textContent = 'Menyimpan...';
      var rpcName = isAnon ? 'os_member_submit_korlap_eval' : 'os_korlap_submit_eval';
      var baseParams = isAnon
        ? {
            p_nik: state.session.nik,
            p_pin: state.session.token,
            p_period_id: m.periodId,
            p_korlap_id: m.targetId,
            p_scores: cleanScores,
            p_notes: notesTrim,
            p_company_slug: tenantContext.slug,
            p_domain: tenantContext.domain
          }
        : {
            p_nik: state.session.nik,
            p_pin: state.session.token,
            p_period_id: m.periodId,
            p_employee_id: m.targetId,
            p_scores: cleanScores,
            p_notes: notesTrim,
            p_company_slug: tenantContext.slug,
            p_domain: tenantContext.domain
          };

      var fullParams = (!isAnon && finalPhotoUrl)
        ? Object.assign({}, baseParams, { p_photo_url: finalPhotoUrl })
        : baseParams;

      return sb.rpc(rpcName, fullParams).then(function(res) {
        if (!isAnon && finalPhotoUrl && res.error && isEvalPhotoSignatureMismatch(res.error)) {
          return sb.rpc(rpcName, baseParams);
        }
        return res;
      });
    }).then(function(res) {
      if (btn) { btn.disabled = false; btn.textContent = isAnon ? 'KIRIM MASUKAN ANONIM' : 'SIMPAN PENILAIAN'; }
      var d = res.data;
      if (res.error || !d || !d.ok) {
        showErr((d && d.message) || (res.error && res.error.message) || 'Gagal menyimpan penilaian.');
        return;
      }
      state.modal = null;
      renderFormModal();
      var refreshP = isAnon ? fetchMemberTasks() : fetchKorlapTasks();
      refreshP.then(function() {
        if (typeof showEmpMsg === 'function') {
          showEmpMsg(
            isAnon
              ? 'Masukan anonim untuk Korlap berhasil dikirim. Terima kasih!'
              : ('Penilaian anggota berhasil disimpan (Rata-rata: ' + Number(d.avg_score).toFixed(2) + ').'),
            true
          );
        }
      });
    }).catch(function() {
      if (btn) { btn.disabled = false; btn.textContent = isAnon ? 'KIRIM MASUKAN ANONIM' : 'SIMPAN PENILAIAN'; }
      showErr('Koneksi terganggu. Coba simpan kembali.');
    });
  };

  // Entry point V2 dari emp.js:
  // opts = { korlapData?: ..., memberData?: ..., loadKorlap?: boolean, loadMember?: boolean }
  window.initEmpEval = function(session, opts) {
    state.session = session;
    opts = opts || {};
    if (opts.korlapData || opts.loadKorlap) fetchKorlapTasks(opts.korlapData || null);
    if (opts.memberData || opts.loadMember) fetchMemberTasks(opts.memberData || null);
  };

  // Alias kompatibilitas V1
  window.initKorlapEval = function(session, prefetchedData) {
    window.initEmpEval(session, { korlapData: prefetchedData, loadKorlap: true, loadMember: true });
  };

  // Hook dipanggil emp.js SETELAH presensi pulang berhasil dicatat (hanya untuk Korlap, anti-blokir)
  window.onKorlapClockOutSuccess = function() {
    // Data awal mungkin masih dimuat. Periksa peran dan tugas setelah overlay ditutup.
    state.clockOutReminderQueued = true;
  };

  window.onKorlapOverlayClosed = function() {
    if (!state.clockOutReminderQueued) return;
    state.clockOutReminderQueued = false;
    fetchKorlapTasks().then(function(tasks) {
      if (tasks && tasks.is_korlap) showClockOutReminderPopup();
    });
  };
})();
