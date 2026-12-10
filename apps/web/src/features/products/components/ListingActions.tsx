import { useRef, useState } from 'react';
import type { ProductsApi } from '../api';
import type { ProductVM } from '../types';

export function ListingActions({ product, remove, onCopy, refresh }: {
  product: ProductVM; remove: NonNullable<ProductsApi['deleteListing']>; onCopy: () => void; refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const itemId = product.externalProductRef;
  if (!itemId || !/^[1-9][0-9]*$/.test(itemId)) return null;
  if (product.listingDeleteState === 'pending') return <section role="status">删除请求已登记，结果待核对。请到闲鱼检查旧商品，不要重复删除或重发。</section>;
  const deleted = acknowledged || product.listingDeleteState === 'deleted';
  if (!deleted && product.status !== 'published') return null;
  async function submit() {
    if (lock.current || !open || confirmId !== itemId) return;
    lock.current = true; setBusy(true); setNotice('');
    try {
      const outcome = await remove(product, confirmId);
      if (outcome.status !== 'deleted' || outcome.itemId !== itemId) throw new Error('删除结果待核对');
      setAcknowledged(true); setOpen(false); setConfirmId('');
    } catch (e) { setNotice(e instanceof Error ? e.message : '请求未确认，请先核对闲鱼商品'); }
    finally {
      try { await refresh(); } catch { setNotice('列表未刷新，请重新打开详情核对。'); } finally { lock.current = false; setBusy(false); }
    }
  }
  return <section><h3>删除与重新上架</h3>
    <p>{deleted ? '闲鱼已接受删除。旧记录保留，可用原商品资料重新发布。' : '复制只会打开新品编辑器，不会改动旧链接。单件闲置请避免同时在售。'}</p>
    <button type="button" className="btn ghost" disabled={busy} onClick={onCopy}>复制并修改后发布</button>
    {!deleted && !open && <button type="button" className="btn warning" onClick={() => setOpen(true)}>从闲鱼删除…</button>}
    {open && !deleted && <div><p>将永久删除「{product.title}」（编号 {itemId}），不是下架。请先备份原图。重新发布将生成新链接，旧收藏和自动发货配置不会迁移。</p>
      <label>输入完整商品编号确认<input value={confirmId} disabled={busy} onChange={e => setConfirmId(e.target.value.trim())}/></label>
      <button type="button" className="btn ghost" disabled={busy} onClick={() => {setOpen(false);setConfirmId('');}}>取消</button>
      <button type="button" className="btn warning" disabled={busy || confirmId !== itemId} onClick={() => void submit()}>{busy ? '正在提交…' : '确认永久删除'}</button></div>}
    {notice && <p role="alert">{notice}</p>}
  </section>;
}
