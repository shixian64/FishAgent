import { InputField } from '../../../shared/ui/InputField';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ProductMutationError, ProductVM } from '../types';
import type { ProductsApi, ProductPublishPreviewVM } from '../api';
import { toDraftInput, toDraftPatch, validateProductForm, type ProductFormErrors } from '../validation';
import { createInitialProductPublishValues, inferProductCategory, serializeAttachments, publishMetaFromProduct, yuanToMinor, resolvePreviewOverrides, shouldPreviewOfficialSpecifications, type ProductPublishFormValues } from '../product-publish';
import { ProductPublishForm } from './ProductPublishForm';
import { ProductFormStateBoundary } from './ProductFormStateBoundary';

export function ProductDrawer({ mode, accountId, product, lookupSource, reconcileRepublish, error, saving, onClose, onCreate, onUpdate, onPublish, previewProduct, optimizeDescription }: { lookupSource?:ProductsApi['getDetail']; reconcileRepublish?:ProductsApi['reconcileRepublish']; mode: 'create' | 'edit'; accountId?: string; product?: ProductVM | null; error: ProductMutationError | null; saving: boolean; onClose: () => void; onCreate: (values: ReturnType<typeof toDraftInput>) => Promise<boolean>; onUpdate: (productId: string, patch: ReturnType<typeof toDraftPatch>, version: number) => Promise<boolean>; onPublish: (values: ProductPublishFormValues) => Promise<boolean>; previewProduct: (values: Pick<ProductPublishFormValues, 'accountId' | 'title' | 'description' | 'attachments'>) => Promise<ProductPublishPreviewVM>; optimizeDescription: (input: { title: string; description: string }) => Promise<string> }) {
  const initialValues = useMemo<ProductPublishFormValues>(() => createInitialProductPublishValues(accountId, product), [accountId, product]);
  const [values, setValues] = useState<ProductPublishFormValues>(initialValues);
  const savedImages = useMemo(() => mode === 'edit' ? publishMetaFromProduct(product).images ?? [] : [], [mode, product]);
  const [clearSavedImages, setClearSavedImages] = useState(false);
  const [errors, setErrors] = useState<ProductFormErrors>({});
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [queueState, setQueueState] = useState<'draft' | 'publishing'>('draft');
  const [optimizing, setOptimizing] = useState(false);
  const copyRequest = useRef<{ edited: boolean } | null>(null);
  const [copySuggestion, setCopySuggestion] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  useEffect(() => {
    setOptimizing(false);
    setCopySuggestion(null);
    setCopyError(null);
    return () => { copyRequest.current = null; };
  }, [initialValues]);
  const [officialPreview, setOfficialPreview] = useState<ProductPublishPreviewVM | null>(null);
  const [previewState, setPreviewState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const sourceId = initialValues.sourceProductId;
  const [guard,setGuard] = useState<'checking'|'ready'|'blocked'>(sourceId?'checking':'ready');
  const [guardMessage,setGuardMessage] = useState('');
  const [candidate,setCandidate] = useState('');
  const [canCheck,setCanCheck] = useState(false);
  const [checkEpoch,setCheckEpoch] = useState(0);
  useEffect(()=>{
    let active=true;
    if (!sourceId) {setGuard('ready');return;}
    setGuard('checking');setCanCheck(false);
    const lookup=lookupSource ? lookupSource(sourceId) : Promise.reject(new Error());
    void lookup.then(p=>{
      if(!active)return;
      if(p.accountId !== accountId) throw new Error();
      setGuard(p.republishAttempt?'blocked':'ready');setCanCheck(p.republishAttempt?.state==='pending');
      setGuardMessage(p.republishAttempt?.state==='completed'?'该原商品已重新发布，新商品编号：'+p.republishAttempt.itemId :
        p.republishAttempt ? '重发结果待核对。请在闲鱼查看新商品编号后核对，不能重复发布。如果原商品关闭了自动回复，此账号新出现的商品会暂缓 AI 回复，已识别的旧商品不受影响。' : '');
    }).catch(()=>{if(active){setGuard('blocked');setGuardMessage('无法读取原商品重发状态，已禁止提交。');}});
    return ()=>{active=false};
  },[sourceId,accountId,lookupSource,checkEpoch]);
  async function checkReplacement() {
    if (!sourceId || !reconcileRepublish || !canCheck) return;
    setCanCheck(false);
    try { await reconcileRepublish(sourceId,candidate.trim());setCheckEpoch(n=>n+1); }
    catch(e){setGuardMessage(e instanceof Error?e.message:'核对失败，请人工检查');setCanCheck(true);}
  }
  const writeLock = useRef(false);

  useEffect(() => { setValues(initialValues); setClearSavedImages(false); setErrors({}); setConfirmationOpen(false); setQueueState('draft'); setOfficialPreview(null); setPreviewState('idle'); }, [initialValues]);

  useLayoutEffect(() => {
    let active = true;
    setOfficialPreview(null);
    const imageAttachments = values.attachments.filter((attachment) => Boolean(attachment.file));
    if (!shouldPreviewOfficialSpecifications({ accountId: values.accountId, title: values.title, description: values.description, attachments: imageAttachments })) {
      setValues(previous => previous.specOverrides?.length ? { ...previous, specOverrides: [] } : previous);
      setPreviewState('idle');
      return;
    }
    setPreviewState('loading');
    const timer = window.setTimeout(() => {
      void previewProduct({ accountId: values.accountId, title: values.title, description: values.description, attachments: imageAttachments }).then((preview) => {
        if (!active) return;
        setOfficialPreview(preview);
        setValues(previous => ({ ...previous, specOverrides: resolvePreviewOverrides(preview.specs, previous.specOverrides) }));
        setPreviewState('success');
      }).catch(() => {
        if (!active) return;
        setOfficialPreview(null);
        setPreviewState('error');
      });
    }, 450);
    return () => { active = false; window.clearTimeout(timer); };
  }, [previewProduct, values.accountId, values.title, values.description, values.attachments]);

  function update(field: keyof ProductPublishFormValues, value: string) {
    if (copyRequest.current && (field === 'title' || field === 'description')) {
      copyRequest.current.edited = true;
    }
    setValues((previous) => {
      const next = { ...previous, [field]: value } as ProductPublishFormValues;
      if (field === 'title' || field === 'description') next.categoryCode = inferProductCategory(next.title, next.description).code;
      return next;
    });
    if (errors[field as keyof ProductFormErrors]) setErrors((previous) => ({ ...previous, [field]: undefined }));
  }

  function draftInput() {
    return toDraftInput({ ...values, publishImages: serializeAttachments(values.attachments) });
  }

  function draftPatch() {
    const publishImages = values.attachments.length ? serializeAttachments(values.attachments) : clearSavedImages ? [] : savedImages;
    return toDraftPatch({ ...values, publishImages });
  }

  function validate(requirePublish = false): boolean {
    const nextErrors = validateProductForm(values);
    if (!values.accountId.trim()) nextErrors.accountId = '缺少账号上下文，请先在账号管理选择当前账号。';
    if (!values.priceYuan.trim()) nextErrors.priceYuan = '请填写有效售价。';
    if (requirePublish && yuanToMinor(values.priceYuan) === 0) nextErrors.priceYuan = '发布时售价必须大于 0。';
    if (values.description.length > 2000) nextErrors.description = '商品描述不能超过 2000 个字符。';
    if (requirePublish && !values.attachments.some(attachment => attachment.file)) nextErrors.description = '发布到闲鱼前至少上传 1 张商品图片。';
    if (requirePublish && !values.description.trim()) nextErrors.description = '发布时商品描述不能为空。';
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  }

  async function saveDraft(closeAfterSave: boolean) {
    if (saving || writeLock.current || !validate(false)) return false;
    writeLock.current = true;
    try {
      const ok = mode === 'create' ? await onCreate(draftInput()) : await onUpdate(product!.id, draftPatch(), product!.configVersion);
      if (ok && closeAfterSave) onClose();
      return ok;
    } finally { writeLock.current = false; }
  }

  function requestClose() {
    if (saving || writeLock.current) return;
    const fields = ['title', 'description', 'priceYuan', 'originalPriceYuan', 'postageMode', 'location'] as const;
    const changed = fields.some(field => values[field] !== initialValues[field])
      || (values.postageMode === 'fixed' && values.postageYuan !== initialValues.postageYuan)
      || values.attachments.length > 0 || Boolean(values.specOverrides?.length) || clearSavedImages;
    if (!changed || window.confirm('放弃尚未保存的商品修改并关闭吗？')) onClose();
  }

  async function confirmPublish() {
    if (saving || guard!=='ready' || writeLock.current) return;
    writeLock.current = true;
    setConfirmationOpen(false);
    setQueueState('publishing');
    try {
      if (await onPublish({ ...values, specOverrides: officialPreview ? resolvePreviewOverrides(officialPreview.specs, values.specOverrides, true) : [] })) onClose();
      else {setQueueState('draft');if(sourceId){setGuard('checking');setCheckEpoch(n=>n+1);}}
    } finally { writeLock.current = false; }
  }

  async function optimizeDescriptionFromProvider() {
    if (copyRequest.current) return;
    const request = { edited: false };
    copyRequest.current = request;
    setOptimizing(true);
    setCopyError(null);
    setCopySuggestion(null);
    try {
      const description = await optimizeDescription({ title: values.title, description: values.description });
      if (copyRequest.current !== request) return;
      if (request.edited) setCopySuggestion(description);
      else update('description', description);
    } catch (cause) {
      if (copyRequest.current === request) {
        setCopyError(cause instanceof Error ? cause.message : '请稍后重试。');
      }
    } finally {
      if (copyRequest.current === request) {
        copyRequest.current = null;
        setOptimizing(false);
      }
    }
  }

  return <div className="products-detail-backdrop product-publish-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) requestClose(); }}><aside className="products-detail-panel product-publish-drawer" role="dialog" aria-modal="true" aria-label={mode === 'create' ? '发布商品' : '编辑商品'}>
    <header className="product-publish-header"><div><p className="eyebrow">商品发布 / Draft</p><h2>{mode === 'create' ? '发布商品' : '编辑商品'}</h2><p>{mode === 'create' && product ? '已复制商品资料。请重新选择原图、核对价格和运费后发布；会生成新链接，不继承旧商品的收藏或自动发货配置。' : '填写商品信息后，检查附件与物流并提交到当前闲鱼账号。'}</p></div><div className="product-publish-header-actions"><span className={`products-status products-status-${queueState === 'publishing' ? 'publishing' : 'draft'}`}>{queueState === 'publishing' ? '发布队列中' : '草稿 · 未发布'}</span><button className="icon-button" type="button" aria-label="关闭发布商品" onClick={requestClose} disabled={saving}>×</button></div></header>
    <div className="product-publish-body">
      {savedImages.length > 0 && <section className="product-draft-image-records" aria-label="草稿图片记录">
        <details><summary>上次保存的图片记录（{savedImages.length} 张）</summary>
          <ul>{savedImages.map((image, index) => <li key={index}>{image.name}</li>)}</ul>
        </details>
        <p role="status">{values.attachments.length ? '保存草稿时将用本次选择的图片替换这些记录。' : clearSavedImages ? '保存草稿后将清空图片记录，不会删除本地文件。' : '草稿只记录文件名等信息，不保存原图。发布前请重新选择图片。'}</p>
        {!values.attachments.length && <button className="btn ghost" type="button" disabled={saving} onClick={() => setClearSavedImages(previous => !previous)}>{clearSavedImages ? '撤销清空' : '清空图片记录'}</button>}
      </section>}
      {copyError !== null && <div className="products-inline-error" role="alert">文案优化失败，已保留当前描述。{copyError}</div>}
      {copySuggestion !== null && <section aria-label="建议文案">
        <p role="status">生成期间你修改了标题或描述，建议文案未覆盖当前草稿。</p>
        <p style={{ whiteSpace: 'pre-wrap' }}>{copySuggestion}</p>
        <button className="btn ghost" type="button" disabled={saving} onClick={() => { update('description', copySuggestion); setCopySuggestion(null); }}>采用建议文案</button>
        <button className="btn ghost" type="button" onClick={() => setCopySuggestion(null)}>保留我的文案</button>
      </section>}
      <ProductFormStateBoundary error={error}><ProductPublishForm values={values} errors={errors} disabled={saving} optimizing={optimizing} officialPreview={officialPreview} previewState={previewState} onSpecOverrideChange={(property, option) => setValues((previous) => ({ ...previous, specOverrides: [...(previous.specOverrides ?? []).filter((item) => item.propertyId !== property.propertyId), { ...option, propertyId: property.propertyId, propertyName: property.propertyName }] }))} onChange={update} onAttachmentsChange={(attachments) => setValues((previous) => ({ ...previous, attachments }))} onOptimize={() => { void optimizeDescriptionFromProvider(); }} /></ProductFormStateBoundary></div>
    {sourceId && guard!=='ready' && <section role="status"><p>{guard==='checking'?'正在核对原商品状态…':guardMessage}</p>
      {canCheck && reconcileRepublish && <><label>确认要关联的新闲鱼商品编号<InputField value={candidate} onChange={e=>setCandidate(e.target.value)}/></label>
        <button type="button" disabled={!/^[1-9]\d*$/.test(candidate.trim())} onClick={()=>void checkReplacement()}>核对并关联新品</button></>}
      {guard==='blocked' && <button type="button" onClick={()=>setCheckEpoch(n=>n+1)}>刷新状态</button>}</section>}
    <footer className="product-publish-footer"><div className="product-publish-footer-hint"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4 6v5c0 5 3.4 8.7 8 10 4.6-1.3 8-5 8-10V6Z" /><path d="M12 8v4m0 3h.01" /></svg><span>发布后会立即同步到闲鱼，建议先检查图片、价格、描述与物流模式。</span></div><div className="product-publish-footer-actions"><button className="btn ghost" type="button" onClick={() => void saveDraft(true)} disabled={saving}>{saving ? '保存中…' : '保存草稿'}</button><button className="btn primary" type="button" onClick={() => { if (guard==='ready' && validate(true)) setConfirmationOpen(true); }} disabled={saving || guard!=='ready'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>发布到闲鱼</button></div></footer>
    {confirmationOpen && <div className="product-publish-confirmation"><h3>确认发布到闲鱼？</h3><p>将使用当前账号发布 1 个商品，价格 ¥{values.priceYuan || '0'}，库存按闲鱼官方逻辑处理，所在地 {values.location.trim() || '未设置'}。确认后会进入服务端发布队列。</p><div className="product-publish-confirmation-actions"><button className="btn ghost" type="button" onClick={() => setConfirmationOpen(false)}>返回修改</button><button className="btn warning" type="button" onClick={() => void confirmPublish()}>确认发布</button></div></div>}
  </aside></div>;
}
