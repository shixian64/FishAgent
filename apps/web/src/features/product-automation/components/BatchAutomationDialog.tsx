import { useState } from 'react';
import { InputField } from '../../../shared/ui/InputField';
import type { AutomationRuleKey, AutomationRuleState, ProductAutomationBatchUpdate } from '../types';

const rules: Array<{ key: AutomationRuleKey; title: string; description: string }> = [
  { key: 'delivery', title: '付款后自动发货', description: '保留各商品已配置的发货卡券；启用前需先为每件商品配置卡券。' },
  { key: 'reprice', title: '拍下未付款自动改价', description: '启用时统一设置目标价，保留各商品的提醒文本。' },
  { key: 'gift', title: '评价后发送赠品', description: '保留各商品已配置的赠品卡券；启用前需先为每件商品配置卡券。' },
  { key: 'review', title: '超时未评价求评价', description: '保留各商品的等待时间、提醒次数和文案。' },
];

interface BatchFormProps {
  productIds: string[];
  products?: ReadonlyArray<{ id: string; title: string; externalProductRef?: string }>;
  onCancel: () => void;
  onSave: (input: ProductAutomationBatchUpdate) => void | Promise<unknown>;
  error?: string | null;
}

export function BatchAutomationDialog({ open, ...props }: BatchFormProps & { open: boolean }) {
  return open ? <BatchAutomationForm {...props} /> : null;
}

function BatchAutomationForm({ productIds, products, onCancel, onSave, error }: BatchFormProps) {
  const [price,setPrice] = useState('');
  const [apply, setApply] = useState<Record<AutomationRuleKey, boolean>>({ delivery: false, reprice: false, gift: false, review: false });
  const [enabled, setEnabled] = useState<Record<AutomationRuleKey, boolean>>({ delivery: false, reprice: false, gift: false, review: false });
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const needsPrice = apply.reprice && enabled.reprice;
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(price.trim());
  const cents = parts ? Number(parts[1] + (parts[2] ?? '').padEnd(2, '0')) : NaN;
  const validPrice = Number.isSafeInteger(cents) && cents > 0;
  const canSave = !saving && productIds.length > 0 && Object.values(apply).some(Boolean) && (!needsPrice || validPrice);
  const submit = async () => {
    if (!canSave) return;
    const rulesPayload: Record<AutomationRuleKey, AutomationRuleState> = {
      delivery: { enabled: enabled.delivery }, gift: { enabled: enabled.gift }, review: { enabled: enabled.review },
      reprice: needsPrice ? { enabled: true, targetPriceMinor: cents } : { enabled: false },
    };
    setSaving(true); setLocalError(null);
    try {
      const result = await onSave({ productIds, apply, rules: rulesPayload });
      if (result === null || result === false) setLocalError('批量配置未保存，请检查设置后重试');
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : '批量自动化配置保存失败，请重试');
    } finally { setSaving(false); }
  };
  return <div className="product-automation-overlay" role="presentation" onMouseDown={event => {
    if (!saving && event.target === event.currentTarget) onCancel();
  }}>
    <section className="batch-automation-dialog" role="dialog" aria-modal="true" aria-label="批量配置自动化" data-testid="batch-automation-dialog">
      <header className="automation-modal-head">
        <div><p className="automation-kicker">商品批量操作</p><h3>批量配置自动化</h3>
          <p>已选择 {productIds.length} 件商品；只修改勾选“应用此规则”的功能。</p></div>
        <button className="icon-button" type="button" aria-label="关闭批量配置" disabled={saving} onClick={onCancel}>×</button>
      </header>
      <div className="batch-automation-body">
        {products && <details><summary>查看本次操作的 {productIds.length} 件商品</summary>
          <ul>{products.filter(product => productIds.includes(product.id)).map(product =>
            <li key={product.id}>{product.title} · {product.externalProductRef || product.id}</li>)}</ul>
        </details>}
        {(localError || error) && <div className="automation-error" role="alert">{error ?? localError}</div>}
        {rules.map(rule => <div className="batch-rule-row" key={rule.key}>
          <InputField className="batch-apply-checkbox" type="checkbox" aria-label={`应用${rule.title}`} disabled={saving} checked={apply[rule.key]}
            onChange={event => setApply(previous => ({ ...previous, [rule.key]: event.target.checked }))} />
          <div><h4>{rule.title}</h4><p>{rule.description}</p>
            {rule.key === 'reprice' && needsPrice && <InputField label="所选商品统一目标价（元）" inputMode="decimal"
              value={price} disabled={saving} placeholder="例如 19.90" hint="请输入大于零、最多两位小数的金额。"
              onChange={event => setPrice(event.target.value)} />}
          </div>
          <button className={`automation-switch${enabled[rule.key] ? ' on' : ''}`} type="button"
            aria-label={`${rule.title}${enabled[rule.key] ? '已启用' : '未启用'}`} disabled={saving || !apply[rule.key]}
            aria-pressed={enabled[rule.key]} onClick={() => setEnabled(previous => ({ ...previous, [rule.key]: !previous[rule.key] }))}><span /></button>
        </div>)}
      </div>
      <footer className="automation-modal-footer"><span>批量规则仅覆盖已勾选的功能。</span><div>
        <button className="btn ghost" type="button" onClick={onCancel} disabled={saving}>取消</button>
        <button className="btn primary" type="button" data-testid="save-batch-automation" onClick={() => void submit()} disabled={!canSave}>
          {saving ? '保存中…' : '保存所选规则'}
        </button>
      </div></footer>
    </section>
  </div>;
}
