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
      return v === 1 || v === 2;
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
        btn.className = 'score-pill flex-1 min-h-[48px] py-2.5 rounded-xl border text-base font-extrabold tabular-nums ' +
          (val === n
            ? ('active-' + n)
            : 'bg-[#F7F9FC] dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-[#0F2942] dark:text-slate-200 hover:border-[#1D5BD6]');
      }
    });

    var reqNote = needsNoteForEmp(empId);
    var noteHint = document.getElementById('note-req-' + empId);
    var noteInput = document.getElementById('note-inp-' + empId);
    if (noteHint) noteHint.classList.toggle('hidden', !reqNote);
    if (noteInput) {
      var missingNote = reqNote && String(st.notes || '').trim().length < 3;
      noteInput.classList.toggle('border-rose-500', missingNote);
      noteInput.classList.toggle('bg-rose-50', missingNote);
    }

    var badge = document.getElementById('card-status-' + empId);
    if (badge) {
      var done = isEmpComplete(empId);
      var allScored = criteria.length > 0 && criteria.every(function(ind) { return st.scores[ind.code] >= 1; });
      if (done) {
        var sum = criteria.reduce(function(acc, ind) { return acc + Number(st.scores[ind.code] || 0); }, 0);
        var avg = (sum / criteria.length).toFixed(2);
        badge.className = 'px-3 py-1 rounded-full text-xs font-bold tabular-nums bg-emerald-50 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30';
        badge.textContent = '✓ ' + avg;
      } else if (allScored && reqNote) {
        badge.className = 'px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30';
        badge.textContent = 'Catatan Wajib';
      } else {
        badge.className = 'px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700';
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
    if (!evalState[empId]) evalState[empId] = { scores: {}, notes: '', photoFile: null };
    evalState[empId].scores[indCode] = val;
    showFormAlert('');
    updateEmpCardUI(empId);
  };

  window.setPejabatNote = function(empId, val) {
    if (!evalState[empId]) evalState[empId] = { scores: {}, notes: '', photoFile: null };
    evalState[empId].notes = val;
    updateEmpCardUI(empId);
  };

  window.setPejabatPhoto = function(empId, inp) {
    if (!evalState[empId]) evalState[empId] = { scores: {}, notes: '', photoFile: null };
    var file = (inp && inp.files && inp.files[0]) ? inp.files[0] : null;
    evalState[empId].photoFile = file;
    var metaEl = document.getElementById('photo-meta-' + empId);
    var nameEl = document.getElementById('photo-name-' + empId);
    if (file) {
      if (nameEl) nameEl.textContent = '📎 ' + file.name;
      if (metaEl) metaEl.classList.remove('hidden');
    } else {
      if (nameEl) nameEl.textContent = '';
      if (metaEl) metaEl.classList.add('hidden');
    }
  };

  window.clearPejabatPhoto = function(empId) {
    if (evalState[empId]) evalState[empId].photoFile = null;
    var inp = document.getElementById('photo-inp-' + empId);
    if (inp) inp.value = '';
    var metaEl = document.getElementById('photo-meta-' + empId);
    var nameEl = document.getElementById('photo-name-' + empId);
    if (nameEl) nameEl.textContent = '';
    if (metaEl) metaEl.classList.add('hidden');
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
        evalState[e.id] = { scores: {}, notes: '', photoFile: null };
        var criteria = getCriteriaForEmp(e);
        var korlapTag = e.is_korlap
          ? '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider bg-teal-50 text-[#0D9488] dark:bg-teal-500/20 dark:text-teal-300 border border-teal-200 dark:border-teal-500/30">KORLAP</span>'
          : '';
        var indHtml = '';
        criteria.forEach(function(ind) {
          var btns = '';
          for (var n = 1; n <= 5; n++) {
            btns += '<button type="button" id="pill-' + e.id + '-' + esc(ind.code) + '-' + n + '" onclick="setPejabatScore(\'' + e.id + '\',\'' + esc(ind.code) + '\',' + n + ')" ' +
              'class="score-pill flex-1 min-h-[48px] py-2.5 rounded-xl border text-base font-extrabold tabular-nums bg-[#F7F9FC] dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-[#0F2942] dark:text-slate-200 hover:border-[#1D5BD6]">' + n + '</button>';
          }
          indHtml += '<div class="space-y-1.5">' +
            '<div>' +
              '<span class="block text-sm font-bold text-[#0F2942] dark:text-slate-100">' + esc(ind.label) + '</span>' +
              (ind.description ? '<span class="block text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-0.5">' + esc(ind.description) + '</span>' : '') +
            '</div>' +
            '<div class="flex gap-2">' + btns + '</div>' +
          '</div>';
        });

        html += '<article id="card-emp-' + e.id + '" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 shadow-sm space-y-4">' +
          '<div class="flex items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">' +
            '<div class="flex items-center gap-3 min-w-0">' +
              '<div class="w-10 h-10 rounded-xl bg-[#0F2942] dark:bg-slate-800 text-white font-bold tabular-nums text-sm flex items-center justify-center shrink-0">' + String(idx + 1).padStart(2, '0') + '</div>' +
              '<div class="min-w-0">' +
                '<div class="flex items-center gap-2 flex-wrap">' +
                  '<h3 class="text-base font-extrabold text-[#0F2942] dark:text-white truncate">' + esc(e.nama_lengkap) + '</h3>' + korlapTag +
                '</div>' +
                '<p class="text-sm text-slate-600 dark:text-slate-300 mt-0.5">' + esc(e.jabatan || e.kategori || 'Tenaga OS') + (e.is_korlap ? ' • Indikator Supervisi Korlap' : '') + '</p>' +
              '</div>' +
            '</div>' +
            '<span id="card-status-' + e.id + '" class="px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 border border-slate-200 dark:border-slate-700 shrink-0">Belum Lengkap</span>' +
          '</div>' +
          '<div class="space-y-4">' + indHtml + '</div>' +
          '<div class="pt-1">' +
            '<div class="flex flex-wrap items-center justify-between gap-2 mb-1.5">' +
              '<label class="text-sm font-bold text-[#0F2942] dark:text-slate-200">Catatan / Masukan Singkat</label>' +
              '<span id="note-req-' + e.id + '" class="hidden text-xs font-bold text-rose-600 dark:text-rose-400">Wajib diisi karena ada skor 1 atau 2</span>' +
            '</div>' +
            '<textarea id="note-inp-' + e.id + '" rows="2" oninput="setPejabatNote(\'' + e.id + '\', this.value)" placeholder="Tuliskan catatan singkat kinerja atau apresiasi..." class="w-full px-3.5 py-2.5 text-base rounded-xl bg-[#F7F9FC] dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[#0F2942] dark:text-white focus:outline-none focus:border-[#1D5BD6]"></textarea>' +
          '</div>' +
          '<div class="pt-2 border-t border-slate-100 dark:border-slate-800">' +
            '<label for="photo-inp-' + e.id + '" class="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1.5">Bukti Foto Lapangan (Opsional)</label>' +
            '<input id="photo-inp-' + e.id + '" type="file" accept="image/*" onchange="setPejabatPhoto(\'' + e.id + '\', this)" class="block w-full text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-xl file:border file:border-slate-300 dark:file:border-slate-600 file:text-xs file:font-bold file:bg-[#F7F9FC] dark:file:bg-slate-800 file:text-[#0F2942] dark:file:text-slate-100 hover:file:bg-slate-100" />' +
            '<div id="photo-meta-' + e.id + '" class="hidden mt-1.5 flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-[#F7F9FC] dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs">' +
              '<span id="photo-name-' + e.id + '" class="truncate text-slate-700 dark:text-slate-200 font-medium"></span>' +
              '<button type="button" onclick="clearPejabatPhoto(\'' + e.id + '\')" class="text-rose-600 dark:text-rose-400 font-bold hover:underline shrink-0">Hapus</button>' +
            '</div>' +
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
    var photoUploads = [];
    for (var i = 0; i < evalPayload.employees.length; i++) {
      var emp = evalPayload.employees[i];
      var criteria = getCriteriaForEmp(emp);
      var st = evalState[emp.id] || { scores: {}, notes: '', photoFile: null };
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
        showFormAlert('Wajib mengisi catatan singkat untuk "' + emp.nama_lengkap + '" jika memberi skor 1 atau 2.');
        var inp = document.getElementById('note-inp-' + emp.id);
        if (inp) { inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); inp.focus(); }
        return;
      }
      var cleanScores = {};
      criteria.forEach(function(ind) { cleanScores[ind.code] = st.scores[ind.code]; });
      var itemObj = {
        employee_id: emp.id,
        scores: cleanScores,
        notes: String(st.notes || '').trim()
      };
      items.push(itemObj);
      if (st.photoFile && typeof window.hrisUploadPhoto === 'function') {
        photoUploads.push({ item: itemObj, file: st.photoFile });
      }
    }

    if (!confirm('Kirim penilaian untuk ' + items.length + ' personel sekarang?\nSetelah dikirim, tautan ini otomatis ditutup dan tidak dapat diubah lagi.')) {
      return;
    }

    var btn = document.getElementById('ev-btn-submit');
    btn.disabled = true;

    var compSlug = (evalPayload.company && evalPayload.company.slug) || '';
    var resolvedSlug = (typeof window.hrisResolveCompanySlug === 'function')
      ? window.hrisResolveCompanySlug(compSlug)
      : (compSlug || 'default');

    var chain = Promise.resolve();
    if (photoUploads.length > 0) {
      photoUploads.forEach(function(entry, idx) {
        chain = chain.then(function() {
          btn.textContent = 'Mengunggah foto ' + (idx + 1) + '/' + photoUploads.length + '...';
          return window.hrisUploadPhoto({
            file: entry.file,
            category: 'evaluasi',
            companySlug: resolvedSlug,
            provider: 'cloudflare_r2'
          }).then(function(upRes) {
            if (upRes && upRes.url) entry.item.photo_url = upRes.url;
          }).catch(function() {
            // Foto opsional — jangan blokir pengiriman penilaian bila foto gagal
          });
        });
      });
    }

    chain.then(function() {
      btn.textContent = 'Mengirim...';
      return sb.rpc('os_pejabat_submit_eval', {
        p_token: evalToken,
        p_pejabat_name: pname,
        p_pejabat_jabatan: pjab,
        p_items: items
      });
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
      evalFormState.submitted = true;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function() {
      btn.disabled = false;
      btn.textContent = 'Kirim Penilaian';
      showFormAlert('Koneksi terganggu. Mohon periksa jaringan internet Anda lalu coba kirim kembali.');
    });
  };

  // ===== LIVE MONITORING KEHADIRAN PEJABAT (READ-ONLY) =====
  var activePejabatTab = 'monitor';
  var evalFormState = { ready: false, submitted: false, closedCode: '', closedMsg: '' };
  var liveMonData = null;

  function applyHeaderBrand(compName, logoUrl) {
    var compEl = document.getElementById('ev-company');
    var logoEl = document.getElementById('ev-logo');
    var initEl = document.getElementById('ev-initials');
    if (compEl && compName) compEl.textContent = compName;
    if (logoUrl && logoEl && initEl) {
      logoEl.src = logoUrl;
      logoEl.classList.remove('hidden');
      initEl.classList.add('hidden');
    } else if (initEl && compName) {
      initEl.textContent = getInitials(compName);
    }
  }

  function monitorStatusBadge(st) {
    var s = String(st || 'BELUM_ABSEN').toUpperCase();
    if (s === 'HADIR') {
      return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30 whitespace-nowrap">Hadir</span>';
    }
    if (s === 'TERLAMBAT') {
      return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30 whitespace-nowrap">Terlambat</span>';
    }
    if (s === 'DINAS_LUAR') {
      return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 text-[#0F2942] border border-blue-200 dark:bg-blue-500/15 dark:text-blue-200 dark:border-blue-500/30 whitespace-nowrap">Dinas Luar</span>';
    }
    if (s === 'IZIN' || s === 'SAKIT' || s === 'CUTI' || s === 'OFF' || s === 'LIBUR') {
      return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-purple-50 text-purple-700 border border-purple-200 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30 whitespace-nowrap">' + esc(s) + '</span>';
    }
    return '<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30 whitespace-nowrap">Belum Absen</span>';
  }

  function renderLiveMonitoring(d) {
    liveMonData = d;
    applyHeaderBrand(d.company_name, d.logo_url);

    var locEl = document.getElementById('ev-mon-loc-name');
    var dateEl = document.getElementById('ev-mon-date-label');
    var updEl = document.getElementById('ev-mon-updated');
    var alertEl = document.getElementById('ev-mon-alert');
    if (alertEl) alertEl.classList.add('hidden');
    if (locEl) locEl.textContent = (d.location_name || '-') + (d.location_kota ? (' — ' + d.location_kota) : '');
    if (dateEl) dateEl.textContent = 'Tanggal: ' + formatIndoDate(d.date);
    if (updEl) {
      var nowWib = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' });
      updEl.textContent = 'Diperbarui ' + nowWib + ' WIB';
    }

    var sum = d.summary || {};
    var total = sum.total_personel || 0;
    var hadir = (sum.hadir_tepat_waktu || 0) + (sum.terlambat || 0) + (sum.dinas_luar || 0);
    var lateDl = (sum.terlambat || 0) + (sum.dinas_luar || 0);
    var belumIzin = (sum.belum_absen || 0) + (sum.izin_sakit || 0);

    var elTotal = document.getElementById('ev-mon-total');
    var elHadir = document.getElementById('ev-mon-hadir');
    var elLateDl = document.getElementById('ev-mon-late-dl');
    var elBelumIzin = document.getElementById('ev-mon-belum-izin');
    if (elTotal) elTotal.textContent = total;
    if (elHadir) elHadir.textContent = hadir;
    if (elLateDl) elLateDl.textContent = lateDl;
    if (elBelumIzin) elBelumIzin.textContent = belumIzin;

    var recs = Array.isArray(d.records) ? d.records : [];
    var tbody = document.getElementById('ev-mon-body');
    if (!tbody) return;
    if (!recs.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="py-8 px-4 text-center text-xs text-slate-500 dark:text-slate-400">Belum ada personel aktif pada lokasi ini.</td></tr>';
      return;
    }

    tbody.innerHTML = recs.map(function(r) {
      var jamStr = (r.jam_masuk || '—') + (r.jam_pulang ? (' → ' + r.jam_pulang) : '');
      return '<tr class="hover:bg-[#F7F9FC] dark:hover:bg-slate-800/60 transition-colors">' +
        '<td class="py-3 px-4">' +
          '<div class="font-bold text-[#0F2942] dark:text-white">' + esc(r.nama || '-') + '</div>' +
          '<div class="text-xs text-slate-500 dark:text-slate-400">' + esc(r.jabatan || 'Tenaga OS') + '</div>' +
        '</td>' +
        '<td class="py-3 px-4 font-mono text-xs tabular-nums text-[#0F2942] dark:text-slate-200 whitespace-nowrap">' + esc(jamStr) + '</td>' +
        '<td class="py-3 px-4 whitespace-nowrap">' + monitorStatusBadge(r.status_kehadiran) + '</td>' +
        '<td class="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">' + esc(r.keterangan_singkat || '—') + '</td>' +
      '</tr>';
    }).join('');
  }

  window.loadLiveMonitoring = function(isManual) {
    if (!evalToken) return Promise.resolve(null);
    var btn = document.getElementById('ev-mon-refresh-btn');
    if (btn && isManual) { btn.disabled = true; btn.textContent = 'Memuat...'; }
    return sb.rpc('os_pejabat_get_live_monitoring', { p_token: evalToken }).then(function(res) {
      if (btn && isManual) { btn.disabled = false; btn.textContent = '↻ Muat Ulang'; }
      var d = res && res.data;
      if (res && !res.error && d && d.ok) {
        renderLiveMonitoring(d);
        return d;
      }
      if (isManual) {
        var alertEl = document.getElementById('ev-mon-alert');
        if (alertEl) {
          alertEl.textContent = (d && d.error) || (res && res.error && res.error.message) || 'Gagal memuat data monitoring.';
          alertEl.classList.remove('hidden');
        }
      }
      return null;
    }).catch(function() {
      if (btn && isManual) { btn.disabled = false; btn.textContent = '↻ Muat Ulang'; }
      return null;
    });
  };

  window.switchPejabatTab = function(tab) {
    activePejabatTab = tab === 'eval' ? 'eval' : 'monitor';
    var btnMon = document.getElementById('ev-tab-btn-monitor');
    var btnEval = document.getElementById('ev-tab-btn-eval');
    var activeCls = 'min-h-[44px] px-3 py-2 rounded-xl text-xs sm:text-sm font-bold bg-[#0F2942] dark:bg-[#1E3A5F] text-white transition-colors';
    var idleCls = 'min-h-[44px] px-3 py-2 rounded-xl text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors';
    if (btnMon) btnMon.className = activePejabatTab === 'monitor' ? activeCls : idleCls;
    if (btnEval) btnEval.className = activePejabatTab === 'eval' ? activeCls : idleCls;

    var monWrap = document.getElementById('ev-monitor-wrap');
    var formWrap = document.getElementById('ev-form-wrap');
    var stickyBar = document.getElementById('ev-sticky-bar');
    var closedNote = document.getElementById('ev-eval-closed-note');
    var okBox = document.getElementById('ev-success');

    if (activePejabatTab === 'monitor') {
      if (monWrap) monWrap.classList.remove('hidden');
      if (formWrap) formWrap.classList.add('hidden');
      if (stickyBar) stickyBar.classList.add('hidden');
      if (closedNote) closedNote.classList.add('hidden');
      if (okBox) okBox.classList.add('hidden');
    } else {
      if (monWrap) monWrap.classList.add('hidden');
      if (evalFormState.submitted) {
        if (okBox) okBox.classList.remove('hidden');
        if (formWrap) formWrap.classList.add('hidden');
        if (stickyBar) stickyBar.classList.add('hidden');
        if (closedNote) closedNote.classList.add('hidden');
      } else if (evalFormState.ready) {
        if (formWrap) formWrap.classList.remove('hidden');
        if (stickyBar) stickyBar.classList.remove('hidden');
        if (closedNote) closedNote.classList.add('hidden');
        if (okBox) okBox.classList.add('hidden');
      } else {
        if (formWrap) formWrap.classList.add('hidden');
        if (stickyBar) stickyBar.classList.add('hidden');
        if (okBox) okBox.classList.add('hidden');
        if (closedNote) {
          var tEl = document.getElementById('ev-closed-title');
          var mEl = document.getElementById('ev-closed-msg');
          if (tEl) tEl.textContent = evalFormState.closedCode === 'USED' ? 'Penilaian Sudah Selesai' : 'Form Penilaian Ditutup';
          if (mEl) mEl.textContent = evalFormState.closedMsg || 'Formulir penilaian untuk periode ini sudah tidak menerima kiriman baru.';
          closedNote.classList.remove('hidden');
        }
      }
    }
  };

  window.addEventListener('DOMContentLoaded', function() {
    initTheme();
    var params = new URLSearchParams(window.location.search);
    evalToken = (params.get('token') || '').trim();
    if (!evalToken) {
      showErrorState('INVALID', 'Tautan tidak menyertakan token penilaian. Pastikan Anda membuka tautan lengkap yang dikirim oleh HR.');
      return;
    }

    var pForm = sb.rpc('os_pejabat_get_form', { p_token: evalToken }).then(function(r) { return r; }, function(err) { return { error: err }; });
    var pMon = window.loadLiveMonitoring(false);

    Promise.all([pForm, pMon]).then(function(results) {
      var formRes = results[0];
      var monData = results[1];
      var formD = formRes && formRes.data;
      var formOk = !!(formRes && !formRes.error && formD && formD.ok);

      if (!formOk && !monData) {
        var errCode = (formD && formD.code) || 'INVALID';
        var errMsg = (formD && formD.message) || (formRes && formRes.error && formRes.error.message) || 'Tautan tidak valid atau sudah kedaluwarsa.';
        showErrorState(errCode, errMsg);
        return;
      }

      document.getElementById('ev-loading').classList.add('hidden');

      if (formOk) {
        evalFormState.ready = true;
        renderForm(formD);
      } else {
        evalFormState.ready = false;
        evalFormState.closedCode = (formD && formD.code) || 'CLOSED';
        evalFormState.closedMsg = (formD && formD.message) || 'Formulir penilaian untuk tautan ini sudah ditutup.';
      }

      if (monData) {
        var tabBar = document.getElementById('ev-tab-bar');
        if (tabBar) tabBar.classList.remove('hidden');
        window.switchPejabatTab('monitor');
      } else {
        // Fallback bila migrasi SQL monitoring belum dijalankan: tetap tampilkan form penilaian penuh
        window.switchPejabatTab('eval');
      }
    }).catch(function() {
      showErrorState('INVALID', 'Tidak dapat terhubung ke server. Periksa koneksi internet Anda lalu muat ulang halaman.');
    });
  });
})();
