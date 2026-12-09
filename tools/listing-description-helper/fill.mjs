// Self-contained for chrome.scripting.executeScript's isolated world. No external requests or form submission.
export function fillDescription(draft) {
  if (draft?.format !== 'fishagent-listing-description-v1' || typeof draft.itemId !== 'string' || !/^\d+$/.test(draft.itemId)
      || typeof draft.text !== 'string' || !draft.text.trim() || draft.text.length > 20000 || typeof draft.base !== 'string' || draft.base.length > 20000)
    return '文件不是有效的 FishAgent 描述草稿。';
  const url = new URL(location.href);
  const ids = [...url.searchParams.getAll('id'), ...url.searchParams.getAll('itemId')];
  if (!['https://goofish.com','https://www.goofish.com'].includes(url.origin)
      || !/(?:edit|modify)/i.test(url.pathname) || !ids.length || !ids.every(id=>id===draft.itemId))
    return '无法核实这是同一原商品的编辑页；未填写。可手动使用复制文案。';
  const field = document.activeElement;
  if (!(field instanceof HTMLTextAreaElement) || field.readOnly || field.disabled || field.getClientRects().length === 0)
    return '请先点选可编辑的原商品描述文本框。富文本或不能确认的控件不自动填写。';
  const label = [field.name, field.id, field.placeholder, field.getAttribute('aria-label'), ...Array.from(field.labels || [], x=>x.textContent)].join(' ');
  if (!/(描述|宝贝详情|商品详情|description|itemdesc|\bdesc\b)/i.test(label)) return '无法确认选中的是描述框；未填写。';
  const normalize = s => s.replace(/\r\n?/g,'\n');
  if (normalize(field.value) !== normalize(draft.base)) return '编辑页原文与草稿基线不同；请回 FishAgent 重新读取，未覆盖。';
  if (field.maxLength >= 0 && draft.text.length > field.maxLength) return '文案超过当前编辑框允许的长度；未填写。';
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field, draft.text);
  field.dispatchEvent(new Event('input',{bubbles:true}));
  field.dispatchEvent(new Event('change',{bubbles:true}));
  return '文案已填入，尚未提交。请检查原商品，手动保存后返回 FishAgent 重新核对。';
}
