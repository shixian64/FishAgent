import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './invite-registration/test-support.mjs';
import { XianyuMtopClient } from '../src/xianyu-mtop.ts';

for (const kind of ['memory','postgres']) test('delete listing: ownership, CAS, archive, replay, timeout and negative acknowledgement: '+kind,
  {skip:kind==='postgres' && !process.env.INVITE_TEST_DATABASE_URL}, async t => {
  const f = await fixture(kind); t.after(() => f.close());
  const a = await f.actor('seller@example.test'), b = await f.actor('other@example.test');
  const store = f.runtime.store, client = f.runtime.xianyu;
  const ac = await store.createAccount({adminId:a.id,sellerRef:'5811',platform:'xianyu'});
  const make = item => store.createProduct({adminId:a.id,accountId:ac.id,status:'published',externalProductRef:item,title:'留存资料',description:'列表摘要',priceMinor:999});
  const old = await make('1234');
  const post = (p,over={},actor=a,key=crypto.randomUUID()) => f.request('/api/v1/products/'+p.id+'/delete-listing',{
    ...actor,method:'POST',key,body:{accountId:ac.id,configVersion:p.configVersion,confirmItemId:p.externalProductRef,...over}});
  let writes=0, seller='5811';
  client.fetchItemDetail=async (_admin,_ac,itemId)=>({success:true,response:{data:{itemDO:{itemId,desc:'原文'},sellerDO:{sellerId:seller}}}});
  client.callApi=async (...args)=>{
    writes++;assert.deepEqual(args.slice(0,5),[a.id,ac.id,'com.taobao.idle.item.delete','1.1',{itemId:'1234'}]);assert.equal(args[6].singleAttempt,true);
    await new Promise(resolve=>setTimeout(resolve,25));
    return {success:true,response:{data:{},ret:['SUCCESS::OK']}};
  };
  assert.equal((await post(old,{confirmItemId:'4321'})).status,422);
  assert.equal((await post(old,{accountId:'bad'})).status,422);
  assert.equal((await post(old,{},b)).status,404);
  seller='999';assert.equal((await post(old)).status,409);seller='5811';
  assert.equal((await post(old,{configVersion:old.configVersion-1})).status,409);
  assert.equal(writes,0);
  const concurrent=await Promise.all([post(old),post(old)]);
  assert.ok(concurrent.some(r=>r.status===200));
  assert.equal((await post(old)).body.data.status,'deleted');
  assert.equal(writes,1);
  const stale={externalProductRef:'1234',title:'过期列表',sourcePayloadDigest:'a',imageUrls:[],attributes:{}};
  await store.upsertExternalProduct({adminId:a.id,accountId:ac.id,item:stale,syncedAt:new Date().toISOString()});
  const archived=await store.getProduct(a.id,old.id);
  assert.equal(archived.status,'archived');assert.equal(archived.description,'原文');assert.equal(archived.priceMinor,999);
  const next=await store.upsertExternalProduct({adminId:a.id,accountId:ac.id,item:{...stale,externalProductRef:'2345',externalProductRefs:['1234']},syncedAt:new Date().toISOString()});
  assert.notEqual(next.product.id,old.id);
  const uncertain=await make('3456');writes=0;
  client.callApi=async()=>{writes++;throw Error('connection closed')};
  assert.equal((await post(uncertain)).body.error.code,'LISTING_DELETE_UNKNOWN');
  assert.equal((await post(uncertain)).body.error.code,'LISTING_DELETE_UNKNOWN');assert.equal(writes,1);
  const rejected=await make('4567');
  client.callApi=async()=>({success:true,response:{data:{result:{success:false}}}});
  assert.equal((await post(rejected)).body.error.code,'LISTING_DELETE_REJECTED');
  const saved=await store.getProduct(a.id,rejected.id);
  assert.equal(saved.listingDeleteState,undefined);assert.equal(saved.status,'published');
});

test('mutating request never repeats on a transport exception',async t=>{
  let calls=0;
  t.mock.method(globalThis,'fetch', async()=>{calls++;throw Error('time out')});
  const c=new XianyuMtopClient({loadCredential:async()=>({cookieHeader:'_m_h5_tk=fixture_1'}),saveCookie:async()=>{}});
  const r=await c.callApi('a','b','com.taobao.idle.item.delete','1.1',{itemId:'0'},{},{singleAttempt:true});
  assert.equal(calls,1);assert.equal(r.success,false);
});
