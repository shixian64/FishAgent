import assert from 'node:assert/strict';

// Local PostgreSQL + Chrome; the only remote catalog reader is this fixture.
export async function batchSelectionScenario({ f,a,ac,old,send,run,click,fill,until }) {
  const second = await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,externalProductRef:'11124',title:'第二件',status:'published'});
  const selector = s => 'document.querySelector('+JSON.stringify(s)+')';
  const pick = async s => until(()=>run('(()=>{const el='+selector(s)+';if(!el||el.disabled)return false;el.click();return true})()'),s);
  const checked = '[aria-label="选择测试旧品"]', batch = '[data-testid=batch-automation]', search = 'input[aria-label="搜索商品"]';
  const titles = () => run('Array.from(document.querySelectorAll(".products-title-link"),e=>e.textContent)');
  await send('Page.reload'); await until(async()=>(await titles()).length===2,'both products');
  let release, started=false;
  const gate = new Promise(resolve=>{release=resolve;});
  f.runtime.xianyu.fetchItemsAll = async () => {
    started=true; await gate;
    return {pages:[{success:true,items:[],pageNumber:1,pageSize:20,hasMore:false}],items:[],hasMore:false};
  };
  await pick(checked);
  await click('同步闲鱼');
  try {
    await until(()=>started,'sync is inside catalog reader');
    await fill(search,'第二件');
    await until(async()=>(await titles()).join(',')==='第二件','filtered results while syncing');
  } finally {release();}
  await until(()=>run('document.body.innerText.includes("已从闲鱼拉取")'),'sync finished and list refreshed');
  assert.deepEqual(await titles(),['第二件'],'sync must reload the current search, not the previous catalog');
  assert.equal(await run(selector(batch)+'.disabled'),true,'a hidden item must not remain a batch target');
  await pick('[aria-label="选择第二件"]');await pick(batch);
  await pick('[data-testid=batch-automation-dialog] summary');
  const targets=await run("document.querySelector('[data-testid=batch-automation-dialog] details ul').innerText");
  assert.ok(targets.includes('第二件 · 11124'));assert.ok(!targets.includes('测试旧品'));
  await pick('[aria-label="应用超时未评价求评价"]');await pick('[aria-label="超时未评价求评价未启用"]');
  await pick('[data-testid=save-batch-automation]');
  await until(()=>run('document.body.innerText.includes("已保存 1 件商品的自动化规则")'),'one visible item updated');
  const rule = async id => (await f.runtime.productAutomation.get(a.id,id)).config.reviewReminder.enabled;
  assert.equal(await rule(second.id),true);assert.equal(await rule(old.id),false);
  await fill(search,'');await until(async()=>(await titles()).length===2,'both products again');
  assert.equal(await run(selector(checked)+'.checked'),false,'old selection must not reappear');
  // Keep a selection on a plain refresh, but a different page starts clean.
  await pick(checked);
  for(let i=0;i<20;i++) await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,status:'draft',title:'分页商品'+i});
  await pick('[data-testid=refresh-products]');
  await until(async()=>(await titles()).length===20,'full first page after refresh');
  // Sort order may move the previously selected product off this page. Either
  // way the count must equal the number of visibly checked rows.
  const visibleCount=()=>run('document.querySelectorAll(".products-row:not(.products-head) input[type=checkbox]:checked").length');
  assert.equal(await run(selector(batch)+'.disabled'),(await visibleCount())===0);
  await pick('[aria-label="选择本页全部商品"]');
  assert.equal(await visibleCount(),20);
  await pick('[data-testid=products-next-page]');await until(async()=>(await titles()).length===2,'second page');
  assert.equal(await visibleCount(),0);assert.equal(await run(selector(batch)+'.disabled'),true);
  await pick('[data-testid=products-prev-page]');await until(async()=>(await titles()).length===20,'back to first page');
  assert.equal(await visibleCount(),0);
  // An edit in another window can shrink the filtered catalog while viewing its last page.
  await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,status:'draft',title:'分页商品20'});
  await fill(search,'分页商品');
  await until(async()=>(await titles()).length===20 && (await titles()).every(t=>t.startsWith('分页商品')),'first page of matching drafts');
  await pick('[data-testid=products-next-page]');
  await until(async()=>(await titles()).length===1,'last matching draft');
  const [lastTitle]=await titles();
  const result=await f.runtime.store.listProducts(a.id,{accountId:ac.id,keyword:lastTitle,pageSize:100});
  const last=result.items.find(row=>row.title===lastTitle);
  await pick('[aria-label="选择本页全部商品"]');
  await f.runtime.store.updateProduct({adminId:a.id,productId:last.id,expectedConfigVersion:last.configVersion,patch:{title:'不再匹配'}});
  await pick('[data-testid=refresh-products]');
  await until(async()=>(await titles()).length===20 || await run('document.body.innerText.includes("暂无商品")'),'shrunk catalog refreshed');
  assert.equal((await titles()).length,20,'last page disappeared but remaining matches are not an empty catalog');
  assert.ok((await titles()).every(t=>t.startsWith('分页商品')));
  assert.equal(await run(selector('[data-testid=products-prev-page]')+'.disabled'),true);
  assert.equal(await visibleCount(),0);
  console.log('PASS sync/search race and page-scoped batch targeting verified in Chrome and PostgreSQL');
}
