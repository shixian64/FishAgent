import assert from 'node:assert/strict';
import test from 'node:test';
import {fixture} from './invite-registration/test-support.mjs';

for (const kind of ['memory','postgres']) test('listing description: separate drafts, scoped CAS and fresh original-item read ('+kind+')',{skip:kind==='postgres'&&!process.env.INVITE_TEST_DATABASE_URL},async t=>{
  const f=await fixture(kind); t.after(()=>f.close());
  const a=await f.actor('owner@example.test'), b=await f.actor('other@example.test');
  const ac=await f.runtime.store.createAccount({adminId:a.id,sellerRef:'5811',platform:'xianyu'});
  const product=await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,title:'原商品',status:'published',description:'列表摘要',externalProductRef:'1234'});
  let itemId='1234', desc=' 原描述\n第二行 ', seller='5811', richTextDesc, reads=0;
  f.runtime.xianyu.fetchItemDetail=async()=>{reads++;return {success:true,response:{data:{itemDO:{itemId,desc,richTextDesc},sellerDO:{sellerId:seller}}},summary:{itemId:'1234',description:'不能当成原文'}}};
  const url='/api/v1/products/'+product.id+'/listing-description';
  const post=(suffix,body,actor=a)=>f.request(url+suffix,{...actor,method:'POST',key:crypto.randomUUID(),body});
  assert.equal((await f.request(url,a)).body.data.draft,null);
  assert.equal((await post('/read')).body.data.description,desc);
  const draft={base:desc,text:'我的改稿',revision:0,itemId};
  const concurrent=await Promise.all([post('',draft),post('',draft)]);
  assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);
  assert.equal((await f.request(url,b)).status,404);
  assert.equal((await post('',draft,b)).status,404);
  assert.equal((await post('',{...draft,revision:1,itemId:'555'})).status,409);
  assert.equal((await post('',{...draft,revision:1,text:' '})).status,422);
  assert.equal((await f.runtime.store.getProduct(a.id,product.id)).description,'列表摘要');
  assert.equal(reads,1); // Saving the draft must never send a platform request.
  desc='App 内被其他人编辑'; assert.equal((await post('/read')).body.data.description,desc);
  assert.deepEqual((await f.request(url,a)).body.data.draft,{base:draft.base,text:draft.text,revision:1});
  const changed=await post('',{...draft,base:desc,revision:1});
  assert.equal(changed.body.data.revision,2);
  desc=draft.text; assert.equal((await post('/read')).body.data.description,draft.text);
  richTextDesc='<p>additional formatting or content</p>';
  assert.equal((await post('/read')).body.error.code,'LISTING_TEXT_UNAVAILABLE');
  richTextDesc=desc; assert.equal((await post('/read')).body.data.description,desc);
  richTextDesc=undefined;
  seller='9999';assert.equal((await post('/read')).body.error.code,'LISTING_OWNER_MISMATCH');
  seller=undefined; assert.equal((await post('/read')).body.data.sellerVerified,false);
  itemId=undefined; assert.equal((await post('/read')).body.error.code,'LISTING_ID_MISMATCH');
  itemId='1234'; desc=undefined; assert.equal((await post('/read')).body.error.code,'LISTING_TEXT_UNAVAILABLE');
});
