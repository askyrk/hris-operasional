// ===== HALAMAN FEEDBACK PUBLIK TANPA LOGIN (QR CODE 360°) =====
(function() {
  var SERVICE_AREAS = [
    { key: 'Kebersihan', label: 'Kebersihan' },
    { key: 'Keamanan', label: 'Keamanan' },
    { key: 'Pelayanan / Front Office', label: 'Front Office' },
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

  var COOLDOWN_MS = 5 * 60 * 1000;
  var ENTITY_PREFIX_RE = /^(pt|cv|ud|yayasan|koperasi)\.?$/i;

  var state = {
    locCode: '',
    locInfo: null,
    companySlug: '',
    area: '',
    rating: 0,
    photoFile: null,
    photoPreviewUrl: '',
    extraOpen: false,
    cooldownTimer: null
  };

  function computeCompanyInitials(name) {
    var raw = String(name || '').trim();
    if (!raw) return 'QS';
    var words = raw.split(/\s+/).filter(Boolean);
    var idx = 0;
    while (idx < words.length && ENTITY_PREFIX_RE.test(words[idx])) idx++;
    var clean = words.slice(idx).map(function(w) {
      return w.replace(/[^A-Za-z0-9]/g, '');
    }).filter(Boolean);
    if (clean.length >= 2) return (clean[0].charAt(0) + clean[1].charAt(0)).toUpperCase();
    if (clean.length === 1) return clean[0].slice(0, 2).toUpperCase();
    var fallback = raw.replace(/[^A-Za-z0-9]/g, '');
    return (fallback.slice(0, 2) || 'QS').toUpperCase();
  }
  window._saranComputeInitials = computeCompanyInitials;

  function getCooldownKey() {
    var scope = (typeof tenantContext !== 'undefined' && tenantContext)
      ? (tenantContext.slug || tenantContext.domain || 'default')
      : 'default';
    return 'hris_saran_cd_' + String(scope).toLowerCase() + '_' + String(state.locCode || '').toUpperCase();
  }

  function getCooldownRemainingMs() {
    try {
      var raw = localStorage.getItem(getCooldownKey());
      if (!raw) return 0;
      var ts = parseInt(raw, 10);
      if (isNaN(ts)) return 0;
      var rem = (ts + COOLDOWN_MS) - Date.now();
      return rem > 0 ? rem : 0;
    } catch (e) {
      return 0;
    }
  }

  function setCooldownNow() {
    try {
      localStorage.setItem(getCooldownKey(), String(Date.now()));
    } catch (e) {}
  }

  function formatCooldownText(ms) {
    var totalSec = Math.ceil(ms / 1000);
    var m = Math.floor(totalSec / 60);
    var s = totalSec % 60;
    if (m > 0 && s > 0) return m + ' menit ' + s + ' detik';
    if (m > 0) return m + ' menit';
    return s + ' detik';
  }

  function refreshCooldownUI() {
    var banner = document.getElementById('sr-cooldown-banner');
    var btn = document.getElementById('sr-btn-submit');
    var rem = getCooldownRemainingMs();
    if (rem > 0) {
      var txt = formatCooldownText(rem);
      if (banner) {
        banner.textContent = 'Terima kasih, masukan Anda untuk lokasi ini baru saja terkirim. Untuk mencegah duplikasi, Anda dapat mengirim masukan lagi dalam ' + txt + '.';
        banner.classList.remove('hidden');
      }
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'TUNGGU ' + txt.toUpperCase();
      }
      if (!state.cooldownTimer) {
        state.cooldownTimer = setInterval(refreshCooldownUI, 1000);
      }
    } else {
      if (state.cooldownTimer) {
        clearInterval(state.cooldownTimer);
        state.cooldownTimer = null;
      }
      if (banner) {
        banner.classList.add('hidden');
        banner.textContent = '';
      }
      if (btn && btn.textContent !== 'MENGIRIM MASUKAN...' && btn.textContent !== 'MENGUNGGAH FOTO...') {
        btn.disabled = false;
        btn.textContent = 'KIRIM MASUKAN LAYANAN';
      }
    }
  }

  function updateCommentRequirement() {
    var mustFill = (state.rating === 1 || state.rating === 2);
    var badgeEl = document.getElementById('sr-comment-badge');
    var hintEl = document.getElementById('sr-comment-hint');
    var ta = document.getElementById('sr-comment');
    if (badgeEl) {
      if (mustFill) {
        badgeEl.textContent = '(Wajib diisi)';
        badgeEl.className = 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-50 text-red-600 border border-red-200';
      } else {
        badgeEl.textContent = '(Opsional)';
        badgeEl.className = 'inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600';
      }
    }
    if (ta) ta.required = mustFill;
    if (hintEl) {
      if (mustFill) {
        hintEl.textContent = 'Mohon jelaskan kendala/keluhan Anda (minimal 5 karakter) agar segera kami tindaklanjuti.';
        hintEl.className = 'text-xs font-semibold text-red-600 mt-1 mb-2';
      } else {
        hintEl.textContent = 'Boleh langsung kirim atau tulis apresiasi/saran singkat untuk penilaian 3–5.';
        hintEl.className = 'text-xs text-slate-500 mt-1 mb-2';
      }
    }
  }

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
      return '<button type="button" onclick="selectPublicArea(\'' + escapeHandlerString(a.key) + '\')" class="area-btn' + (active ? ' active' : '') + spanCls + ' h-full flex items-center justify-center gap-1.5 text-center rounded-xl px-3 py-2.5 text-sm font-bold leading-tight whitespace-nowrap">' +
        '<span>' + escapeHtml(a.label) + '</span>' +
        (active ? '<span class="text-[#1D5BD6] font-extrabold shrink-0">✓</span>' : '') +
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
    updateCommentRequirement();
  }

  function setExtraInfoOpen(open) {
    state.extraOpen = !!open;
    var panel = document.getElementById('sr-extra-panel');
    var toggleBtn = document.getElementById('sr-extra-toggle');
    var textEl = document.getElementById('sr-extra-toggle-text');
    var iconEl = document.getElementById('sr-extra-toggle-icon');
    if (panel) panel.classList.toggle('hidden', !state.extraOpen);
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', state.extraOpen ? 'true' : 'false');
    if (textEl) {
      textEl.textContent = state.extraOpen
        ? '− Sembunyikan info petugas / kontak'
        : '+ Tambah info petugas / kontak (Opsional)';
    }
    if (iconEl) iconEl.textContent = state.extraOpen ? '▴' : '▾';
  }

  window.togglePublicExtraInfo = function() {
    setExtraInfoOpen(!state.extraOpen);
  };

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

  function revokePhotoPreviewUrl() {
    if (state.photoPreviewUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(state.photoPreviewUrl); } catch (e) {}
    }
    state.photoPreviewUrl = '';
  }

  window.triggerPublicPhotoPick = function() {
    var inp = document.getElementById('sr-photo');
    if (inp) inp.click();
  };

  window.onPublicPhotoChange = function(inp) {
    var file = (inp && inp.files && inp.files[0]) ? inp.files[0] : null;
    if (!file) return;
    revokePhotoPreviewUrl();
    state.photoFile = file;

    var triggerEl = document.getElementById('sr-photo-trigger');
    var previewBox = document.getElementById('sr-photo-preview-box');
    var thumbEl = document.getElementById('sr-photo-thumb');
    var nameEl = document.getElementById('sr-photo-name');

    if (nameEl) nameEl.textContent = file.name || 'Foto terlampir';
    if (triggerEl) triggerEl.classList.add('hidden');
    if (previewBox) previewBox.classList.remove('hidden');

    if (thumbEl) {
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        try {
          state.photoPreviewUrl = URL.createObjectURL(file);
          thumbEl.src = state.photoPreviewUrl;
          return;
        } catch (e) {}
      }
      if (typeof FileReader !== 'undefined') {
        var r = new FileReader();
        r.onload = function(ev) {
          if (state.photoFile === file && thumbEl) thumbEl.src = ev.target.result;
        };
        r.readAsDataURL(file);
      }
    }
  };

  window.clearPublicPhoto = function() {
    revokePhotoPreviewUrl();
    state.photoFile = null;
    var inp = document.getElementById('sr-photo');
    if (inp) inp.value = '';
    var triggerEl = document.getElementById('sr-photo-trigger');
    var previewBox = document.getElementById('sr-photo-preview-box');
    var thumbEl = document.getElementById('sr-photo-thumb');
    var nameEl = document.getElementById('sr-photo-name');
    if (thumbEl) thumbEl.removeAttribute('src');
    if (nameEl) nameEl.textContent = '';
    if (previewBox) previewBox.classList.add('hidden');
    if (triggerEl) triggerEl.classList.remove('hidden');
  };

  window.resetPublicFeedbackForm = function() {
    state.area = '';
    state.rating = 0;
    window.clearPublicPhoto();
    setExtraInfoOpen(false);
    var form = document.getElementById('sr-form');
    if (form) form.reset();
    renderAreaButtons();
    renderRatingButtons();
    showAlert('');
    document.getElementById('sr-success').classList.add('hidden');
    document.getElementById('sr-form').classList.remove('hidden');
    refreshCooldownUI();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  function isRpcSignatureMismatch(err) {
    if (!err) return false;
    var code = String(err.code || '').toUpperCase();
    var msg = String(err.message || '').toLowerCase();
    return code === 'PGRST202' || msg.indexOf('p_photo_url') !== -1 || msg.indexOf('could not find the function') !== -1;
  }

  window.submitPublicFeedback = function(ev) {
    ev.preventDefault();
    showAlert('');

    var rem = getCooldownRemainingMs();
    if (rem > 0) {
      refreshCooldownUI();
      showAlert('Mohon tunggu ' + formatCooldownText(rem) + ' sebelum mengirim masukan berikutnya untuk lokasi ini.');
      return;
    }

    if (!state.area) {
      showAlert('Silakan pilih Area Layanan terlebih dahulu.');
      return;
    }
    if (!state.rating || state.rating < 1 || state.rating > 5) {
      showAlert('Silakan pilih Tingkat Kepuasan (1 sampai 5) terlebih dahulu.');
      return;
    }
    var comment = document.getElementById('sr-comment').value.trim();
    if ((state.rating === 1 || state.rating === 2) && comment.length < 5) {
      showAlert('Untuk penilaian kurang puas (1–2), mohon jelaskan keluhan Anda minimal 5 karakter.');
      document.getElementById('sr-comment').focus();
      return;
    }
    if (comment.length > 1500) {
      showAlert('Komentar terlalu panjang (maksimal 1.500 karakter).');
      document.getElementById('sr-comment').focus();
      return;
    }

    var btn = document.getElementById('sr-btn-submit');
    btn.disabled = true;

    var uploadPromise;
    if (state.photoFile && typeof window.hrisUploadPhoto === 'function') {
      btn.textContent = 'MENGUNGGAH FOTO...';
      var slugUse = (typeof window.hrisResolveCompanySlug === 'function')
        ? window.hrisResolveCompanySlug(state.companySlug || tenantContext.slug)
        : (state.companySlug || tenantContext.slug || 'default');
      // Saran publik WAJIB ke Cloudflare R2 (maks 200 KB), TANPA fallback Apps Script
      uploadPromise = window.hrisUploadPhoto({
        file: state.photoFile,
        category: 'saran_publik', proof: { code: state.locCode },
        companySlug: slugUse,
        provider: 'cloudflare_r2',
        maxBytes: 200 * 1024
      }).then(function(r) {
        return (r && r.url) ? r.url : null;
      });
    } else {
      uploadPromise = Promise.resolve(null);
    }

    uploadPromise.then(function(photoUrl) {
      btn.textContent = 'MENGIRIM MASUKAN...';
      var basePayload = {
        p_location_code: state.locCode,
        p_service_area: state.area,
        p_rating: state.rating,
        p_comment: comment,
        p_employee_name_hint: document.getElementById('sr-emp-hint').value.trim() || null,
        p_reporter_name: document.getElementById('sr-rep-name').value.trim() || null,
        p_reporter_contact: document.getElementById('sr-rep-wa').value.trim() || null,
        p_company_slug: tenantContext.slug,
        p_domain: tenantContext.domain
      };

      var fullPayload = photoUrl ? Object.assign({}, basePayload, { p_photo_url: photoUrl }) : basePayload;
      return sb.rpc('os_public_submit_feedback', fullPayload).then(function(res) {
        if (photoUrl && res.error && isRpcSignatureMismatch(res.error)) {
          // Kompatibilitas bila migrasi SQL p_photo_url belum dijalankan
          return sb.rpc('os_public_submit_feedback', basePayload);
        }
        return res;
      });
    }).then(function(res) {
      btn.disabled = false;
      btn.textContent = 'KIRIM MASUKAN LAYANAN';
      if (res.error || !res.data || !res.data.ok) {
        showAlert((res.data && res.data.message) || (res.error && res.error.message) || 'Gagal mengirim masukan. Silakan coba lagi.');
        return;
      }
      setCooldownNow();
      window.clearPublicPhoto();
      setExtraInfoOpen(false);
      document.getElementById('sr-form').classList.add('hidden');
      document.getElementById('sr-success').classList.remove('hidden');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }).catch(function(err) {
      btn.disabled = false;
      btn.textContent = 'KIRIM MASUKAN LAYANAN';
      var msg = (err && err.message) ? err.message : 'Koneksi bermasalah. Mohon periksa jaringan internet Anda dan coba lagi.';
      showAlert(msg);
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
      state.companySlug = comp.slug || tenantContext.slug || '';

      var compName = comp.company_name || 'Layanan Operasional';
      var locText = loc.nama_lokasi + (loc.kota ? (' — ' + loc.kota) : '');
      document.title = 'Kotak Saran — ' + loc.nama_lokasi;
      document.getElementById('sr-comp-name').textContent = compName;
      document.getElementById('sr-loc-title').textContent = locText;
      document.getElementById('sr-done-loc').textContent = locText;

      var logoBox = document.getElementById('sr-logo-box');
      if (comp.logo_url) {
        logoBox.innerHTML = '<img src="' + escapeHtml(comp.logo_url) + '" alt="Logo" class="w-full h-full object-contain bg-white p-1" />';
      } else {
        logoBox.textContent = computeCompanyInitials(compName);
      }

      renderAreaButtons();
      renderRatingButtons();
      setExtraInfoOpen(false);
      document.getElementById('sr-loading').classList.add('hidden');
      document.getElementById('sr-form').classList.remove('hidden');
      refreshCooldownUI();
    }).catch(function() {
      showError('Gagal terhubung ke server. Mohon periksa koneksi internet Anda lalu muat ulang halaman.');
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
