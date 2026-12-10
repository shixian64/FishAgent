import assert from 'node:assert/strict';

export async function catalogSummariesScenario({f,a,ac,old,send,run,fill,until}) {
  for(let i=1;i<8;i++) await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,status:'published',title:'其他商品'+i});
  // Count actual requests from the React page. Delay only the first response
  // of a refresh so the other rows can prove they render independently.
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`(() => {
    const original=window.fetch.bind(window);
    const metrics=window.summaryReads={calls:0,active:0,peak:0,holdNext:false,release:null,queueGate:null};
    window.fetch=async (...args)=>{
      const url=new URL(args[0] instanceof Request ? args[0].url : args[0],location.href);
      if(!url.pathname.startsWith("/api/v1/products/") || !url.pathname.endsWith("/automation")) return original(...args);
      metrics.calls++;metrics.peak=Math.max(metrics.peak,++metrics.active);
      try {
        if(metrics.holdNext){metrics.holdNext=false;await new Promise(resolve=>metrics.release=resolve);}
        if(metrics.queueGate) await metrics.queueGate;
        return await original(...args);
      } finally {metrics.active--;}
    };
  })()`});
  await send('Page.reload');
  await until(()=>run('Boolean(window.summaryReads)'),'instrumented new document');
  const ready=()=>run('Array.from(document.querySelectorAll(".products-automation-status em")).filter(e=>e.textContent==="未配置").length');
  await until(async()=>await ready()===8,'eight summaries');
  const before=await run('window.summaryReads.calls');
  assert.equal(before,8);
  const button='document.querySelector('+JSON.stringify('[data-testid="product-auto-reply-'+old.id+'"]')+')';
  await run(button+'.click()');
  await until(()=>run(button+'?.getAttribute("aria-checked")==="true"'),'reply preference saved');
  assert.equal((await f.runtime.store.getProduct(a.id,old.id)).autoReplyEnabled,true);
  // Let passive effects of the committed toggle finish before reading counters.
  await send('Runtime.evaluate',{expression:'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))',awaitPromise:true});
  assert.equal(await run('window.summaryReads.calls'),before,'reply toggle must not refetch unrelated rules');
  assert.ok(await run('window.summaryReads.peak<=4'),'list reads are bounded');

  const previous=await f.runtime.store.getProduct(a.id,old.id);
  const changed=await f.runtime.store.updateProduct({adminId:a.id,productId:old.id,expectedConfigVersion:previous.configVersion,patch:{knowledgeBase:'另一个窗口刚保存'}});
  await run(button+'.click()');
  await until(()=>run('document.querySelector(".products-inline-error") && !'+button+'.disabled'),'stale toggle rejected');
  assert.equal((await f.runtime.store.getProduct(a.id,old.id)).configVersion,changed.configVersion,'conflicting write must not be replayed automatically');
  assert.ok(await run('document.body.innerText.includes("另一个窗口刚保存")'),'affected row shows the latest product without refreshing the whole catalog');
  await run(button+'.click()');
  await until(()=>run(button+'?.getAttribute("aria-checked")==="false"'),'operator retries using refreshed version');
  assert.equal((await f.runtime.store.getProduct(a.id,old.id)).autoReplyEnabled,false);
  assert.equal(await run('window.summaryReads.calls'),before,'resolving a conflict does not reload other rows');

  await run('window.summaryReads.holdNext=true; document.querySelector("[data-testid=refresh-products]").click()');
  try {
    await until(()=>run('window.summaryReads.calls===16 && window.summaryReads.active===1'),'refresh processed unblocked rows');
    assert.equal(await ready(),7,'one slow row must not hide seven completed summaries');
  } finally {await run('window.summaryReads.release?.()');}
  await until(async()=>await ready()===8,'all summaries finished');
  await f.runtime.productAutomation.update({adminId:a.id,productId:old.id,expectedConfigVersion:1,config:{unpaidAutoReprice:{enabled:true,targetPriceMinor:2000}},requestId:'seed',traceId:'seed'});
  // Leave four old-page requests pending, then search and load a fresh row.
  await run('window.summaryReads.queueGate=new Promise(r=>window.summaryReads.resumeQueue=r);document.querySelector("[data-testid=refresh-products]").click()');
  try {
    await until(()=>run('window.summaryReads.active===4'),'four outstanding requests');
    await run('window.summaryReads.queueGate=null');
    await fill('input[aria-label="搜索商品"]',old.title);
    await until(()=>run('document.querySelector(".products-automation-status em")?.textContent==="1/4 已启用"'),'fresh filtered summary');
  } finally {await run('window.summaryReads.resumeQueue?.()');}
  await until(()=>run('window.summaryReads.active===0'),'old requests finished');
  await send('Runtime.evaluate',{expression:'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))',awaitPromise:true});
  assert.equal(await run('window.summaryReads.calls'),21,'obsolete pending queue must not start remaining rows');
  console.log('PASS Chrome/PostgreSQL: 8 initial summaries, 0 extra on toggle, <=4 concurrent per page load, 7 visible before slow row');
}
