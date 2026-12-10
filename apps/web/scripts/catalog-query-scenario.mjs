import assert from 'node:assert/strict';

export async function catalogQueryScenario({f,a,ac,old,send,run,fill,until}){
  // Create in a deterministic order and exercise the same tenant and list adapter as the page.
  const names=['AB_CD', 'ABxCD', 'AB-CD', '折扣 10%', '符号路径'];
  for(const [i,title] of names.entries()) await f.runtime.store.createProduct({
    adminId:a.id,accountId:ac.id,externalProductRef:String(33450+i),title,
    description:i===4?'A'+String.fromCharCode(92)+'B':undefined,status:'published'
  });
  await send('Page.reload');
  const titles=()=>run('Array.from(document.querySelectorAll(".products-title-link"),e=>e.textContent)');
  await until(async()=>(await titles()).length===names.length+1,'seeded catalog');
  const sort='document.querySelector("[data-testid=product-sort-createdAt]")';
  for(const direction of ['降序','升序']){
    await run(sort+'.click()');
    await until(()=>run(sort+'?.getAttribute("aria-label")?.includes('+JSON.stringify(direction)+')'),'sort completed');
    const asc=[old.title,...names];
    assert.deepEqual(await titles(),direction==='升序'?asc:asc.reverse(),direction+' must match list ordering');
  }
  const searches=[['%',['折扣 10%']],['_',['AB_CD']],['AB_CD',['AB_CD','AB-CD']], [String.fromCharCode(92),['符号路径']],['33451',['ABxCD']]];
  for(const [keyword,expected] of searches){
    await fill('input[aria-label="搜索商品"]',keyword);
    await until(()=>run('document.querySelector(".products-pagination-total") !== null'),'filtered list loaded');
    assert.deepEqual(await titles(),expected,keyword+' must not match unrelated products');
  }
  for (const [term,wanted] of [['%','折扣 10%'],['_','AB_CD'],[String.fromCharCode(92),'符号路径']]) {
    const found=await f.runtime.store.listAutoReplyProducts(a.id,{accountId:ac.id,keyword:term});
    assert.deepEqual(found.items.map(item=>item.title),[wanted]);
    const noMatch=await f.runtime.store.listProducts(a.id,{accountId:ac.id,keyword:term+term});
    assert.equal(noMatch.total,0);
  }
  await fill('input[aria-label="搜索商品"]','无匹配内容');
  await until(()=>run('document.body.innerText.includes("没有匹配的商品")'),'distinct empty search');
  await run('Array.from(document.querySelectorAll("button")).find(b=>b.textContent==="清除筛选").click()');
  await until(async()=>(await titles()).length===names.length+1,'current account catalog restored');
  assert.deepEqual(await titles(),[old.title,...names],'reset keeps the chosen ascending sort');
  assert.equal(await run('document.querySelector("input[aria-label=搜索商品]").value'),'');
  console.log('PASS catalog sorting in both directions and literal/normalized product search in Chrome/PostgreSQL');
}
