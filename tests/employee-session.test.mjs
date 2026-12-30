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
