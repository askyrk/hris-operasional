import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const event = { preventDefault() {} };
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
    permissions:{menus:['lokasi','pengaturan','bpjs','karyawan'],actions:['manage_admins','deactivate_emp'],allowed_location_ids:null}
  };
  c.showToast = () => {};
  c.hrCache.locations = [{id:'loc',company_id:'company',nama_lokasi:'<Kantor>'}];
  c.hrCache.allLocations = c.hrCache.locations;
  return {c,element,document};
}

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
