import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './invite-registration/test-support.mjs';
import { reconcileXgjDraft, applyXgjDraft, usableBinding, bindListing, previewXgjDraft } from '../src/xgj-description-preview.ts';

for(const kind of ['memory','postgres']) test('bound description write and reconciliation ('+kind+')',{skip:kind==='postgres'&&!process.env.INVITE_TEST_DATABASE_URL},async t=>{
  const f=await fixture(kind); t.after(()=>f.close());
  const a=await f.actor('owner@example.test'), other=await f.actor('user@example.test','user');
  const ac=await f.runtime.store.createAccount({adminId:a.id,sellerRef:'82',platform:'xianyu'});
  const itemId='9223372036854775807', productId='9223372036854775806';
  const p=await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,status:'published',externalProductRef:itemId,title:'test'});
  const url='/api/v1/products/'+p.id+'/listing-description';
  const request=(route,body,actor=a)=>f.request(url+route,{...actor,body,key:crypto.randomUUID(),method:'POST'});
  const config={adminId:a.id,accountId:ac.id,authorizeId:'3',appId:'4',secret:'fixture-only',products:{[itemId]:productId}};
  const scope={...config,role:'admin',itemId};
  for(const altered of [{role:'user'},{itemId:'8'},{accountId:'x'},{adminId:'x'}])
    assert.equal(bindListing(config,{...scope,...altered}),undefined);
  assert.equal(bindListing({...config,products:{[itemId]:productId,'123':productId}},scope),undefined);
  assert.equal((await f.request(url,a)).body.data.xgjPreviewEnabled,false);
  assert.equal((await request('/xgj-preview',{itemId,revision:1})).status,409);
  f.runtime.xgjPreview.binding=async scope=>bindListing(config,scope);
  assert.equal((await f.request(url,a)).body.data.xgjPreviewEnabled,true);
  assert.equal((await request('/xgj-preview',{itemId,revision:1},other)).status,404);
  let desc='original',sellerId='82', calls=0;
  f.runtime.xianyu.fetchItemDetail=async()=>({success:true,response:{data:{itemDO:{itemId,desc},sellerDO:{sellerId}}}});
  f.runtime.xgjPreview.check=(binding,scope,draft)=>previewXgjDraft(binding,scope,draft,async input=>{
    calls++;
    assert.equal(input.productId,productId);
    assert.equal(input.draft.text,'saved new text');
    return {state:'matched',itemId,productId,ignoredSecret:'do-not-return'};
  });
  assert.equal((await request('',{itemId,base:desc,text:'saved new text',revision:0})).status,200);
  const body={itemId,revision:1,text:'client override',productId:'8'};
  assert.deepEqual((await request('/xgj-preview',body)).body.data,{state:'matched',itemId,revision:1});
  assert.equal((await request('/xgj-preview',{...body,revision:2})).status,409);
  desc='drift'; assert.equal((await request('/xgj-preview',body)).status,409);
  desc='original';sellerId='9';assert.equal((await request('/xgj-preview',body)).status,409);
  assert.equal(calls,1);
  sellerId='82';
  const applyBody={revision:1,confirmItemId:itemId,permit:'invalid'};
  assert.equal((await request('/xgj-apply',applyBody)).body.error.code,'XGJ_WRITE_DISABLED');
  const previous=process.env.XGJ_WEB_WRITE;
  process.env.XGJ_WEB_WRITE='1';
  t.after(()=>{if(previous===undefined) delete process.env.XGJ_WEB_WRITE; else process.env.XGJ_WEB_WRITE=previous;});
  config.writeItems=[itemId];
  let writes=0;
  const token='1234567890.'+'c'.repeat(64);
  f.runtime.xgjPreview.check=(b,s,d)=>previewXgjDraft(b,s,d,async input=>{
    assert.equal(input.issueTicket,true);
    return {state:'matched',ticket:token,productId,itemId};
  });
  f.runtime.xgjPreview.apply=(b,s,d,permit)=>applyXgjDraft(b,s,d,permit,async (input,isWrite)=>{
    assert.equal(isWrite,true);assert.equal(input.ticket,token);assert.equal(input.productId,productId);
    assert.equal(input.draft.text,'saved new text');writes++;
    return {state:'accepted_pending',productId,itemId};
  });
  assert.equal((await request('/xgj-apply',applyBody)).status,409);
  applyBody.permit=(await request('/xgj-preview',body)).body.data.permit;
  assert.equal((await request('/xgj-apply',{...applyBody,confirmItemId:'2'})).status,409);
  assert.equal((await request('/xgj-apply',applyBody,other)).status,404);
  desc='drift'; assert.equal((await request('/xgj-apply',applyBody)).status,409);
  desc='original';assert.equal(writes,0);
  assert.deepEqual((await request('/xgj-apply',{...applyBody,text:'ignored'})).body.data,{state:'accepted_pending',itemId});
  assert.equal(writes,1);
  // The HTTP handler reads the original listing afresh; it must never trust
  // a requested liveDescription, unscoped token, or the currently edited draft.
  const operation='a'.repeat(64);
  let checks=0;
  f.runtime.xgjPreview.reconcile=(binding,scope,live,confirm)=>reconcileXgjDraft(binding,scope,live,confirm,async (req,mode)=>{
    assert.equal(mode,'reconcile');assert.equal(req.liveDescription,'separately observed');
    assert.equal(req.adminId,a.id);assert.equal(req.accountId,ac.id);assert.equal(req.itemId,itemId);
    checks++;
    return {state:req.confirmOperation===operation?'seller_confirmed':'matched',operation,productId,itemId};
  });
  desc='separately observed';
  const verifyBody={itemId,liveDescription:'forged',productId:'1',accountId:'other'};
  assert.equal((await request('/xgj-reconcile',verifyBody,other)).status,404);
  sellerId='9';assert.equal((await request('/xgj-reconcile',verifyBody)).status,409);sellerId='82';
  assert.equal((await request('/xgj-reconcile',{...verifyBody,confirmOperation:null})).status,409);
  assert.equal(checks,0);
  const checked=await request('/xgj-reconcile',verifyBody);
  assert.deepEqual(checked.body.data,{state:'matched',itemId,operation});
  assert.deepEqual((await request('/xgj-reconcile',{...verifyBody,confirmOperation:operation})).body.data,
    {state:'seller_confirmed',itemId});
  assert.equal(checks,2);assert.equal(writes,1);
  desc='original';
  f.runtime.xgjPreview.check=async ()=>{
    const edited=await request('',{itemId,base:desc,text:'later edit',revision:1});
    assert.equal(edited.status,200);
    return {state:'matched',itemId,revision:1};
  };
  assert.equal((await request('/xgj-preview',body)).body.error.code,'DESCRIPTION_DRAFT_CONFLICT');
});

test('missing Python disables the editor; missing durable storage downgrades to read-only',()=>{
  const b={adminId:'admin',accountId:'account',appId:'4',authorizeId:'3',secret:'fixture',
    products:{'1':'2'},writeItems:['1']};
  assert.equal(usableBinding(b,{preview:false,write:false}),undefined);
  assert.deepEqual(usableBinding(b,{preview:true,write:false}).writeItems,[]);
  assert.deepEqual(b.writeItems,['1']);
  assert.equal(usableBinding(b,{preview:true,write:true}),b);
});
