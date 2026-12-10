import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './invite-registration/test-support.mjs';

for (const kind of ['memory','postgres']) test('republish claim, ownership, reconciliation and inherited reply switch: '+kind,
  {skip:kind==='postgres'&&!process.env.INVITE_TEST_DATABASE_URL},async t=>{
  const f=await fixture(kind);t.after(()=>f.close());
  const owner=await f.actor('seller@example.test'),peer=await f.actor('peer@example.test');
  const {store,productPublisher:svc,xianyu:x}=f.runtime;
  const ac=await store.createAccount({adminId:owner.id,platform:'xianyu',sellerRef:'501'});
  const source=await store.createProduct({adminId:owner.id,accountId:ac.id,externalProductRef:'1234',title:'Original',status:'published'});
  await store.updateProduct({adminId:owner.id,productId:source.id,expectedConfigVersion:source.configVersion,patch:{autoReplyEnabled:false}});
  const unrelated=await store.createProduct({adminId:owner.id,accountId:ac.id,externalProductRef:'1235',title:'Unrelated',status:'published'});
  const input={adminId:owner.id,accountId:ac.id,sourceProductId:source.id,title:'New Title',description:'New Content',priceMinor:901,postageMode:'free',images:[{filename:'a.jpg',contentType:'image/jpeg',data:Buffer.from('test')}],requestId:'r1',traceId:'t1'};
  const image='https://img.example/only-this-upload.jpg';
  x.uploadChatImage=async()=>({success:true,url:image});
  let writes=0;
  x.callApi=async(_a,_b,api)=>{
    if(api.endsWith('recommend'))return {success:true,response:{data:{categoryPredictResult:{catId:'1',catName:'品类',channelCatId:'2'}}}};
    assert.equal(api,'mtop.idle.pc.idleitem.publish');writes++;throw Error('response lost after dispatch');
  };
  assert.equal(await store.isProductAutoReplyEnabled(owner.id,ac.id,'9999'),true);
  await new Promise(r=>setTimeout(r,5));
  const concurrent=await Promise.allSettled([svc.publish(input),svc.publish(input)]);assert.ok(concurrent.every(p=>p.status==='rejected'));
  assert.equal(writes,1);assert.equal((await store.getProduct(owner.id,source.id)).republishAttempt.state,'pending');
  await assert.rejects(()=>svc.publish({...input,requestId:'r2',title:'edited after reload'}),{code:'REPUBLISH_UNKNOWN'});assert.equal(writes,1);
  const other=await store.createAccount({adminId:owner.id,platform:'xianyu',sellerRef:'502'});
  await assert.rejects(()=>svc.publish({...input,accountId:other.id}),{code:'REPUBLISH_SOURCE_INVALID'});
  assert.equal(await store.isProductAutoReplyEnabled(owner.id,ac.id,'9999'),false);
  assert.equal(await store.isProductAutoReplyEnabled(owner.id,ac.id,unrelated.externalProductRef),true);
  await store.upsertExternalProduct({adminId:owner.id,accountId:ac.id,syncedAt:new Date().toISOString(),item:{externalProductRef:'9999',title:input.title,description:input.description,priceMinor:input.priceMinor,imageUrls:[image],attributes:{},sourcePayloadDigest:'fixture'}});
  assert.equal(await store.isProductAutoReplyEnabled(owner.id,ac.id,'9999'),false);
  const read=()=>f.request('/api/v1/products/'+source.id,owner);
  const pendingResponse=(await read()).body.data.republishAttempt;
  assert.deepEqual(pendingResponse,{state:'pending'});
  let seller='777';const summary={seller:{sellerId:'501'},title:input.title,description:input.description,priceMinor:901,imageUrls:[image]};
  let responseImage=image;
  x.fetchItemDetail=async(_admin,_ac,itemId)=>({success:true,response:{data:{itemDO:{itemId}}},summary:{...summary,imageUrls:[responseImage],seller:{sellerId:seller}}});
  const confirm=(actor,id)=>f.request('/api/v1/products/'+source.id+'/republish-check',{...actor,key:crypto.randomUUID(),method:'POST',body:{itemId:id}});
  assert.equal((await confirm(peer,'9999')).status,404);
  assert.equal((await confirm(owner,'1234')).status,409);
  assert.equal((await confirm(owner,'9999')).status,409);seller='501';
  // Same seller and identical content do not make a pre-existing listing the replacement.
  assert.equal((await confirm(owner,'1235')).status,409);
  responseImage='https://other.example/only-this-upload.jpg';assert.equal((await confirm(owner,'9999')).status,409);responseImage=image;
  assert.equal((await confirm(owner,'9999')).status,200);
  assert.equal((await confirm(owner,'9999')).status,200);
  assert.deepEqual((await read()).body.data.republishAttempt,{state:'completed',itemId:'9999'});
  await assert.rejects(()=>svc.publish(input),{code:'REPUBLISH_COMPLETED'});assert.equal(writes,1);
  assert.equal(await store.isProductAutoReplyEnabled(owner.id,ac.id,'9876'),true);
  const replacement=(await store.listProducts(owner.id,{accountId:ac.id})).items.find(p=>p.externalProductRef==='9999');
  assert.equal(replacement.autoReplyEnabled,false);assert.equal(replacement.priceMinor,901);
  // Normal accepted response uses the same transactional creation path.
  x.callApi=async(_a,_b,api)=>api.endsWith('recommend')?{success:true,response:{data:{categoryPredictResult:{catId:'1',catName:'品类',channelCatId:'2'}}}}:
    {success:true,response:{data:{itemId:'10101'}}};
  const next=await svc.publish({...input,sourceProductId:replacement.id});assert.equal(next.product.autoReplyEnabled,false);
});
