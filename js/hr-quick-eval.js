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
    session.selected.clear();
    updateScope(session);
    form.elements.period.value = new Date().toLocaleDateString('id-ID', {...wib,month:'long',year:'numeric'});
    form.elements.expires.min = getTodayWIB();
  }

  // PostgREST membatasi banyaknya baris per respons, termasuk saat ekspor.
  async function readRows(s, table, columns, filter = q => q) {
    const result = await hrPages(() => {
      if (!current(s)) throw new Error('closed');
      const query = hrSelect(table,columns).eq('company_id',s.company);
      if (table === linkTable) hrScopeQuery(query,'location_ids');
      if (table === entryTable) hrScopeQuery(query);
      return filter(query);
    });
    if (!current(s)) throw new Error('closed');
    return result.data;
  }
  function employees(s) {
    return readRows(s, 'hris_employees', 'id,nama_lengkap,jabatan,location_id',
      q => q.eq('status_kerja','AKTIF').in('location_id', Array.from(s.locations.keys())));
  }
  function targetStaff(staff, link) {
    const ids = link.employee_ids?.length ? new Set(link.employee_ids) : null;
    const team = link.korlap_id ? session.teams?.get(link.korlap_id) : null;
    return staff.filter(p => link.location_ids.includes(p.location_id) && (!ids || ids.has(p.id)) &&
      (!link.korlap_id || team?.has(p.id)));
  }
  function scopeLabel(link) {
    if (link.korlap_id) return 'Anggota Binaan Korlap · ' + (session.leaders?.get(link.korlap_id) || 'tidak aktif');
    return link.employee_ids?.length ? link.employee_ids.length + ' anggota dipilih' : 'Seluruh personel di lokasi terpilih';
  }
  function updateScope(s) {
    const locations = new FormData(form).getAll('location');
    el('scope').hidden = !locations.length;
    el('leader').hidden = form.elements.scope.value !== 'korlap';
    el('picker').hidden = form.elements.scope.value !== 'specific';
    s.candidates = targetStaff(s.staff, {location_ids:locations});
    const eligible = new Set(s.candidates.map(p => p.id));
    for (const id of s.selected) if (!eligible.has(id)) s.selected.delete(id);
    const job = el('job');
    const previous = job.value;
    const jobs = new Set(s.candidates.map(p => p.jabatan).filter(Boolean));
    job.replaceChildren(new Option('Semua jabatan',''));
    for (const title of Array.from(jobs).sort()) job.add(new Option(title,title));
    if (jobs.has(previous)) job.value = previous;
    renderMembers(s);
  }
  function renderMembers(s) {
    const search = el('search-name').value.trim().toLowerCase();
    const job = el('job').value;
    s.visible = s.candidates.filter(p => (!job || job === p.jabatan) &&
      (p.nama_lengkap || '').toLowerCase().includes(search));
    el('count').textContent = s.selected.size + ' anggota dipilih';
    el('members').innerHTML = s.visible.map(p =>
      '<label class="flex items-center gap-2 p-2"><input type="checkbox" value="' + escapeHtml(p.id) + '"' +
      (s.selected.has(p.id) ? ' checked' : '') + '><span>' + escapeHtml(p.nama_lengkap) +
      ' · ' + escapeHtml(p.jabatan || '—') + ' · ' + escapeHtml(s.locations.get(p.location_id)) +
      '</span></label>').join('') || 'Tidak ada anggota yang cocok.';
  }
  el('locations').onchange = () => updateScope(session);
  el('scope').onchange = event => {
    if (event.target.name === 'scope') updateScope(session);
  };
  el('search-name').oninput = el('job').onchange = () => renderMembers(session);
  el('members').onchange = ({target}) => {
    if (target.checked) session.selected.add(target.value);
    else session.selected.delete(target.value);
    el('count').textContent = session.selected.size + ' anggota dipilih';
  };
  el('select').onclick = () => {
    for (const p of session.visible) session.selected.add(p.id);
    renderMembers(session);
  };
  el('clear').onclick = () => {
    session.selected.clear();
    renderMembers(session);
  };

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
      const group = targetStaff(staff,link);
      const done = group.filter(p => evaluated.get(link.id)?.has(p.id)).length;
      const expired = link.expires_at && Date.parse(link.expires_at) <= Date.now();
      const state = expired ? 'Kedaluwarsa' : link.is_active ? 'Aktif' : 'Nonaktif';
      const names = link.location_ids.map(id => s.locations.get(id)).join(', ');
      return '<article data-link="' + escapeHtml(link.id) + '" class="rounded-xl p-4 border border-slate-200 dark:border-slate-700 space-y-2">' +
        '<div class="flex items-start justify-between gap-3"><h4 class="font-bold break-words min-w-0">' + escapeHtml(link.title) +
        '</h4><span class="text-xs font-semibold px-2 py-1 rounded-full bg-slate-100 dark:bg-slate-800">' + escapeHtml(state) + '</span></div>' +
        '<p class="text-xs text-slate-600 dark:text-slate-300">' + escapeHtml(link.period_label) + ' · ' + escapeHtml(names) + '</p>' +
        '<div class="flex items-center gap-2 flex-wrap text-xs">' + escapeHtml(link.evaluator_name || '') +
        '<span class="rounded-full px-2 py-1 bg-slate-100 dark:bg-slate-800">' + escapeHtml(scopeLabel(link)) + '</span></div>' +
        (link.expires_at ? '<p class="text-xs">Batas ' + escapeHtml(dateTime(link.expires_at)) + ' WIB</p>' : '') +
        '<p class="font-bold text-teal-700 dark:text-teal-300">' + escapeHtml(done + '/' + group.length) + ' dinilai</p>' +
        '<div class="flex flex-wrap gap-2">' + btn('copy','Salin Link') + btn('toggle',link.is_active ? 'Nonaktifkan' : 'Aktifkan') +
        btn('excel','Export Excel (.xlsx)') + btn('delete','Hapus') + '</div></article>';
    }).join('') || '<p class="text-slate-500 dark:text-slate-300">Belum ada link. Pilih Buat Link Baru untuk memulai.</p>';
  }
  async function loadTeams(s) {
    const [leaders,relations] = await Promise.all([
      readRows(s,'hris_employees','id,nama_lengkap',q=>hrScopeQuery(q).eq('status_kerja','AKTIF').eq('is_korlap',true)),
      hrPages(()=>hrEvalList('os_korlap_members','id,member_id,korlap_id',s.company))
    ]);
    const teams = new Map(leaders.map(k=>[k.id,new Set()]));
    for (const row of relations.data) {
      if (row.korlap_id!==row.member_id) teams.get(row.korlap_id)?.add(row.member_id);
    }
    return {teams,leaders:new Map(leaders.map(k=>[k.id,k.nama_lengkap]))};
  }
  async function refresh(s) {
    if (!current(s) || !s.locations.size) return;
    const version = ++s.version;
    try {
      const [links, staff, entries, groups] = await Promise.all([
        readRows(s,linkTable,'id,company_id,title,period_label,location_ids,employee_ids,korlap_id,evaluator_name,evaluator_role,token,is_active,expires_at,created_at'),
        employees(s), readRows(s,entryTable,'link_id,employee_id'),loadTeams(s)
      ]);
      if (!current(s) || s.version !== version) return;
      Object.assign(s,groups);
      const leader = el('leader'), previous = leader.value;
      leader.replaceChildren(new Option('Pilih Korlap aktif',''));
      for (const [id,name] of s.leaders) leader.add(new Option(name,id));
      leader.value = previous;
      s.links = links.filter(link => scoped(s,link)).sort((a,b) => b.created_at.localeCompare(a.created_at));
      s.staff = staff.sort((a,b) => (a.nama_lengkap || '').localeCompare(b.nama_lengkap || '', 'id'));
      updateScope(s);
      renderLinks(s,staff,entries);
    } catch {
      if (current(s) && s.version === version) status('Daftar gagal diperbarui. Periksa koneksi dan pemasangan SQL Penilaian Khusus.',true);
    }
  }

  function hrQuickRanks(group,results) {
    const ranked = group.filter(p=>hrWeightedEntry(results.get(p.id)))
      .sort((a,b)=>results.get(b.id).weighted_score-results.get(a.id).weighted_score);
    let previous, rank;
    return new Map(ranked.map((p,i)=>{
      const score = Number(results.get(p.id).weighted_score);
      if (score!==previous) rank=i+1;
      previous=score;
      return [p.id,rank];
    }));
  }

  async function exportExcel(s, link) {
    const fields = 'employee_id,evaluator_name,evaluator_role,role_category,is_top_candidate,top_candidate_reason,score_disiplin,' +
      'score_tanggung_jawab,score_etika,score_kerjasama,score_sop,score_khusus_1,score_khusus_2,score_khusus_3,' +
      'score_kualitas,score_sikap,avg_score,weighted_score,recommendation,notes,submitted_at,updated_at';
    const [staff, rows, groups] = await Promise.all([
      employees(s), readRows(s,entryTable,fields,q => q.eq('link_id',link.id)).catch(error=>{
        if (error.code !== '42703') throw error;
        return readRows(s,entryTable,'employee_id,avg_score,score_kualitas,score_sikap,submitted_at',q=>q.eq('link_id',link.id));
      }),loadTeams(s)
    ]);
    if (!scoped(s,link)) return;
    Object.assign(s,groups);
    const results = new Map(rows.map(r => [r.employee_id,r]));
    const data = [['Peringkat','Lokasi','Nama Karyawan','Jabatan','Kategori Indikator','Status','Kandidat Terbaik','Alasan Kandidat Terbaik',
      'Penilai','Jabatan Penilai','Kedisiplinan (15%)','Tanggung Jawab (15%)','Etika & Perilaku (10%)',
      'Kerja Sama (10%)','Kepatuhan SOP (10%)','Indikator Khusus 1 (20%)','Nilai Khusus 1',
      'Indikator Khusus 2 (10%)','Nilai Khusus 2','Indikator Khusus 3 (10%)','Nilai Khusus 3',
      'Skor Berbobot (1-5)','Skor Akhir (0-100)','Rekomendasi','Catatan','Waktu Input (WIB)']];
    const group = targetStaff(staff,link);
    const ranking = hrQuickRanks(group,results);
    group.sort((a,b) => (ranking.get(a.id) ?? Infinity) - (ranking.get(b.id) ?? Infinity) ||
      (a.nama_lengkap || '').localeCompare(b.nama_lengkap || '','id'));
    const info = [['Korlap / Penilai Link',link.evaluator_name],['Cakupan',scopeLabel(link)]];
    group.forEach((p,i) => {
      const r = results.get(p.id);
      const location = s.locations.get(p.location_id);
      const legacy = r && !hrWeightedEntry(r);
      const indicators = window.quickEvalIndicators(p.jabatan,r?.role_category);
      if (legacy) {
        if (info.length === 2) info.push([],['Lokasi','Nama Karyawan','Kualitas Kerja','Sikap & Kerapian','Rata-rata Lama']);
        info.push([location,p.nama_lengkap,r.score_kualitas,r.score_sikap,hrValidAvg(r.avg_score)]);
      }
      data.push([ranking.get(p.id) ?? null,location,p.nama_lengkap,p.jabatan,
        legacy ? '5 indikator lama' : indicators.category,r ? 'Sudah Dinilai' : 'Belum Dinilai',
        legacy ? 'Belum berbobot' : r ? (r.is_top_candidate === true ? 'Ya' : 'Tidak') : '',r?.top_candidate_reason,r?.evaluator_name,r?.evaluator_role,
        ...indicators.general.map(([key]) => r?.[key]),
        ...indicators.special.flatMap(([key,label]) => [legacy ? '' : label,r?.[key]]),
        hrValidAvg(r?.avg_score),legacy ? null : r?.weighted_score ?? null,r?.recommendation,r?.notes,
        r ? dateTime(r.updated_at || r.submitted_at) : '']);
    });
    const sheet = XLSX.utils.aoa_to_sheet(data);
    sheet['!cols'] = [12,24,30,22,23,18,20,44,24,22,21,25,24,21,23,40,17,40,17,40,17,23,22,22,48,25].map(wch => ({wch}));
    sheet['!autofilter'] = {ref:sheet['!ref']};
    for (let i=2; i<=data.length; i++) {
      for (const col of ['V','W']) if (sheet[col+i]) sheet[col+i].z = '0.00';
    }
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,sheet,'Penilaian Khusus');
    const metadata = XLSX.utils.aoa_to_sheet(info);
    metadata['!cols'] = [28,32,20,22,20].map(wch => ({wch}));
    XLSX.utils.book_append_sheet(book,metadata,'Info Link');
    const name = (link.title + '-' + link.period_label).replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,120);
    XLSX.writeFile(book,name + '.xlsx');
    status('Excel dibuat untuk ' + group.length + ' karyawan aktif.');
  }

  async function perform(s, action) {
    if (!current(s) || s.busy) return;
    s.busy = true;
    form.querySelector('button[type=submit]').disabled = true;
    status('Memproses…');
    try {
      await action();
    } catch {
      if (current(s)) status('Tindakan gagal. Periksa koneksi dan hak akses, lalu coba lagi.',true);
    } finally {
      s.busy = false;
      if (current(s)) form.querySelector('button[type=submit]').disabled = false;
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
      const specific = fields.get('scope') === 'specific';
      const korlap = fields.get('scope') === 'korlap';
      const leader = fields.get('leader');
      if (korlap && (!s.leaders?.has(leader) || !targetStaff(s.staff,{location_ids:ids,korlap_id:leader}).length)) {
        return status('Pilih Korlap aktif dengan anggota di lokasi terpilih.',true);
      }
      const members = targetStaff(s.staff, {location_ids:ids}).filter(p => s.selected.has(p.id));
      if (specific && (!members.length || members.length !== s.selected.size)) {
        return status('Pilih minimal satu anggota aktif di lokasi terpilih.',true);
      }
      const {error} = await sb.from(linkTable).insert({
        korlap_id:korlap ? leader : null,
        evaluator_name:fields.get('evaluator').trim() || (korlap ? s.leaders.get(leader) : null),
        evaluator_role:fields.get('role').trim() || 'Korlap',
        employee_ids:specific ? members.map(p => p.id) : null,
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
    el('members').replaceChildren();
    el('job').replaceChildren();
  };
  window.openQuickEval = function () {
    if (!allowed() || dialog.open) return;
    const locations = new Map(hrCache.locations.filter(l => window.hrIsLocationAllowed(l.id) &&
      (!l.company_id || l.company_id === activeCompany.id)).map(l => [l.id,l.nama_lokasi]));
    const s = session = {access:window.HR_ACCESS,company:activeCompany.id,locations,links:[],staff:[],selected:new Set(),version:0};
    el('locations').innerHTML = Array.from(locations, ([id,name]) =>
      '<label class="flex gap-2 items-center p-2"><input type="checkbox" name="location" value="' +
      escapeHtml(id) + '">' + escapeHtml(name) + '</label>').join('');
    resetForm();
    form.querySelector('button[type=submit]').disabled = !locations.size;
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
