import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const event = { preventDefault() {} };

test('manual and CSV employee inserts leave PIN creation to PostgreSQL', async () => {
  const {c,element} = portal();
  c.HR_ACCESS.permissions.actions.push('export_sensitive');
  c.activeFeatures.people_import_csv=true;
  c.hrCache.locations[0].kode_lokasi='HQ';
  c.employeePages=async()=>({data:[]});
  c.loadHrData=async()=>true;
  c.hrLogAudit=c.closeModal=()=>{};
  const batches=[], notices=[];
  c.showToast=msg=>notices.push(msg);
  c.sb.from=table=>table==='hris_employees' ? {
    insert(rows) {
      batches.push(rows);
      const data=rows.map(row=>({id:row.nik_karyawan,nik_karyawan:row.nik_karyawan}));
      return {select:()=>({data,single:async()=>({data:data[0]})})};
    }
  } : {insert:async()=>({}),upsert:async rows=>({count:rows.length})};
  c.sb.rpc=async(name,args)=>{
    assert.equal(name,'hr_import_employees');
    batches.push(args.p_rows);
    return {data:{ok:true,count:args.p_rows.length}};
  };
  c.openAddEmpModal();
  assert.match(element('modal-body').innerHTML,/6 digit terakhir NIK KTP/);
  element('f-ktp').value='3200000000004567';
  element('f-loc').value='loc';
  c.addEmployee(event);
  await new Promise(resolve=>setImmediate(resolve));

  c.openImportCsvModal();
  assert.match(element('modal-body').innerHTML,/Reset PIN/);
  const csv=['nik_ktp,nama_lengkap,kode_lokasi,pin,pin_code,pin_hash'];
  for(let i=0;i<26;i++) csv.push('32000000000000'+String(i).padStart(2,'0')+',Staff '+i+',HQ,123456,456789,invalid');
  c.csvImportState.rows=c.csvReadRows(csv.join('\n'));
  c.csvImportState.index=await c.csvIdentityIndex(c.HR_ACCESS);
  c.csvValidateAll();
  await c.csvCommit();
  assert.deepEqual(batches.map(rows=>rows.length),[1,25,1]);
  for(const row of batches.flat()) {
    assert.match(row.nik_ktp,/^\d{16}$/);
    assert.ok(!Object.keys(row).some(key=>key.startsWith('pin')));
  }
  assert.equal(notices.length,2);
  for(const msg of notices) assert.match(msg,/6 digit terakhir NIK KTP.*wajib.*Reset PIN/);
});

test('HR filters each list by location before pagination and omits unauthorized fields and menus', async () => {
  const {c} = portal();
  const perms = c.HR_ACCESS.permissions;
  perms.allowed_location_ids = ['loc'];
  const queries = [];
  c.sb.from = table => {
    const q = {
      table, filters:[], select(cols){this.cols=cols;return this;},
      eq(){return this;}, order(){return this;},
      in(key,ids){this.filters.push([key,...ids]);return this;},
      range(){this.paged=this.filters.length>0;return this;},
      then(resolve){resolve({data:[],count:0});}
    };
    queries.push(q);
    return q;
  };
  for (const name of ['syncEmpJabatanFilter','renderLocations','renderEmployees','renderBpjs',
    'renderRequests','loadAttendance','hrApplyRbacToUI']) c[name]=()=>{};
  assert.equal(await c.loadHrData(false,true),true);
  assert.deepEqual(queries.map(q=>q.table),['hris_locations','hris_employees','hris_bpjs']);
  assert.match(queries[2].cols,/hris_employees!inner/);
  assert.deepEqual(queries[2].filters,[['hris_employees.location_id','loc']]);
  await c.fetchAttendancePages('id',q=>q.eq('company_id','company'));
  await c.hrEvalList('os_evaluations','id','company');
  await c.hrEvalList('os_korlap_members','id','company');
  assert.match(queries[4].cols,/hris_employees!employee_id!inner/);
  assert.deepEqual(queries[5].filters,[['scope_member_id.location_id','loc'],['scope_korlap_id.location_id','loc']]);
  for (const q of queries) {
    assert.ok(q.filters.length && q.paged!==false,q.table);
    assert.doesNotMatch(q.cols,/\*|nik_ktp|no_kk|no_jkn|no_kpj|no_rekening|face_descriptor|pin_hash/);
  }
  queries.length=0;
  perms.menus=['dashboard'];
  await c.loadHrData(false,true);
  assert.ok(!queries.some(q=>q.table==='hris_bpjs'));
  perms.allowed_location_ids=[];
  assert.throws(()=>c.hrEvalList('os_incidents','id','company'),/akses lokasi/);
});
function portal() {
  const nodes = new Map();
  function element(id) {
    if (!nodes.has(id)) nodes.set(id, {
      value:'', classList:{toggle(){},remove(){},add(){}}, setAttribute(){}, isConnected:true
    });
    return nodes.get(id);
  }
  const document = { getElementById:element, querySelectorAll:() => [] };
  const c = vm.createContext({
    document, location:{origin:'https://example.test'},
    supabase:{createClient:() => ({})}
  });
  c.window = c;
  for (const path of ['config.js','hr.js','js/hr-settings.js']) {
    vm.runInContext(readFileSync(new URL('../'+path,import.meta.url),'utf8'),c);
  }
  c.activeCompany = {id:'company'};
  c.activeFeatures = {people_bpjs:true};
  c.HR_ACCESS = {
    loaded:true, is_active:true, is_super_admin:true, company_id:'company',
    permissions:{menus:['dashboard','lokasi','pengaturan','bpjs','karyawan'],actions:['manage_admins','deactivate_emp'],allowed_location_ids:null}
  };
  c.showToast = () => {};
  c.hrCache.locations = [{id:'loc',company_id:'company',nama_lokasi:'<Kantor>'}];
  c.hrCache.allLocations = c.hrCache.locations;
  return {c,element,document};
}

test('admin recovery button retries the same UID without resending the temporary password', async () => {
  const {c,element,document} = portal();
  const account = {status:'created',role_saved:false,user_id:'uid',email:'new@example.test',temp_password:'one-time-test'};
  let attempts=0, retries=0;
  c.sb.auth={getSession:async()=>({data:{session:{access_token:'token'}}})};
  c.fetch=async()=>{ attempts++;return {ok:true,json:async()=>account}; };
  c._hrSettingsLoadAdmins=()=>{};
  c.sb.rpc=async(name,args)=>{
    assert.equal(name,'hr_admin_finish_provision');
    assert.equal(args.p_user_id,'uid');
    assert.equal(args.p_email,account.email);
    assert.doesNotMatch(JSON.stringify(args),/one-time-test/);
    retries++;
    return {data:{ok:true,user_id:'uid'}};
  };
  c._hrSettingsOpenAdminModal();
  document.querySelector=()=>({value:'ALL'});
  document.querySelectorAll=sel=>sel==='.rbac-menu-chk:checked'?[{value:'dashboard'}]:[];
  element('adm-email').value=account.email;
  element('adm-password').value=account.temp_password;
  element('adm-role').value='custom';
  element('adm-active').checked=true;
  await element('adm-access-form').onsubmit(event);
  assert.match(element('modal-body').innerHTML,/adm-retry/);
  assert.equal(element('adm-password').value,'');
  await element('adm-retry').onclick();
  assert.equal(attempts,1);
  assert.equal(retries,1);
  assert.doesNotMatch(element('modal-body').innerHTML,/adm-retry/);
  assert.match(element('modal-body').innerHTML,/Ganti kata sandi/);
});

for (const [mode,ids] of [['ALL',null],['NONE',[]],['SELECTED',['loc','missing']]]) {
  test('admin edit preserves scope '+mode, async () => {
    const {c,element,document} = portal();
    const user = { id:'existing',permissions:{menus:['dashboard'],actions:[],allowed_location_ids:ids} };
    let saved;
    c.sb.rpc = async (name,params) => {
      if (name==='hr_admin_list_users') return {data:{ok:true,users:[user]}};
      saved = params.p_permissions.allowed_location_ids;
      return {data:{ok:true}};
    };
    await c._hrSettingsLoadAdmins(false);
    c._hrSettingsOpenAdminModal(user.id);
    const html = element('modal-body').innerHTML;
    const checked = [...html.matchAll(/name="adm-loc-scope" value="(\w+)" checked/g)];
    assert.deepEqual(checked.map(r=>r[1]),[mode]);
    assert.ok(html.includes('&lt;Kantor&gt;'));
    const locations = [...html.matchAll(/class="rbac-loc-chk rounded" value="([^"]+)" checked/g)].map(m=>({value:m[1]}));
    document.querySelector = () => ({value:checked[0][1]});
    document.querySelectorAll = selector => ({
      '.rbac-menu-chk:checked':[{value:'dashboard'}],'.rbac-loc-chk:checked':locations
    })[selector] || [];
    element('btn-save-admin').isConnected=false;
    await element('adm-access-form').onsubmit(event);
    assert.deepEqual(saved && Array.from(saved),ids);
  });
}

test('BPJS alert and detail share reveal permission and mask after permission loss', () => {
  const {c,element} = portal();
  const nik='1234567890123456';
  c.hrCache.bpjs=[{id:'x',status_jkn:'BELUM_DAFTAR',status_kpj:'AKTIF',hris_employees:{nik_ktp:nik}}];
  function check(visible) {
    for(const id of ['bpjs-body','dash-bpjs-body']) {
      const html=element(id).innerHTML;
      assert.equal(html.includes(nik),visible);
      assert.equal(html.includes('1234••••••••3456'),!visible);
    }
  }
  c.toggleBpjsIdentity();
  check(false);
  c.HR_ACCESS.permissions.actions.push('export_sensitive');
  c.toggleBpjsIdentity();
  check(true);
  c.HR_ACCESS.permissions.actions=[];
  c.renderBpjs();
  check(false);
});

test('location geometry accepts bounds and rejects empty, non-decimal and partial values', () => {
  const {c} = portal();
  for(const [a,b,r] of [[-90,180,10],[90,-180,50000],[0,0,100],['-7.25','112.75','125']]) {
    assert.deepEqual({...c.locationGeometry(a,b,r)},{latitude:+a,longitude:+b,radius_meter:+r});
  }
  for(const values of [[91,0,10],[0,-181,10],[0,0,9],[0,0,50001],[0,0,12.5],[' ',0,100],
    [0,'',50],[0,0,'23m'],['1e2',0,10],[null,0,10],[NaN,Infinity,0]]) {
    assert.equal(c.locationGeometry(...values),null);
  }
});

test('location writes require location menu, full scope and valid fields', () => {
  const {c,element} = portal();
  const perms=c.HR_ACCESS.permissions;
  let writes=0;
  c.sb.from=()=>{ writes++; throw Error('Unexpected write'); };
  c.hrConfirmAction=()=>{ writes++; };
  for (const prefix of ['l-','ml-']) {
    for(const [k,v] of Object.entries({lat:'-7',lng:'100',rad:'100',nama:'N',kode:'K',kota:'K'})) element(prefix+k).value=v;
  }
  for(const ids of [[],['loc']]) {
    perms.allowed_location_ids=ids;
    c.addLocation(event);
    c.saveLocModal(event,'loc');
    c.toggleLocationActive('loc');
    c.deleteLocation('loc');
    assert.equal(c.locationActions(c.hrCache.locations[0]),'');
  }
  perms.allowed_location_ids=null;
  assert.equal(c.canManageLocations('loc'),true);
  assert.equal(c.canManageLocations('foreign'),false);
  element('l-lat').value='91';
  element('ml-rad').value='0';
  c.addLocation(event);
  c.saveLocModal(event,'loc');
  perms.menus=[];
  assert.equal(c.canManageLocations(),false);
  assert.equal(writes,0);
});

test('master deletes use one RPC per inactive record, never multiple browser deletes', async () => {
  const {c} = portal();
  const calls=[],jobs=[];
  c.hrConfirmAction=(_,ok)=>jobs.push(ok());
  c.sb.rpc=async (name,args)=>{calls.push([name,args.p_kind,args.p_company_id,args.p_id,args.p_action]);return {data:{ok:false}};};
  c.hrCache.employees=[{id:'emp',company_id:'company',status_kerja:'AKTIF'}];
  c.deleteEmployee('emp');
  c.deleteLocation('loc');
  assert.equal(calls.length,0);
  c.hrCache.employees[0].status_kerja='NONAKTIF';
  c.hrCache.locations[0].is_active=false;
  c.deleteEmployee('emp');
  c.deleteLocation('loc');
  await Promise.all(jobs);
  assert.deepEqual(calls,[
    ['hr_admin_manage_master','employee','company','emp','delete'],
    ['hr_admin_manage_master','location','company','loc','delete']
  ]);
});

test('public monitoring displays status only on desktop and mobile, including older responses', async () => {
  const {c,document,element} = portal();
  document.addEventListener = c.addEventListener = () => {};
  vm.runInContext(readFileSync(new URL('../js/monitor.js',import.meta.url),'utf8'),c);
  const record = {employee_id:'emp', nama:'<Nama>', status:'Sakit', keterangan:'PRIVATE'};
  c.sb.rpc = async () => ({data:{ok:true,records:[record],employees:[{...record,daily_logs:[record]}]}});
  for (const mode of ['today','7d','month']) {
    c.monitorSwitchTab(mode);
    await new Promise(resolve=>setImmediate(resolve));
    if(mode!=='today') c.monitorToggleEmpLogs('emp');
    for(const type of ['tbody','cards']) {
      const html=element('mon-'+(mode==='today'?'today':'recap')+'-'+type).innerHTML;
      assert.match(html,/Sakit/);
      assert.match(html,/&lt;Nama&gt;/);
      assert.doesNotMatch(html,/PRIVATE|Keterangan/);
    }
  }
});

test('inactive locations remain visible in history filters but not new placements', () => {
  const {c,element} = portal();
  c.hrCache.locations[0].is_active=false;
  c.renderLocations();
  assert.doesNotMatch(element('f-loc').innerHTML,/Kantor/);
  assert.match(element('filter-recap-loc').innerHTML,/&lt;Kantor&gt;/);
  assert.match(element('loc-body').innerHTML,/Aktifkan kembali/);
  assert.equal(c.hasInactiveAssignment(null,['loc']),true);
});

test('attendance corrections keep the original archived location selected', () => {
  const {c} = portal();
  c.hrCache.locations[0].is_active=false;
  c.hrCache.locations.push({id:'other',is_active:false});
  c.hrCache.attendance=[{id:'att',location_id:'loc',status:'HADIR'}];
  c.canAccessRow=()=>true;
  let html;
  c.openModal=value=>{html=value;};
  c.openAttModal('att');
  assert.match(html,/value="loc" selected/);
  assert.doesNotMatch(html,/value="other"/);
});

test('evaluation snapshots validate numbers, structure and text for summary, details and print', () => {
  const {c} = portal();
  const source = readFileSync(new URL('../js/hr-eval.js',import.meta.url),'utf8');
  // Expose private renderers inside the test VM only.
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, [
    'window.testEval = {evalCache,evalMetadata,buildEvaluationRows,renderSubTabRingkasan};',
    'openPrintWindow = (_,html) => window.printed = html;',
    '})();'
  ].join('\n')),c);
  const {evalCache,evalMetadata,buildEvaluationRows,renderSubTabRingkasan} = c.testEval;
  for(const value of [[],null,'oops',42,{components:[null]}]){
    const out=evalMetadata({weights_used:value,attendance_meta:value});
    assert.equal(out.attMeta.targetDays,null);
    assert.deepEqual(Object.keys(out.weightsUsed.components),[]);
  }
  const bad='<tag>';
  const period={id:'period',status:'finalized',nama_periode:'Desember',start_date:'2026-12-01',
    end_date:'2026-12-31',cut_off_date:'2026-12-31'};
  c.hrCache.employees=[{id:'emp',location_id:'loc',nama_lengkap:'Ayu',status_kerja:'AKTIF',work_pattern:'SHIFT'}];
  evalCache.periods=[period];
  evalCache.selectedPeriodId=period.id;
  evalCache.snapshots=[{period_id:period.id,employee_id:'emp',score_presensi:'4.5',final_score:4,
    attendance_meta:{workPattern:'SHIFT',targetDays:bad,hadir:'3',dl:'Infinity',calcEndDate:bad},
    weights_used:{base_score:[9],components:{presensi:{nominal:bad,effective_pct:'35',used:true,score:'3.5'},korlap:null,[bad]:{}}},
    incident_summary:{total:bad},hr_note:bad,completeness_label:bad}];
  const rows=buildEvaluationRows(period);
  assert.equal(rows[0].attMeta.targetDays,null);
  assert.equal(rows[0].attMeta.hadir,3);
  assert.equal(rows[0].baseScore,4);
  const summary=renderSubTabRingkasan(period,rows);
  c.openModal=html=>{c.detail=html;};
  c._hrEvalOpenDetailModal('emp');
  c._hrEvalPrintIndividual('emp');
  for(const html of [summary,c.detail,c.printed]){
    assert.doesNotMatch(html,/<tag>|NaN|Infinity/);
    assert.match(html,/&lt;tag&gt;/);
  }
  for(const html of [c.detail,c.printed]) assert.match(html,/35%/);
});

function accuracyPortal() {
  const ui=portal(), {c}=ui;
  c.activeFeatures.people_presensi=true;
  c.activeFeatures.people_pengajuan=true;
  c.HR_ACCESS.permissions.menus.push('presensi','evaluasi','pengajuan');
  c.HR_ACCESS.permissions.actions.push('finalize_eval');
  c.getTodayWIB=()=>'2027-02-01';
  c.hrGetCompanyNationalHolidays=()=>[];
  const source=readFileSync(new URL('../js/hr-eval.js',import.meta.url),'utf8');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/,[
    'window.testEval={evalCache,computeAttendanceByEmp,buildEvaluationRows};',
    'renderEvalPage=()=>{};',
    '})();'
  ].join('\n')),c);
  const period={id:'jan',nama_periode:'Januari',status:'open',start_date:'2027-01-01',
    end_date:'2027-01-31',cut_off_date:'2027-01-31',target_location_ids:['loc']};
  const emp={id:'reg',nama_lengkap:'Ria',company_id:'company',kategori:'OS',work_pattern:'5_HARI',
    status_kerja:'NONAKTIF',tanggal_masuk:'2027-01-04',tanggal_keluar:'2027-01-06',location_id:'loc'};
  c.hrCache.employees=[emp];
  c.testEval.evalCache.periods=[period];
  c.testEval.evalCache.selectedPeriodId=period.id;
  return {...ui,period,emp,...c.testEval};
}

test('recap, matrix and evaluation share WIB sessions and inclusive employment bounds',async()=>{
  const {c,emp,element,period,evalCache,computeAttendanceByEmp,buildEvaluationRows}=accuracyPortal();
  c.hrCache.employees.push({...emp,id:'shift',nama_lengkap:'Satpam',work_pattern:'SHIFT',target_shift_days:20},
    {...emp,id:'past',tanggal_masuk:null,tanggal_keluar:'2026-12-31'},
    {...emp,id:'future',status_kerja:'AKTIF',tanggal_masuk:'2027-02-01',tanggal_keluar:null});
  const rows=['reg','shift'].flatMap(employee_id=>[
    {employee_id,tanggal:'2027-01-03',jam_masuk:'2027-01-03T17:05Z',jam_pulang:'2027-01-03T20:05Z',status:'HADIR'},
    {employee_id,tanggal:'2027-01-04',jam_masuk:'2027-01-04T06:00Z',jam_pulang:'2027-01-04T09:00Z',status:'HADIR'},
    {employee_id,tanggal:'2027-01-05',status:'OFF'},
    {employee_id,tanggal:'2027-01-07',status:'ALPA'}
  ]);
  c.activeFeatures.people_rekap_bulanan=true;
  evalCache.periodAttendance=rows;
  c.fetchAttendancePages=async()=>rows;
  element('filter-month').value='2027-01';
  await c.loadMonthlyRecap();
  assert.deepEqual(Array.from(c.hrCache.monthlySummary,r=>[r.hadir,r.alpa]),[[1,1],[2,0]]);
  const matrix=c.buildMonthlyMatrixModel();
  assert.deepEqual(Array.from(matrix.rows,r=>[r.cnt.H,r.cnt.A]),[[1,1],[2,0]]);
  assert.deepEqual(Array.from(matrix.rows[0].days.slice(2,7),d=>d.sumCode),['','H','-','A','']);
  const {byEmp}=computeAttendanceByEmp(period,true);
  assert.equal(byEmp.reg.hadir,1);
  assert.equal(byEmp.reg.alpa,1);
  assert.equal(byEmp.reg.targetDays,2);
  assert.equal(byEmp.shift.hadir,2);
  assert.equal(byEmp.shift.alpa,0);
  assert.deepEqual(Object.keys(byEmp),['reg','shift']);
  assert.equal(buildEvaluationRows(period,{finalizing:true}).length,2);
});

test('WIB request and location history distinguishes similar names by employee ID and request ID',()=>{
  const {c,emp}=accuracyPortal();
  const midnight='2026-12-31T17:00:00Z';
  assert.equal(c.hrAttendanceDate({jam_masuk:midnight}),'2027-01-01');
  assert.equal(c.getDateWIB('2026-12-31T16:59:59Z'),'2026-12-31');
  c.HR_ACCESS.permissions.actions.push('export_sensitive');
  c.formatIndoDate=day=>day;
  const req={id:'r',employee_id:emp.id,jenis:'IZIN',created_at:midnight,status:'PENDING'};
  c.hrCache.requests=[req,{...req},{...req,id:'s',employee_id:'other',jenis:'CUTI'}];
  const audit={created_at:midnight,action:'MOVE_LOCATION',target_label:'Ria',details:{employee_id:emp.id}};
  const html=c.emp360RenderTrail(null,{data:[audit,{...audit,details:{employee_id:'other'},target_label:'Riana'},
    {created_at:midnight,details:{request_id:'r',decision:'DISETUJUI'}},
    {created_at:midnight,details:{request_id:'s',decision:'DITOLAK'}}]},emp);
  assert.equal((html.match(/2027-01-01/g)||[]).length,3);
  assert.match(html,/DISETUJUI/);
  assert.doesNotMatch(html,/DITOLAK/);
  assert.match(html,/MOVE LOCATION/);
  assert.match(html,/IZIN/);
  assert.doesNotMatch(html,/Riana|CUTI/);
});

test('PostgREST exact pagination follows a smaller server cap and rejects incomplete or duplicate pages',async()=>{
  const {c}=portal();
  const rows=Array.from({length:1201},(_,i)=>({id:String(i+1)}));
  const starts=[];
  c.sb.from=()=>({
    select(columns,opts){assert.match(columns,/^id,/);assert.equal(opts.count,'exact');return this;},
    order(col){assert.equal(col,'id');return this;},
    range(start,end){starts.push(start); assert.equal(end-start,499);return {count:rows.length,data:rows.slice(start,start+300)};}
  });
  assert.equal((await c.hrPages(()=>c.hrSelect('os_eval_snapshots','employee_id'))).data.length,1201);
  assert.deepEqual(starts,[0,300,600,900,1200]);
  for (const next of [{count:2,data:[]},{count:1,data:[]},{count:null,data:[]},{count:2,data:[rows[0]]}]) {
    await assert.rejects(c.hrPages(()=>({order(){return this;},range(i){return i?next:{count:2,data:[rows[0]]};}})),/tidak lengkap|berulang/);
  }
});

test('late period response and stale confirmation cannot change the active period or finalize it',async()=>{
  const {c,period,evalCache}=accuracyPortal();
  const other={...period,id:'other'};
  evalCache.periods.push(other);
  const pending=[];
  c.hrPages=async()=>({data:[]});
  c.fetchAttendancePages=()=>new Promise(done=>pending.push(done));
  const first=c._hrEvalSelectPeriod(period.id);
  const second=c._hrEvalSelectPeriod(other.id);
  pending[1]([{employee_id:'new'}]);
  assert.equal(await second,true);
  pending[0]([{employee_id:'old'}]);
  assert.equal(await first,false);
  assert.equal(evalCache.loadedPeriodId,other.id);
  assert.equal(evalCache.periodAttendance[0].employee_id,'new');
  const calls=[];
  c.sb.rpc=async(name,args)=>{
    if(name==='os_hr_ensure_default_criteria') return {data:{}};
    calls.push([name,args]);
    return {data:{ok:true,period_id:args.p_period_id,count:1}};
  };
  c.openModal=c.closeModal=()=>{};
  c._hrEvalOpenFinalizeModal();
  const third=c._hrEvalSelectPeriod(period.id);
  await c._hrEvalConfirmFinalize();
  assert.equal(calls.length,0);
  pending[2]([]);
  await third;
  c._hrEvalOpenFinalizeModal();
  await Promise.all([c._hrEvalConfirmFinalize(),c._hrEvalConfirmFinalize()]);
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],'hr_finalize_eval_period');
  assert.equal(calls[0][1].p_period_id,period.id);
  assert.equal(calls[0][1].p_snapshots[0].company_id,'company');
  assert.equal(calls[0][1].p_snapshots[0].period_id,period.id);
});

test('dashboard limits historical population to employment dates and credits a regular day once',()=>{
  const {c,emp,document}=accuracyPortal();
  document.addEventListener=c.addEventListener=()=>{};
  c.getTodayWIB=()=>'2027-01-07';
  const source=readFileSync(new URL('../js/hr-dashboard.js',import.meta.url),'utf8');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/,'window.metrics={dashState,computeDashboardMetrics};})();'),c);
  const {dashState,computeDashboardMetrics}=c.metrics;
  dashState.attendanceRows=['2027-01-03T17:05Z','2027-01-04T06:00Z'].map(jam_masuk=>({
    employee_id:emp.id,location_id:emp.location_id,tanggal:jam_masuk.slice(0,10),jam_masuk,status:'HADIR'
  }));
  const m=computeDashboardMetrics();
  assert.equal(m.totalActiveEmps,0);
  assert.equal(m.trend30.find(d=>d.ymd==='2027-01-04').present,1);
  assert.equal(m.trend30.find(d=>d.ymd==='2027-01-03').missing,0);
  assert.equal(m.locAttendanceList[0].value,33.3);
});

test('employee detail ignores legacy Korlap and inactive leaders, bulk save sends one replacement',async()=>{
  const {c,emp,evalCache,element}=accuracyPortal();
  emp.korlap_id='legacy';
  const leaders=['k1','k2','disabled','legacy'].map(id=>({...emp,id,nama_lengkap:id,is_korlap:true,
    status_kerja:id==='disabled'?'NONAKTIF':'AKTIF',tanggal_keluar:null}));
  c.hrCache.employees.push(...leaders);
  evalCache.korlapMembers=leaders.slice(0,3).map(k=>({korlap_id:k.id,member_id:emp.id}));
  assert.deepEqual(Array.from(c.hrEmployeeKorlaps(emp.id),k=>k.id),['k1','k2']);
  c.empSelectedIds.add(emp.id);
  element('bk-korlap-1').value='k2';
  element('bk-korlap-2').value='k1';
  const calls=[];
  c.sb.rpc=async(name,args)=>{calls.push([name,args]);return {data:{ok:true,count:1}};};
  c.clearEmpSelection=c.closeModal=c.loadHrData=c.hrLogAudit=()=>{};
  await c.applyBulkKorlap(event);
  assert.equal(calls.length,1);
  assert.equal(calls[0][0],'hr_replace_korlap_members');
  assert.deepEqual(Array.from(calls[0][1].p_changes[0].korlap_ids),['k2','k1']);
});

test('SHIFT adds fractions of the actual calendar months and clips to the employment interval',()=>{
  const {c,emp,computeAttendanceByEmp}=accuracyPortal();
  Object.assign(emp,{work_pattern:'SHIFT',target_shift_days:20,status_kerja:'AKTIF',tanggal_masuk:null,tanggal_keluar:null});
  const target=(start_date,end_date)=>computeAttendanceByEmp({start_date,end_date,status:'open'},true).byEmp.reg.targetDays;
  assert.equal(target('2026-12-01','2026-12-07'),5);
  assert.equal(target('2026-12-20','2027-01-03'),10);
  assert.equal(target('2027-01-01','2027-02-28'),40);
  assert.equal(target('2028-02-01','2028-02-29'),20);
  emp.tanggal_masuk='2027-01-30';emp.tanggal_keluar='2027-02-10';emp.status_kerja='NONAKTIF';
  assert.equal(target('2026-11-01','2027-03-31'),8);
  assert.equal(c.hrShiftTarget(emp,'2027-01-01','2027-01-28'),0);
  emp.target_shift_days=null;
  assert.equal(target('2027-01-01','2027-02-28'),null);
});

test('old scores do not produce NaN, fabricate a ranking or displace a verified final score',()=>{
  const {c,emp,period,evalCache}=accuracyPortal();
  const source=readFileSync(new URL('../js/hr-eval.js',import.meta.url),'utf8');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/,'window.ranking={evalCache,topThreeFinal,buildEvaluationRows,renderSubTabRingkasan};})();'),c);
  const {topThreeFinal,buildEvaluationRows,renderSubTabRingkasan}=c.ranking;
  period.status='finalized';
  const data=c.ranking.evalCache;
  data.periods=evalCache.periods;
  data.selectedPeriodId=period.id;
  const scores=['bad',null,5,4,3,4.5,3.5];
  c.hrCache.employees=scores.map((v,i)=>({...emp,id:'e'+i,nama_lengkap:'Nama<'+i+'>'}));
  data.snapshots=scores.map((v,i)=>({period_id:period.id,employee_id:'e'+i,final_score:v,
    ...(i>2 ? {completeness_label:'Lengkap (1/1)',weights_used:{components:{presensi:{score:v,effective_pct:100,used:true}}}} : {})}));
  const rows=buildEvaluationRows(period);
  assert.deepEqual(Array.from(topThreeFinal(rows),r=>r.finalScore),[4.5,4,3.5]);
  const html=renderSubTabRingkasan(period,rows);
  assert.match(html,/Top 3 skor final lengkap/);
  assert.doesNotMatch(html,/NaN|Infinity|Nama</);
  assert.equal(c.hrWeightedEntry({avg_score:4}),false);
  assert.equal(c.hrWeightedEntry({avg_score:4,weighted_score:'80.00'}),true);
  assert.equal(c.hrWeightedEntry({avg_score:4,weighted_score:100}),false);
});

test('Pejabat checks the source count and unique IDs across more than a thousand names',()=>{
  const {c}=portal();
  c.addEventListener=()=>{};
  const source=readFileSync(new URL('../js/eval.js',import.meta.url),'utf8');
  vm.runInContext(source.replace(/\}\)\(\);\s*$/,'window.checkRoster=validPejabatRoster;})();'),c);
  const employees=Array.from({length:1005},(_,i)=>({id:String(i+1),nama_lengkap:'Eka'}));
  assert.equal(c.checkRoster({employee_count:1005,employees}),true);
  assert.equal(c.checkRoster({employee_count:1006,employees}),false);
  employees[1004]=employees[0];
  assert.equal(c.checkRoster({employee_count:1005,employees}),false);
});

test('CSV protects Excel cells, keeps leading zeros and reimports Master rows by ID without duplicate inserts',async()=>{
  const {c}=portal();
  c.HR_ACCESS.permissions.actions.push('export_sensitive');
  c.hrCache.locations[0].kode_lokasi='001';
  const employee={id:'123-emp',company_id:'company',nik_karyawan:'001234',nik_ktp:'0012345678901234',
    no_kk:'0098765432109876',nama_lengkap:'=Nama "A",\nBagian B',jabatan:'+Petugas',location_id:'loc',
    tanggal_masuk:'2026-12-31',tanggal_lahir:'1990-01-01',no_rekening:'00012345678912345678',no_hp:'08123456789',
    alamat:'@Kantor',nama_bank:'-Bank',is_shift_24h:true,work_pattern:'SHIFT',status_kerja:'AKTIF',kategori:'OS'};
  c.hrCache.employees=[employee,{...employee,id:'paste-1',nik_karyawan:'OS-0123',nik_ktp:null}];
  c.employeePages=async()=>({data:c.hrCache.employees});
  c.hrLogAudit=()=>{};
  let file;
  c.downloadCSV=(_,rows)=>{file=c.csvDocument(rows);};
  const bpjs=c.csvReadRows(c.csvDocument([
    ['nik_ktp','nama_lengkap','no_jkn','no_kpj'],
    [employee.nik_ktp,employee.nama_lengkap,'0001234567890','00098765432']
  ]))[0].x;
  assert.equal(bpjs.no_jkn,'0001234567890');
  assert.equal(bpjs.no_kpj,'00098765432');
  c.exportMasterEmpCSV();
  assert.equal(file.charCodeAt(0),0xfeff);
  assert.ok(file.includes('"\'0012345678901234"'));
  assert.ok(file.includes('"\'2026-12-31"'));
  for (const text of ['=1','+1','-1','@f','\tcmd','\rcmd','  =1','0000000123','012345678901234567']) {
    assert.ok(c.csvTextCell(text).startsWith('"\''),text);
  }
  const state=c.csvImportState;
  state.update=true;
  state.rows=c.csvReadRows(file);
  state.index=await c.csvIdentityIndex(c.HR_ACCESS);
  c.csvValidateAll();
  assert.equal(state.rows.length,2);
  for (const row of state.rows) {
    assert.equal(row.valid,true,JSON.stringify(row.errs));
    assert.equal(row.employee.id,row.x.record_id);
    assert.equal(row.nama,employee.nama_lengkap);
    assert.equal(row.x.no_rekening,employee.no_rekening);
    assert.equal(row.x.tanggal_lahir,employee.tanggal_lahir);
    assert.equal(row.locId,'loc');
    assert.deepEqual(Object.keys(row.patch),[]);
  }
  state.rows[0].x.jabatan='Satpam';
  c.csvValidateAll();
  assert.deepEqual({...state.rows[0].patch},{jabatan:'Satpam'});
  state.rows[0].x.record_id=state.rows[1].x.record_id;
  c.csvValidateAll();
  assert.equal(state.rows[1].valid,false);
  state.rows[0].x.record_id='';
  c.csvValidateAll();
  assert.equal(state.rows[0].valid,false);
  state.rows[0].x.record_id='missing';
  c.csvValidateAll();
  assert.equal(state.rows[0].valid,false);
});

test('monthly recap shares in-flight work, refreshes on demand and ignores superseded results', async () => {
  const {c,element,document}=accuracyPortal();
  c.activeFeatures.people_rekap_bulanan=true;
  const month=element('filter-month'), button=element('recap-refresh'), output=element('recap-body');
  const exports=[{},{}], pending=[];
  document.querySelectorAll=sel=>sel.includes('data-pres-export') ? exports : [];
  c.fetchAttendancePages=()=>new Promise((resolve,reject)=>pending.push({resolve,reject}));
  month.value='2027-01';
  const first=c.loadMonthlyRecap();
  assert.equal(c.loadMonthlyRecap(),first);
  assert.equal(button.disabled,true);
  assert.ok(exports.every(b=>b.disabled));
  pending[0].resolve([]);
  await first;
  assert.equal(button.disabled,false);
  assert.ok(exports.every(b=>!b.disabled));
  element('filter-recap-loc').value='other';
  await c.loadMonthlyRecap();
  assert.equal(pending.length,1);
  assert.match(output.innerHTML,/Tidak ada karyawan/);
  assert.ok(exports.every(b=>b.disabled));
  element('filter-recap-loc').value='';
  const refresh=c.loadMonthlyRecap(true);
  month.value='2027-02';
  const next=c.loadMonthlyRecap();
  pending[1].resolve([{employee_id:'old'}]);
  await refresh;
  assert.equal(button.disabled,true);
  assert.equal(c.hrCache.monthlyLoadedYm,null);
  pending[2].reject(Error('offline'));
  await next;
  assert.match(output.innerHTML,/gagal/);
  assert.equal(button.disabled,false);
  assert.ok(exports.every(b=>b.disabled));
  const retry=c.loadMonthlyRecap();
  pending[3].resolve([]);
  await retry;
  assert.equal(c.hrCache.monthlyLoadedYm,'2027-02');
});

test('monthly recap cannot reuse rows across scope, login, company, expiry or invalidation', async () => {
  const {c,element}=accuracyPortal();
  c.activeFeatures.people_rekap_bulanan=true;
  element('filter-month').value='2027-01';
  element('pres-bulanan').classList.contains=()=>true;
  let calls=0;
  c.fetchAttendancePages=async()=>{calls++;return [{employee_id:'reg',location_id:'loc',tanggal:'2027-01-05'}];};
  await c.loadMonthlyRecap();
  assert.equal(c.hrCache.monthlyRaw.length,1);
  c.HR_ACCESS.permissions.allowed_location_ids=['other'];
  assert.equal(c.monthlyReady('2027-01'),false);
  await c.loadMonthlyRecap();
  assert.equal(c.hrCache.monthlyRaw.length,0);
  c.HR_ACCESS={...c.HR_ACCESS};
  await c.loadMonthlyRecap();
  c.currentAuthUser={id:'next'};
  await c.loadMonthlyRecap();
  c.activeCompany.id=c.HR_ACCESS.company_id='other';
  await c.loadMonthlyRecap();
  vm.runInContext('monthlyRequest.loadedAt -= 61000',c);
  await c.loadMonthlyRecap();
  c.invalidateMonthlyRecap();
  assert.equal(c.hrCache.monthlyLoadedYm,null);
  await c.loadMonthlyRecap();
  assert.equal(calls,7);
});

test('HR issues a temporary PIN once without caching, logging or storing it',async()=>{
  const {c}=portal();
  const writes=[], alerts=[], tasks=[];
  c.localStorage=c.sessionStorage={setItem:(...args)=>writes.push(args)};
  c.hrLogAudit=(...args)=>writes.push(args);
  c.hrCache.employees=[{id:'emp',company_id:'company',location_id:'loc',nama_lengkap:'Staff'}];
  c.hrConfirmAction=(_,confirm)=>tasks.push(confirm());
  c.closeModal=()=>{};
  c.alert=msg=>alerts.push(msg);
  c.sb.rpc=async(name,args)=>{
    assert.equal(name,'hris_hr_reset_employee_pin');
    assert.deepEqual(Object.keys(args).sort(),['p_company_id','p_employee_id']);
    return {data:{ok:true,temporary_pin:'098765'}};
  };
  c.resetEmpPin('emp');
  await Promise.all(tasks);
  assert.equal(alerts.length,1);
  assert.match(alerts[0],/098765/);
  assert.doesNotMatch(JSON.stringify([writes,c.hrCache,c.localStorage,c.sessionStorage]),/098765/);
});

test('evaluation groups trends and incidents per employee and resets the active filters',()=>{
  const {c,emp,period,evalCache,buildEvaluationRows}=accuracyPortal();
  c.hrCache.employees.push({...emp,id:'other'});
  evalCache.periods.push({...period,id:'prev',end_date:'2026-12-31'});
  evalCache.snapshots=[
    {period_id:'jan',employee_id:emp.id,final_score:3},
    {period_id:'prev',employee_id:emp.id,final_score:4},
    {period_id:'jan',employee_id:'other',final_score:5}
  ];
  evalCache.incidents=[
    {employee_id:emp.id,incident_date:period.start_date,category:'SP'},
    {employee_id:emp.id,incident_date:'2026-12-31',category:'TEGURAN'},
    {employee_id:'other',incident_date:period.end_date,category:'APRESIASI'}
  ];
  const [first,second]=buildEvaluationRows(period);
  assert.deepEqual(Array.from(first.trend.scores),[4,3]);
  assert.equal(first.trend.direction,'TURUN');
  assert.equal(first.incSummary.total,1);
  assert.equal(first.incSummary.sp,1);
  assert.equal(second.incSummary.apresiasi,1);
  assert.deepEqual(Array.from(second.trend.scores),[5]);
  evalCache.filters.q='staff';
  c._hrEvalResetFilters();
  assert.equal(evalCache.filters.q,'');
});

test('opening evaluation during load shares the requests and finalized periods only use snapshots',async()=>{
  const {c,period,emp,evalCache,buildEvaluationRows}=accuracyPortal();
  period.status='finalized';
  const snapshot={period_id:period.id,employee_id:emp.id,final_score:4,score_presensi:3.5};
  const results=[[period],[],[],[snapshot],[{id:'criteria'}],[],[],[],[]];
  let queries=0, attendanceReads=0;
  c.renderEmployees=()=>{};
  c.hrPages=async()=>({data:results[queries++]});
  c.fetchAttendancePages=async()=>{attendanceReads++;return [];};
  const loaded=c.hrEvalOnPageOpen();
  c.hrEvalOnPageOpen();
  assert.equal(await loaded,true);
  assert.equal(await c._hrEvalSelectPeriod(period.id),true);
  assert.equal(queries,9);
  assert.equal(attendanceReads,0);
  assert.equal(evalCache.loadedPeriodId,period.id);
  assert.equal(buildEvaluationRows(period)[0].scorePresensi,3.5);
});
