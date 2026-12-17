(function () {
  'use strict';
  const el = id => document.getElementById(id);
  const token = (new URLSearchParams(location.search).get('token') || '').trim();
  let indicators, candidateCount = 0, candidateLimit = 3;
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

  function render() {
    el('progress').textContent = entries.size + ' / ' + people.length + ' karyawan sudah dinilai';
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
        (entry ? '<span class="text-right text-xs font-bold text-teal-700 dark:text-teal-300 shrink-0">Sudah Dinilai<br>' +
          (entry.is_top_candidate ? '<span class="inline-block rounded-full px-2 py-1 bg-teal-50 dark:bg-teal-950">Kandidat Terbaik</span><br>' : '') +
          escapeHtml(entry.weighted_score == null ? Number(entry.avg_score).toFixed(2) + ' / 5 (lama)' :
            Number(entry.weighted_score).toFixed(1) + ' / 100') + ' · Edit</span>' :
          '<span class="text-xs font-semibold shrink-0">Belum Dinilai ›</span>') + '</button>';
    }).join('') || '<p class="card text-center">Tidak ada karyawan yang sesuai.</p>';
  }
  el('search').oninput = el('location').onchange = render;
  el('tabs').onclick = event => {
    if (event.target.dataset.mode) { mode = event.target.dataset.mode; render(); }
  };

  function scoreFields(items, entry) {
    return items.map(([key,label,weight]) =>
      '<fieldset><legend class="font-semibold mb-1">' + escapeHtml(label) +
      ' <span class="inline-block rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-xs">' +
      escapeHtml(weight) + '%</span></legend><div class="grid grid-cols-5 gap-2">' +
      [1,2,3,4,5].map(n => '<label class="cursor-pointer"><input type="radio" class="scale sr-only" required name="' +
        escapeHtml(key) + '" value="' + escapeHtml(n) + '"' + (entry[key] === n ? ' checked' : '') +
        '><span class="choice flex items-center justify-center text-base">' + escapeHtml(n) + '</span></label>').join('') +
      '</div></fieldset>').join('');
  }

  function updateForm() {
    const scores = indicators.all.map(([key]) => Number(form.elements[key].value));
    const complete = scores.every(Boolean);
    const points = scores.reduce((sum,score,i) => sum + score * indicators.all[i][2], 0);
    el('average').textContent = (complete ? (points / 100).toFixed(2) : '—') + ' / 5.00';
    el('final-score').textContent = (complete ? (points / 5).toFixed(1) : '—') + ' / 100';
    const candidate = el('candidate');
    const others = candidateCount - Number(!!entries.get(selected.id)?.is_top_candidate);
    candidate.disabled = others >= candidateLimit;
    if (candidate.disabled) candidate.checked = false;
    el('quota').textContent = (others + Number(candidate.checked)) + '/' + candidateLimit + ' terpakai' +
      (candidate.disabled ? ' · Kuota penuh. Lepas tanda kandidat lain terlebih dahulu.' : '');
    const reasons = [];
    if (scores.some(n => n && n <= 2)) reasons.push('nilai 1–2');
    const rec = el('recommendation').value;
    if (['Perlu Pembinaan','Sangat Baik'].includes(rec)) reasons.push(rec);
    if (complete && points >= 480) reasons.push('skor ≥ 4,80');
    if (candidate.checked) reasons.push('Kandidat Terbaik');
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
    el('category').textContent = 'B. Indikator Khusus — ' + indicators.category + ' (40%)';
    el('general').innerHTML = scoreFields(indicators.general, entry);
    el('special').innerHTML = scoreFields(indicators.special,
      entry.role_category === indicators.category ? entry : {});
    el('candidate').checked = !!entry.is_top_candidate;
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
      is_top_candidate: el('candidate').checked,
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
      if (data?.top_candidate_count != null) candidateCount = data.top_candidate_count;
      if (!data?.ok) { el('error').textContent = data?.error || 'Periksa penilaian.'; return; }
      entries.set(selected.id, {...entry, avg_score:data.avg_score, weighted_score:data.weighted_score, role_category:data.role_category});
      editor.close();
      render();
      el('progress').textContent += ' · Tersimpan';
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
          el('period').textContent = data.period_label;
          candidateCount = data.top_candidate_count;
          candidateLimit = data.max_top_candidates;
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
