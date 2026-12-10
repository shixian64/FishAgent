import { TextAreaField } from '../../../shared/ui/TextAreaField';
import { InputField } from '../../../shared/ui/InputField';
import { useRef, useState } from 'react';
import type { ProductsApi } from '../api';
import type { ProductVM } from '../types';

export function ListingActions({ product, remove, preview, reconcile, onCopy, refresh }: {
  preview: ProductsApi['deletePreview']; reconcile: ProductsApi['reconcileDeletion'];
  product: ProductVM; remove: NonNullable<ProductsApi['deleteListing']>; onCopy: () => void; refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState('');
  const [manualBackup, setManualBackup] = useState(false);
  const [previewReady, setPreviewReady] = useState(false);
  const [attest, setAttest] = useState(false);
  const [phrase,setPhrase] = useState('');
  const lock = useRef(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const itemId = product.externalProductRef;
  if (!itemId || !/^[1-9][0-9]*$/.test(itemId)) return null;
  async function reviewDeletion(mode: 'check'|'seller-confirmed-deleted') {
    if (!reconcile || !itemId || lock.current) return;
    lock.current=true;setBusy(true);setNotice('');
    try {
      const outcome=await reconcile(product,mode,mode==='check'?itemId:confirmId,phrase);
      setNotice(outcome.status==='online'?'官方详情显示仍在售。若仍想删除，请重新确认。':'已按你的人工确认归档本地旧记录。');
      setOpen(false);setConfirmId('');setPhrase('');setAttest(false);await refresh();
    } catch(e){setNotice(e instanceof Error?e.message:'核对失败');}
    finally{lock.current=false;setBusy(false);}
  }
  if (product.listingDeleteState === 'pending') return <section><h3>核对删除结果</h3>
    <p>请求结果不明。先核对同一卖家的原商品详情；此操作不会再次删除或发布。</p>
    <button className="btn ghost" type="button" disabled={busy || !reconcile} onClick={()=>void reviewDeletion('check')}>核对原商品是否仍在售</button>
    {!attest && <button type="button" className="btn ghost" disabled={busy || !reconcile} onClick={()=>{setAttest(true);setConfirmId('');}}>已在官方卖家端核实永久删除…</button>}
    {attest && <div><p>只归档本地记录，不代表已取得闲鱼删除回执。搜索不到、商品下架、旧链接打不开都不是永久删除的证据。</p>
      <label>完整旧商品编号（{itemId}）<InputField value={confirmId} onChange={e=>setConfirmId(e.target.value.trim())}/></label>
      <label>输入“我已在闲鱼卖家端确认永久删除”<InputField value={phrase} onChange={e=>setPhrase(e.target.value.trim())}/></label>
      <button type="button" disabled={busy || phrase!=='我已在闲鱼卖家端确认永久删除' || itemId!==confirmId} onClick={()=>void reviewDeletion('seller-confirmed-deleted')}>仅归档旧记录</button></div>}
    {notice && <p role="status">{notice}</p>}
  </section>;
  async function prepare() {
    if (lock.current || !preview) return;
    lock.current=true;setBusy(true);setOpen(true);setConfirmId('');setPreviewReady(false);setBackup('');setNotice('');
    try {
      const result=await preview(product);
      if(result.itemId!==itemId) throw new Error('原商品编号不一致');
      setManualBackup(result.description===null);setBackup(result.description??'');setPreviewReady(true);
    } catch(e){setNotice(e instanceof Error?e.message:'无法读取商品备份');}
    finally{lock.current=false;setBusy(false);}
  }
  const deleted = acknowledged || product.listingDeleteState === 'deleted';
  if (!deleted && product.status !== 'published') return null;
  async function submit() {
    if (lock.current || !open || !previewReady || !backup.trim() || confirmId !== itemId) return;
    lock.current = true; setBusy(true); setNotice('');
    try {
      const outcome = await remove(product, confirmId, backup, manualBackup);
      if (outcome.status !== 'deleted' || outcome.itemId !== itemId) throw new Error('删除结果待核对');
      setAcknowledged(true); setOpen(false); setConfirmId('');
    } catch (e) { setNotice(e instanceof Error ? e.message : '请求未确认，请先核对闲鱼商品'); }
    finally {
      try { await refresh(); } catch { setNotice('列表未刷新，请重新打开详情核对。'); } finally { lock.current = false; setBusy(false); }
    }
  }
  return <section><h3>删除与重新上架</h3>
    <p>{deleted ? '旧商品已归档。旧记录保留，可用原商品资料重新发布。' : '复制只会打开新品编辑器，不会改动旧链接。单件闲置请避免同时在售。'}</p>
    <button type="button" className="btn ghost" disabled={busy} onClick={onCopy}>复制并修改后发布</button>
    {!deleted && !open && <button type="button" className="btn warning" disabled={busy || !preview} onClick={() => void prepare()}>从闲鱼删除…</button>}
    {open && !deleted && <div><p>将永久删除「{product.title}」（编号 {itemId}），不是下架。请先备份原图。重新发布将生成新链接，旧收藏和自动发货配置不会迁移。</p>
      {previewReady && <label>{manualBackup ? '本次无法验证完整纯文本；请从闲鱼手动补齐需要保留的原文（不使用列表摘要）' : '将保存的闲鱼原文'}<TextAreaField value={backup} readOnly={!manualBackup} maxLength={20000} disabled={busy} onChange={e=>setBackup(e.target.value)}/></label>}
      <label>输入完整商品编号确认<InputField value={confirmId} disabled={busy} onChange={e => setConfirmId(e.target.value.trim())}/></label>
      <button type="button" className="btn ghost" disabled={busy} onClick={() => {setOpen(false);setConfirmId('');}}>取消</button>
      <button type="button" className="btn warning" disabled={busy || !previewReady || !backup.trim() || confirmId !== itemId} onClick={() => void submit()}>{busy ? '正在提交…' : '确认永久删除'}</button></div>}
    {notice && <p role="alert">{notice}</p>}
  </section>;
}
