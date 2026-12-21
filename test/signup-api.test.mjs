import {test} from 'node:test';
import assert from 'node:assert/strict';
import handler from '../api/text-waitlist.js';
const origin='https://saverx.ai';
const email={form_type:'interest_email',opt_in:'yes',email:'test@example.test',drug:'Repatha',variant:'updates'};
const call=async(body,site=origin,method='POST')=>{
  const headers={};
  return handler({method,headers:{origin:site,'content-type':'application/x-www-form-urlencoded'},body},{
    setHeader(k,v){headers[k]=v},status(status){return {json:data=>({status,headers,data})}}
  });
};
test('public status check writes nothing and exposes no user data',async t=>{
  const fn=t.mock.method(globalThis,'fetch',()=>{throw Error()});
  assert.deepEqual((await call(null,origin,'GET')).data,{service:'saverx-signup-v1'});
  assert.equal(fn.mock.callCount(),0);
});
test('only SaveRx origins can read a receipt and only after email consent',async t=>{
  const fn=t.mock.method(globalThis,'fetch',async()=>Response.json({status:'ok',sheetError:null,emailSent:false}));
  const other=await call(email,'https://other.test');
  assert.equal(other.status,403);
  assert.equal(other.headers['Access-Control-Allow-Origin'],undefined);
  assert.equal((await call({...email,opt_in:'no'})).status,400);
  assert.equal(fn.mock.callCount(),0);
  const r=await call(email);
  assert.equal(r.headers['Access-Control-Allow-Origin'],origin);
  assert.equal(r.headers['Cache-Control'],'no-store');
  assert.deepEqual(r.data,{saved:true});
  assert.equal(fn.mock.calls[0].arguments[1].body.get('source'),'SMS interest (updates)');
  for (const reply of [{status:'ok',sheetError:'unavailable',emailSent:true},{status:'ok',sheetError:null,duplicate:false}]) {
    fn.mock.mockImplementation(async()=>Response.json(reply));
    assert.deepEqual((await call(email)).data,{saved:false});
  }
});
