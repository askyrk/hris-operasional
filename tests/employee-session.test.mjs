import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../'+name,import.meta.url),'utf8');
function storage() {
  const entries = new Map();
  return {
    get length() { return entries.size; }, key:i=>[...entries.keys()][i],
    getItem:k=>entries.get(k), setItem:(k,v)=>entries.set(k,v), removeItem:k=>entries.delete(k)
  };
}
function field() {
  const elements = new Map();
  const document = { readyState:'loading',addEventListener(){},getElementById(id){
    if (!elements.has(id)) {
      const flags = new Set();
      elements.set(id,{value:'',focus(){},flags,classList:{
        add:(...xs)=>xs.forEach(x=>flags.add(x)), remove:(...xs)=>xs.forEach(x=>flags.delete(x)),
        toggle:(x,on)=>on?flags.add(x):flags.delete(x)
      }});
    }
    return elements.get(id);
  }};
  document.documentElement = document.getElementById('root');
  const c=vm.createContext({document,location:{search:'?c=demo',hostname:'local.test',reload(){}},
    URLSearchParams,localStorage:storage(),sessionStorage:storage(),tenantContext:{slug:'demo'},sb:{},
    setTimeout,clearTimeout,confirm:()=>true});
  c.window=c;
  vm.runInContext(source('emp.js'),c);
  return c;
}

test('first paint clears PIN credentials for every tenant without replay',async()=>{
  const c=field();
  for (const store of [c.localStorage,c.sessionStorage]) {
    store.setItem('hris_emp_cred','{"pin":"123456"}');
    store.setItem('hris_emp_cred_demo','{"pin":"123456"}');
    store.setItem('hris_emp_cred_other','{"pin":"654321"}');
    store.setItem('hris_dark','1');
  }
  c.localStorage.setItem(c.getEmpStorageKey(),'es1_'+'b'.repeat(64));
  vm.runInContext(source('index.html').match(/<script>([\s\S]*?)<\/script>/)[1],c);
  await c.checkExistingEmpSession();
  for (const store of [c.localStorage,c.sessionStorage]) {
    assert.equal(store.length,1);
    assert.equal(store.getItem('hris_dark'),'1');
  }
});

test('temporary login stores only a token, requires PIN change and revokes on logout',async()=>{
  const c=field(), token='es1_'+'a'.repeat(64), calls=[];
  const el=c.document.getElementById;
  c.sb.rpc=async (name,args)=>{
    calls.push([name,args]);
    return {data:{ok:true,employee:{nik_karyawan:'X'},session_token:token,pin_must_change:true}};
  };
  el('emp-pin').value='065432';
  await c.callEmpLogin('X','065432',false);
  assert.equal(el('emp-pin').value,'');
  assert.equal(c.localStorage.getItem(c.getEmpStorageKey()),token);
  assert.equal(c.sessionStorage.length,0);
  assert.equal(c.empSession.pin,undefined);
  assert.ok(el('view-emp').flags.has('must-change'));
  await c.checkExistingEmpSession();
  assert.equal(calls[1][0],'hris_emp_resume');
  assert.equal(calls[1][1].p_session_token,token);
  assert.equal(calls[1][1].p_pin,undefined);
  let resolve;
  const rpc = c.sb.rpc;
  c.sb.rpc = (name,args) => name==='hris_emp_resume' ? new Promise(done=>{resolve=done}) : rpc(name,args);
  const stale = c.checkExistingEmpSession();
  await c.logoutEmp();
  resolve({data:{ok:true,employee:{nik_karyawan:'X'},session_token:token,pin_must_change:true}});
  await stale;
  assert.equal(c.empSession,null);
  assert.equal(calls[2][0],'hris_emp_logout');
  assert.equal(calls[2][1].p_session_token,token);
  assert.equal(c.localStorage.length,0);
});

test('rejected first PIN clears the fields and keeps the restricted session',async()=>{
  const c=field(), token='es1_'+'c'.repeat(64), el=c.document.getElementById;
  const message='PIN pribadi tidak boleh sama dengan 6 digit terakhir NIK KTP.';
  c.empSession={nik:'X',token,data:{pin_must_change:true}};
  let sent;
  c.sb.rpc=async(name,args)=>{
    sent={name,args};
    return {data:{ok:false,message}};
  };
  el('pin-new').value=el('pin-conf').value='001234';
  await c.submitChangePin({preventDefault(){},target:{reset(){el('pin-new').value=el('pin-conf').value='';}}});
  assert.equal(sent.name,'hris_emp_change_pin');
  assert.equal(sent.args.p_old_pin,token);
  assert.equal(el('emp-msg').textContent,message);
  assert.equal(el('pin-new').value,'');
  assert.equal(el('pin-conf').value,'');
  assert.equal(c.empSession.data.pin_must_change,true);
  assert.equal(el('btn-pin-save').disabled,false);
});

test('public token pages set referrer policy before any scripts',()=>{
  for(const page of ['eval','monitor','saran','quick-eval']) {
    const html=source(page+'.html');
    assert.match(html.split('<script')[0],/<meta name="referrer" content="no-referrer">/);
  }
  assert.doesNotMatch(source('js/hr-dashboard.js'),/console\.(error|warn)\(.*\berr\b/);
});

function field2b() {
  const c=field();
  c.empSession={token:'es1_'+'a'.repeat(64),nik:'EMP-01',data:{
    company:{id:'co',slug:'demo'},employee:{id:'emp',nama_lengkap:'Nama'},allowed_locations:[
      {id:'x',latitude:-6.2,longitude:106.8,radius_meter:100,nama_lokasi:'HQ',kota:'Jakarta'}]}};
  c.activeFeatures={people_pengajuan:true,people_presensi:true};
  c.callEmpLogin=c.selectReqJenis=c.hideOverlay=c.showOverlay=()=>{};
  c.fileToCanvas=async()=>({});
  c.verifyFaceOnCanvas=async()=>({status:'DISABLED'});
  c.getVeropsaDeviceId=()=>null;
  c.isNonWorkStatus=()=>true;
  c.getTodayWIB=()=> '2027-01-01';
  c.hrisCompressPhoto=async()=>({dataUrl:'data:image/jpeg;base64,AA=='});
  c.handleGpsSuccess({coords:{latitude:-6.2005,longitude:106.8}});
  return c;
}

test('GPS fails closed for bad points, missing offices and excessive shifts',()=>{
  const c=field2b();
  assert.equal(c.currentGPS.inRadius,true);
  assert.equal(c.currentGPS.jarak,56);
  for (const pair of [[null,0],[91,0],[0,-181],[Infinity,0],[NaN,0]]) {
    c.handleGpsSuccess({coords:{latitude:pair[0],longitude:pair[1]}});
    assert.equal(c.currentGPS,null);
  }
  c.empSession.data.allowed_locations=[];
  c.handleGpsSuccess({coords:{latitude:0,longitude:0}});
  assert.equal(c.currentGPS.inRadius,false);
  const now=Date.parse('2027-01-02T00:00Z'), data=c.empSession.data;
  for (const [is24,hours] of [[false,16],[true,28]]) {
    data.employee.is_shift_24h=is24;
    data.active_shift={jam_masuk:new Date(now-hours*3600000).toISOString()};
    assert.equal(c.shiftWithinLimit(c.empSession,now),true);
    assert.equal(c.shiftWithinLimit(c.empSession,now+1),false);
    assert.equal(c.shiftWithinLimit(c.empSession,now-30*3600000),false);
  }
});

test('slow request is sent once, failed photo survives same-tab reload and attaches by request ID',async()=>{
  const c=field2b(),el=c.document.getElementById,calls=[];
  el('req-foto').files=[{}]; el('req-jenis').value='IZIN'; el('req-tgl').value='2027-01-01';
  let finish;
  c.sb.rpc=(name,args)=>{calls.push([name,args]);return new Promise(resolve=>{finish=resolve;});};
  c.hrisUploadPhoto=async()=>{throw Error('offline');};
  const event={preventDefault(){},target:{reset(){}}};
  const first=c.submitEmpRequest(event);
  await c.submitEmpRequest(event);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  assert.equal(el('btn-req-send').disabled,true);
  finish({data:{ok:true,request_id:'request-1'}});
  await first;
  assert.equal(el('btn-req-send').disabled,false);
  assert.equal(el('photo-recovery').flags.has('hidden'),false);
  const content=c.sessionStorage.getItem('hris_pending_photos_v1');
  assert.match(content,/request-1/);
  assert.doesNotMatch(content,/EMP-01|es1_|"pin"|session_token/);
  const reload=field2b();
  reload.sessionStorage=c.sessionStorage;
  reload.restoreEmpPhotos();
  reload.hrisUploadPhoto=async opts=>{
    assert.equal(opts.category,'pengajuan');
    assert.equal(opts.proof.session_token,reload.empSession.token);
    return {url:'https://example.test/bukti.jpg'};
  };
  reload.sb.rpc=async(name,args)=>{calls.push([name,args]);return {data:{ok:true}};};
  await Promise.all([reload.retryEmpPhotos(),reload.retryEmpPhotos()]);
  assert.equal(calls.length,2);
  assert.equal(calls[1][0],'hris_emp_attach_photo');
  assert.equal(calls[1][1].p_tipe,'PENGAJUAN');
  assert.equal(calls[1][1].p_att_id,'request-1');
  assert.equal(c.sessionStorage.length,0);
  c.clearEmpPhotos();
});

test('slow attendance is guarded and a failed attachment retries only the link',async()=>{
  const c=field2b(),calls=[];
  c.pendingType='MASUK';
  let uploads=0, release;
  c.hrisUploadPhoto=async opts=>{
    assert.equal(opts.proof.attendance,'a-1');
    uploads++;
    return {url:'https://example.test/in.jpg'};
  };
  c.sb.rpc=async(name,args)=>{
    calls.push([name,args]);
    if(name==='hris_emp_submit_attendance') return new Promise(resolve=>{release=resolve;});
    return {data:{ok:calls.length===3}};
  };
  const evt={target:{files:[{}]}};
  const first=c.onPhotoCaptured(evt);
  await c.onPhotoCaptured(evt);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  assert.equal(c.document.getElementById('btn-masuk').disabled,true);
  release({data:{ok:true,attendance_id:'a-1'}});
  await first;
  assert.match(c.sessionStorage.getItem('hris_pending_photos_v1'),/in\.jpg/);
  await c.retryEmpPhotos();
  assert.deepEqual(calls.map(x=>x[0]),['hris_emp_submit_attendance','hris_emp_attach_photo','hris_emp_attach_photo']);
  assert.equal(calls[2][1].p_att_id,'a-1');
  assert.equal(uploads,1);
  assert.equal(c.sessionStorage.length,0);
});

test('photo expiration, account switch and logout clear pending evidence',async()=>{
  const c=field2b();
  c.hrisUploadPhoto=async()=>{throw Error('signal');};
  async function enqueue() {
    await assert.rejects(c.queueEmpPhoto(c.empSession,'MASUK','x','data:image/jpeg;base64,AA==','HQ'));
    assert.equal(c.sessionStorage.length,1);
  }
  await enqueue();
  vm.runInContext('empPhotos[0].expires=0;syncEmpPhotos()',c);
  assert.equal(c.sessionStorage.length,0);
  await enqueue();
  c.empSession.data.employee.id='other';
  c.restoreEmpPhotos();
  assert.equal(c.sessionStorage.length,0);
  await enqueue();
  c.forgetEmpSession();
  assert.equal(c.sessionStorage.length,0);
});

test('prepared proof uploads the same JPEG through the Worker with current session only',async()=>{
  const c=field2b(), calls=[];
  vm.runInContext(source('js/storage-helper.js'),c);
  c.fetch=async(path,opts)=>{
    calls.push([path,JSON.parse(opts.body)]);
    return {ok:true,json:async()=>({ok:true,url:'/api/photo?key=demo/pengajuan/example.jpg'})};
  };
  const preparedPhoto='data:image/jpeg;base64,AA==';
  const proof={session_token:c.empSession.token,nik:c.empSession.nik};
  const options={category:'pengajuan',companySlug:'demo',proof,preparedPhoto};
  const result=await c.hrisUploadPhoto(options);
  assert.ok(result.url);
  assert.deepEqual(calls,[['/api/upload-photo',{category:'pengajuan',company_slug:'demo',imageBase64:preparedPhoto,proof}]]);
  await assert.rejects(c.hrisUploadPhoto({...options,preparedPhoto:'data:text/html;base64,AA=='}));
  await assert.rejects(c.hrisUploadPhoto({...options,preparedPhoto:preparedPhoto.slice(0,-4)+'A'.repeat(420000)}));
  assert.equal(calls.length,1);
  assert.equal(c.sessionStorage.length,0);
});

test('raw PINs and malformed session responses never become saved credentials',async()=>{
  const c=field(), writes=[];
  for (const store of [c.localStorage,c.sessionStorage]) {
    const save=store.setItem;
    store.setItem=(key,value)=>{writes.push([key,value]);save(key,value);};
  }
  for (const token of ['065432',['es1_'+'a'.repeat(64)],'es1_'+'f'.repeat(63)]) {
    c.sb.rpc=async()=>({data:{ok:true,employee:{nik_karyawan:'X'},session_token:token}});
    await c.callEmpLogin('X','065432',false);
    assert.equal(c.empSession,null);
  }
  assert.deepEqual(writes,[]);
});
