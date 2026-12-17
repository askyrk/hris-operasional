(function () {
  'use strict';
  const el = id => document.getElementById(id);
  const token = (new URLSearchParams(location.search).get('token') || '').trim();
  const aspects = {
    score_disiplin: 'Kedisiplinan', score_kualitas: 'Kualitas Kerja',
    score_tanggung_jawab: 'Tanggung Jawab', score_sikap: 'Sikap & Kerapian', score_kerjasama: 'Kerja Sama'
  };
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
          escapeHtml(Number(entry.avg_score).toFixed(2)) + ' · Edit</span>' :
          '<span class="text-xs font-semibold shrink-0">Belum Dinilai ›</span>') + '</button>';
    }).join('') || '<p class="card text-center">Tidak ada karyawan yang sesuai.</p>';
  }
  el('search').oninput = el('location').onchange = render;
  el('tabs').onclick = event => {
    if (event.target.dataset.mode) { mode = event.target.dataset.mode; render(); }
  };

  function updateForm() {
    const scores = Object.keys(aspects).map(key => Number(form.elements[key].value)).filter(Boolean);
    const required = scores.some(s => s <= 2) || el('recommendation').value === 'Perlu Pembinaan';
    el('average').textContent = scores.length ? (scores.reduce((a,b) => a+b, 0) / scores.length).toFixed(2) : '—';
    el('required').hidden = !required;
    el('hint').textContent = required ? 'Wajib diisi minimal 5 karakter untuk nilai 1–2 atau Perlu Pembinaan.' : 'Opsional';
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
    el('aspects').innerHTML = Object.entries(aspects).map(([key,label]) =>
      '<fieldset><legend class="font-semibold mb-1">' + escapeHtml(label) + '</legend><div class="grid grid-cols-5 gap-2">' +
      [1,2,3,4,5].map(n => '<label class="cursor-pointer"><input type="radio" class="scale sr-only" required name="' +
        escapeHtml(key) + '" value="' + escapeHtml(n) + '"' + (entry[key] === n ? ' checked' : '') +
        '><span class="choice flex items-center justify-center text-base">' + escapeHtml(n) + '</span></label>').join('') +
      '</div></fieldset>').join('');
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
    for (const key of Object.keys(aspects)) entry[key] = Number(form.elements[key].value);
    const args = { p_token: token };
    for (const [key,value] of Object.entries(entry)) args['p_' + key] = value;
    el('save').disabled = el('close').disabled = true;
    for (const field of form.querySelectorAll('input,select,textarea')) field.disabled = true;
    el('save').textContent = 'Menyimpan…';
    try {
      const {data,error} = await sb.rpc('os_quick_eval_submit_entry', args);
      if (error) throw error;
      if (!data?.ok) { el('error').textContent = data?.error || 'Periksa penilaian.'; return; }
      entries.set(selected.id, {...entry, avg_score: data.avg_score});
      editor.close();
      render();
      el('progress').textContent += ' · Tersimpan';
    } catch {
      el('error').textContent = 'Gagal menyimpan. Periksa koneksi dan coba lagi.';
    } finally {
      for (const field of form.querySelectorAll('input,select,textarea')) field.disabled = false;
      el('save').disabled = el('close').disabled = false;
      el('save').textContent = 'Simpan Penilaian';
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
