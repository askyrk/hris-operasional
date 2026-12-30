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
