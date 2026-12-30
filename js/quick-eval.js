(function () {
  'use strict';
  const el = id => document.getElementById(id);
  const token = (new URLSearchParams(location.search).get('token') || '').trim();
  let indicators;
  const entries = new Map();
  let people = [], mode = 'all', selected, storageKey;
  const editor = el('editor');
  const form = el('evaluation');
  el('theme').onclick = () => document.documentElement.classList.toggle('dark');

  // Hindari menyimpan token akses sebagai kunci localStorage.
  async function restoreIdentity(link) {
    el('author').value = link.evaluator_name || '';
    el('role').value = link.evaluator_role || 'Korlap';
    try {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
      storageKey = 'quick-eval:' + Array.from(new Uint8Array(hash)).join('-');
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved && saved.until > Date.now()) {
        el('author').value = saved.name?.trim() || el('author').value;
        el('role').value = saved.role?.trim() || el('role').value;
      } else localStorage.removeItem(storageKey);
    } catch {}
  }
  function rememberIdentity() {
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify({
        name: el('author').value.trim(), role: el('role').value.trim(), until: Date.now() + 86400000
      }));
    } catch {}
  }
  el('author').onchange = el('role').onchange = rememberIdentity;

  const topDialog = el('top-dialog');
  const topList = el('top-list');
  const topSearch = el('top-search');
  const topSave = el('top-save');
  const complete = () => people.length > 0 && people.every(p => hrWeightedEntry(entries.get(p.id)));
  const limit = () => Math.min(3, people.length);
  const topTitle = () => 'Pilih ' + limit() + ' Karyawan Terbaik';
  const chosenCount = () => people.filter(p => entries.get(p.id)?.is_top_candidate === true).length;
  let options = [], savingTop = false;

  function filterCandidates() {
    const query = topSearch.value.trim().toLowerCase();
    for (const {row, person} of options) row.hidden = !(person.nama || '').toLowerCase().includes(query);
    el('top-empty').hidden = options.some(o => !o.row.hidden);
  }
  function updateCandidates() {
    const count = options.filter(o => o.box.checked).length;
    for (const {box, reason} of options) {
      box.disabled = savingTop || (!box.checked && count >= limit());
      reason.parentElement.hidden = !box.checked;
      reason.required = box.checked;
      reason.disabled = savingTop || !box.checked;
    }
    el('top-count').textContent = count + ' / ' + limit() + ' dipilih';
    topSave.disabled = savingTop || !count;
    topSave.textContent = savingTop ? 'Menyimpan…' : 'Simpan ' + limit() + ' Terbaik';
    topSearch.disabled = el('top-later').disabled = savingTop;
  }
  function openCandidates() {
    if (!complete() || topDialog.open) return;
    el('top-title').textContent = topTitle();
    el('top-description').textContent = 'Semua karyawan sudah dinilai. Pilih maksimal ' + limit() +
      ' karyawan terbaik dan tulis alasan untuk setiap pilihan.';
    el('top-error').textContent = topSearch.value = '';
    topList.replaceChildren();
    options = people.map(person => {
      const entry = entries.get(person.id);
      const row = document.createElement('div');
      row.className = 'py-2';
      row.innerHTML = '<label class="flex min-h-11 items-center gap-3 cursor-pointer">' +
        '<input type="checkbox" class="size-5 shrink-0 accent-teal-700 disabled:opacity-40">' +
        '<span class="min-w-0 break-words"><strong>' + escapeHtml(person.nama) + '</strong>' +
        '<span class="block text-xs text-slate-500 dark:text-slate-300">' +
        escapeHtml([person.jabatan,person.location_name].filter(Boolean).join(' · ')) + '</span></span></label>' +
        '<label class="block mt-1 text-xs font-semibold">Alasan dipilih (minimal 5 karakter)' +
        '<input type="text" class="field" minlength="5" placeholder="Contoh kontribusi karyawan"></label>';
      const [box, reason] = row.querySelectorAll('input');
      box.checked = !!entry.is_top_candidate;
      reason.value = entry.top_candidate_reason || '';
      topList.append(row);
      return {row, person, box, reason};
    });
    filterCandidates();
    updateCandidates();
    topDialog.showModal();
    topList.scrollTop = 0;
  }
  el('top-open').onclick = openCandidates;
  el('top-later').onclick = () => topDialog.close();
  topDialog.oncancel = event => { if (savingTop) event.preventDefault(); };
  topSearch.oninput = filterCandidates;
  topSearch.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
  topList.onchange = event => {
    if (event.target.type === 'checkbox') updateCandidates();
  };
  el('top-form').onsubmit = async event => {
    event.preventDefault();
    if (savingTop || !complete()) return;
    const checked = options.filter(o => o.box.checked);
    if (!checked.length || checked.length > limit()) return;
    const invalid = checked.find(o => Array.from(o.reason.value.trim()).length < 5);
    if (invalid) {
      topSearch.value = '';
      filterCandidates();
      el('top-error').textContent = 'Isi alasan minimal 5 karakter untuk ' + invalid.person.nama + '.';
      invalid.reason.focus();
      return;
    }
    const candidates = checked.map(o => ({employee_id:o.person.id, reason:o.reason.value.trim()}));
    savingTop = true;
    updateCandidates();
    el('top-error').textContent = '';
    try {
      const {data,error} = await sb.rpc('os_quick_eval_set_top_candidates', {
        p_token:token, p_candidates:candidates
      });
      if (error) throw error;
      if (!data?.ok) {
        el('top-error').textContent = data?.error || 'Periksa kembali pilihan kandidat.';
        return;
      }
      const reasons = new Map(candidates.map(c => [c.employee_id,c.reason]));
      for (const [id,entry] of entries) {
        entry.is_top_candidate = reasons.has(id);
        entry.top_candidate_reason = reasons.get(id) || null;
      }
      topDialog.close();
      render();
      el('progress').textContent += ' · Pilihan terbaik tersimpan';
    } catch {
      el('top-error').textContent = 'Pilihan gagal disimpan. Periksa koneksi dan coba lagi.';
    } finally {
      savingTop = false;
      updateCandidates();
    }
  };

  function render() {
    el('top-open').hidden = !complete();
    const count = chosenCount();
    el('top-open').textContent = count ? 'Ubah Pilihan ' + limit() + ' Terbaik (' + count + '/' + limit() + ')' : topTitle();
    el('progress').textContent = entries.size + ' / ' + people.length + ' karyawan sudah dinilai';
    if (people.some(p=>entries.has(p.id) && !hrWeightedEntry(entries.get(p.id)))) {
      el('progress').textContent += ' · Perbarui nilai lama sebelum memilih kandidat terbaik.';
    }
    el('bar').max = people.length || 1;
    el('bar').value = entries.size;
    for (const button of el('tabs').children) button.setAttribute('aria-pressed', button.dataset.mode === mode);
    const query = el('search').value.trim().toLowerCase();
    const loc = el('location').value;
    el('people').innerHTML = people.filter(p =>
      (!loc || loc === p.location_id) && (p.nama || '').toLowerCase().includes(query) &&
      (mode === 'all' || entries.has(p.id) === (mode === 'done'))
    ).map(p => {
      const entry = entries.get(p.id);
      return '<button class="card w-full flex items-center justify-between gap-3 text-left hover:border-teal-500" data-id="' + escapeHtml(p.id) + '">' +
        '<span class="min-w-0 break-words"><strong>' + escapeHtml(p.nama) + '</strong>' +
        '<span class="block mt-1 text-xs text-slate-500 dark:text-slate-300">' + escapeHtml([p.jabatan,p.location_name].filter(Boolean).join(' · ')) + '</span></span>' +
        (entry ? '<span class="text-right text-xs font-bold text-teal-700 dark:text-teal-300 shrink-0">' +
          (hrWeightedEntry(entry) ? 'Sudah Dinilai' : 'Perbarui nilai lama') + '<br>' +
          (hrWeightedEntry(entry) && entry.is_top_candidate === true ? '<span class="inline-block rounded-full px-2 py-1 bg-teal-50 dark:bg-teal-950">Kandidat Terbaik</span><br>' : '') +
          '</span>' :
          '<span class="text-xs font-semibold shrink-0">Belum Dinilai ›</span>') + '</button>';
    }).join('') || '<p class="card text-center">Tidak ada karyawan yang sesuai.</p>';
  }
  el('search').oninput = el('location').onchange = render;
  el('tabs').onclick = event => {
    if (event.target.dataset.mode) { mode = event.target.dataset.mode; render(); }
  };

  function scoreFields(items, entry) {
    return items.map(([key,label]) =>
      '<fieldset><legend class="font-semibold mb-1">' + escapeHtml(label) +
      '</legend><div class="grid grid-cols-5 gap-2">' +
      [1,2,3,4,5].map(n => '<label class="cursor-pointer"><input type="radio" class="scale sr-only" required name="' +
        escapeHtml(key) + '" value="' + escapeHtml(n) + '"' + (entry[key] === n ? ' checked' : '') +
        '><span class="choice flex items-center justify-center text-base">' + escapeHtml(n) + '</span></label>').join('') +
      '</div></fieldset>').join('');
  }

  function updateForm() {
    const scores = indicators.all.map(([key]) => Number(form.elements[key].value));
    const reasons = [];
    if (scores.some(n => n && n <= 2)) reasons.push('nilai 1–2');
    const rec = el('recommendation').value;
    if (['Perlu Pembinaan','Sangat Baik'].includes(rec)) reasons.push(rec);
    const required = reasons.length > 0;
    el('required').hidden = !required;
    el('hint').textContent = required ? 'Minimal 5 karakter untuk ' + reasons.join(', ') + '.' : 'Opsional';
    el('notes').required = required;
    el('notes').setCustomValidity(required && Array.from(el('notes').value.trim()).length < 5 ? 'Isi minimal 5 karakter.' : '');
  }
  form.oninput = updateForm;
  el('people').onclick = event => {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    for (const input of [el('author'), el('role')]) {
      input.value = input.value.trim();
      if (!input.reportValidity()) return;
    }
    rememberIdentity();
    selected = people.find(p => p.id === button.dataset.id);
    const entry = entries.get(selected.id) || {};
    el('person').textContent = selected.nama;
    el('detail').textContent = [selected.jabatan,selected.location_name].filter(Boolean).join(' · ');
    indicators = window.quickEvalIndicators(selected.jabatan);
    el('category').textContent = 'B. Indikator Khusus — ' + indicators.category;
    el('general').innerHTML = scoreFields(indicators.general, entry);
    el('special').innerHTML = scoreFields(indicators.special,
      entry.role_category === indicators.category ? entry : {});
    el('notes').value = entry.notes || '';
    el('recommendation').value = entry.recommendation || '';
    el('error').textContent = '';
    updateForm();
    editor.showModal();
    editor.scrollTop = 0;
  };
  el('close').onclick = () => editor.close();
  editor.oncancel = e => { if (el('save').disabled) e.preventDefault(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (el('save').disabled || !form.reportValidity()) return;
    const entry = {
      employee_id: selected.id, evaluator_name: el('author').value.trim(), evaluator_role: el('role').value.trim(),
      recommendation: el('recommendation').value, notes: el('notes').value.trim()
    };
    for (const [key] of indicators.all) entry[key] = Number(form.elements[key].value);
    const args = { p_token: token };
    for (const [key,value] of Object.entries(entry)) args['p_' + key] = value;
    el('save').disabled = el('close').disabled = true;
    for (const field of form.querySelectorAll('input,select,textarea')) field.disabled = true;
    el('save').textContent = 'Menyimpan…';
    try {
      const {data,error} = await sb.rpc('os_quick_eval_submit_entry', args);
      if (error) throw error;
      if (!data?.ok) { el('error').textContent = data?.error || 'Periksa penilaian.'; return; }
      const wasComplete = complete();
      entries.set(selected.id, {...entries.get(selected.id), ...entry, weighted_score:data.weighted_score,avg_score:data.avg_score,role_category:data.role_category});
      editor.close();
      render();
      el('progress').textContent += ' · Tersimpan';
      if (!wasComplete && complete() && !chosenCount()) openCandidates();
    } catch {
      el('error').textContent = 'Gagal menyimpan. Periksa koneksi dan coba lagi.';
    } finally {
      for (const field of form.querySelectorAll('input,select,textarea')) field.disabled = false;
      el('save').disabled = el('close').disabled = false;
      el('save').textContent = 'Simpan Penilaian';
      if (editor.open) updateForm();
    }
  };

  async function init() {
    let message = 'Link tidak valid, nonaktif, atau kedaluwarsa.';
    try {
      if (token) {
        const {data,error} = await sb.rpc('os_quick_eval_get_context', {p_token: token});
        if (error) throw error;
        if (data?.ok) {
          await restoreIdentity(data);
          el('title').textContent = data.title;
          const scope = data.scope_type === 'korlap' ? 'Anggota Binaan Korlap di lokasi terpilih'
            : data.scope_type === 'specific' ? 'Anggota pilihan HR'
            : data.scope_type === 'location' ? 'Seluruh personel di lokasi terpilih' : 'Cakupan sesuai tautan HR';
          el('period').textContent = data.period_label + ' · ' + scope;
          people = data.employees;
          for (const entry of data.entries) entries.set(entry.employee_id,entry);
          if (data.locations.length > 1) {
            for (const loc of data.locations) el('location').add(new Option(loc.name, loc.id));
            el('location').classList.remove('hidden');
          }
          render();
          el('content').hidden = false;
          return;
        }
      }
    } catch { message = 'Gagal memuat penilaian. Periksa koneksi dan muat ulang halaman.'; }
    el('title').textContent = 'Penilaian tidak tersedia';
    el('message').textContent = message;
    el('message').classList.remove('hidden');
  }
  init();
})();
