import assert from 'node:assert/strict';

// Hold the fixture's catalog reader; never publish or contact a seller account.
export async function catalogSyncIsolationScenario({ f, a, ac, send, run, click, fill, until }) {
  let reads = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  f.runtime.xianyu.fetchItemsAll = async () => {
    reads++;
    await gate;
    return {pages:[{success:true,items:[],pageNumber:1,pageSize:20,hasMore:false}],items:[],hasMore:false};
  };
  const syncButton = 'document.querySelector("[data-testid=sync-products]")';
  const drawer = 'document.querySelector(".product-publish-drawer")';
  try {
    await click('同步闲鱼');
    await until(() => reads === 1, 'catalog reader started');
    await click('发布商品');
    await until(() => run('!!'+drawer), 'draft opened');
    assert.equal(await run(syncButton+'.disabled'), true, 'opening editor must not unlock catalog sync');
    await fill('input[placeholder="输入清晰、可检索的商品标题"]', '同步期间的本地草稿');
    await fill('input[aria-label="售价"]', '0.00');
    await click('发布到闲鱼');
    assert.equal(await run('document.querySelector("input[aria-label=售价]").getAttribute("aria-invalid")'),'true');
    assert.equal(await run('!!document.querySelector(".product-publish-confirmation")'),false);
    await fill('input[aria-label="售价"]', '12');
    await fill('textarea[aria-label="商品描述"]', '仅保存至测试数据库');
    const description = 'document.querySelector("textarea[aria-label=商品描述]")';
    await run(description+'.focus()');
    await run(`{ const field = ${description}; field.setSelectionRange(field.value.length, field.value.length); }`);
    const enter = { key:'Enter',code:'Enter',windowsVirtualKeyCode:13 };
    await send('Input.dispatchKeyEvent',{...enter,type:'keyDown',text:'\r'});
    await send('Input.dispatchKeyEvent',{...enter,type:'keyUp'});
    await send('Input.insertText',{text:'第二行：成色说明'});
    const multiline = '仅保存至测试数据库\n第二行：成色说明';
    assert.equal(await run(description+'.value'), multiline, 'plain Enter must insert a newline');
    await fill('input[aria-label="原价"]','1.005');
    await click('保存草稿');
    assert.equal(await run('document.querySelector("input[aria-label=原价]")?.getAttribute("aria-invalid")'),'true','invalid original price must not be silently rounded or saved');
    await fill('input[aria-label="原价"]','12.34');
    await click('保存草稿');
    await until(() => run('!'+drawer), 'draft saved');
    const drafts = await f.runtime.store.listProducts(a.id,{accountId:ac.id,status:'draft'});
    assert.equal(drafts.items[0]?.description, multiline, 'draft persists both lines');
    assert.equal(drafts.items[0]?.attributes?.publish?.originalPriceMinor, 1234);
    assert.deepEqual(drafts.items.map(p=>p.title), ['同步期间的本地草稿']);
    assert.equal(await run(syncButton+'.disabled'), true, 'saving draft must not unlock catalog sync');
    await run(syncButton+'.click()');
  } finally { release(); }
  await until(() => run('document.body.innerText.includes("已从闲鱼拉取")'), 'catalog refreshed');
  assert.equal(await run(syncButton+'.disabled'), false);
  assert.equal(reads, 1);
  console.log('PASS catalog sync stays locked across independent draft creation');
}
