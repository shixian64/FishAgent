// Run from repo root: node --import tsx apps/web/scripts/e2e-listing-republish.mjs
// Requires an isolated INVITE_TEST_DATABASE_URL. No live account or external writes.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'vite';
import {fixture} from '../../api/scripts/invite-registration/test-support.mjs';

if (!process.env.INVITE_TEST_DATABASE_URL) throw Error('An isolated test PostgreSQL instance is required');
const f = await fixture('postgres');
const profile = await mkdtemp(path.join(tmpdir(),'fish-republish-'));
let chrome, web, ws, exited;
const sleep = ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label) {
  const end=Date.now()+20000;
  while(Date.now()<end){const value=await fn();if(value)return value;await sleep(100);}
  throw Error('Timeout: '+label);
}
try {
  const a=await f.actor('listing@example.test'), ac=await f.runtime.store.createAccount({adminId:a.id,platform:'xianyu',sellerRef:'12345'});
  await f.runtime.store.updateAccount(a.id,ac.id,{status:'connected'});
  const old=await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,status:'published',externalProductRef:'11123',title:'测试旧品',description:'旧描述',priceMinor:990});
  await f.runtime.store.updateProduct({adminId:a.id,productId:old.id,expectedConfigVersion:old.configVersion,patch:{autoReplyEnabled:false}});
  const lost=process.env.REPUBLISH_E2E_LOST_ACK==='1';
  const x=f.runtime.xianyu; let writes=0,publishes=0;
  x.fetchItemDetail=async()=>({success:true,response:{data:{itemDO:{itemId:'11123',desc:'完整旧文',itemStatusStr:'在线'},sellerDO:{sellerId:'12345'}}}});
  x.uploadChatImage=async()=>({success:true,url:'https://fixture.invalid/example.png'});
  x.callApi=async(_admin,account,api,_v,body)=>{
    assert.equal(account,ac.id);
    if(api==='com.taobao.idle.item.delete'){assert.deepEqual(body,{itemId:'11123'});writes++;if (writes===1) throw Error('simulated connection loss without deletion');return {success:true,response:{data:{}}};}
    if(api==='mtop.taobao.idle.kgraph.property.recommend')return {success:true,response:{data:{categoryPredictResult:{catId:'1',channelCatId:'2',catName:'测试'}}}};
    assert.equal(api,'mtop.idle.pc.idleitem.publish');assert.equal(body.itemTextDTO.desc,'新版描述');publishes++;
    if(lost)throw Error('fixture: write completed but receipt lost');
    return {success:true,response:{data:{itemId:'22234'}}};
  };
  process.env.VITE_API_PROXY_TARGET=f.origin;process.env.VITE_API_MODE='live';
  web=await createServer({root:'apps/web',configFile:'apps/web/vite.config.ts',server:{host:'127.0.0.1',port:0},logLevel:'error'});
  await web.listen();const origin='http://127.0.0.1:'+web.httpServer.address().port;
  const chromePath=process.env.CHROME_PATH ?? path.join(process.env.ProgramFiles ?? 'C:/Program Files','Google/Chrome/Application/chrome.exe');
  chrome=spawn(chromePath,['--headless=new','--no-first-run','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
  exited=once(chrome,'exit');
  const debug=await until(async()=>{try{return (await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]}catch{return false}},'isolated chrome');
  const pages=await (await fetch('http://127.0.0.1:'+debug+'/json/list')).json();
  ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
  await new Promise((ok,fail)=>{ws.onopen=ok;ws.onerror=fail});
  const calls=new Map(), dialogs=[];let i=0;
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Page.javascriptDialogOpening'){
    const accept=dialogs.shift()===true;void send('Page.handleJavaScriptDialog',{accept});return;
  }if(calls.has(m.id)){const [ok,fail]=calls.get(m.id);calls.delete(m.id);if(m.error)fail(Error(m.error.message));else ok(m.result)}};
  const send=(method,params={})=>new Promise((ok,fail)=>{calls.set(++i,[ok,fail]);ws.send(JSON.stringify({id:i,method,params}))});
  const run=async(expression)=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description);return r.result.value};
  for(const kv of a.cookie.split('; ')){const [name,value]=kv.split('=');await send('Network.setCookie',{url:origin,name,value})}
  await send('Page.navigate',{url:origin+'/products'});
  const btn=(name)=>'Array.from(document.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(name)+')';
  const click=async(name)=>{await until(()=>run('(()=>{const b='+btn(name)+';if(!b||b.disabled)return false;b.click();return true})()'),name)};
  const fill=async(selector,value)=>run('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value").set.call(e,'+JSON.stringify(value)+');e.dispatchEvent(new Event("input",{bubbles:true}));})()');
  if(process.env.CATALOG_SUMMARIES_E2E==='1'){
    const {catalogSummariesScenario}=await import('./catalog-summaries-scenario.mjs');
    await catalogSummariesScenario({f,a,ac,old,send,run,fill,until});
  } else if(process.env.KNOWLEDGE_CONFLICT_E2E==='1'){
    const {knowledgeConflictScenario}=await import('./knowledge-conflict-scenario.mjs');
    await knowledgeConflictScenario({f,a,old,run,click,fill,until});
  } else if(process.env.DRAFT_CLOSE_E2E==='1'){
    const {draftCloseScenario}=await import('./draft-close-scenario.mjs');
    await draftCloseScenario({f,a,ac,send,run,click,fill,until,dialogs});
  } else if(process.env.DRAFT_METADATA_E2E==='1'){
    const image = {name:'记账本.png',mimeType:'image/png',size:13};
    const imported = {vendor:'fixture',tags:['本地导入']};
    const draft=await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,status:'draft',title:'元数据测试',priceMinor:100,attributes:{imported,publish:{originalPriceMinor:345,images:[image]}}});
    await send('Page.reload'); await click('元数据测试'); await click('编辑草稿');
    const records='document.querySelector(".product-draft-image-records")';
    await run(records+'.querySelector("summary").click()');
    assert.equal(await run(records+'.querySelector("li").innerText'),image.name);
    await click('清空图片记录'); await click('撤销清空');
    await fill('input[aria-label="原价"]','4.56');
    await click('保存草稿');
    await until(()=>run('!document.querySelector(".product-publish-drawer")'),'editor closed');
    const after=await f.runtime.store.getProduct(a.id,draft.id);
    assert.equal(after.attributes.publish.originalPriceMinor,456);
    assert.deepEqual(after.attributes.imported,imported,'non-publish metadata survives an edit');
    assert.deepEqual(after.attributes.publish.images,[image],'editing price retains original image metadata');
    await click('编辑草稿'); await click('清空图片记录');
    assert.deepEqual((await f.runtime.store.getProduct(a.id,draft.id)).attributes.publish.images,[image],'clear is not persisted before save');
    await click('保存草稿'); await until(()=>run('!document.querySelector(".product-publish-drawer")'),'clear saved');
    const cleared=await f.runtime.store.getProduct(a.id,draft.id);
    assert.deepEqual(cleared.attributes.publish.images,[]);
    assert.deepEqual(cleared.attributes.imported,imported);
    console.log('PASS saved image names visible; clear, undo and explicit save verified');
  } else if(process.env.DRAFT_PREVIEW_E2E==='1'){
    const {draftPreviewScenario}=await import('./draft-preview-scenario.mjs');
    await draftPreviewScenario({f,run,click,fill,until});
  } else if(process.env.DRAFT_COPY_E2E==='1'){
    const {draftCopyScenario}=await import('./draft-copy-scenario.mjs');
    await draftCopyScenario({f,run,click,fill,until});
  } else if(process.env.CATALOG_SYNC_ISOLATION_E2E==='1'){
    const {catalogSyncIsolationScenario}=await import('./catalog-sync-isolation-scenario.mjs');
    await catalogSyncIsolationScenario({f,a,ac,send,run,click,fill,until});
  } else if(process.env.CATALOG_QUERY_E2E==='1'){
    const {catalogQueryScenario}=await import('./catalog-query-scenario.mjs');
    await catalogQueryScenario({f,a,ac,old,send,run,fill,until});
  } else if(process.env.BATCH_SELECTION_E2E==='1'){
    const {batchSelectionScenario}=await import('./batch-selection-scenario.mjs');
    await batchSelectionScenario({f,a,ac,old,send,run,click,fill,until});
  } else if(process.env.BATCH_REPRICE_E2E==='1'){
    const second=await f.runtime.store.createProduct({adminId:a.id,accountId:ac.id,status:'published',externalProductRef:'11124',title:'第二件',priceMinor:5000});
    const ids=[old.id,second.id];
    for(const [i,id] of ids.entries()) await f.runtime.productAutomation.update({adminId:a.id,productId:id,expectedConfigVersion:1,
      config:{unpaidAutoReprice:{enabled:false,targetPriceMinor:100+i,message:'保留文本'+i}},requestId:'seed-'+i,traceId:'seed'});
    await send('Page.reload');await until(()=>run('document.body.innerText.includes("第二件")'),'seeded list');
    const select=async selector=>until(()=>run('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');if(!el||el.disabled)return false;el.click();return true})()'),selector);
    const save='[data-testid=save-batch-automation]', target='input[inputmode=decimal]';
    async function openBatch(){
      await select('[aria-label=选择本页全部商品]');await select('[data-testid=batch-automation]');
      assert.equal(await run('document.querySelector('+JSON.stringify(save)+').disabled'),true);
      await select('[aria-label=应用拍下未付款自动改价]');
    }
    const priceRule=async id=>(await f.runtime.store.getProductAutomation(a.id,id)).config.unpaidAutoReprice;
    await openBatch();await select('[aria-label=拍下未付款自动改价未启用]');
    for(const value of ['', '0','1.001','1e2','-1']){
      await fill(target,value);
      assert.equal(await run('document.querySelector('+JSON.stringify(save)+').disabled'),true);
    }
    await fill(target,'19.01');await select(save);
    await until(()=>run("document.body.innerText.includes('已保存 2 件商品的自动化规则')"),'success');
    for(const [i,id] of ids.entries()){
      const rule=await priceRule(id);assert.equal(rule.enabled,true);assert.equal(rule.targetPriceMinor,1901);assert.equal(rule.message,'保留文本'+i);
    }
    await openBatch();await select(save);
    await until(()=>run("!document.querySelector('[data-testid=batch-automation-dialog]')"),'second save');
    for(const [i,id] of ids.entries()){
      const rule=await priceRule(id);assert.equal(rule.enabled,false);assert.equal(rule.targetPriceMinor,1901);assert.equal(rule.message,'保留文本'+i);
    }
    assert.equal(writes+publishes,0);console.log('PASS Chrome/PostgreSQL: two products, explicit price, guarded invalid values, second batch preserves prices and distinct messages');
  } else if(process.env.LISTING_MANUAL_E2E==='1'){
    const input='textarea[aria-label=修改稿]', changed='新的描述\n保留换行';
    const visible=text=>until(()=>run('document.body.innerText.includes('+JSON.stringify(text)+')'),text);
    await click('测试旧品');await click('编辑闲鱼描述');
    await until(()=>run('document.querySelector("textarea[aria-label=修改稿]")?.value==="完整旧文"'),'original description');
    assert.equal(await run('document.body.innerText.includes("闲管家")'),false);
    await fill(input,changed);await click('保存草稿');await visible('草稿已保存');
    assert.equal((await f.runtime.store.getDescriptionDraft(a.id,old.id,old.externalProductRef)).text,changed);
    await run('Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async()=>{throw new Error("clipboard denied")}}});true');
    await click('复制待更新文案');await visible('浏览器未允许自动复制');
    await until(()=>run('document.activeElement.matches("textarea[aria-label=修改稿]") && document.activeElement.selectionStart===0 && document.activeElement.selectionEnd===document.activeElement.value.length'),'fallback selected');
    let online='其他修改';
    x.fetchItemDetail=async()=>({success:true,response:{data:{itemDO:{itemId:'11123',desc:online},sellerDO:{sellerId:'12345'}}}});
    await click('复制待更新文案');await visible('线上描述已变化，请先对照');
    online=changed;await click('重新读取并核对');await visible('原商品线上描述与已保存的草稿一致');
    assert.equal(writes,0);assert.equal(publishes,0);
    console.log('PASS manual description: persisted draft, denied clipboard fallback, conflict and original-link verification');
  } else if(process.env.LISTING_XGJ_E2E==='1'){
    const {xgjScenario}=await import('./xgj-browser-scenario.mjs');
    await xgjScenario({f,a,ac,old,profile,run,send,click,fill,until,dialogs,lost});
  } else {
    await click('测试旧品');await click('从闲鱼删除…');
    await until(()=>run('document.querySelector("section textarea[readonly]")?.value==="完整旧文"'),'backup preview');assert.equal(await run(btn('确认永久删除')+'.disabled'),true);await click('取消');assert.equal(writes,0);
    await click('从闲鱼删除…');await fill('section label input:not([type])','11123');await click('确认永久删除');
    await until(()=>run('Boolean('+btn('核对原商品是否仍在售')+')'),'unknown guarded');
    assert.equal(writes,1);await send('Page.reload');await until(()=>run('performance.getEntriesByType("navigation")[0]?.type==="reload" && document.readyState==="complete"'),'reload');await click('测试旧品');await click('核对原商品是否仍在售');
    await click('从闲鱼删除…');await fill('section label input:not([type])','11123');await click('确认永久删除');
    await until(()=>run('document.body.innerText.includes("旧商品已归档")'),'archive feedback');
    // A page reload proves both the tombstone and the reusable description are persisted.
    await send('Page.reload');await until(()=>run('performance.getEntriesByType("navigation")[0]?.type==="reload" && document.readyState==="complete"'),'reload');await click('测试旧品');await click('复制并修改后发布');
    await until(()=>run('document.querySelector("textarea[aria-label=商品描述]")?.value==="完整旧文"'),'prefilled source');
    assert.equal(Number(await run('document.querySelector("input[aria-label=售价]").value')),9.9);
    await fill('textarea[aria-label=商品描述]','新版描述');
    await run('(()=>{const e=document.querySelector("input[type=file]");const dt=new DataTransfer();dt.items.add(new File(["fixture"],"photo.png",{type:"image/png"}));e.files=dt.files;e.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await click('发布到闲鱼');await click('确认发布');
    if(lost){
      await until(()=>run('document.body.innerText.includes("核对并关联新品")'),'unknown guard');
      assert.equal(await run(btn('发布到闲鱼')+'.disabled'),true);
      await send('Page.reload');await until(()=>run('performance.getEntriesByType("navigation")[0]?.type==="reload" && document.readyState==="complete"'),'reload');await click('测试旧品');await click('复制并修改后发布');
      await until(()=>run('document.body.innerText.includes("核对并关联新品")'),'durable guard after refresh');
      assert.equal(await run(btn('发布到闲鱼')+'.disabled'),true);
      x.fetchItemDetail=async()=>({success:true,response:{data:{itemDO:{itemId:'22234'}}},summary:{seller:{sellerId:'12345'},title:'测试旧品',description:'新版描述',priceMinor:990,imageUrls:['https://fixture.invalid/example.png']}});
      await fill('section[role=status] label input','22234');await click('核对并关联新品');
      await until(()=>run('document.body.innerText.includes("新商品编号：22234")'),'reconciled notice');
    }
    const active=await until(async()=>{const p=await f.runtime.store.listProducts(a.id,{accountId:ac.id,status:'published'});return p.items.find(i=>i.externalProductRef==='22234')},'new item persisted');
    assert.equal(active.autoReplyEnabled,false);assert.equal((await f.runtime.store.getProduct(a.id,old.id)).republishAttempt.itemId,'22234');
    assert.equal(active.description,'新版描述');assert.equal((await f.runtime.store.getProduct(a.id,old.id)).status,'archived');
    assert.equal(writes,2);assert.equal(publishes,1);console.log('PASS Chrome -> API -> PostgreSQL: confirm/cancel, delete, reload, clone, edit, publish new ID (platform fixture)');
  }
} finally {
  ws?.close();chrome?.kill();if(exited)await exited;await web?.close();await f.close();
  const resolved=await realpath(profile);if(path.dirname(resolved).toLowerCase()===(await realpath(tmpdir())).toLowerCase() && path.basename(resolved).startsWith('fish-republish-'))
    await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
