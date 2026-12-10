import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {bindListing,previewXgjDraft,applyXgjDraft,reconcileXgjDraft} from '../../api/src/xgj-description-preview.ts';

export async function xgjScenario({f,a,ac,old,profile,run,send,click,fill,until,dialogs,lost}) {
  const original='完整旧文', changed='新的商品说明';
  const file=path.join(profile,'fixture-platform.json');
  await writeFile(file,JSON.stringify({content:original,writes:0}));
  const provider=async()=>JSON.parse(await readFile(file,'utf8'));
  let live=original;
  const itemId=old.externalProductRef;
  const binding={adminId:a.id,accountId:ac.id,appId:'4',secret:'browser-fixture',authorizeId:'3',
    products:{[itemId]:'9223372036854775806'},writeItems:[itemId]};
  process.env.XGJ_WEB_WRITE='1';
  f.runtime.xgjPreview.binding=async scope=>bindListing(binding,scope);
  f.runtime.xianyu.fetchItemDetail=async()=>({success:true,response:{data:{itemDO:{itemId,desc:live},sellerDO:{sellerId:'12345'}}}});
  const invoke=(request,mode)=>new Promise((ok,fail)=>{
    const child=execFile(process.platform==='win32'?'python':'python3',['-I','-B','-X','utf8','apps/web/scripts/xgj-browser-provider.py',
      mode==='reconcile'?'reconcile':mode?'apply':'preview',profile,lost?'lost':'ok'],{timeout:10000,windowsHide:true},(err,stdout)=>{
      if(err)return fail(err);
      try{ok(JSON.parse(stdout));}catch(e){fail(e);}
    });
    child.stdin.on('error',fail);
    child.stdin.end(JSON.stringify(request));
  });
  for(const [action,fn] of Object.entries({check:previewXgjDraft,apply:applyXgjDraft,reconcile:reconcileXgjDraft}))
    f.runtime.xgjPreview[action]=(...args)=>fn(...args,invoke);
  const visible=text=>until(()=>run('document.body.innerText.includes('+JSON.stringify(text)+')'),text);
  const open=async()=>{await click('测试旧品');await click('编辑闲鱼描述');};
  const reload=async()=>{await send('Page.reload');await until(()=>run('performance.getEntriesByType("navigation")[0]?.type==="reload" && document.readyState==="complete"'),'reload');await open();};
  await send('Page.enable');
  await open();
  await until(()=>run('document.querySelector("textarea[aria-label=修改稿]")?.value==="完整旧文"'),'original text');
  await fill('textarea[aria-label=修改稿]',changed);await click('保存草稿');await visible('草稿已保存');
  assert.equal((await f.runtime.store.getDescriptionDraft(a.id,old.id,itemId)).text,changed);
  await click('核对闲管家原商品（只读）');await visible('确认写回原商品描述');
  dialogs.push(false);await click('确认写回原商品描述');assert.equal((await provider()).writes,0);
  dialogs.push(true);await click('确认写回原商品描述');
  await visible(lost?'未确认管家受理':'管家已受理');
  assert.deepEqual(await provider(),{content:changed,writes:1});
  await reload();await click('核对上次管家写回');await visible('仍待核对');
  live=changed;
  await click('核对上次管家写回');await visible('我已在原链接确认生效');
  dialogs.push(true);await click('我已在原链接确认生效');await visible('已记录卖家确认');
  await reload();await click('核对上次管家写回');await visible('最近一次写回已有卖家确认记录');
  assert.equal((await provider()).writes,1);
  assert.equal((await f.runtime.store.getProduct(a.id,old.id)).externalProductRef,itemId);
  assert.equal(dialogs.length,0);
  console.log('PASS Chrome -> product editor -> API/PostgreSQL -> Python/SQLite -> provider fixture; one in-place edit, reload and verification; '+(lost?'lost':'normal')+' acknowledgement');
}
