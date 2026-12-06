// ===== HALAMAN FEEDBACK PUBLIK TANPA LOGIN (QR CODE 360°) =====
(function() {
  var SERVICE_AREAS = [
    { key: 'Kebersihan', label: 'Kebersihan' },
    { key: 'Keamanan', label: 'Keamanan' },
    { key: 'Pelayanan / Front Office', label: 'Pelayanan / Front Office' },
    { key: 'Driver / Umum', label: 'Driver / Umum' },
    { key: 'Lainnya', label: 'Lainnya' }
  ];

  var RATINGS = [
    { val: 1, icon: '😞', short: 'Sangat Kurang' },
    { val: 2, icon: '🙁', short: 'Kurang' },
    { val: 3, icon: '😐', short: 'Cukup' },
    { val: 4, icon: '🙂', short: 'Baik' },
    { val: 5, icon: '😄', short: 'Sangat Baik' }
  ];

  var state = {
    locCode: '',
    locInfo: null,
    area: '',
    rating: 0
  };

  function showAlert(msg) {
    var el = document.getElementById('sr-alert');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function renderAreaButtons() {
    var grid = document.getElementById('sr-area-grid');
    if (!grid) return;
    grid.innerHTML = SERVICE_AREAS.map(function(a, idx) {
      var active = state.area === a.key;
      var spanCls = (idx === SERVICE_AREAS.length - 1 && SERVICE_AREAS.length % 2 === 1) ? ' col-span-2' : '';
      return '<button type="button" onclick="selectPublicArea(\'' + esc(a.key) + '\')" class="area-btn' + (active ? ' active' : '') + spanCls + ' rounded-xl px-3.5 py-3 text-sm font-bold text-left flex items-center justify-between gap-2">' +
        '<span>' + esc(a.label) + '</span>' +
        (active ? '<span class="text-[#1D5BD6] font-extrabold">✓</span>' : '') +
      '</button>';
    }).join('');
  }

  function renderRatingButtons() {
    var grid = document.getElementById('sr-rate-grid');
    var desc = document.getElementById('sr-rate-desc');
    if (!grid) return;
    grid.innerHTML = RATINGS.map(function(r) {
      var active = state.rating === r.val;
      return '<button type="button" onclick="selectPublicRating(' + r.val + ')" class="rate-btn' + (active ? (' r-' + r.val) : '') + ' rounded-xl py-2 px-1 flex flex-col items-center justify-center gap-0.5">' +
        '<span class="text-lg leading-none">' + r.icon + '</span>' +
        '<span class="text-sm font-extrabold tabular-nums leading-tight">' + r.val + '</span>' +
      '</button>';
    }).join('');
    if (desc) {
      var cur = RATINGS.find(function(x) { return x.val === state.rating; });
      desc.textContent = cur ? (cur.val + ' — ' + cur.short) : 'Belum dipilih';
    }
  }

  window.selectPublicArea = function(area) {
    state.area = area;
    renderAreaButtons();
    showAlert('');
  };

  window.selectPublicRating = function(val) {
    state.rating = val;
    renderRatingButtons();
    showAlert('');
  };

  window.resetPublicFeedbackForm = function() {
    state.area = '';
    state.rating = 0;
    var form = document.getElementById('sr-form');
    if (form) form.reset();
    renderAreaButtons();
    renderRatingButtons();
    showAlert('');
    document.getElementById('sr-success').classList.add('hidden');
    document.getElementById('sr-form').classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  window.submitPublicFeedback = function(ev) {
    ev.preventDefault();
    showAlert('');

    if (!state.area) {
      showAlert('Silakan pilih Area Layanan terlebih dahulu.');
      return;
    }
    if (!state.rating || state.rating < 1 || state.rating > 5) {
      showAlert('Silakan pilih Tingkat Kepuasan (1 sampai 5) terlebih dahulu.');
      return;
    }
    var comment = document.getElementById('sr-comment').value.trim();
    if (comment.length < 5) {
      showAlert('Mohon tuliskan saran, komplain, atau apresiasi minimal 5 karakter.');
      document.getElementById('sr-comment').focus();
      return;
    }

    var btn = document.getElementById('sr-btn-submit');
    btn.disabled = true;
    btn.textContent = 'MENGIRIM MASUKAN...';

    sb.rpc('os_public_submit_feedback', {
      p_location_code: state.locCode,
      p_service_area: state.area,
      p_rating: state.rating,
      p_comment: comment,
      p_employee_name_hint: document.getElementById('sr-emp-hint').value.trim() || null,
      p_reporter_name: document.getElementById('sr-rep-name').value.trim() || null,
      p_reporter_contact: document.getElementById('sr-rep-wa').value.trim() || null,
      p_company_slug: tenantContext.slug,
      p_domain: tenantContext.domain
    }).then(function(res) {
      btn.disabled = false;
      btn.textContent = 'KIRIM MASUKAN LAYANAN';
      if (res.error || !res.data || !res.data.ok) {
        showAlert((res.data && res.data.message) || (res.error && res.error.message) || 'Gagal mengirim masukan. Silakan coba lagi.');
        return;
      }
      document.getElementById('sr-form').classList.add('hidden');
      document.getElementById('sr-success').classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function() {
      btn.disabled = false;
      btn.textContent = 'KIRIM MASUKAN LAYANAN';
      showAlert('Koneksi bermasalah. Mohon periksa jaringan internet Anda dan coba lagi.');
    });
  };

  function showError(msg) {
    document.getElementById('sr-loading').classList.add('hidden');
    document.getElementById('sr-form').classList.add('hidden');
    document.getElementById('sr-error-msg').textContent = msg || 'Lokasi tidak ditemukan.';
    document.getElementById('sr-error').classList.remove('hidden');
  }

  function init() {
    detectTenant();
    var params = new URLSearchParams(window.location.search);
    state.locCode = (params.get('loc') || '').trim();
    if (!state.locCode) {
      showError('Kode lokasi tidak ditemukan di tautan. Silakan pindai ulang QR Code resmi di lokasi layanan.');
      return;
    }

    sb.rpc('os_public_get_location', {
      p_location_code: state.locCode,
      p_company_slug: tenantContext.slug,
      p_domain: tenantContext.domain
    }).then(function(res) {
      if (res.error || !res.data || !res.data.ok) {
        showError((res.data && res.data.message) || 'Lokasi layanan tidak ditemukan atau QR tidak valid.');
        return;
      }
      var comp = res.data.company || {};
      var loc = res.data.location || {};
      state.locInfo = loc;

      var compName = comp.company_name || 'Layanan Operasional';
      var locText = loc.nama_lokasi + (loc.kota ? (' — ' + loc.kota) : '');
      document.title = 'Kotak Saran — ' + loc.nama_lokasi;
      document.getElementById('sr-comp-name').textContent = compName;
      document.getElementById('sr-loc-sub').textContent = locText;
      document.getElementById('sr-loc-title').textContent = locText;
      document.getElementById('sr-done-loc').textContent = locText;

      var logoBox = document.getElementById('sr-logo-box');
      if (comp.logo_url) {
        logoBox.innerHTML = '<img src="' + esc(comp.logo_url) + '" alt="Logo" class="w-full h-full object-contain bg-white p-1" />';
      } else {
        logoBox.textContent = compName.slice(0, 2).toUpperCase();
      }

      renderAreaButtons();
      renderRatingButtons();
      document.getElementById('sr-loading').classList.add('hidden');
      document.getElementById('sr-form').classList.remove('hidden');
    }).catch(function() {
      showError('Gagal terhubung ke server. Mohon periksa koneksi internet Anda lalu muat ulang halaman.');
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
