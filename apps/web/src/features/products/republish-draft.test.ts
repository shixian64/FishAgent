import { describe, expect, it } from 'vitest';
import { createInitialProductPublishValues } from './product-publish';
import { toDraftInput, toDraftPatch } from './validation';
import type { ProductVM } from './types';

describe('replacement source binding survives draft save and reopen',()=>{
  it('uses original listing ID for every saved draft, not the editable local draft ID',()=>{
    const original={id:'source',accountId:'account',externalProductRef:'1234',status:'archived',title:'旧品',description:'旧文',priceMinor:123,attributesJson:{}} as ProductVM;
    const model=createInitialProductPublishValues('account',original);
    expect(model.sourceProductId).toBe('source');
    const saved=toDraftInput({...model,description:'改稿'}).publishMeta;
    expect(saved?.sourceProductId).toBe('source');
    const draft={...original,id:'draft',externalProductRef:undefined,status:'draft',attributesJson:{publish:saved}} as ProductVM;
    const reopened=createInitialProductPublishValues('account',draft);
    expect(reopened.sourceProductId).toBe('source');
    expect(toDraftPatch(reopened).publishMeta?.sourceProductId).toBe('source');
    expect(createInitialProductPublishValues('account').sourceProductId).toBeUndefined();
  });
});
