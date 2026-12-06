// ===== MODUL PENILAIAN PEJABAT LOKASI (TANPA LOGIN BERTOKEN — DINAMIS V2) =====
(function() {
  var FALLBACK_OS_CRITERIA = [
    { code: 'etika_sikap', label: 'Etika & Sikap Kerja', description: 'Sopan santun, kerapian penampilan, komunikasi dengan staf/tamu' },
    { code: 'kualitas_kerja', label: 'Kualitas Hasil Kerja', description: 'Ketuntasan tugas harian sesuai standar layanan instansi' },
    { code: 'responsif', label: 'Responsif & Koordinasi', description: 'Kecepatan tanggap saat diminta bantuan atau ada kendala' }
  ];

  var FALLBACK_KORLAP_CRITERIA = [
    { code: 'pengawasan_tim', label: 'Pengawasan & Disiplin Tim', description: 'Memastikan seluruh personel OS di lokasi bekerja tertib & rapi' },
    { code: 'komunikasi_instansi', label: 'Komunikasi dengan Instansi', description: 'Kecepatan komunikasi & keterbukaan laporan ke Pejabat lokasi' },
    { code: 'penanganan_kendala', label: 'Penanganan Kendala Lapangan', description: 'Kecepatan solusi saat ada komplain, absen mendadak, atau rotasi' }
  ];

  var evalToken = '';
  var evalPayload = null;
  var evalState = {}; // { [employeeId]: { scores: { [code]: 1..5 }, notes: '' } }

  function initTheme() {
    if (localStorage.getItem('hris_dark') === '1') {
      document.documentElement.classList.remove('light');
      document.documentElement.classList.add('dark');
    }
  }

  window.toggleEvalTheme = function() {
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

  function formatIndoDate(ymd) {
    if (!ymd) return '-';
    var d = new Date(String(ymd).slice(0, 10) + 'T00:00:00');
    return isNaN(d.getTime()) ? ymd : d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function formatDateTimeWIB(iso) {
    if (!iso) return '-';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' }) +
      ' ' + d.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' }) + ' WIB';
  }

  function getCriteriaForEmp(emp) {
    if (!evalPayload) return FALLBACK_OS_CRITERIA;
    if (emp && emp.is_korlap) {
      var ck = evalPayload.criteria_korlap;
      return (Array.isArray(ck) && ck.length > 0) ? ck : FALLBACK_KORLAP_CRITERIA;
    }
    var co = evalPayload.criteria_os;
    return (Array.isArray(co) && co.length > 0) ? co : FALLBACK_OS_CRITERIA;
  }

  function getEmpObj(empId) {
    var emps = (evalPayload && evalPayload.employees) || [];
    return emps.find(function(e) { return e.id === empId; }) || null;
  }

  function showErrorState(code, msg) {
    document.getElementById('ev-loading').classList.add('hidden');
    document.getElementById('ev-form-wrap').classList.add('hidden');
    document.getElementById('ev-sticky-bar').classList.add('hidden');
    document.getElementById('ev-success').classList.add('hidden');

    var icon = document.getElementById('ev-err-icon');
    var title = document.getElementById('ev-err-title');
    if (code === 'USED') {
      icon.className = 'w-12 h-12 mx-auto mb-4 rounded-2xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-xl font-bold';
      icon.textContent = '✓';
      title.textContent = 'Penilaian Sudah Selesai';
    } else if (code === 'EXPIRED' || code === 'FINALIZED') {
      icon.className = 'w-12 h-12 mx-auto mb-4 rounded-2xl bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center text-xl font-bold';
      icon.textContent = '⏱';
      title.textContent = code === 'EXPIRED' ? 'Tautan Kedaluwarsa' : 'Periode Sudah Ditutup';
    } else {
      icon.className = 'w-12 h-12 mx-auto mb-4 rounded-2xl bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center text-xl font-bold';
      icon.textContent = '!';
      title.textContent = 'Tautan Tidak Valid';
    }
    document.getElementById('ev-err-msg').textContent = msg || 'Tautan penilaian tidak dapat dibuka.';
    document.getElementById('ev-error').classList.remove('hidden');
  }

  function showFormAlert(msg) {
    var el = document.getElementById('ev-form-alert');
    if (!msg) {
      el.classList.add('hidden');
      return;
    }
    el.textContent = msg;
    el.classList.remove('hidden');
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function needsNoteForEmp(empId) {
    var emp = getEmpObj(empId);
    var criteria = getCriteriaForEmp(emp);
    var st = evalState[empId];
    if (!st || !st.scores) return false;
    return criteria.some(function(ind) {
      var v = st.scores[ind.code];
      return v === 1 || v === 2 || v === 5;
    });
  }

  function isEmpComplete(empId) {
    var emp = getEmpObj(empId);
    var criteria = getCriteriaForEmp(emp);
    var st = evalState[empId];
    if (!st || !st.scores || !criteria.length) return false;
    var allScored = criteria.every(function(ind) {
      var v = st.scores[ind.code];
      return v >= 1 && v <= 5;
    });
    if (!allScored) return false;
    if (needsNoteForEmp(empId) && String(st.notes || '').trim().length < 3) return false;
    return true;
  }

  function updateEmpCardUI(empId) {
    var emp = getEmpObj(empId);
    var criteria = getCriteriaForEmp(emp);
    var st = evalState[empId] || { scores: {}, notes: '' };

    criteria.forEach(function(ind) {
      var val = st.scores[ind.code] || 0;
      for (var n = 1; n <= 5; n++) {
        var btn = document.getElementById('pill-' + empId + '-' + ind.code + '-' + n);
        if (!btn) continue;
        btn.className = 'score-pill flex-1 py-2.5 rounded-xl border text-sm font-mono font-bold tabular-nums ' +
          (val === n
            ? ('active-' + n)
            : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-400');
      }
    });

    var reqNote = needsNoteForEmp(empId);
    var noteHint = document.getElementById('note-req-' + empId);
    var noteInput = document.getElementById('note-inp-' + empId);
    if (noteHint) noteHint.classList.toggle('hidden', !reqNote);
    if (noteInput) {
      var missingNote = reqNote && String(st.notes || '').trim().length < 3;
      noteInput.classList.toggle('border-rose-400', missingNote);
      noteInput.classList.toggle('dark:border-rose-500', missingNote);
    }

    var badge = document.getElementById('card-status-' + empId);
    if (badge) {
      var done = isEmpComplete(empId);
      var allScored = criteria.length > 0 && criteria.every(function(ind) { return st.scores[ind.code] >= 1; });
      if (done) {
        var sum = criteria.reduce(function(acc, ind) { return acc + Number(st.scores[ind.code] || 0); }, 0);
        var avg = (sum / criteria.length).toFixed(2);
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold font-mono tabular-nums bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-500/20';
        badge.textContent = '✓ ' + avg;
      } else if (allScored && reqNote) {
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 border border-amber-200/70 dark:border-amber-500/20';
        badge.textContent = 'Catatan Wajib';
      } else {
        badge.className = 'px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400';
        badge.textContent = 'Belum Lengkap';
      }
    }

    updateProgress();
  }

  function updateProgress() {
    var emps = (evalPayload && evalPayload.employees) || [];
    var total = emps.length;
    var done = 0;
    emps.forEach(function(e) { if (isEmpComplete(e.id)) done++; });
    document.getElementById('ev-progress-text').textContent = done + ' / ' + total;
    var pct = total > 0 ? Math.round((done / total) * 100) : 0;
    document.getElementById('ev-progress-bar').style.width = pct + '%';
  }

  window.setPejabatScore = function(empId, indCode, val) {
    if (!evalState[empId]) evalState[empId] = { scores: {}, notes: '' };
    evalState[empId].scores[indCode] = val;
    showFormAlert('');
    updateEmpCardUI(empId);
  };

  window.setPejabatNote = function(empId, val) {
    if (!evalState[empId]) evalState[empId] = { scores: {}, notes: '' };
    evalState[empId].notes = val;
    updateEmpCardUI(empId);
  };

  function renderForm(data) {
    evalPayload = data;
    evalState = {};

    var comp = data.company || {};
    var compName = comp.company_name || 'Portal HRIS';
    document.title = 'Penilaian Lokasi — ' + compName;
    document.getElementById('ev-company').textContent = compName;
    if (comp.primary_color) document.documentElement.style.setProperty('--primary', comp.primary_color);

    var logoEl = document.getElementById('ev-logo');
    var initEl = document.getElementById('ev-initials');
    initEl.textContent = getInitials(compName);
    if (comp.logo_url) {
      logoEl.src = comp.logo_url;
      logoEl.classList.remove('hidden');
      initEl.classList.add('hidden');
    }

    var p = data.period || {};
    var loc = data.location || {};
    var meta = data.token_meta || {};

    document.getElementById('ev-period-name').textContent = p.nama_periode || '-';
    document.getElementById('ev-loc-name').textContent = (loc.nama_lokasi || '-') + (loc.kota ? (' — ' + loc.kota) : '');
    document.getElementById('ev-loc-sub').textContent = 'Rentang evaluasi: ' + formatIndoDate(p.start_date) + ' s/d ' + formatIndoDate(p.end_date) +
      ' • ' + (data.employees ? data.employees.length : 0) + ' personel aktif';
    document.getElementById('ev-cutoff').textContent = formatIndoDate(p.cut_off_date);
    document.getElementById('ev-expires').textContent = 'Link aktif s/d ' + formatDateTimeWIB(meta.expires_at);

    document.getElementById('ev-pejabat-name').value = meta.pejabat_name || '';
    document.getElementById('ev-pejabat-jabatan').value = meta.pejabat_jabatan || '';

    var emps = data.employees || [];
    var container = document.getElementById('ev-emp-list');

    if (!emps.length) {
      container.innerHTML = '<div class="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-8 text-center text-sm text-slate-500">Belum ada tenaga OS atau Korlap aktif yang terdaftar di lokasi ini.</div>';
      document.getElementById('ev-btn-submit').disabled = true;
    } else {
      var html = '';
      emps.forEach(function(e, idx) {
        evalState[e.id] = { scores: {}, notes: '' };
        var criteria = getCriteriaForEmp(e);
        var korlapTag = e.is_korlap
          ? '<span class="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-indigo-50 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-500/30">KORLAP</span>'
          : '';
        var indHtml = '';
        criteria.forEach(function(ind) {
          var btns = '';
          for (var n = 1; n <= 5; n++) {
            btns += '<button type="button" id="pill-' + e.id + '-' + esc(ind.code) + '-' + n + '" onclick="setPejabatScore(\'' + e.id + '\',\'' + esc(ind.code) + '\',' + n + ')" ' +
              'class="score-pill flex-1 py-2.5 rounded-xl border text-sm font-mono font-bold tabular-nums bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-400">' + n + '</button>';
          }
          indHtml += '<div class="space-y-1.5">' +
            '<div class="flex items-baseline justify-between gap-2">' +
              '<span class="text-xs font-semibold text-slate-800 dark:text-slate-200">' + esc(ind.label) + '</span>' +
              (ind.description ? '<span class="text-[11px] text-slate-400 hidden sm:inline">' + esc(ind.description) + '</span>' : '') +
            '</div>' +
            (ind.description ? '<p class="text-[11px] text-slate-400 sm:hidden">' + esc(ind.description) + '</p>' : '') +
            '<div class="flex gap-2">' + btns + '</div>' +
          '</div>';
        });

        html += '<article id="card-emp-' + e.id + '" class="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">' +
          '<div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">' +
            '<div class="flex items-center gap-3 min-w-0">' +
              '<div class="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono font-bold text-xs flex items-center justify-center shrink-0 border border-slate-200/70 dark:border-slate-700">' + String(idx + 1).padStart(2, '0') + '</div>' +
              '<div class="min-w-0">' +
                '<div class="flex items-center gap-2 flex-wrap">' +
                  '<h3 class="text-sm font-bold truncate">' + esc(e.nama_lengkap) + '</h3>' + korlapTag +
                '</div>' +
                '<p class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">' + esc(e.jabatan || e.kategori || 'Tenaga OS') + (e.is_korlap ? ' • Indikator Supervisi Korlap' : '') + '</p>' +
              '</div>' +
            '</div>' +
            '<span id="card-status-' + e.id + '" class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 shrink-0">Belum Lengkap</span>' +
          '</div>' +
          '<div class="space-y-3.5">' + indHtml + '</div>' +
          '<div class="pt-1">' +
            '<div class="flex items-center justify-between gap-2 mb-1">' +
              '<label class="text-xs font-medium text-slate-500">Catatan / Masukan Singkat</label>' +
              '<span id="note-req-' + e.id + '" class="hidden text-[11px] font-semibold text-rose-600 dark:text-rose-400">Wajib diisi karena ada skor 1, 2, atau 5</span>' +
            '</div>' +
            '<textarea id="note-inp-' + e.id + '" rows="2" oninput="setPejabatNote(\'' + e.id + '\', this.value)" placeholder="Tuliskan catatan singkat kinerja atau apresiasi..." class="w-full px-3.5 py-2 text-sm rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:outline-none focus:border-slate-400"></textarea>' +
          '</div>' +
        '</article>';
      });
      container.innerHTML = html;
      document.getElementById('ev-btn-submit').disabled = false;
    }

    document.getElementById('ev-loading').classList.add('hidden');
    document.getElementById('ev-form-wrap').classList.remove('hidden');
    document.getElementById('ev-sticky-bar').classList.remove('hidden');
    updateProgress();
  }

  window.submitPejabatEvaluation = function() {
    if (!evalPayload || !evalPayload.employees || !evalPayload.employees.length) return;
    showFormAlert('');

    var pname = document.getElementById('ev-pejabat-name').value.trim();
    var pjab = document.getElementById('ev-pejabat-jabatan').value.trim();
    if (pname.length < 2) {
      showFormAlert('Mohon isi Nama Pejabat / Penanggung Jawab terlebih dahulu.');
      document.getElementById('ev-pejabat-name').focus();
      return;
    }

    var items = [];
    for (var i = 0; i < evalPayload.employees.length; i++) {
      var emp = evalPayload.employees[i];
      var criteria = getCriteriaForEmp(emp);
      var st = evalState[emp.id] || { scores: {}, notes: '' };
      var allScored = criteria.every(function(ind) {
        var v = st.scores[ind.code];
        return v >= 1 && v <= 5;
      });
      if (!allScored) {
        showFormAlert('Penilaian untuk "' + emp.nama_lengkap + '" belum lengkap. Mohon isi semua ' + criteria.length + ' indikator.');
        var card = document.getElementById('card-emp-' + emp.id);
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (needsNoteForEmp(emp.id) && String(st.notes || '').trim().length < 3) {
        showFormAlert('Catatan singkat wajib diisi untuk "' + emp.nama_lengkap + '" karena terdapat skor 1, 2, atau 5.');
        var inp = document.getElementById('note-inp-' + emp.id);
        if (inp) { inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); inp.focus(); }
        return;
      }
      var cleanScores = {};
      criteria.forEach(function(ind) { cleanScores[ind.code] = st.scores[ind.code]; });
      items.push({
        employee_id: emp.id,
        scores: cleanScores,
        notes: String(st.notes || '').trim()
      });
    }

    if (!confirm('Kirim penilaian untuk ' + items.length + ' personel sekarang?\nSetelah dikirim, tautan ini otomatis ditutup dan tidak dapat diubah lagi.')) {
      return;
    }

    var btn = document.getElementById('ev-btn-submit');
    btn.disabled = true;
    btn.textContent = 'Mengirim...';

    sb.rpc('os_pejabat_submit_eval', {
      p_token: evalToken,
      p_pejabat_name: pname,
      p_pejabat_jabatan: pjab,
      p_items: items
    }).then(function(res) {
      btn.disabled = false;
      btn.textContent = 'Kirim Penilaian';
      var d = res.data;
      if (res.error || !d || !d.ok) {
        showFormAlert((d && d.message) || (res.error && res.error.message) || 'Gagal mengirim penilaian. Silakan coba lagi.');
        return;
      }

      document.getElementById('ev-form-wrap').classList.add('hidden');
      document.getElementById('ev-sticky-bar').classList.add('hidden');
      document.getElementById('ev-ok-meta').textContent =
        (d.submitted_count || items.length) + ' personel dinilai • ' + formatDateTimeWIB(d.used_at || new Date().toISOString());
      document.getElementById('ev-success').classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function() {
      btn.disabled = false;
      btn.textContent = 'Kirim Penilaian';
      showFormAlert('Koneksi terganggu. Mohon periksa jaringan internet Anda lalu coba kirim kembali.');
    });
  };

  window.addEventListener('DOMContentLoaded', function() {
    initTheme();
    var params = new URLSearchParams(window.location.search);
    evalToken = (params.get('token') || '').trim();
    if (!evalToken) {
      showErrorState('INVALID', 'Tautan tidak menyertakan token penilaian. Pastikan Anda membuka tautan lengkap yang dikirim oleh HR.');
      return;
    }

    sb.rpc('os_pejabat_get_form', { p_token: evalToken }).then(function(res) {
      if (res.error) {
        showErrorState('INVALID', 'Gagal memuat formulir: ' + res.error.message);
        return;
      }
      var d = res.data;
      if (!d || !d.ok) {
        showErrorState(d ? d.code : 'INVALID', d ? d.message : 'Tautan penilaian tidak valid.');
        return;
      }
      renderForm(d);
    }).catch(function() {
      showErrorState('INVALID', 'Tidak dapat terhubung ke server. Periksa koneksi internet Anda lalu muat ulang halaman.');
    });
  });
})();
