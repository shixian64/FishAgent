import assert from 'node:assert/strict';

export async function draftCloseScenario({f,a,ac,send,run,click,fill,until,dialogs}) {
  await send('Page.enable');
  const title='input[placeholder="输入清晰、可检索的商品标题"]';
  const close=()=>run('document.querySelector("[aria-label=关闭发布商品]").click()');
  const backdrop=()=>run('document.querySelector(".product-publish-backdrop").dispatchEvent(new MouseEvent("mousedown",{bubbles:true}))');
  const open=()=>run('!!document.querySelector(".product-publish-drawer")');
  await click('发布商品'); await close();
  assert.equal(await open(),false,'untouched form closes without confirmation');
  await click('发布商品'); await fill(title,'不可丢失');
  dialogs.push(false); await backdrop();
  assert.equal(await open(),true,'canceling accidental outside click keeps editor');
  assert.deepEqual(dialogs,[]);
  assert.equal(await run('document.querySelector('+JSON.stringify(title)+').value'),'不可丢失');
  dialogs.push(true); await close();
  assert.equal(await open(),false); assert.deepEqual(dialogs,[]);

  await click('发布商品'); await fill(title,'只保存一次'); await fill('input[aria-label="售价"]','1');
  let release, reading=false;
  const gate=new Promise(resolve=>{release=resolve;});
  const list=f.runtime.store.listProducts.bind(f.runtime.store);
  f.runtime.store.listProducts=async(...args)=>{reading=true; await gate; return list(...args);};
  try {
    await click('保存草稿');
    await until(()=>reading,'refresh after persisting draft');
    assert.equal(await run('document.querySelector("[aria-label=关闭发布商品]").disabled'),true);
    await backdrop(); assert.equal(await open(),true,'backdrop cannot dismiss pending save');
    await run('document.querySelector(".product-publish-footer-actions button").click()');
  } finally {release(); f.runtime.store.listProducts=list;}
  await until(async()=>!(await open()),'successful save closes without asking to discard');
  const drafts=await list(a.id,{accountId:ac.id,status:'draft'});
  assert.deepEqual(drafts.items.map(p=>p.title),['只保存一次']);
  console.log('PASS dirty dismissal and pending save protected');
}
