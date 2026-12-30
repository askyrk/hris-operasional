// =============================================================================
// HRIS PAMUJA (VEROPSA) — MODUL STORAGE & KOMPRESI FOTO TERPUSAT
// File: js/storage-helper.js (Zero dependencies, pure Vanilla JS)
//
// Fitur:
//   - Kompresi foto <= 640x860px JPEG 0.65 (dengan URL.createObjectURL +
//     revokeObjectURL + fallback FileReader untuk iOS Safari).
//   - Penyesuaian kualitas otomatis bila ukuran melebihi batas Worker
//     (300 KB umum; 200 KB khusus saran_publik).
//   - Upload privat melalui penyedia yang dipilih server via Worker (POST /api/upload-photo).
//   - Fallback di Worker ke Google Apps Script HANYA untuk kategori non-publik
//     (presensi, pengajuan, insiden, evaluasi) bila R2 gangguan & webhook tersedia.
//   - Kategori `saran_publik` TIDAK PERNAH memakai fallback Google Apps Script.
// =============================================================================
(function() {
  var DEFAULT_MAX_W = 640;
  var DEFAULT_MAX_H = 860;
  var DEFAULT_QUALITY = 0.65;
  var DEFAULT_TIMEOUT_MS = 17000;
  var MAX_BYTES_GENERAL = 300 * 1024;
  var MAX_BYTES_PUBLIC = 200 * 1024;

  function sanitizeSlug(raw) {
    var s = String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
    return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(s) ? s : '';
  }

  function resolveCompanySlug(explicitSlug) {
    var s = sanitizeSlug(explicitSlug);
    if (s) return s;

    if (typeof activeCompany !== 'undefined' && activeCompany && activeCompany.slug) {
      s = sanitizeSlug(activeCompany.slug);
      if (s) return s;
    }

    if (typeof tenantContext !== 'undefined' && tenantContext && tenantContext.slug) {
      s = sanitizeSlug(tenantContext.slug);
      if (s) return s;
    }

    try {
      var host = String((window.location && window.location.hostname) || '').toLowerCase();
      if (host && host !== 'localhost' && host !== '127.0.0.1' && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
        var first = host.split('.')[0];
        if (first && first !== 'www' && first !== 'app') {
          s = sanitizeSlug(first);
          if (s) return s;
        }
      }
    } catch (e) {}

    return 'default';
  }

  function getActiveStorageProvider(features, integrations) {
    var fProv = (features && typeof features === 'object') ? String(features.storage_provider || '').trim().toLowerCase() : '';
    if (fProv === 'cloudflare_r2' || fProv === 'google_apps_script') return fProv;

    var iProv = (integrations && typeof integrations === 'object') ? String(integrations.storage_provider || '').trim().toLowerCase() : '';
    if (iProv === 'cloudflare_r2' || iProv === 'google_apps_script') return iProv;

    return 'google_apps_script';
  }

  function resolvePhotoUrl(url, opts) {
    var u = String(url || '').trim();
    if (!u) return '';
    if (u.indexOf('/api/photo?') === 0) {
      if (opts && opts.absolute && typeof window !== 'undefined' && window.location && window.location.origin) {
        return window.location.origin + u;
      }
      return u;
    }
    if (/^https:\/\//i.test(u)) return u;
    return '';
  }

  function estimateDataUrlBytes(dataUrl) {
    var s = String(dataUrl || '');
    var idx = s.indexOf(',');
    var b64 = idx !== -1 ? s.slice(idx + 1) : s;
    return Math.ceil((b64.length * 3) / 4);
  }

  function loadFileToCanvas(file, maxW, maxH) {
    return new Promise(function(resolve, reject) {
      if (!file) { reject(new Error('File foto tidak ditemukan.')); return; }

      function drawImageToCanvas(img) {
        try {
          var w = img.naturalWidth || img.width || maxW;
          var h = img.naturalHeight || img.height || maxH;
          var scale = Math.min(1, maxW / w, maxH / h);
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * scale));
          c.height = Math.max(1, Math.round(h * scale));
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(img, 0, 0, c.width, c.height);
          resolve(c);
        } catch (err) {
          reject(err);
        }
      }

      function loadViaFileReader() {
        var r = new FileReader();
        r.onload = function(ev) {
          var img = new Image();
          img.onload = function() { drawImageToCanvas(img); };
          img.onerror = function() { reject(new Error('Gagal membaca file gambar.')); };
          img.src = ev.target.result;
        };
        r.onerror = function() { reject(new Error('Gagal memuat file dari perangkat.')); };
        r.readAsDataURL(file);
      }

      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        var objUrl = null;
        try {
          objUrl = URL.createObjectURL(file);
        } catch (e) {
          loadViaFileReader();
          return;
        }
        var img = new Image();
        img.onload = function() {
          try { URL.revokeObjectURL(objUrl); } catch (e) {}
          drawImageToCanvas(img);
        };
        img.onerror = function() {
          try { URL.revokeObjectURL(objUrl); } catch (e) {}
          loadViaFileReader();
        };
        img.src = objUrl;
      } else {
        loadViaFileReader();
      }
    });
  }

  function scaleDownCanvas(srcCanvas, ratio) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(srcCanvas.width * ratio));
    c.height = Math.max(1, Math.round(srcCanvas.height * ratio));
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(srcCanvas, 0, 0, c.width, c.height);
    return c;
  }

  function compressPhoto(fileOrCanvas, opts) {
    opts = opts || {};
    var maxW = opts.maxW || DEFAULT_MAX_W;
    var maxH = opts.maxH || DEFAULT_MAX_H;
    var quality = (typeof opts.quality === 'number') ? opts.quality : DEFAULT_QUALITY;
    var maxBytes = opts.maxBytes || MAX_BYTES_GENERAL;
    var targetBytes = Math.max(16 * 1024, maxBytes - 4096);

    var canvasPromise = (fileOrCanvas && typeof fileOrCanvas.toDataURL === 'function')
      ? Promise.resolve(fileOrCanvas)
      : loadFileToCanvas(fileOrCanvas, maxW, maxH);

    return canvasPromise.then(function(canvas) {
      if (typeof opts.watermarkFn === 'function') {
        opts.watermarkFn(canvas);
      }

      var curCanvas = canvas;
      var qSteps = [quality, 0.55, 0.45, 0.36];
      var dataUrl = curCanvas.toDataURL('image/jpeg', quality);
      var bytes = estimateDataUrlBytes(dataUrl);

      for (var i = 1; i < qSteps.length && bytes > targetBytes; i++) {
        if (qSteps[i] < quality) {
          dataUrl = curCanvas.toDataURL('image/jpeg', qSteps[i]);
          bytes = estimateDataUrlBytes(dataUrl);
        }
      }

      while (bytes > targetBytes && Math.max(curCanvas.width, curCanvas.height) > 360) {
        curCanvas = scaleDownCanvas(curCanvas, 0.78);
        dataUrl = curCanvas.toDataURL('image/jpeg', 0.50);
        bytes = estimateDataUrlBytes(dataUrl);
      }

      if (bytes > maxBytes) throw new Error('Ukuran foto masih terlalu besar.');
      return {
        dataUrl: dataUrl,
        bytes: bytes,
        width: curCanvas.width,
        height: curCanvas.height
      };
    });
  }

  async function uploadViaWorker(dataUrl, opts) {
    opts = opts || {};
    var category = String(opts.category || 'presensi').trim().toLowerCase();
    var companySlug = resolveCompanySlug(opts.companySlug);
    var timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
    var maxAttempts = opts.maxAttempts || 2;

    const headers = { 'Content-Type': 'application/json' };
    if (category === 'insiden') {
      const session = await sb.auth.getSession();
      const token = session.data?.session?.access_token;
      if (!token) throw new Error('Sesi admin tidak tersedia.');
      headers.Authorization = 'Bearer ' + token;
    }
    function attempt(n) {
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = setTimeout(function() { if (ctrl) ctrl.abort(); }, timeoutMs);

      return fetch('/api/upload-photo', {
        method: 'POST',
        headers, redirect: 'error',
        body: JSON.stringify({
          company_slug: companySlug,
          category: category,
          proof: opts.proof, labels: opts.labels, imageBase64: dataUrl
        }),
        signal: ctrl ? ctrl.signal : undefined
      }).then(function(resp) {
        clearTimeout(timer);
        return resp.json().catch(function() { return {}; }).then(function(body) {
          if (resp.ok && body && body.ok && body.url) {
            return {
              ok: true,
              url: body.url,
              key: body.key || '',
              size: body.size || 0,
              provider: body.provider || 'cloudflare_r2'
            };
          }
          var errMsg = (body && body.message) || ('Gagal upload ke Cloudflare R2 (HTTP ' + resp.status + ').');
          var err = new Error(errMsg);
          err.status = resp.status;
          // Jangan retry untuk error validasi client (4xx)
          if (resp.status >= 400 && resp.status < 500) {
            err.noRetry = true;
          }
          throw err;
        });
      }).catch(function(err) {
        clearTimeout(timer);
        if (!err.noRetry && n < maxAttempts) {
          return new Promise(function(res) { setTimeout(res, 1500); }).then(function() {
            return attempt(n + 1);
          });
        }
        throw err;
      });
    }

    return attempt(1);
  }

  function uploadPhoto(opts) {
    opts = opts || {};
    var category = String(opts.category || 'presensi').trim().toLowerCase();
    var isPublic = (category === 'saran_publik');
    var maxBytes = opts.maxBytes || (isPublic ? MAX_BYTES_PUBLIC : MAX_BYTES_GENERAL);
    var source = opts.canvas || opts.file;
    // Gunakan JPEG terkompresi yang sama pada percobaan berikutnya.
    if (opts.preparedPhoto) {
      const image = opts.preparedPhoto;
      if (typeof image !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(image) ||
          estimateDataUrlBytes(image) > maxBytes) return Promise.reject(new Error('Foto tidak valid.'));
      return uploadViaWorker(image, opts);
    }

    if (!source) {
      return Promise.reject(new Error('Sumber foto tidak ditemukan.'));
    }

    return compressPhoto(source, {
      maxW: opts.maxW || DEFAULT_MAX_W,
      maxH: opts.maxH || DEFAULT_MAX_H,
      quality: (typeof opts.quality === 'number') ? opts.quality : DEFAULT_QUALITY,
      maxBytes: maxBytes,
      watermarkFn: opts.watermarkFn
    }).then(function(comp) {
      return uploadViaWorker(comp.dataUrl, opts);
    });
  }

  // Cookie HttpOnly singkat untuk gambar, tautan cetak dan unduhan ZIP.
  let refreshTimer;
  let photoCompany;
  async function renewPhotos() {
    const id = photoCompany;
    if (!id) return;
    clearTimeout(refreshTimer);
    let ok = false;
    try {
      const session = await sb.auth.getSession();
      if (id !== photoCompany) return;
      const token = session.data?.session?.access_token;
      if (!token) return;
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 6000);
      const response = await fetch('/api/photo-session', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        redirect: 'error', signal: ctrl.signal, body: JSON.stringify({ company_id: id })
      }).finally(() => clearTimeout(timeout));
      ok = response.ok;
    } catch { /* Gangguan foto tidak boleh menghentikan login. */ }
    finally {
      if (photoCompany === id) refreshTimer = setTimeout(renewPhotos, ok ? 210000 : 30000);
    }
  }
  window.hrStartPhotos = function(id) {
    photoCompany = id;
    return renewPhotos();
  };
  window.hrStopPhotos = function() {
    photoCompany = null;
    clearTimeout(refreshTimer);
    return fetch('/api/photo-session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ logout: true })
    }).catch(() => {});
  };
  document.addEventListener('visibilitychange', function() {
    if (photoCompany && !document.hidden) renewPhotos();
  });

  function checkR2Health(timeoutMs) {
    var ms = timeoutMs || 8000;
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = setTimeout(function() { if (ctrl) ctrl.abort(); }, ms);

    return fetch('/api/storage-health', {
      method: 'GET',
      cache: 'no-store',
      signal: ctrl ? ctrl.signal : undefined
    }).then(function(resp) {
      clearTimeout(timer);
      return resp.json().catch(function() { return {}; }).then(function(data) {
        if (resp.ok && data && data.ok) {
          return {
            ok: true,
            bucket_bound: !!data.bucket_bound,
            r2_ready: !!data.r2_ready,
            status: data.status || (data.r2_ready ? 'ready' : 'not_configured'),
            timestamp: data.timestamp || ''
          };
        }
        return {
          ok: false,
          bucket_bound: false,
          r2_ready: false,
          status: 'error',
          error: (data && data.message) || ('HTTP ' + resp.status)
        };
      });
    }).catch(function(err) {
      clearTimeout(timer);
      return {
        ok: false,
        bucket_bound: false,
        r2_ready: false,
        status: 'unreachable',
        error: (err && err.name === 'AbortError') ? 'Timeout (> 8 detik)' : ((err && err.message) || 'Tidak dapat dijangkau')
      };
    });
  }

  // Ekspor global untuk seluruh halaman (index.html, admin.html, eval.html, saran.html)
  window.hrisResolveCompanySlug = resolveCompanySlug;
  window.hrisGetActiveStorageProvider = getActiveStorageProvider;
  window.hrisResolvePhotoUrl = resolvePhotoUrl;
  window.hrisCompressPhoto = compressPhoto;
  window.hrisUploadPhoto = uploadPhoto;
  window.hrisCheckR2Health = checkR2Health;
})();
