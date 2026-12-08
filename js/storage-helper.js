// =============================================================================
// HRIS PAMUJA (VEROPSA) — MODUL STORAGE & KOMPRESI FOTO TERPUSAT
// File: js/storage-helper.js (Zero dependencies, pure Vanilla JS)
//
// Fitur:
//   - Kompresi foto <= 640x860px JPEG 0.65 (dengan URL.createObjectURL +
//     revokeObjectURL + fallback FileReader untuk iOS Safari).
//   - Penyesuaian kualitas otomatis bila ukuran melebihi batas Worker
//     (300 KB umum; 200 KB khusus saran_publik).
//   - Upload utama ke Cloudflare R2 via Worker (POST /api/upload-photo).
//   - Fallback otomatis ke Google Apps Script HANYA untuk kategori non-publik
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
    if (/^https?:\/\//i.test(u)) return u;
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

      if (bytes > targetBytes && curCanvas.width > 360) {
        curCanvas = scaleDownCanvas(curCanvas, 0.78);
        dataUrl = curCanvas.toDataURL('image/jpeg', 0.50);
        bytes = estimateDataUrlBytes(dataUrl);
      }

      return {
        dataUrl: dataUrl,
        bytes: bytes,
        width: curCanvas.width,
        height: curCanvas.height
      };
    });
  }

  function uploadPhotoToR2(dataUrl, opts) {
    opts = opts || {};
    var category = String(opts.category || 'presensi').trim().toLowerCase();
    var companySlug = resolveCompanySlug(opts.companySlug);
    var timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
    var maxAttempts = opts.maxAttempts || 2;

    function attempt(n) {
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = setTimeout(function() { if (ctrl) ctrl.abort(); }, timeoutMs);

      return fetch('/api/upload-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company_slug: companySlug,
          category: category,
          imageBase64: dataUrl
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
              provider: 'cloudflare_r2'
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

  function uploadPhotoToGas(dataUrl, gasOpts) {
    gasOpts = gasOpts || {};
    var webhook = String(gasOpts.webhook || '').trim();
    if (!webhook || webhook.indexOf('script.google.com') === -1) {
      return Promise.reject(new Error('Webhook Google Apps Script belum terkonfigurasi.'));
    }

    var timeoutMs = gasOpts.timeoutMs || DEFAULT_TIMEOUT_MS;
    var maxAttempts = gasOpts.maxAttempts || 3;
    var payload = {
      secret: String(gasOpts.secret || ''),
      lokasi: String(gasOpts.lokasi || 'UMUM'),
      tipe: String(gasOpts.tipe || 'BUKTI'),
      namaKaryawan: String(gasOpts.namaKaryawan || 'Foto'),
      imageBase64: dataUrl
    };

    function attempt(n) {
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = setTimeout(function() { if (ctrl) ctrl.abort(); }, timeoutMs);

      return fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined
      }).then(function(r) {
        clearTimeout(timer);
        return r.json();
      }).then(function(res) {
        if (res && res.status === 'success' && res.url) {
          return {
            ok: true,
            url: res.url,
            provider: 'google_apps_script'
          };
        }
        throw new Error((res && res.message) || 'Gagal upload foto ke Google Apps Script.');
      }).catch(function(err) {
        clearTimeout(timer);
        if (n < maxAttempts) {
          return new Promise(function(res) { setTimeout(res, 2000); }).then(function() {
            return attempt(n + 1);
          });
        }
        throw err;
      });
    }

    return attempt(1);
  }

  function hasValidGasWebhook(gasOpts) {
    return !!(gasOpts && gasOpts.webhook && String(gasOpts.webhook).indexOf('script.google.com') !== -1);
  }

  function uploadPhoto(opts) {
    opts = opts || {};
    var category = String(opts.category || 'presensi').trim().toLowerCase();
    var isPublic = (category === 'saran_publik');
    var maxBytes = opts.maxBytes || (isPublic ? MAX_BYTES_PUBLIC : MAX_BYTES_GENERAL);
    var provider = isPublic
      ? 'cloudflare_r2'
      : String(opts.provider || 'cloudflare_r2').trim().toLowerCase();
    var source = opts.canvas || opts.file;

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
      var r2Opts = {
        category: category,
        companySlug: opts.companySlug,
        timeoutMs: opts.timeoutMs
      };

      // Kategori saran_publik: selalu Cloudflare R2, TANPA fallback Apps Script
      if (isPublic) {
        return uploadPhotoToR2(comp.dataUrl, r2Opts);
      }

      if (provider === 'cloudflare_r2') {
        return uploadPhotoToR2(comp.dataUrl, r2Opts).catch(function(r2Err) {
          // Fallback otomatis ke Apps Script hanya untuk kategori non-publik bila webhook tersedia
          if (hasValidGasWebhook(opts.fallbackGas)) {
            return uploadPhotoToGas(comp.dataUrl, opts.fallbackGas).then(function(gasRes) {
              gasRes.fallbackUsed = true;
              return gasRes;
            });
          }
          throw r2Err;
        });
      }

      // Provider = google_apps_script
      if (hasValidGasWebhook(opts.fallbackGas)) {
        return uploadPhotoToGas(comp.dataUrl, opts.fallbackGas);
      }

      // Bila webhook GAS kosong tapi pemanggil mengizinkan R2 (misal form bukti foto admin/evaluasi)
      if (opts.allowR2WhenNoGas) {
        return uploadPhotoToR2(comp.dataUrl, r2Opts);
      }

      return Promise.reject(new Error('Penyimpanan foto belum dikonfigurasi.'));
    });
  }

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
  window.hrisUploadPhotoToR2 = uploadPhotoToR2;
  window.hrisUploadPhotoToGas = uploadPhotoToGas;
  window.hrisUploadPhoto = uploadPhoto;
  window.hrisCheckR2Health = checkR2Health;
})();
