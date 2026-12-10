import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../src/store-memory.js';
import { ProductService } from '../src/services.js';

test('publishMeta patches only one attribute and honors the version guard', async () => {
  const store = new MemoryStore();
  const products = new ProductService(store, async () => 'audit');
  const admin = await store.createAdmin({email:'draft@example.test',passwordHash:'fixture',displayName:'Fixture'});
  const account = await store.createAccount({adminId:admin.id,platform:'xianyu',sellerRef:'fixture'});
  const scope = {adminId:admin.id,accountId:account.id};
  const initial = await store.createProduct({...scope,title:'草稿',attributes:{other:{source:'test'},publish:{originalPriceMinor:99}}});
  const write = (patch:Record<string,unknown>, version=initial.configVersion) => products.update({...scope,
    productId:initial.id,expectedConfigVersion:version,patch,requestId:'fixture',traceId:'fixture'});
  for (const invalid of [null, [], 'bad']) await assert.rejects(write({publishMeta:invalid}),{code:'VALIDATION_FAILED'});
  await assert.rejects(write({publishMeta:{},attributesJson:{}}),{code:'VALIDATION_FAILED'});
  const updated = await write({publishMeta:{postageMode:'free'}});
  assert.deepEqual(updated.attributes,{other:{source:'test'},publish:{postageMode:'free'}});
  await assert.rejects(write({publishMeta:{}}),{code:'PRODUCT_VERSION_CONFLICT'});
  assert.deepEqual((await write({attributesJson:{newKey:true}},updated.configVersion)).attributes,{newKey:true});
});
