// ===== MODUL PENILAIAN ANGGOTA KHUSUS KORLAP (LAZY-LOADED HANYA JIKA is_korlap = true) =====
(function() {
  var KORLAP_INDICATORS = [
    { key: 'kedisiplinan', label: 'Kedisiplinan & Kehadiran', hint: 'Ketepatan hadir, seragam, sikap kerja' },
    { key: 'kualitas_teknis', label: 'Kualitas Kerja Teknis', hint: 'Kerapian, hasil kerja harian sesuai target' },
    { key: 'kepatuhan_sop', label: 'Kepatuhan SOP & Instruksi', hint: 'Mengikuti prosedur, keselamatan & arahan' },
    { key: 'kerjasama', label: 'Kerja Sama & Inisiatif', hint: 'Koordinasi tim & kecepatan tanggap' }
  ];

  var state = {
    session: null,
    data: null, // { korlap_id, korlap_name, periods, members, evaluations, pending_count }
    selectedPeriodId: '',
    filterMode: 'ALL', // ALL | PENDING | DONE
    editingEmpId: null,
    formScores: {},
    formNotes: '',
    clockOutReminderQueued: false,
    stylesInjected: false
  };

  function injectStyles() {
    if (state.stylesInjected || document.getElementById('korlap-eval-style')) return;
    state.stylesInjected = true;
    var css = [
      '.ke-sticky-banner{position:sticky;top:0;z-index:45;background:#DC2626;color:#FFF;padding:11px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px;box-shadow:0 4px 14px rgba(220,38,38,.28);}',
      '.ke-sticky-banner strong{font-size:13px;display:block;line-height:1.25;}',
      '.ke-sticky-banner span{font-size:11px;opacity:.92;display:block;margin-top:2px;}',
      '.ke-sticky-btn{background:#FFF;color:#B91C1C;font-size:12px;font-weight:800;padding:8px 12px;border-radius:8px;white-space:nowrap;flex-shrink:0;}',
      '.ke-menu-btn{width:100%;padding:14px;font-size:15px;font-weight:800;margin-bottom:10px;background:#FFF;border:1.5px solid #E5E7EB;border-radius:12px;color:#111827;text-align:left;display:flex;justify-content:space-between;align-items:center;gap:8px;}',
      '.ke-menu-btn.ke-has-pending{border-color:#FCA5A5;background:#FEF2F2;}',
      '.ke-badge-red{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;padding:0 7px;border-radius:999px;background:#DC2626;color:#FFF;font-size:11px;font-weight:900;font-variant-numeric:tabular-nums;}',
      '.ke-badge-ok{display:inline-flex;align-items:center;padding:3px 8px;border-radius:999px;background:#DCFCE7;color:#166534;font-size:11px;font-weight:800;}',
      '.ke-panel{background:#FFF;border:2px solid #E5E7EB;border-radius:14px;padding:14px;margin-bottom:14px;}',
      '.ke-prog-wrap{background:#F3F4F6;height:7px;border-radius:999px;overflow:hidden;margin:8px 0 12px;}',
      '.ke-prog-bar{background:#16A34A;height:100%;transition:width .25s ease;}',
      '.ke-tabs{display:flex;gap:6px;margin-bottom:10px;}',
      '.ke-tab{flex:1;padding:7px 8px;border-radius:8px;font-size:12px;font-weight:700;background:#F3F4F6;color:#4B5563;text-align:center;}',
      '.ke-tab.active{background:#111827;color:#FFF;}',
      '.ke-member-row{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:11px 10px;border:1px solid #E5E7EB;border-radius:10px;margin-bottom:8px;background:#FAFAFA;}',
      '.ke-member-row.done{background:#F0FDF4;border-color:#BBF7D0;}',
      '.ke-btn-rate{padding:8px 12px;border-radius:8px;font-size:12px;font-weight:800;white-space:nowrap;flex-shrink:0;}',
      '.ke-btn-rate.pending{background:#DC2626;color:#FFF;}',
      '.ke-btn-rate.done{background:#FFF;color:#166534;border:1px solid #86EFAC;}',
      '.ke-modal-bg{position:fixed;inset:0;z-index:998;background:rgba(15,23,42,.72);display:flex;align-items:flex-end;justify-content:center;padding:0;}',
      '@media(min-width:520px){.ke-modal-bg{align-items:center;padding:16px;}}',
      '.ke-modal-card{width:100%;max-width:460px;max-height:92vh;overflow-y:auto;background:#FFF;color:#111827;border-radius:18px 18px 0 0;padding:18px 16px 24px;box-shadow:0 16px 40px rgba(0,0,0,.3);}',
      '@media(min-width:520px){.ke-modal-card{border-radius:18px;}}',
      '.ke-ind-box{margin-bottom:13px;}',
      '.ke-ind-title{font-size:13px;font-weight:800;color:#111827;}',
      '.ke-ind-hint{font-size:11px;color:#6B7280;margin:2px 0 7px;}',
      '.ke-score-row{display:flex;gap:7px;}',
      '.ke-score-btn{flex:1;padding:12px 0;border-radius:10px;border:1.5px solid #D1D5DB;background:#F9FAFB;color:#374151;font-size:16px;font-weight:900;font-variant-numeric:tabular-nums;}',
      '.ke-score-btn.s-1,.ke-score-btn.s-2{background:#DC2626;border-color:#DC2626;color:#FFF;}',
      '.ke-score-btn.s-3{background:#D97706;border-color:#D97706;color:#FFF;}',
      '.ke-score-btn.s-4{background:#111827;border-color:#111827;color:#FFF;}',
      '.ke-score-btn.s-5{background:#16A34A;border-color:#16A34A;color:#FFF;}',
      '.ke-textarea{width:100%;padding:10px 12px;border:1.5px solid #D1D5DB;border-radius:10px;font-family:inherit;font-size:14px;resize:vertical;min-height:68px;}',
      '.ke-textarea.req-missing{border-color:#DC2626;background:#FEF2F2;}',
      '.ke-note-warn{font-size:11px;font-weight:700;color:#B91C1C;margin-top:4px;}',
      '.ke-popup-bg{position:fixed;inset:0;z-index:1000;background:rgba(15,23,42,.75);display:flex;align-items:center;justify-content:center;padding:18px;}',
      '.ke-popup-card{width:100%;max-width:360px;background:#FFF;border-radius:18px;padding:22px 18px;text-align:center;box-shadow:0 16px 40px rgba(0,0,0,.3);}'
    ].join('');
    var s = document.createElement('style');
    s.id = 'korlap-eval-style';
    s.textContent = css;
    document.head.appendChild(s);
  }

  function formatShortDate(ymd) {
    if (!ymd) return '-';
    var d = new Date(String(ymd).slice(0, 10) + 'T00:00:00');
    return isNaN(d.getTime()) ? ymd : d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function ensureContainers() {
    // 1. Sticky banner di paling atas body (di atas view-emp)
    if (!document.getElementById('ke-sticky-banner')) {
      var banner = document.createElement('div');
      banner.id = 'ke-sticky-banner';
      banner.className = 'ke-sticky-banner hidden';
      document.body.insertBefore(banner, document.body.firstChild);
    }

    // 2. Menu & Panel Penilaian Korlap di dalam #view-emp (sebelum tombol Riwayat Presensi)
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

    // 3. Modal Form Penilaian & Pop-up Pengingat
    if (!document.getElementById('ke-modal-root')) {
      var modalRoot = document.createElement('div');
      modalRoot.id = 'ke-modal-root';
      document.body.appendChild(modalRoot);
    }
  }

  function getEvalMap(periodId) {
    var map = {};
    var evals = (state.data && state.data.evaluations) || [];
    evals.forEach(function(ev) {
      if (ev.period_id === periodId) map[ev.employee_id] = ev;
    });
    return map;
  }

  function renderBannerAndMenu() {
    ensureContainers();
    var d = state.data;
    if (!d || !d.is_korlap) return;

    var pending = d.pending_count || 0;
    var banner = document.getElementById('ke-sticky-banner');
    var menuBtn = document.getElementById('ke-menu-btn');
    var menuBadge = document.getElementById('ke-menu-badge');

    if (pending > 0) {
      var firstPeriod = (d.periods && d.periods[0]) || null;
      var cutInfo = firstPeriod ? ('Batas: ' + formatShortDate(firstPeriod.cut_off_date)) : 'Segera lengkapi';
      banner.innerHTML =
        '<div><strong>' + pending + ' anggota belum dinilai</strong><span>' + esc(cutInfo) + ' • Tidak menghalangi presensi</span></div>' +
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

  function renderPanel() {
    var panel = document.getElementById('ke-panel');
    var d = state.data;
    if (!panel || !d) return;

    var periods = d.periods || [];
    var members = d.members || [];

    if (!periods.length) {
      panel.innerHTML = '<div style="text-align:center;padding:12px 4px;font-size:13px;color:#6B7280;">Belum ada periode penilaian yang sedang dibuka oleh HR.</div>';
      return;
    }

    if (!state.selectedPeriodId || !periods.some(function(p) { return p.id === state.selectedPeriodId; })) {
      state.selectedPeriodId = periods[0].id;
    }

    var activePeriod = periods.find(function(p) { return p.id === state.selectedPeriodId; }) || periods[0];
    var evalMap = getEvalMap(activePeriod.id);
    var total = members.length;
    var doneCount = 0;
    members.forEach(function(m) { if (evalMap[m.id]) doneCount++; });
    var pct = total > 0 ? Math.round((doneCount / total) * 100) : 100;

    var periodSelectHtml = periods.length > 1
      ? '<div style="margin-bottom:10px;"><label>Pilih Periode Penilaian</label><select onchange="window._keChangePeriod(this.value)">' +
          periods.map(function(p) {
            return '<option value="' + p.id + '" ' + (p.id === activePeriod.id ? 'selected' : '') + '>' + esc(p.nama_periode) + ' (Batas: ' + formatShortDate(p.cut_off_date) + ')</option>';
          }).join('') +
        '</select></div>'
      : '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">' +
          '<strong style="font-size:13px;">' + esc(activePeriod.nama_periode) + '</strong>' +
          '<span style="font-size:11px;font-weight:700;color:#B91C1C;">Batas: ' + formatShortDate(activePeriod.cut_off_date) + '</span>' +
        '</div>';

    if (!members.length) {
      panel.innerHTML = periodSelectHtml +
        '<div style="text-align:center;padding:14px 6px;font-size:13px;color:#6B7280;">Belum ada anggota OS yang ditugaskan ke Anda. Hubungi HR untuk pengaturan anggota binaan.</div>';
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
          '<div style="font-size:14px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(m.nama_lengkap) + '</div>' +
          '<div style="font-size:11px;color:#6B7280;margin-top:2px;">' + esc(m.jabatan || 'Tenaga OS') + ' • ' + esc(m.location_name || '-') + '</div>' +
          (isDone ? '<div style="font-size:11px;font-weight:700;color:#166534;margin-top:3px;">Nilai tersimpan: ' + Number(ev.avg_score).toFixed(2) + ' / 5.00' + (ev.is_late ? ' (Telat)' : '') + '</div>' : '') +
        '</div>' +
        '<button type="button" class="ke-btn-rate ' + (isDone ? 'done' : 'pending') + '" onclick="window._keOpenForm(\'' + m.id + '\')">' +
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

  function needsNote() {
    return KORLAP_INDICATORS.some(function(ind) {
      var v = state.formScores[ind.key];
      return v === 1 || v === 2 || v === 5;
    });
  }

  function renderFormModal() {
    var root = document.getElementById('ke-modal-root');
    if (!root) return;
    if (!state.editingEmpId) {
      root.innerHTML = '';
      return;
    }

    var member = (state.data.members || []).find(function(m) { return m.id === state.editingEmpId; });
    var period = (state.data.periods || []).find(function(p) { return p.id === state.selectedPeriodId; });
    if (!member || !period) {
      root.innerHTML = '';
      return;
    }

    var reqNote = needsNote();
    var noteMissing = reqNote && String(state.formNotes || '').trim().length < 3;

    var indsHtml = KORLAP_INDICATORS.map(function(ind) {
      var cur = state.formScores[ind.key] || 0;
      var btns = '';
      for (var n = 1; n <= 5; n++) {
        btns += '<button type="button" class="ke-score-btn ' + (cur === n ? ('s-' + n) : '') + '" onclick="window._keSetScore(\'' + ind.key + '\',' + n + ')">' + n + '</button>';
      }
      return '<div class="ke-ind-box">' +
        '<div class="ke-ind-title">' + esc(ind.label) + '</div>' +
        '<div class="ke-ind-hint">' + esc(ind.hint) + '</div>' +
        '<div class="ke-score-row">' + btns + '</div>' +
      '</div>';
    }).join('');

    root.innerHTML =
      '<div class="ke-modal-bg" onclick="if(event.target===this) window._keCloseForm()">' +
        '<div class="ke-modal-card">' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding-bottom:10px;margin-bottom:12px;border-bottom:1px solid #E5E7EB;">' +
            '<div>' +
              '<div style="font-size:11px;font-weight:800;color:#6B7280;text-transform:uppercase;">' + esc(period.nama_periode) + '</div>' +
              '<div style="font-size:17px;font-weight:900;margin-top:2px;">' + esc(member.nama_lengkap) + '</div>' +
              '<div style="font-size:12px;color:#6B7280;">' + esc(member.jabatan || 'Tenaga OS') + ' • ' + esc(member.location_name || '-') + '</div>' +
            '</div>' +
            '<button type="button" onclick="window._keCloseForm()" style="background:#F3F4F6;color:#374151;width:32px;height:32px;border-radius:8px;font-weight:800;flex-shrink:0;">✕</button>' +
          '</div>' +
          '<div style="font-size:11px;color:#4B5563;background:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px;padding:7px 10px;margin-bottom:12px;">' +
            'Skala: <b>1</b> Sangat Kurang • <b>2</b> Kurang • <b>3</b> Cukup • <b>4</b> Baik • <b>5</b> Sangat Baik' +
          '</div>' +
          '<div id="ke-form-err" class="alert alert-err hidden" style="margin-bottom:12px;font-size:13px;"></div>' +
          indsHtml +
          '<div style="margin-top:10px;">' +
            '<label>Catatan Singkat ' + (reqNote ? '<span style="color:#DC2626;">(WAJIB karena ada skor 1, 2, atau 5)</span>' : '(Opsional)') + '</label>' +
            '<textarea id="ke-note-input" class="ke-textarea ' + (noteMissing ? 'req-missing' : '') + '" oninput="window._keSetNote(this.value)" placeholder="Tuliskan alasan singkat atau kejadian menonjol...">' + esc(state.formNotes || '') + '</textarea>' +
            (reqNote ? '<div class="ke-note-warn">Wajib mengisi minimal 3 karakter untuk skor 1, 2, atau 5.</div>' : '') +
          '</div>' +
          '<div style="display:flex;gap:8px;margin-top:16px;">' +
            '<button type="button" onclick="window._keCloseForm()" style="flex:1;padding:13px;border-radius:10px;background:#F3F4F6;color:#374151;font-weight:800;font-size:14px;">Batal</button>' +
            '<button type="button" id="ke-btn-save" onclick="window._keSubmitForm()" style="flex:2;padding:13px;border-radius:10px;background:#111827;color:#FFF;font-weight:800;font-size:14px;">SIMPAN PENILAIAN</button>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function showClockOutReminderPopup() {
    var d = state.data;
    if (!d || !d.is_korlap || (d.pending_count || 0) <= 0) return;
    var root = document.getElementById('ke-modal-root');
    if (!root) return;
    root.innerHTML =
      '<div class="ke-popup-bg">' +
        '<div class="ke-popup-card">' +
          '<div style="width:52px;height:52px;border-radius:14px;background:#FEE2E2;color:#DC2626;font-size:24px;font-weight:900;display:flex;align-items:center;justify-content:center;margin:0 auto 12px;">!</div>' +
          '<div style="font-size:17px;font-weight:900;color:#111827;">Pengingat Penilaian Korlap</div>' +
          '<p style="font-size:13px;color:#4B5563;line-height:1.5;margin:8px 0 18px;">Presensi pulang Anda sudah tercatat. Masih ada <b>' + d.pending_count + ' anggota</b> yang belum Anda nilai pada periode aktif.</p>' +
          '<button type="button" onclick="window._keOpenPanelFromReminder()" style="width:100%;padding:13px;border-radius:10px;background:#DC2626;color:#FFF;font-size:14px;font-weight:800;margin-bottom:8px;">Isi Penilaian Sekarang</button>' +
          '<button type="button" onclick="window._keDismissPopup()" style="width:100%;padding:11px;border-radius:10px;background:#F3F4F6;color:#374151;font-size:13px;font-weight:700;">Nanti Saja</button>' +
        '</div>' +
      '</div>';
  }

  function fetchKorlapTasks(prefetchedData) {
    if (prefetchedData && prefetchedData.ok) {
      state.data = prefetchedData;
      if (prefetchedData.is_korlap) {
        injectStyles();
        renderBannerAndMenu();
        renderPanel();
      }
      return Promise.resolve(prefetchedData);
    }
    if (!state.session) return Promise.resolve(null);
    return sb.rpc('os_korlap_get_tasks', {
      p_nik: state.session.nik,
      p_pin: state.session.pin,
      p_company_slug: tenantContext.slug,
      p_domain: tenantContext.domain
    }).then(function(res) {
      var d = res.data;
      if (res.error || !d || !d.ok) return null;
      state.data = d;
      if (d.is_korlap) {
        injectStyles();
        renderBannerAndMenu();
        renderPanel();
      }
      return d;
    });
  }

  // ===== HANDLER GLOBAL MODUL KORLAP =====
  window._keTogglePanel = function() {
    var p = document.getElementById('ke-panel');
    var arr = document.getElementById('ke-menu-arrow');
    if (!p) return;
    p.classList.toggle('hidden');
    if (arr) arr.textContent = p.classList.contains('hidden') ? '▾' : '▴';
    if (!p.classList.contains('hidden')) renderPanel();
  };

  window._keOpenPanelFromReminder = function() {
    window._keDismissPopup();
    var p = document.getElementById('ke-panel');
    var arr = document.getElementById('ke-menu-arrow');
    if (p) {
      p.classList.remove('hidden');
      if (arr) arr.textContent = '▴';
      renderPanel();
      p.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  window._keDismissPopup = function() {
    var root = document.getElementById('ke-modal-root');
    if (root && !state.editingEmpId) root.innerHTML = '';
  };

  window._keChangePeriod = function(pid) {
    state.selectedPeriodId = pid;
    renderPanel();
  };

  window._keSetFilter = function(mode) {
    state.filterMode = mode;
    renderPanel();
  };

  window._keOpenForm = function(empId) {
    var evalMap = getEvalMap(state.selectedPeriodId);
    var existing = evalMap[empId];
    state.editingEmpId = empId;
    state.formScores = existing && existing.scores ? Object.assign({}, existing.scores) : {};
    state.formNotes = existing ? (existing.notes || '') : '';
    renderFormModal();
  };

  window._keCloseForm = function() {
    state.editingEmpId = null;
    renderFormModal();
  };

  window._keSetScore = function(key, val) {
    state.formScores[key] = val;
    renderFormModal();
  };

  window._keSetNote = function(val) {
    state.formNotes = val;
    var inp = document.getElementById('ke-note-input');
    if (inp) {
      var missing = needsNote() && String(val || '').trim().length < 3;
      inp.classList.toggle('req-missing', missing);
    }
  };

  window._keSubmitForm = function() {
    var errEl = document.getElementById('ke-form-err');
    function showErr(msg) {
      if (!errEl) return;
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }
    if (errEl) errEl.classList.add('hidden');

    var allValid = KORLAP_INDICATORS.every(function(ind) {
      var v = state.formScores[ind.key];
      return v >= 1 && v <= 5;
    });
    if (!allValid) {
      showErr('Mohon tap angka 1–5 untuk semua 4 indikator.');
      return;
    }

    var notesTrim = String(state.formNotes || '').trim();
    if (needsNote() && notesTrim.length < 3) {
      showErr('Catatan singkat wajib diisi karena ada skor 1, 2, atau 5.');
      var inp = document.getElementById('ke-note-input');
      if (inp) inp.focus();
      return;
    }

    var btn = document.getElementById('ke-btn-save');
    if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }

    sb.rpc('os_korlap_submit_eval', {
      p_nik: state.session.nik,
      p_pin: state.session.pin,
      p_period_id: state.selectedPeriodId,
      p_employee_id: state.editingEmpId,
      p_scores: {
        kedisiplinan: state.formScores.kedisiplinan,
        kualitas_teknis: state.formScores.kualitas_teknis,
        kepatuhan_sop: state.formScores.kepatuhan_sop,
        kerjasama: state.formScores.kerjasama
      },
      p_notes: notesTrim,
      p_company_slug: tenantContext.slug,
      p_domain: tenantContext.domain
    }).then(function(res) {
      if (btn) { btn.disabled = false; btn.textContent = 'SIMPAN PENILAIAN'; }
      var d = res.data;
      if (res.error || !d || !d.ok) {
        showErr((d && d.message) || (res.error && res.error.message) || 'Gagal menyimpan penilaian.');
        return;
      }
      state.editingEmpId = null;
      renderFormModal();
      fetchKorlapTasks().then(function() {
        if (typeof showEmpMsg === 'function') {
          showEmpMsg('Penilaian anggota berhasil disimpan (Rata-rata: ' + Number(d.avg_score).toFixed(2) + ').', true);
        }
      });
    }).catch(function() {
      if (btn) { btn.disabled = false; btn.textContent = 'SIMPAN PENILAIAN'; }
      showErr('Koneksi terganggu. Coba simpan kembali.');
    });
  };

  // Entry point dipanggil oleh emp.js hanya saat karyawan is_korlap = true
  window.initKorlapEval = function(session, prefetchedData) {
    state.session = session;
    fetchKorlapTasks(prefetchedData);
  };

  // Hook dipanggil emp.js SETELAH presensi pulang berhasil dicatat (anti-blokir)
  window.onKorlapClockOutSuccess = function() {
    if (!state.data || !state.data.is_korlap || (state.data.pending_count || 0) <= 0) return;
    state.clockOutReminderQueued = true;
  };

  // Hook dipanggil saat user menekan tombol SELESAI pada overlay presensi
  window.onKorlapOverlayClosed = function() {
    if (!state.clockOutReminderQueued) return;
    state.clockOutReminderQueued = false;
    fetchKorlapTasks().then(function() {
      showClockOutReminderPopup();
    });
  };
})();
