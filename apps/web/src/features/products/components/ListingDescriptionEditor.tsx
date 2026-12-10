import { TextAreaField } from '../../../shared/ui/TextAreaField';
import { useEffect, useRef, useState } from 'react';
import type { ListingDescriptionApi, ListingDescriptionDraft } from '../api';
import type { ProductVM } from '../types';
import { toProductsMutationError } from '../controller';
const errorMessage = (e:unknown) => e instanceof Error && e.name === 'ApiError' ? e.message : toProductsMutationError(e).message;

type Remote = Awaited<ReturnType<ListingDescriptionApi['read']>>;
const normalized = (s: string) => s.replace(/\r\n?/g, '\n');
export function compareDescription(base: string, text: string, remote: string) {
  if (normalized(remote) === normalized(text)) return 'matches';
  return normalized(remote) === normalized(base) ? 'unchanged' : 'conflict';
}
export function ListingDescriptionEditor({product,api,onClose}:{product:ProductVM;api:ListingDescriptionApi;onClose:()=>void}) {
  const itemId = product.externalProductRef!;
  const [saved,setSaved] = useState<ListingDescriptionDraft|null>(null);
  const [base,setBase] = useState<string|null>(null);
  const [text,setText] = useState('');
  const [remote,setRemote] = useState<Remote|null>(null);
  const [busy,setBusy] = useState(true);
  const [previewPermit,setPreviewPermit] = useState<{revision:number;value:string}|null>(null);
  const [reconcileEnabled,setReconcileEnabled] = useState(false);
  const [matchedOperation,setMatchedOperation] = useState<string|null>(null);
  const [xgjEnabled,setXgjEnabled] = useState(false);
  const [ready,setReady] = useState(false);
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [manualCopy,setManualCopy] = useState(false);
  useEffect(() => {
    if (manualCopy && !busy) {
      editor.current?.focus();
      editor.current?.select();
    }
  }, [manualCopy,busy]);
  const dirty = base !== null && (text !== (saved?.text ?? base) || (saved !== null && saved.base !== base));
  const read = async () => {
    const live = await api.read(product.id);
    if (live.itemId !== itemId) throw Error('商品编号已变更，请关闭重开');
    return live;
  };
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const local = await api.load(product.id);
        if (!active) return;
        if (local.itemId !== itemId) throw Error('商品编号已变更，请关闭重开');
        setReady(true); setSaved(local.draft); setXgjEnabled(local.xgjPreviewEnabled === true); setReconcileEnabled(local.xgjReconcileEnabled === true);
        if (local.draft) { setBase(local.draft.base); setText(local.draft.text); }
        const live = await api.read(product.id);
        if (!active) return;
        if (live.itemId !== itemId) throw Error('商品编号已变更，请关闭重开');
        setRemote(live);
        if (!local.draft) { setBase(live.description); setText(live.description); }
      } catch(e) { if (active) setError(errorMessage(e)); }
      finally { if (active) setBusy(false); }
    })();
    return () => {active = false;};
  },[api,product.id,itemId,retry]);
  async function action(fn:()=>Promise<void>) {
    if (busy) return;
    setBusy(true); setManualCopy(false); setError(''); setNotice(''); setPreviewPermit(null); setMatchedOperation(null);
    try { await fn(); } catch(e) {setError(errorMessage(e));}
    finally {setBusy(false);}
  }
  async function reconcile(operation?:string) {
    const result=await api.reconcileXgj!(product.id,itemId,operation);
    if(result.itemId!==itemId) throw Error('原商品编号已变化，不能确认');
    if(result.state==='matched' && result.operation) setMatchedOperation(result.operation);
    setNotice(({no_pending:'没有找到此商品的写回记录。这不表示提交成功。',
      previously_confirmed:'最近一次写回已有卖家确认记录；这不是对当前描述的新验证。',
      operator_required:'这条记录不属于当前网页操作，请管理员使用原操作记录核对。',
      pending:'仍待核对：原闲鱼商品或管家详情尚不能证明本次文案已生效，请勿重发。',
      matched:'管家详情和原闲鱼链接均与上次提交的描述一致。请打开原商品核实后确认。',
      seller_confirmed:'已记录卖家确认，本次写回核对结束。'})[result.state]);
  }
  async function handoff(mode:'copy'|'file') {
    if (!saved || dirty) return;
    const current = await api.load(product.id);
    if (current.itemId !== itemId || current.draft?.revision !== saved.revision) throw Error('草稿已被更新，请先复制需要保留的文字，关闭后重新打开。');
    setRemote(null);
    const live = await read(); setRemote(live);
    const comparison = compareDescription(saved.base,saved.text,live.description);
    if (comparison !== 'unchanged') { setNotice(comparison === 'matches' ? '原商品当前描述已与草稿一致，无需提交。' : '线上描述已变化，请先对照后再准备修改。'); return; }
    if (mode === 'file' && !live.sellerVerified) throw Error('无法核实账号与卖家身份，不能导出辅助填写文件。可复制文案后由卖家手动核对。');
    if (mode === 'copy') {
      try {
        await navigator.clipboard.writeText(saved.text);
        setNotice('已复制。请在闲鱼原商品的编辑页粘贴并保存，然后返回核对。');
      } catch {
        setManualCopy(true);
        setNotice('浏览器未允许自动复制。修改稿已选中，请手动复制，再到闲鱼原商品的编辑页粘贴并保存。');
      }
    } else {
      const url = URL.createObjectURL(new Blob([JSON.stringify({format:'fishagent-listing-description-v1',itemId,base:saved.base,text:saved.text})],{type:'application/json'}));
      const a=document.createElement('a'); a.href=url; a.download='listing-description-'+itemId+'.json'; a.click(); window.setTimeout(()=>URL.revokeObjectURL(url),30000);
      setNotice('草稿已导出，未提交。请用浏览器助手填写原商品编辑页，核对后在闲鱼保存。');
    }
  }
  const comparison = base !== null && remote ? compareDescription(base,text,remote.description) : null;
  return <div className="products-detail-backdrop"><aside className="products-detail-panel" role="dialog" aria-modal="true" aria-label="编辑闲鱼描述">
    <header><div><p className="eyebrow">原商品 · {itemId}</p><h2>编辑闲鱼描述</h2><p>{product.title}</p></div>
    <button className="btn ghost" disabled={busy} onClick={()=>{if(!dirty || window.confirm('尚有未保存的修改，确定放弃？')) onClose();}}>关闭</button></header>
    <div className="products-detail-body"><p>保存草稿只写入 FishAgent。要保留原链接，请复制文案，在闲鱼卖家端编辑原商品并保存，再回这里点「重新读取并核对」。不需要订购服务，也不需要删除重发。</p>
    <details><summary>用浏览器助手填写描述（可选）</summary><p><a download href="/downloads/fishagent-listing-helper.zip">下载 Chrome / Edge 助手</a>，解压后在浏览器扩展管理页加载该目录。导出辅助填写文件，在闲鱼原商品编辑页点选描述框，再通过助手选择文件填写。助手不会提交；若网页版没有编辑入口，可在闲鱼 App 修改。文件包含原文和修改稿，请勿公开分享。</p></details>
    <section><h3>线上描述（最近一次读取）</h3><p style={{whiteSpace:'pre-wrap'}}>{remote ? remote.description || '（空描述）' : busy ? '读取中…' : '尚未取得线上原文'}</p>
    {remote && <small>核对时间：{new Date(remote.checkedAt).toLocaleString()}</small>}</section>
    {comparison === 'conflict' && <section role="alert"><strong>线上描述已变化，不能用旧版本直接覆盖。</strong><details><summary>查看草稿的原始基线</summary><p style={{whiteSpace:'pre-wrap'}}>{base}</p></details>
    <button type="button" className="btn ghost" disabled={busy} onClick={()=>{if(remote && window.confirm('保留编辑区的文案，以当前线上描述作为新基线？')) {setBase(remote.description);setNotice('已采用新基线，请对照后保存草稿。');}}}>保留我的文案，采用线上新基线</button></section>}
    <label>修改稿<TextAreaField ref={editor} aria-label="修改稿" rows={9} style={{width:'100%'}} disabled={busy || base===null} value={text} maxLength={20000} onChange={e=>{setText(e.target.value);setManualCopy(false);setPreviewPermit(null);setNotice('');}}/></label>
    <div className="products-toolbar-actions"><button className="btn primary" disabled={!ready || busy || base===null || !text.trim() || !dirty} onClick={()=>void action(async()=>{
      const draft=await api.save(product.id,itemId,{base:base!,text,revision:saved?.revision ?? 0}); setSaved(draft); setNotice('草稿已保存到 FishAgent，尚未推送。');
    })}>保存草稿</button>
    <button className="btn ghost" disabled={busy || dirty || !saved} onClick={()=>void action(()=>handoff('copy'))}>复制待更新文案</button>
    <button className="btn ghost" disabled={busy || dirty || !saved} onClick={()=>void action(()=>handoff('file'))}>导出辅助填写文件</button>
    {xgjEnabled && api.previewXgj && <button className="btn ghost" disabled={busy || dirty || !saved} onClick={()=>void action(async()=>{
      const result=await api.previewXgj!(product.id,itemId,saved!.revision);
      if(result.itemId!==itemId || result.revision!==saved!.revision) throw Error('草稿已变化，请重新打开');
      if (result.state==='matched' && result.permit) setPreviewPermit({revision:result.revision,value:result.permit});
      setNotice(({matched:'原商品与管家描述都匹配草稿基线，可以准备提交；本次仅核对，未写入。',
        unchanged:'管家文案已一致；请在闲鱼原商品确认是否生效。',conflict:'管家文案与草稿基线不同，请核对后再改。',
        unverified:'管家无法确认商品映射或编辑条件，请检查授权和商品状态。'})[result.state]);
    })}>核对闲管家原商品（只读）</button>}
    {previewPermit && api.applyXgj && saved && previewPermit.revision===saved.revision && !dirty &&
      <button className="btn primary" disabled={busy} onClick={()=>{
        if(window.confirm('将已保存的描述写回闲鱼原商品 '+itemId+'？不会删除重发。请确认上方原文和修改稿。'))
          void action(async()=>{
            const result=await api.applyXgj!(product.id,itemId,saved.revision,previewPermit.value);
            if(result.state!=='accepted_pending' || result.itemId!==itemId) throw Error('回执不明，请核对原商品，不要重复提交');
            setNotice('管家已受理，闲鱼尚待核对。请稍后点「核对上次管家写回」，不要重复提交。');
          });
      }}>确认写回原商品描述</button>}
    {reconcileEnabled && api.reconcileXgj && <button className="btn ghost" disabled={busy}
      onClick={()=>void action(()=>reconcile())}>核对上次管家写回</button>}
    {matchedOperation && <button className="btn ghost" disabled={busy} onClick={()=>{
      if(window.confirm('你已在闲鱼原商品 '+itemId+' 上亲自核实描述？确认后将结束这次写回记录。'))
        void action(()=>reconcile(matchedOperation));
    }}>我已在原链接确认生效</button>}
    <a href={'https://www.goofish.com/item?id='+encodeURIComponent(itemId)} target="_blank" rel="noreferrer">打开闲鱼原商品 ↗</a>
    <button className="btn ghost" disabled={busy} onClick={()=>{
      if(!ready){setBusy(true);setError('');setRetry(i=>i+1);return;}
      void action(async()=>{setRemote(null);const live=await read();setRemote(live);if(base===null){setBase(live.description);setText(live.description);}
        if(saved && !dirty) setNotice(compareDescription(saved.base,saved.text,live.description)==='matches' ? '已核对：原商品线上描述与已保存的草稿一致。' : '已核对：线上描述尚未与已保存的草稿一致。');
      });
    }}>重新读取并核对</button></div>
    {notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}</div></aside></div>;
}
