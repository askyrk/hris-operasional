(function () {
  'use strict';
  const el = id => document.getElementById('quick-' + id);
  const dialog = el('admin');
  const form = el('new');
  const linkTable = 'os_quick_eval_links';
  const entryTable = 'os_quick_eval_entries';
  const wib = {timeZone: 'Asia/Jakarta'};
  const dateTime = iso => new Date(iso).toLocaleString('id-ID', wib);
  let session;

  function allowed() {
    return window.HR_ACCESS?.loaded && window.hrCanAccess('eval', 'export_sensitive');
  }
  function current(s) {
    return s && session === s && dialog.open && s.access === window.HR_ACCESS &&
      s.company === activeCompany?.id && allowed();
  }
  function scoped(s, link) {
    return current(s) && link.company_id === s.company && link.location_ids.length &&
      link.location_ids.every(id => s.locations.has(id) && window.hrIsLocationAllowed(id));
  }
  function status(message, error = false) {
    el('status').textContent = message;
    el('status').classList.toggle('text-rose-500', error);
  }
  function resetForm() {
    form.reset();
    form.elements.period.value = new Date().toLocaleDateString('id-ID', {...wib,month:'long',year:'numeric'});
    form.elements.expires.min = getTodayWIB();
  }

  // PostgREST membatasi banyaknya baris per respons, termasuk saat ekspor.
  async function readRows(s, table, columns, filter = q => q) {
    const rows = [];
    while (current(s)) {
      const query = sb.from(table).select(columns, {count:'exact'}).eq('company_id', s.company);
      const {data, count, error} = await filter(query).order('id').range(rows.length, rows.length + 499);
      if (error || !current(s)) throw new Error('read');
      rows.push(...data);
      if (count != null && rows.length >= count) return rows;
      if (!data.length) {
        if (count == null) return rows;
        throw new Error('incomplete');
      }
    }
    throw new Error('closed');
  }
  function employees(s) {
    return readRows(s, 'hris_employees', 'id,nama_lengkap,jabatan,location_id',
      q => q.eq('status_kerja','AKTIF').in('location_id', Array.from(s.locations.keys())));
  }
  function renderLinks(s, staff, entries) {
    const evaluated = new Map();
    for (const row of entries) {
      if (!evaluated.has(row.link_id)) evaluated.set(row.link_id, new Set());
      evaluated.get(row.link_id).add(row.employee_id);
    }
    const btn = (action, label) => '<button type="button" data-action="' + escapeHtml(action) +
      '" class="rounded-lg text-xs px-3 py-2.5 font-semibold border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 ' +
      (action === 'delete' ? 'text-rose-600 dark:text-rose-400' : '') + '">' + escapeHtml(label) + '</button>';
    el('list').innerHTML = s.links.map(link => {
      const group = staff.filter(p => link.location_ids.includes(p.location_id));
      const done = group.filter(p => evaluated.get(link.id)?.has(p.id)).length;
      const expired = link.expires_at && Date.parse(link.expires_at) <= Date.now();
      const state = expired ? 'Kedaluwarsa' : link.is_active ? 'Aktif' : 'Nonaktif';
      const names = link.location_ids.map(id => s.locations.get(id)).join(', ');
      return '<article data-link="' + escapeHtml(link.id) + '" class="rounded-xl p-4 border border-slate-200 dark:border-slate-700 space-y-2">' +
        '<div class="flex items-start justify-between gap-3"><h4 class="font-bold break-words min-w-0">' + escapeHtml(link.title) +
        '</h4><span class="text-xs font-semibold px-2 py-1 rounded-full bg-slate-100 dark:bg-slate-800">' + escapeHtml(state) + '</span></div>' +
        '<p class="text-xs text-slate-600 dark:text-slate-300">' + escapeHtml(link.period_label) + ' · ' + escapeHtml(names) + '</p>' +
        (link.expires_at ? '<p class="text-xs">Batas ' + escapeHtml(dateTime(link.expires_at)) + ' WIB</p>' : '') +
        '<p class="font-bold text-teal-700 dark:text-teal-300">' + escapeHtml(done + '/' + group.length) + ' dinilai</p>' +
        '<div class="flex flex-wrap gap-2">' + btn('copy','Salin Link') + btn('toggle',link.is_active ? 'Nonaktifkan' : 'Aktifkan') +
        btn('excel','Export Excel (.xlsx)') + btn('delete','Hapus') + '</div></article>';
    }).join('') || '<p class="text-slate-500 dark:text-slate-300">Belum ada link. Pilih Buat Link Baru untuk memulai.</p>';
  }
  async function refresh(s) {
    if (!current(s) || !s.locations.size) return;
    const version = ++s.version;
    try {
      const [links, staff, entries] = await Promise.all([
        readRows(s,linkTable,'id,company_id,title,period_label,location_ids,token,is_active,expires_at,created_at'),
        employees(s), readRows(s,entryTable,'link_id,employee_id')
      ]);
      if (!current(s) || s.version !== version) return;
      s.links = links.filter(link => scoped(s,link)).sort((a,b) => b.created_at.localeCompare(a.created_at));
      renderLinks(s,staff,entries);
    } catch {
      if (current(s) && s.version === version) status('Daftar gagal diperbarui. Periksa koneksi dan pemasangan SQL Penilaian Khusus.',true);
    }
  }

  async function exportExcel(s, link) {
    const fields = 'employee_id,evaluator_name,evaluator_role,score_disiplin,score_kualitas,score_tanggung_jawab,' +
      'score_sikap,score_kerjasama,avg_score,recommendation,notes,submitted_at,updated_at';
    const [staff, rows] = await Promise.all([
      employees(s), readRows(s,entryTable,fields,q => q.eq('link_id',link.id))
    ]);
    if (!scoped(s,link)) return;
    const results = new Map(rows.map(r => [r.employee_id,r]));
    const data = [['No','Lokasi','Nama Karyawan','Jabatan','Status','Penilai','Jabatan Penilai',
      'Kedisiplinan','Kualitas Kerja','Tanggung Jawab','Sikap & Kerapian','Kerja Sama','Rata-rata','Rekomendasi','Catatan','Waktu Input (WIB)']];
    const group = staff.filter(p => link.location_ids.includes(p.location_id));
    group.sort((a,b) => s.locations.get(a.location_id).localeCompare(s.locations.get(b.location_id),'id') ||
      (a.nama_lengkap || '').localeCompare(b.nama_lengkap || '','id'));
    group.forEach((p,i) => {
      const r = results.get(p.id);
      data.push([i+1,s.locations.get(p.location_id),p.nama_lengkap,p.jabatan,r ? 'Sudah Dinilai' : 'Belum Dinilai',
        r?.evaluator_name,r?.evaluator_role,r?.score_disiplin,r?.score_kualitas,r?.score_tanggung_jawab,
        r?.score_sikap,r?.score_kerjasama,r ? Number(r.avg_score) : null,r?.recommendation,r?.notes,
        r ? dateTime(r.updated_at || r.submitted_at) : '']);
    });
    const sheet = XLSX.utils.aoa_to_sheet(data);
    sheet['!cols'] = [6,24,30,22,18,24,22,15,16,20,20,15,13,22,48,25].map(wch => ({wch}));
    sheet['!autofilter'] = {ref:sheet['!ref']};
    for (let i=2; i<=data.length; i++) if (sheet['M'+i]) sheet['M'+i].z = '0.00';
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,sheet,'Penilaian Khusus');
    const name = (link.title + '-' + link.period_label).replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,120);
    XLSX.writeFile(book,name + '.xlsx');
    status('Excel dibuat untuk ' + group.length + ' karyawan aktif.');
  }

  async function perform(s, action) {
    if (!current(s) || s.busy) return;
    s.busy = true;
    form.querySelector('button').disabled = true;
    status('Memproses…');
    try {
      await action();
    } catch {
      if (current(s)) status('Tindakan gagal. Periksa koneksi dan hak akses, lalu coba lagi.',true);
    } finally {
      s.busy = false;
      if (current(s)) form.querySelector('button').disabled = false;
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    const s = session;
    perform(s, async () => {
      const fields = new FormData(form);
      const title = fields.get('title').trim();
      const period = fields.get('period').trim();
      const ids = fields.getAll('location');
      const expires = fields.get('expires');
      if (!title || !period || !ids.length || !ids.every(id => s.locations.has(id) && window.hrIsLocationAllowed(id))) {
        return status('Isi judul, periode, dan pilih minimal satu lokasi.',true);
      }
      const {error} = await sb.from(linkTable).insert({
        company_id:s.company, title, period_label:period, location_ids:ids,
        expires_at:expires ? expires + 'T23:59:59.999+07:00' : null, created_by:s.access.user_id
      });
      if (error) throw error;
      if (!current(s)) return;
      resetForm();
      el('create').open = false;
      status('Link berhasil dibuat.');
      await refresh(s);
    });
  };
  el('list').onclick = event => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    const s = session;
    if (!action || !current(s)) return;
    const link = s.links.find(q => q.id === event.target.closest('[data-link]').dataset.link);
    if (!link || !scoped(s,link)) return;
    perform(s, async () => {
      if (action === 'copy') {
        const url = new URL('/penilaian',location.origin);
        url.searchParams.set('token',link.token);
        try { await navigator.clipboard.writeText(url.href); if (current(s)) status('Link disalin.'); }
        catch { if (current(s)) { status(''); prompt('Salin link ini',url.href); } }
        return;
      }
      if (action === 'excel') return exportExcel(s,link);
      if (action === 'delete' && !confirm('Hapus “' + link.title + '” beserta semua nilainya? Tindakan ini tidak dapat dibatalkan.')) return status('');
      const table = sb.from(linkTable);
      const query = action === 'delete' ? table.delete() : table.update({is_active:!link.is_active});
      const {error} = await query.eq('company_id',s.company).eq('id',link.id).select('id').single();
      if (error) throw error;
      if (!current(s)) return;
      status(action === 'delete' ? 'Link dan nilainya dihapus.' : 'Status link diperbarui.');
      await refresh(s);
    });
  };

  el('refresh').onclick = () => { status(''); refresh(session); };
  dialog.onclose = () => {
    clearInterval(session?.timer);
    clearTimeout(session?.pending);
    if (session?.channel) sb.removeChannel(session.channel);
    session = null;
    el('list').replaceChildren();
    el('locations').replaceChildren();
  };
  window.openQuickEval = function () {
    if (!allowed() || dialog.open) return;
    const locations = new Map(hrCache.locations.filter(l => window.hrIsLocationAllowed(l.id) &&
      (!l.company_id || l.company_id === activeCompany.id)).map(l => [l.id,l.nama_lokasi]));
    const s = session = {access:window.HR_ACCESS,company:activeCompany.id,locations,links:[],version:0};
    el('locations').innerHTML = Array.from(locations, ([id,name]) =>
      '<label class="flex gap-2 items-center p-2"><input type="checkbox" name="location" value="' +
      escapeHtml(id) + '">' + escapeHtml(name) + '</label>').join('');
    resetForm();
    form.querySelector('button').disabled = !locations.size;
    el('create').open = false;
    status(locations.size ? '' : 'Tidak ada lokasi yang diizinkan.');
    el('list').textContent = locations.size ? 'Memuat link…' : '';
    dialog.showModal();
    refresh(s);
    // Cadangan untuk instalasi tanpa publikasi Realtime.
    s.timer = setInterval(() => {
      if (!current(s)) { if (session === s) dialog.close(); return; }
      if (!document.hidden && !s.busy) refresh(s);
    },15000);
    s.channel = sb.channel('quick-eval-' + s.company)
      .on('postgres_changes',{event:'*',schema:'public',table:entryTable,filter:'company_id=eq.' + s.company},
        () => {
          if (!current(s) || s.busy || document.hidden) return;
          clearTimeout(s.pending);
          s.pending = setTimeout(() => refresh(s), 350);
        }).subscribe();
  };
})();
