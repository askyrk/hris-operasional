var empSession = null, currentGPS = null, gpsWatchId = null, lastGpsStatus = 'Mencari GPS', pendingType = null, pendingIsDL = false;
var publicAdminWa = '';
var activeFeatures = {};
var faceApiPromise = null;
var FACE_MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model/';
var clockStarted = false;
var empPortalBooted = false;

function scheduleBackgroundWork(fn, delayMs) {
  var d = delayMs || 0;
  if (typeof window.requestIdleCallback === 'function' && d === 0) {
    window.requestIdleCallback(function() { try { fn(); } catch (e) {} }, { timeout: 600 });
  } else {
    setTimeout(function() { try { fn(); } catch (e) {} }, d);
  }
}

function getTenantScopeKey() {
  var slugParam = (new URLSearchParams(window.location.search).get('c') || '').trim().toLowerCase();
  return slugParam || (window.location.hostname || '').toLowerCase();
}

function getEmpStorageKey() {
  return 'hris_emp_cred_' + getTenantScopeKey();
}

function getBrandCacheKey() {
  return 'hris_brand_cache_' + getTenantScopeKey();
}

function readCachedBranding() {
  try {
    var raw = localStorage.getItem(getBrandCacheKey());
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

function saveCachedBranding(b) {
  if (!b || typeof b !== 'object') return;
  try {
    var existing = readCachedBranding() || {};
    var next = {
      company_name: b.company_name || existing.company_name || '',
      primary_color: b.primary_color || existing.primary_color || '',
      logo_url: b.logo_url !== undefined ? b.logo_url : (existing.logo_url || ''),
      admin_wa: b.admin_wa !== undefined ? b.admin_wa : (existing.admin_wa || ''),
      slug: b.slug || existing.slug || ''
    };
    localStorage.setItem(getBrandCacheKey(), JSON.stringify(next));
  } catch (e) {}
}

function clearSavedSessionFlash() {
  document.documentElement.classList.remove('has-saved-session', 'emp-ready');
}

function initEmpPortal() {
  if (empPortalBooted) return;
  empPortalBooted = true;
  // Redirect otomatis jika ada bookmark lama ke #admin
  if (window.location.hash === '#admin') {
    window.location.replace('/admin.html' + window.location.search);
    return;
  }
  detectTenant();
  var today = getTodayWIB();
  var reqTgl = document.getElementById('req-tgl');
  var reqTglEnd = document.getElementById('req-tgl-end');
  if (reqTgl) reqTgl.value = today;
  if (reqTglEnd) reqTglEnd.value = today;
  var adminLink = document.getElementById('link-to-hr');
  if (adminLink && window.location.search) adminLink.href = '/admin.html' + window.location.search;

  // Stale-While-Revalidate: terapkan branding cache seketika (0ms wait) sebelum network selesai
  var cachedBrand = readCachedBranding();
  if (cachedBrand) applyBranding(cachedBrand);

  // Jalankan validasi sesi & refresh branding secara paralel tanpa saling memblokir
  Promise.all([
    loadBranding(),
    checkExistingEmpSession()
  ]).catch(function() {});
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initEmpPortal);
} else {
  initEmpPortal();
}

function hasFeature(key) { return !!(activeFeatures && activeFeatures[key] === true); }
function toggleBox(id) { document.getElementById(id).classList.toggle('hidden'); }
function showLoginErr(msg) { var el = document.getElementById('login-msg'); el.textContent = msg; el.classList.remove('hidden'); }

function showOverlay(mode, title, sub) {
  var isOk = (mode === 'success');
  document.getElementById('ov-spin').classList.toggle('hidden', isOk);
  document.getElementById('ov-check').classList.toggle('hidden', !isOk);
  document.getElementById('ov-btn').classList.toggle('hidden', !isOk);
  document.getElementById('ov-title').textContent = title;
  document.getElementById('ov-title').style.color = isOk ? 'var(--green)' : 'var(--text)';
  document.getElementById('ov-sub').textContent = sub;
  document.getElementById('emp-overlay').classList.remove('hidden');
}
function hideOverlay() {
  document.getElementById('emp-overlay').classList.add('hidden');
  if (typeof window.onKorlapOverlayClosed === 'function') window.onKorlapOverlayClosed();
}

function applyBranding(b) {
  if (!b) return;
  if (b.primary_color) {
    document.documentElement.style.setProperty('--primary', b.primary_color);
    var metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', b.primary_color);
  }
  var compName = b.company_name || 'PORTAL PRESENSI';
  document.title = 'Presensi — ' + compName;
  ['login-company', 'emp-company', 'splash-company'].forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.textContent = compName;
  });

  var logoUrl = (b.logo_url || '').trim();
  ['login-logo', 'emp-logo', 'splash-logo'].forEach(function(id) {
    var img = document.getElementById(id);
    if (!img) return;
    if (logoUrl) { img.src = logoUrl; img.classList.remove('hidden'); }
    else { img.classList.add('hidden'); }
  });

  if (b.admin_wa !== undefined) {
    publicAdminWa = formatWaNumber(b.admin_wa);
    var helpWa = document.getElementById('login-help-wa');
    if (helpWa) helpWa.classList.toggle('hidden', publicAdminWa.length < 9);
  }
}

function loadBranding() {
  return sb.rpc('hris_get_public_branding', {
    p_slug: tenantContext.slug,
    p_domain: tenantContext.domain
  }).then(function(r) {
    if (r.data && r.data.ok) {
      if (!tenantContext.slug && r.data.slug) tenantContext.slug = r.data.slug;
      saveCachedBranding(r.data);
      applyBranding(r.data);
      if (r.data.status !== 'ACTIVE') {
        clearSavedSessionFlash();
        showLoginErr('Portal perusahaan ini sedang dinonaktifkan.');
      }
    }
  }).catch(function() {});
}

function checkExistingEmpSession() {
  var saved = null;
  try {
    saved = localStorage.getItem(getEmpStorageKey()) || localStorage.getItem('hris_emp_cred');
  } catch (e) {}
  if (saved) {
    try {
      var c = JSON.parse(saved);
      if (c && c.nik && c.pin) return callEmpLogin(c.nik, c.pin, true);
    } catch (e) {}
  }
  clearSavedSessionFlash();
  return Promise.resolve();
}

function openLoginHelpWa(e) {
  e.preventDefault();
  if (!publicAdminWa) return;
  var msg = 'Halo Admin, saya butuh bantuan untuk masuk ke aplikasi Presensi (lupa PIN / kendala login).';
  window.open('https://wa.me/' + publicAdminWa + '?text=' + encodeURIComponent(msg), '_blank');
}

// ===== FACE RECOGNITION LAZY LOADER (0.25 DETEKSI / 0.55 KECOCOKAN) =====
function isSlowOrSaveDataNetwork() {
  var conn = (typeof navigator !== 'undefined' && (navigator.connection || navigator.mozConnection || navigator.webkitConnection)) || null;
  if (!conn) return false;
  if (conn.saveData === true) return true;
  var et = String(conn.effectiveType || '').toLowerCase();
  return et === 'slow-2g' || et === '2g';
}

function ensureFaceModels() {
  if (faceApiPromise) return faceApiPromise;
  faceApiPromise = new Promise(function(resolve, reject) {
    function loadModels() {
      Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODEL_URL),
        faceapi.nets.faceLandmark68TinyNet.loadFromUri(FACE_MODEL_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(FACE_MODEL_URL)
      ]).then(function() { resolve(true); }).catch(reject);
    }
    if (window.faceapi) { loadModels(); return; }
    var s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api/dist/face-api.js';
    s.async = true;
    s.onload = loadModels;
    s.onerror = function() { reject(new Error('Gagal memuat face-api')); };
    document.head.appendChild(s);
  }).catch(function(err) {
    faceApiPromise = null;
    throw err;
  });
  return faceApiPromise;
}

function verifyFaceOnCanvas(canvas) {
  var emp = empSession && empSession.data && empSession.data.employee;
  if (!hasFeature('people_face_rec') || !emp || emp.face_rec_enabled === false) {
    return Promise.resolve({ status: 'DISABLED', distance: null, newDescriptor: null });
  }
  var timeoutP = new Promise(function(resolve) {
    setTimeout(function() { resolve({ status: 'TIMEOUT', distance: null, newDescriptor: null }); }, 10000);
  });
  var detectP = ensureFaceModels().then(function() {
    var opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.25 });
    return faceapi.detectSingleFace(canvas, opts).withFaceLandmarks(true).withFaceDescriptor();
  }).then(function(det) {
    if (!det || !det.descriptor) return { status: 'NO_FACE', distance: null, newDescriptor: null };
    var arr = (Array.from ? Array.from(det.descriptor) : Array.prototype.slice.call(det.descriptor)).map(function(n) {
      return Math.round(n * 10000) / 10000;
    });
    var savedDesc = emp.face_descriptor;
    if (typeof savedDesc === 'string') {
      try { savedDesc = JSON.parse(savedDesc); } catch (e) { savedDesc = null; }
    }
    if (!savedDesc || !Array.isArray(savedDesc) || savedDesc.length !== 128) {
      return { status: 'ENROLLED', distance: 0, newDescriptor: arr };
    }
    var dist = faceapi.euclideanDistance(det.descriptor, new Float32Array(savedDesc));
    dist = Math.round(dist * 1000) / 1000;
    return { status: (dist < 0.55 ? 'VERIFIED' : 'MISMATCH'), distance: dist, newDescriptor: null };
  }).catch(function() {
    return { status: 'TIMEOUT', distance: null, newDescriptor: null };
  });
  return Promise.race([detectP, timeoutP]);
}

// ===== WATERMARK FOTO =====
function drawWatermarkOnCanvas(canvas, nama, locLabel, tipe) {
  var ctx = canvas.getContext('2d');
  var w = canvas.width, h = canvas.height;
  var barH = Math.max(66, Math.round(h * 0.13));
  ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
  ctx.fillRect(0, h - barH, w, barH);

  var now = new Date();
  var tgl = now.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' });
  var jam = now.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit' }) + ' WIB';
  var fs = Math.max(12, Math.round(w * 0.026));
  ctx.fillStyle = '#FFFFFF';
  ctx.textBaseline = 'top';
  var padX = 12, startY = h - barH + Math.round((barH - (fs * 3.5)) / 2);

  ctx.font = 'bold ' + fs + 'px Arial, sans-serif';
  ctx.fillText(String(nama || '-').toUpperCase() + '  [' + tipe + ']', padX, startY);
  ctx.font = Math.round(fs * 0.92) + 'px Arial, sans-serif';
  ctx.fillText(tgl + ' • ' + jam, padX, startY + Math.round(fs * 1.25));
  ctx.fillStyle = '#FDE68A';
  ctx.fillText(String(locLabel || '-'), padX, startY + Math.round(fs * 2.4));
}

// ===== LOGIN & PORTAL KARYAWAN =====
function handleEmpLogin(e) {
  e.preventDefault();
  document.getElementById('login-msg').classList.add('hidden');
  callEmpLogin(document.getElementById('emp-nik').value.trim(), document.getElementById('emp-pin').value.trim(), false);
}

function callEmpLogin(nik, pin, silent) {
  var btn = document.getElementById('btn-emp-login');
  if (!silent && btn) { btn.disabled = true; btn.textContent = 'Memeriksa...'; }
  return sb.rpc('hris_emp_login', {
    p_nik: nik, p_pin: pin,
    p_company_slug: tenantContext.slug,
    p_domain: tenantContext.domain
  }).then(function(res) {
    if (!silent && btn) { btn.disabled = false; btn.textContent = 'MASUK'; }
    var d = res.data;
    if (res.error) {
      if (silent) {
        clearSavedSessionFlash();
        var nikInp = document.getElementById('emp-nik');
        if (nikInp && !nikInp.value) nikInp.value = nik;
        showLoginErr('Koneksi bermasalah saat memulihkan sesi. Periksa sinyal lalu tekan MASUK.');
      } else {
        showLoginErr('Gagal terhubung ke server. Periksa koneksi internet Anda.');
      }
      return;
    }
    if (!d || !d.ok) {
      if (silent) {
        try {
          localStorage.removeItem(getEmpStorageKey());
          localStorage.removeItem('hris_emp_cred');
        } catch (e) {}
        clearSavedSessionFlash();
        showLoginErr((d && d.message) ? d.message : 'Sesi berakhir. Silakan masuk kembali dengan NIK dan PIN Anda.');
      } else {
        showLoginErr(d && d.message ? d.message : 'NIK atau PIN salah.');
      }
      return;
    }
    if (d.company && d.company.slug) tenantContext.slug = d.company.slug;
    activeFeatures = d.features || {};
    try { localStorage.setItem(getEmpStorageKey(), JSON.stringify({ nik: nik, pin: pin })); } catch (e) {}
    empSession = { data: d, nik: nik, pin: pin };
    if (d.settings) {
      saveCachedBranding(d.settings);
      applyBranding(d.settings);
    }

    // 1. PRIORITAS UTAMA: segera tampilkan layar presensi inti (Jam, Nama, Lokasi, Status Shift, GPS, Tombol Presensi)
    document.documentElement.classList.add('emp-ready');
    document.documentElement.classList.remove('has-saved-session');
    document.getElementById('view-login').classList.add('hidden');
    document.getElementById('view-emp').classList.remove('hidden');
    document.getElementById('emp-name').textContent = d.employee.nama_lengkap;

    var locs = d.allowed_locations || [];
    if (hasFeature('people_multi_lokasi') && d.employee.allow_all_locations) {
      document.getElementById('emp-loc-label').textContent = 'Penempatan: Semua Lokasi Kantor (Rolling)';
    } else if (d.location) {
      var extraCount = hasFeature('people_multi_lokasi') ? Math.max(0, locs.length - 1) : 0;
      document.getElementById('emp-loc-label').textContent = 'Penempatan: ' + d.location.nama_lokasi + ' (' + d.location.kota + ')' + (extraCount > 0 ? ' + ' + extraCount + ' lokasi lain' : '');
    } else {
      document.getElementById('emp-loc-label').textContent = 'Penempatan: Belum diatur HR';
    }

    document.getElementById('btn-menu-req').classList.toggle('hidden', !hasFeature('people_pengajuan'));
    if (!hasFeature('people_pengajuan')) {
      document.getElementById('box-req-form').classList.add('hidden');
      document.getElementById('box-req-hist').classList.add('hidden');
    }

    var wa = formatWaNumber(d.settings && d.settings.admin_wa);
    document.getElementById('btn-wa-admin').classList.toggle('hidden', wa.length < 9);

    updateEmpButtons();
    startClock();
    startLiveGPS();

    // 2. LATAR BELAKANG (NON-BLOCKING): riwayat presensi, pengajuan, modul Evaluasi V2, & warm-up face-api
    scheduleBackgroundWork(function() {
      renderEmpHistory(d.recent_attendance || []);
      if (hasFeature('people_pengajuan')) renderEmpReqHistory(d.recent_requests || []);
    }, 0);

    scheduleBackgroundWork(function() {
      maybeLoadKorlapEval(empSession);
    }, 120);

    if (hasFeature('people_face_rec') && d.employee.face_rec_enabled !== false && !isSlowOrSaveDataNetwork()) {
      scheduleBackgroundWork(function() { ensureFaceModels().catch(function() {}); }, 2200);
    }
  }).catch(function() {
    if (!silent && btn) { btn.disabled = false; btn.textContent = 'MASUK'; }
    if (silent) {
      clearSavedSessionFlash();
      var nikInp = document.getElementById('emp-nik');
      if (nikInp && !nikInp.value) nikInp.value = nik;
      showLoginErr('Koneksi terganggu saat memulihkan sesi. Periksa sinyal lalu tekan MASUK.');
    } else {
      showLoginErr('Koneksi terganggu. Mohon periksa jaringan internet Anda.');
    }
  });
}

var korlapEvalScriptPromise = null;

function requestKorlapEvalScript(retry) {
  return new Promise(function(resolve, reject) {
    var script = document.createElement('script');
    script.src = '/js/emp-eval.js?v=20261216-audit' + (retry ? '&retry=1' : '');
    script.async = true;
    function failed() {
      script.remove();
      reject(new Error('Modul evaluasi belum tersedia.'));
    }
    script.onerror = failed;
    script.onload = function() {
      if (typeof window.initEmpEval === 'function' &&
          typeof window.onKorlapClockOutSuccess === 'function' &&
          typeof window.onKorlapOverlayClosed === 'function') resolve();
      else failed();
    };
    document.head.appendChild(script);
  });
}

function loadKorlapEvalScript(session, opts) {
  if (!korlapEvalScriptPromise) {
    korlapEvalScriptPromise = requestKorlapEvalScript(false).catch(async function() {
      await new Promise(function(resolve) { setTimeout(resolve, 1000); });
      return requestKorlapEvalScript(true);
    }).catch(function(err) {
      korlapEvalScriptPromise = null;
      throw err;
    });
  }
  // Login ulang otomatis setelah presensi dapat mengganti objek sesi.
  return korlapEvalScriptPromise.then(function() {
    if (!empSession || empSession.nik !== session.nik || empSession.pin !== session.pin) return;
    window.initEmpEval(empSession, opts);
    if (opts.clockOut) {
      window.onKorlapClockOutSuccess();
      if (document.getElementById('emp-overlay').classList.contains('hidden')) {
        window.onKorlapOverlayClosed();
      }
    }
  }).catch(function() {
    // Gangguan modul opsional tidak boleh membatalkan presensi.
    console.warn('Evaluasi belum tersedia. Coba muat ulang halaman saat koneksi stabil.');
  });
}

function maybeLoadKorlapEval(session) {
  var emp = session && session.data && session.data.employee;
  if (!emp) return;
  var rpcArgs = {
    p_nik: session.nik, p_pin: session.pin,
    p_company_slug: tenantContext.slug, p_domain: tenantContext.domain
  };
  if (emp.is_korlap === true) {
    loadKorlapEvalScript(session, { loadKorlap: true, loadMember: true });
    return;
  }
  if (emp.is_korlap === false) {
    sb.rpc('os_member_get_korlap_tasks', rpcArgs).then(function(r) {
      var d = r.data;
      if (d && d.ok && d.has_korlap && d.periods && d.periods.length > 0) {
        loadKorlapEvalScript(session, { memberData: d });
      }
    }).catch(function() {});
    return;
  }
  Promise.all([
    sb.rpc('os_korlap_get_tasks', rpcArgs),
    sb.rpc('os_member_get_korlap_tasks', rpcArgs)
  ]).then(function(res) {
    var kd = res[0] && res[0].data;
    var md = res[1] && res[1].data;
    var isK = !!(kd && kd.ok && kd.is_korlap === true);
    if (kd && kd.ok) emp.is_korlap = isK;
    var hasFb = !!(md && md.ok && md.has_korlap && md.periods && md.periods.length > 0);
    if (isK || hasFb) {
      loadKorlapEvalScript(session, {
        korlapData: isK ? kd : null,
        memberData: hasFb ? md : null
      });
    }
  }).catch(function() {});
}

function openWaAdmin() {
  var wa = formatWaNumber(empSession && empSession.data && empSession.data.settings && empSession.data.settings.admin_wa);
  if (!wa) return;
  var emp = empSession.data.employee || {};
  var loc = empSession.data.location ? (empSession.data.location.nama_lokasi + ' (' + empSession.data.location.kota + ')') : 'Belum diatur';
  var msg = 'Halo Admin, saya ' + (emp.nama_lengkap || '-') + ' (NIK: ' + (emp.nik_ktp || emp.nik_karyawan || '-') + ') di penempatan ' + loc + ' mengalami kendala presensi.\nStatus GPS: ' + lastGpsStatus + '.\nMohon bantuannya.';
  window.open('https://wa.me/' + wa + '?text=' + encodeURIComponent(msg), '_blank');
}

function badgeStatus(st) {
  if (st === 'AKTIF' || st === 'HADIR' || st === 'DISETUJUI') return '<span class="badge b-green">' + escapeHtml(st) + '</span>';
  if (st === 'DINAS_LUAR') return '<span class="badge b-blue">DINAS LUAR</span>';
  if (st === 'CUTI') return '<span class="badge b-teal">CUTI</span>';
  if (st === 'IZIN' || st === 'PENDING') return '<span class="badge b-orange">' + escapeHtml(st) + '</span>';
  if (st === 'SAKIT') return '<span class="badge b-purple">SAKIT</span>';
  if (st === 'DITOLAK') return '<span class="badge b-red">' + escapeHtml(st) + '</span>';
  return '<span class="badge b-gray">' + escapeHtml(st) + '</span>';
}

function formatPulangCell(a, isShift24) {
  if (isNonWorkStatus(a.status)) return '-';
  if (a.jam_pulang) {
    if (!a.jam_masuk) return formatTimeWIB(a.jam_pulang);
    return formatTimeWIB(a.jam_pulang) + (getDateWIB(a.jam_pulang) !== getDateWIB(a.jam_masuk) ? ' (+1 hr)' : '');
  }
  if (isLupaPulang(a, isShift24)) return '<span class="badge b-red">LUPA PULANG</span>';
  return '<span style="color:var(--muted)">Sedang kerja</span>';
}

function renderEmpHistory(list) {
  var el = document.getElementById('emp-hist-list');
  if (!list || !list.length) { el.innerHTML = '<div style="color:var(--muted);font-size:13px;">Belum ada riwayat presensi 14 hari terakhir.</div>'; return; }
  var is24 = !!(empSession && empSession.data && empSession.data.employee && empSession.data.employee.is_shift_24h);
  var html = '';
  list.forEach(function(a) {
    var st = (a.status === 'TERLAMBAT') ? 'HADIR' : a.status;
    var jamInfo = isNonWorkStatus(st)
      ? '<small style="color:var(--muted)">Tidak hadir (' + escapeHtml(st) + ')</small>'
      : '<small style="color:var(--muted)">Masuk: <b>' + formatTimeWIB(a.jam_masuk) + '</b> | Pulang: <b>' + formatPulangCell(a, is24) + '</b></small>';
    html += '<div class="list-row"><div><strong>' + escapeHtml(a.tanggal) + '</strong><br>' + jamInfo + '</div>' + badgeStatus(st) + '</div>';
  });
  el.innerHTML = html;
}

function submitChangePin(e) {
  e.preventDefault();
  var oldP = document.getElementById('pin-old').value.trim();
  var newP = document.getElementById('pin-new').value.trim();
  var confP = document.getElementById('pin-conf').value.trim();
  if (newP !== confP) { showEmpMsg('Konfirmasi PIN baru tidak sama.', false); return; }
  if (!/^[0-9]{6}$/.test(newP)) { showEmpMsg('PIN baru wajib tepat 6 angka.', false); return; }

  var btn = document.getElementById('btn-pin-save');
  btn.disabled = true; btn.textContent = 'Menyimpan...';
  sb.rpc('hris_emp_change_pin', {
    p_nik: empSession.nik, p_old_pin: oldP, p_new_pin: newP,
    p_company_slug: tenantContext.slug, p_domain: tenantContext.domain
  }).then(function(res) {
    btn.disabled = false; btn.textContent = 'SIMPAN PIN BARU';
    if (res.error || !res.data || !res.data.ok) { showEmpMsg(res.data ? res.data.message : 'Gagal ganti PIN.', false); return; }
    empSession.pin = newP;
    localStorage.setItem(getEmpStorageKey(), JSON.stringify({ nik: empSession.nik, pin: newP }));
    e.target.reset();
    document.getElementById('box-pin-form').classList.add('hidden');
    showEmpMsg('PIN berhasil diganti! Gunakan PIN baru untuk login berikutnya.', true);
  });
}

function updateEmpButtons() {
  var active = empSession.data.active_shift;
  var doneCount = empSession.data.today_done || 0;
  var banner = document.getElementById('shift-banner');
  if (active) {
    banner.className = 'shift-banner shift-active';
    document.getElementById('shift-title').textContent = 'Sedang Bekerja (Masuk: ' + formatTimeWIB(active.jam_masuk) + ')';
    document.getElementById('shift-sub').textContent = 'Tekan PRESENSI PULANG saat selesai bertugas';
  } else {
    banner.className = 'shift-banner';
    document.getElementById('shift-title').textContent = 'Siap Presensi Masuk';
    document.getElementById('shift-sub').textContent = doneCount > 0 ? ('Sudah selesai ' + doneCount + ' shift hari ini (Bisa masuk shift berikutnya)') : 'Belum ada shift berjalan';
  }

  var isOutside = currentGPS && !currentGPS.inRadius;
  var allowDL = hasFeature('people_dinas_luar');
  document.getElementById('box-normal').classList.toggle('hidden', !!isOutside);
  document.getElementById('box-dinas-luar').classList.toggle('hidden', !(isOutside && allowDL));
  document.getElementById('btn-masuk').classList.toggle('hidden', !!active);
  document.getElementById('btn-pulang').classList.toggle('hidden', !active);
  document.getElementById('btn-dl-masuk').classList.toggle('hidden', !!active);
  document.getElementById('btn-dl-pulang').classList.toggle('hidden', !active);

  var noGps = !currentGPS;
  ['btn-masuk', 'btn-pulang', 'btn-dl-masuk', 'btn-dl-pulang'].forEach(function(id) { document.getElementById(id).disabled = noGps || attendanceSubmitting; });
  document.getElementById('sub-masuk').textContent = noGps ? 'Aktifkan GPS di atas terlebih dahulu' : 'Tekan untuk foto selfie & mulai kerja';
  document.getElementById('sub-pulang').textContent = noGps ? 'Aktifkan GPS di atas terlebih dahulu' : 'Tekan untuk foto selfie & selesai kerja';
}

var empReqAccOpen = false;
var empReqLastList = [];

function selectReqJenis(val) {
  var inp = document.getElementById('req-jenis');
  if (inp) inp.value = val || '';
  var grid = document.getElementById('req-jenis-grid');
  if (grid) {
    grid.classList.remove('req-grid-err');
    grid.querySelectorAll('.req-opt-btn').forEach(function(btn) {
      var active = !!val && btn.getAttribute('data-req-jenis') === val;
      btn.classList.toggle('selected', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }
  var errEl = document.getElementById('req-jenis-err');
  if (errEl && val) errEl.classList.add('hidden');
  onReqJenisChange();
}

function onReqJenisChange() {
  var j = (document.getElementById('req-jenis') && document.getElementById('req-jenis').value) || '';
  var needJam = (j === 'LUPA_MASUK' || j === 'LUPA_PULANG');
  document.getElementById('req-jam-wrap').classList.toggle('hidden', !needJam);
  document.getElementById('req-tgl-end-wrap').classList.toggle('hidden', needJam);
  document.getElementById('req-tgl-label').textContent = needJam ? 'Tanggal' : 'Dari Tanggal';
  if (needJam) document.getElementById('req-jam').value = (j === 'LUPA_PULANG') ? '17:00' : '08:00';
}

function syncReqEndDate() {
  var s = document.getElementById('req-tgl').value;
  var eEl = document.getElementById('req-tgl-end');
  if (s && (!eEl.value || eEl.value < s)) eEl.value = s;
}

function syncEmpReqAccordionUI() {
  var list = empReqLastList || [];
  var pendingList = list.filter(function(r) { return r.status === 'PENDING'; });
  var bodyEl = document.getElementById('emp-req-body');
  var peekEl = document.getElementById('emp-req-peek');
  var lblEl = document.getElementById('emp-req-acc-lbl');
  var btnEl = document.getElementById('btn-req-acc-toggle');
  if (!bodyEl || !peekEl || !lblEl) return;

  bodyEl.classList.toggle('hidden', !empReqAccOpen);
  lblEl.textContent = empReqAccOpen ? 'Tutup ▴' : 'Lihat ▾';
  if (btnEl) btnEl.setAttribute('aria-expanded', empReqAccOpen ? 'true' : 'false');

  // Smart Peek: saat tertutup & ada pengajuan MENUNGGU, tampilkan 1 baris ringkas agar status aktif langsung terlihat
  if (!empReqAccOpen && pendingList.length > 0) {
    var top = pendingList[0];
    var tglTxt = formatDateRange(top.tanggal, top.tanggal_selesai);
    var extra = pendingList.length > 1 ? (' <span style="color:var(--muted);font-weight:600;">(+' + (pendingList.length - 1) + ' menunggu lagi)</span>') : '';
    peekEl.innerHTML =
      '<div class="acc-peek-row">' +
        '<div><strong>' + escapeHtml(String(top.jenis || '').replace('_', ' ')) + '</strong> (' + escapeHtml(tglTxt) + ')' + extra + '</div>' +
        '<span class="badge b-orange">MENUNGGU</span>' +
      '</div>';
    peekEl.classList.remove('hidden');
  } else {
    peekEl.classList.add('hidden');
  }
}

function toggleEmpReqAccordion() {
  empReqAccOpen = !empReqAccOpen;
  syncEmpReqAccordionUI();
}

function renderEmpReqHistory(list) {
  var box = document.getElementById('box-req-hist');
  empReqLastList = list || [];
  if (!empReqLastList.length) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');

  var pendingCount = empReqLastList.filter(function(r) { return r.status === 'PENDING'; }).length;
  var countEl = document.getElementById('emp-req-count');
  if (countEl) {
    countEl.textContent = pendingCount > 0
      ? (empReqLastList.length + ' • ' + pendingCount + ' Menunggu')
      : String(empReqLastList.length);
  }

  var html = '';
  empReqLastList.forEach(function(r) {
    var stB = r.status === 'DISETUJUI' ? 'b-green' : (r.status === 'DITOLAK' ? 'b-red' : 'b-orange');
    var tglTxt = formatDateRange(r.tanggal, r.tanggal_selesai);
    html += '<div class="list-row"><div><strong>' + escapeHtml(String(r.jenis || '').replace('_', ' ')) + '</strong> (' + escapeHtml(tglTxt) + ')<br><small style="color:var(--muted)">' + escapeHtml(r.alasan) + '</small></div><span class="badge ' + stB + '">' + (r.status === 'PENDING' ? 'MENUNGGU' : escapeHtml(r.status)) + '</span></div>';
  });
  document.getElementById('emp-req-list').innerHTML = html;
  syncEmpReqAccordionUI();
}

function submitEmpRequest(e) {
  e.preventDefault();
  if (!hasFeature('people_pengajuan')) { showEmpMsg('Fitur pengajuan tidak aktif.', false); return; }
  var btn = document.getElementById('btn-req-send');
  var jenis = (document.getElementById('req-jenis').value || '').trim();
  if (!jenis) {
    var grid = document.getElementById('req-jenis-grid');
    var errEl = document.getElementById('req-jenis-err');
    if (grid) {
      grid.classList.add('req-grid-err');
      if (typeof grid.scrollIntoView === 'function') grid.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (errEl) errEl.classList.remove('hidden');
    showEmpMsg('Silakan pilih dulu jenis pengajuan di atas (Sakit, Izin, atau Cuti).', false);
    return;
  }

  var tgl = document.getElementById('req-tgl').value;
  var isMulti = isNonWorkStatus(jenis);
  var tglEnd = isMulti ? (document.getElementById('req-tgl-end').value || tgl) : tgl;
  if (isMulti && tglEnd < tgl) { showEmpMsg('Tanggal selesai tidak boleh lebih awal dari tanggal mulai.', false); return; }
  var jam = (jenis === 'LUPA_MASUK' || jenis === 'LUPA_PULANG') ? document.getElementById('req-jam').value : '';
  var alasan = document.getElementById('req-alasan').value.trim();
  var fileInp = document.getElementById('req-foto');

  btn.disabled = true; btn.textContent = 'Mengirim...';
  function sendRpc(fotoUrl) {
    sb.rpc('hris_emp_submit_request', {
      p_nik: empSession.nik, p_pin: empSession.pin, p_jenis: jenis,
      p_tanggal: tgl, p_tanggal_selesai: tglEnd,
      p_jam: jam, p_alasan: alasan, p_foto_url: fotoUrl,
      p_company_slug: tenantContext.slug, p_domain: tenantContext.domain
    }).then(function(res) {
      btn.disabled = false; btn.textContent = 'KIRIM PENGAJUAN';
      if (res.error || !res.data || !res.data.ok) { showEmpMsg(res.data ? res.data.message : 'Gagal kirim pengajuan.', false); return; }
      e.target.reset();
      selectReqJenis('');
      var today = getTodayWIB();
      document.getElementById('req-tgl').value = today;
      document.getElementById('req-tgl-end').value = today;
      document.getElementById('box-req-form').classList.add('hidden');
      showEmpMsg('Pengajuan terkirim ke HR! Tunggu persetujuan.', true);
      callEmpLogin(empSession.nik, empSession.pin, true);
    });
  }

  var webhook = empSession.data.settings ? empSession.data.settings.drive_webhook_url : '';
  var secret = empSession.data.settings ? empSession.data.settings.drive_secret : '';
  var hasGas = !!(webhook && webhook.indexOf('script.google.com') !== -1);
  var provider = (typeof window.hrisGetActiveStorageProvider === 'function')
    ? window.hrisGetActiveStorageProvider(activeFeatures, empSession.data.settings)
    : 'google_apps_script';
  var hasFile = !!(fileInp.files && fileInp.files[0]);

  if (hasFile && (provider === 'cloudflare_r2' || hasGas)) {
    if (typeof window.hrisUploadPhoto === 'function') {
      window.hrisUploadPhoto({
        file: fileInp.files[0],
        category: 'pengajuan',
        companySlug: (typeof window.hrisResolveCompanySlug === 'function') ? window.hrisResolveCompanySlug(tenantContext.slug) : tenantContext.slug,
        provider: provider,
        fallbackGas: hasGas ? {
          webhook: webhook,
          secret: secret,
          lokasi: 'IZIN_SAKIT',
          tipe: 'MASUK',
          namaKaryawan: empSession.data.employee.nama_lengkap + '_' + jenis
        } : null
      }).then(function(upRes) {
        sendRpc((upRes && upRes.url) ? upRes.url : '');
      }).catch(function() {
        sendRpc('');
      });
    } else if (hasGas) {
      fileToCanvas(fileInp.files[0]).then(function(canvas) {
        var base64 = canvas.toDataURL('image/jpeg', 0.65);
        uploadDrive(webhook, { secret: secret, lokasi: 'IZIN_SAKIT', tipe: 'MASUK', namaKaryawan: empSession.data.employee.nama_lengkap + '_' + jenis, imageBase64: base64 }, 1, function(err, url) { sendRpc(err ? '' : url); });
      }).catch(function() {
        btn.disabled = false;
        btn.textContent = 'KIRIM PENGAJUAN';
        showEmpMsg('Foto tidak dapat dibaca. Pilih foto lain.', false);
      });
    } else {
      sendRpc('');
    }
  } else sendRpc('');
}

function startClock() {
  if (clockStarted) return;
  clockStarted = true;
  function tick() {
    var n = new Date();
    document.getElementById('emp-clock').textContent = n.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    document.getElementById('emp-date').textContent = n.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }
  tick(); setInterval(tick, 1000);
}

// ===== GPS =====
function calcDistance(lat1, lon1, lat2, lon2) {
  var R = 6371000, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function handleGpsSuccess(pos) {
  var box = document.getElementById('gps-box'), title = document.getElementById('gps-title'), desc = document.getElementById('gps-desc');
  var locs = (empSession && empSession.data && empSession.data.allowed_locations) ? empSession.data.allowed_locations : [];
  if (!locs.length && empSession && empSession.data && empSession.data.location) locs = [empSession.data.location];

  var matched = null, minJarak = 0, bestMatchJarak = Infinity;
  if (locs.length) {
    minJarak = Infinity;
    locs.forEach(function(l) {
      var d = calcDistance(pos.coords.latitude, pos.coords.longitude, l.latitude, l.longitude);
      if (d < minJarak) minJarak = d;
      if (d <= l.radius_meter && d < bestMatchJarak) { bestMatchJarak = d; matched = l; }
    });
  }

  var inRad = !locs.length || !!matched;
  var finalJarak = matched ? bestMatchJarak : (minJarak === Infinity ? 0 : minJarak);
  currentGPS = { lat: pos.coords.latitude, lng: pos.coords.longitude, jarak: finalJarak, inRadius: inRad, matchedLoc: matched };

  if (inRad) {
    lastGpsStatus = matched ? ('Di dalam area ' + matched.nama_lokasi) : 'GPS aktif';
    box.className = 'gps-box gps-ok';
    title.textContent = 'Di Dalam Area Tugas (Siap Presensi)';
    desc.textContent = matched ? ('Lokasi terverifikasi: ' + matched.nama_lokasi + ' (' + matched.kota + ')') : 'Lokasi GPS terverifikasi.';
  } else {
    lastGpsStatus = 'Di luar area tugas';
    box.className = 'gps-box gps-err';
    title.textContent = 'Di Luar Area Tugas';
    desc.textContent = hasFeature('people_dinas_luar')
      ? 'Presensi kantor tidak tersedia. Gunakan MENU DINAS LUAR di bawah.'
      : 'Anda berada di luar area tugas. Harap masuk ke area kantor untuk presensi.';
  }
  updateEmpButtons();
}

function handleGpsError() {
  var box = document.getElementById('gps-box'), title = document.getElementById('gps-title'), desc = document.getElementById('gps-desc');
  currentGPS = null;
  lastGpsStatus = 'GPS gagal terbaca / belum diizinkan';
  box.className = 'gps-box gps-err';
  title.textContent = 'GPS Gagal Terbaca';
  desc.textContent = 'Nyalakan GPS HP dan izinkan browser mengakses lokasi, lalu tekan tombol di bawah.';
  updateEmpButtons();
}

function startLiveGPS() {
  if (!navigator.geolocation) { handleGpsError(); return; }
  if (gpsWatchId !== null) return;
  gpsWatchId = navigator.geolocation.watchPosition(handleGpsSuccess, handleGpsError, {
    enableHighAccuracy: true, maximumAge: 5000, timeout: 15000
  });
}

function refreshGPS() {
  var box = document.getElementById('gps-box'), title = document.getElementById('gps-title'), desc = document.getElementById('gps-desc');
  if (gpsWatchId !== null) { navigator.geolocation.clearWatch(gpsWatchId); gpsWatchId = null; }
  currentGPS = null;
  lastGpsStatus = 'Sedang mencari GPS';
  box.className = 'gps-box'; title.textContent = 'Mencari titik GPS...'; desc.textContent = 'Mohon tunggu sebentar.';
  updateEmpButtons();
  startLiveGPS();
}

// ===== KAMERA & SUBMIT PRESENSI =====
function showEmpMsg(msg, ok) {
  var el = document.getElementById('emp-msg');
  el.textContent = msg; el.className = 'alert ' + (ok ? 'alert-ok' : 'alert-err'); el.classList.remove('hidden');
}

function startPresensi(tipe, isDinasLuar) {
  document.getElementById('emp-msg').classList.add('hidden');
  if (!currentGPS) { showEmpMsg('Aktifkan GPS di atas terlebih dahulu.', false); return; }
  if (isDinasLuar && !hasFeature('people_dinas_luar')) { showEmpMsg('Fitur Dinas Luar tidak aktif.', false); return; }
  if (!isDinasLuar && !currentGPS.inRadius) { showEmpMsg('DITOLAK: Di luar lokasi tugas.', false); updateEmpButtons(); return; }
  if (isDinasLuar) {
    var dlKetVal = (document.getElementById('dl-ket').value || '').trim();
    if (dlKetVal.length < 10) {
      showEmpMsg('Mohon isi keterangan lokasi/keperluan Dinas Luar minimal 10 karakter.', false);
      return;
    }
  }
  pendingType = tipe; pendingIsDL = isDinasLuar;
  var inp = document.getElementById('camera-input'); inp.value = ''; inp.click();
}

async function withEmpTimeout(task, ms) {
  let timer;
  try {
    return await Promise.race([task, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Waktu tunggu habis.')), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function fileToCanvas(file) {
  function decode(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Format foto tidak didukung.'));
      img.src = src;
    });
  }

  let url, img;
  try {
    url = URL.createObjectURL(file);
    img = await withEmpTimeout(decode(url), 15000);
  } catch (err) {
    // Fallback untuk perangkat yang tidak dapat membuka object URL.
    const data = await withEmpTimeout(new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reader.onabort = () => reject(new Error('Foto tidak dapat dibaca.'));
      reader.readAsDataURL(file);
    }), 15000);
    img = await withEmpTimeout(decode(data), 15000);
  } finally {
    if (url) URL.revokeObjectURL(url);
  }

  const scale = Math.min(1, 640 / img.width, 860 / img.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function uploadDrive(url, payload, attempt, done) {
  var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var timer = setTimeout(function() { if (ctrl) ctrl.abort(); }, 17000);
  fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    signal: ctrl ? ctrl.signal : undefined
  })
    .then(function(r) { clearTimeout(timer); return r.json(); })
    .then(function(res) {
      if (res && res.status === 'success') done(null, res.url);
      else if (attempt < 3) setTimeout(function() { uploadDrive(url, payload, attempt + 1, done); }, 2000);
      else done('Gagal upload foto');
    }).catch(function() {
      clearTimeout(timer);
      if (attempt < 3) setTimeout(function() { uploadDrive(url, payload, attempt + 1, done); }, 2000);
      else done('Koneksi terganggu');
    });
}

function getVeropsaDeviceId() {
  var key = 'veropsa_device_id';
  try {
    var existing = localStorage.getItem(key);
    if (existing && existing.indexOf('DEV-') === 0 && existing.length >= 12) return existing;
  } catch (e) {}

  var randHex = '';
  try {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      randHex = window.crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();
    } else if (window.crypto && window.crypto.getRandomValues) {
      var arr = new Uint8Array(6);
      window.crypto.getRandomValues(arr);
      for (var i = 0; i < arr.length; i++) randHex += ('0' + arr[i].toString(16)).slice(-2).toUpperCase();
    }
  } catch (e) {}
  if (!randHex) {
    randHex = (Math.random().toString(16).slice(2) + Date.now().toString(16)).slice(0, 12).toUpperCase();
  }

  var ua = String(navigator.userAgent || '');
  var plat = /Android/i.test(ua) ? 'AND'
    : (/iPhone|iPad|iPod/i.test(ua) ? 'IOS'
    : (/Win/i.test(ua) ? 'WIN'
    : (/Mac/i.test(ua) ? 'MAC' : 'WEB')));
  var scr = (window.screen && window.screen.width && window.screen.height)
    ? (Math.min(window.screen.width, window.screen.height) + 'x' + Math.max(window.screen.width, window.screen.height))
    : 'STD';
  var devId = 'DEV-' + randHex + '-' + plat + '-' + scr;

  try { localStorage.setItem(key, devId); } catch (e) {}
  return devId;
}

var attendanceSubmitting = false;

async function uploadAttendancePhoto(canvas, tipe, location, watermark, provider, webhook) {
  const namaKaryawan = empSession.data.employee.nama_lengkap;
  if (hasFeature('people_watermark_foto')) {
    drawWatermarkOnCanvas(canvas, namaKaryawan, watermark, tipe);
  }
  const gas = webhook ? {
    webhook, secret: empSession.data.settings.drive_secret, lokasi: location, tipe, namaKaryawan
  } : null;
  if (typeof window.hrisUploadPhoto === 'function') {
    const result = await window.hrisUploadPhoto({
      canvas, category: 'presensi', provider, fallbackGas: gas,
      companySlug: window.hrisResolveCompanySlug?.(tenantContext.slug) || tenantContext.slug
    });
    return result?.url;
  }
  if (!gas) throw new Error('Pengunggah foto belum tersedia.');
  return new Promise((resolve, reject) => {
    uploadDrive(webhook, {
      secret: gas.secret, lokasi: location, tipe, namaKaryawan, imageBase64: canvas.toDataURL('image/jpeg', 0.65)
    }, 1, (err, url) => err ? reject(err) : resolve(url));
  });
}

async function onPhotoCaptured(e) {
  const file = e.target.files[0];
  if (!file || attendanceSubmitting) return;
  const tipe = pendingType, isDL = pendingIsDL;
  const label = (isDL ? 'Dinas Luar ' : 'Presensi ') + tipe;
  let saved = false, photoLinked = false, note = '';
  let failure = 'Foto tidak dapat diproses. Silakan ambil foto kembali.';
  attendanceSubmitting = true;
  try {
    updateEmpButtons();
    const faceOn = hasFeature('people_face_rec') && empSession.data.employee?.face_rec_enabled !== false;
    showOverlay('loading', 'JANGAN TUTUP HALAMAN INI', faceOn ? 'Memverifikasi wajah & mencatat jam presensi...' : 'Mencatat jam presensi Anda...');
    const canvas = await fileToCanvas(file);
    const face = await verifyFaceOnCanvas(canvas);
    const gps = currentGPS;
    if (!gps || (!isDL && !gps.inRadius)) {
      failure = 'Periksa kembali GPS dan lokasi tugas Anda.';
      return;
    }
    const loc = gps.matchedLoc || empSession.data.location;
    const dlText = document.getElementById('dl-ket').value.trim();
    const deviceId = getVeropsaDeviceId();
    const common = {
      p_nik: empSession.nik, p_pin: empSession.pin,
      p_company_slug: tenantContext.slug, p_domain: tenantContext.domain
    };
    failure = 'Status presensi belum terkonfirmasi. Periksa riwayat sebelum mencoba lagi.';
    const res = await withEmpTimeout(sb.rpc('hris_emp_submit_attendance', {
      ...common, p_tipe: tipe, p_lat: gps.lat, p_lng: gps.lng, p_jarak: gps.jarak,
      p_foto_url: '', p_keterangan: isDL ? '[DINAS LUAR] ' + dlText : '',
      p_location_id: !isDL && gps.matchedLoc ? gps.matchedLoc.id : null,
      p_face_status: face.status, p_face_distance: face.distance, p_new_descriptor: face.newDescriptor || null
    }), 30000);
    if (res.error || !res.data?.ok) {
      failure = res.data?.message || failure;
      return;
    }

    saved = true;
    failure = 'Foto bukti belum berhasil diunggah.';
    if (face.newDescriptor) empSession.data.employee.face_descriptor = face.newDescriptor;
    document.getElementById('dl-ket').value = '';
    const attId = res.data.attendance_id;
    if (attId && deviceId) {
      // Pencatatan perangkat bersifat opsional pada skema lama.
      Promise.resolve().then(() => sb.rpc('hris_emp_attach_device', {
        ...common, p_att_id: attId, p_device_id: deviceId
      })).catch(() => {});
    }

    const settings = empSession.data.settings || {};
    const provider = window.hrisGetActiveStorageProvider?.(activeFeatures, settings) || 'google_apps_script';
    const webhook = settings.drive_webhook_url?.includes('script.google.com') ? settings.drive_webhook_url : '';
    if (provider !== 'cloudflare_r2' && !webhook) return;
    if (!attId) {
      note = 'Foto belum ditautkan karena ID presensi tidak tersedia.';
      return;
    }

    showOverlay('loading', 'JANGAN TUTUP HALAMAN INI', 'Jam sudah tercatat! Mengirim foto bukti...');
    const location = isDL ? 'DINAS_LUAR' : (loc?.nama_lokasi || 'Tanpa_Lokasi');
    const watermark = isDL ? 'DINAS LUAR: ' + dlText : (loc ? loc.nama_lokasi + ' (' + loc.kota + ')' : 'GPS Terverifikasi');
    const url = await withEmpTimeout(uploadAttendancePhoto(canvas, tipe, location, watermark, provider, webhook), 100000);
    if (!url) {
      note = failure;
      return;
    }
    failure = 'Foto sudah diunggah, tetapi belum berhasil ditautkan ke presensi.';
    const link = await withEmpTimeout(sb.rpc('hris_emp_attach_photo', {
      ...common, p_att_id: attId, p_tipe: tipe, p_foto_url: url
    }), 30000);
    photoLinked = !!link && !link.error && link.data?.ok !== false && link.data !== false;
    note = photoLinked ? 'Foto bukti sudah tersimpan.' : failure;
  } catch (err) {
    if (saved) note = failure;
  } finally {
    attendanceSubmitting = false;
    if (saved) {
      const message = label + ' tercatat.' + (note ? ' ' + note : '');
      showOverlay('success', 'PRESENSI TERCATAT', message);
      showEmpMsg(message, !note || photoLinked);
    } else {
      hideOverlay();
      showEmpMsg(failure, false);
    }
    updateEmpButtons();
    if (saved) {
      if (tipe === 'KELUAR' && empSession.data.employee.is_korlap !== false) {
        loadKorlapEvalScript(empSession, { clockOut: true });
      }
      callEmpLogin(empSession.nik, empSession.pin, true);
    }
  }
}

function logoutEmp() {
  if (!confirm('Yakin keluar akun? Nanti Anda harus memasukkan NIK KTP & PIN lagi untuk masuk.')) return;
  if (gpsWatchId !== null) navigator.geolocation.clearWatch(gpsWatchId);
  try {
    localStorage.removeItem(getEmpStorageKey());
    localStorage.removeItem('hris_emp_cred');
  } catch (e) {}
  clearSavedSessionFlash();
  location.reload();
}
