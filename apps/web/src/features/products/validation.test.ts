import { describe, expect, it } from 'vitest';
import { formatYuan, yuanToMinor } from './product-publish';
import { toDraftInput, validateProductForm } from './validation';

describe('product draft validation', () => {
  it('requires account context and title', () => {
    const errors = validateProductForm({ accountId: '', title: '', description: '', categoryCode: '', priceMinor: '' });
    expect(errors.accountId).toBeTruthy();
    expect(errors.title).toBeTruthy();
  });

  it('rejects invalid price and preserves canonical input fields', () => {
    const errors = validateProductForm({ accountId: 'account-1', title: '草稿', description: '', categoryCode: '', priceMinor: '-1' });
    expect(errors.priceMinor).toBeTruthy();
    expect(toDraftInput({ accountId: 'account-1', title: ' 草稿 ', description: ' 说明 ', categoryCode: ' digital ', priceMinor: '1990' })).toEqual({ accountId: 'account-1', title: '草稿', description: '说明', categoryCode: 'digital', priceMinor: 1990 });
  });

  it('converts decimal currency exactly without rounding user input', () => {
    expect(yuanToMinor(' 0.01 ')).toBe(1);
    expect(yuanToMinor('09.9')).toBe(990);
    expect(yuanToMinor('90071992547409.91')).toBe(Number.MAX_SAFE_INTEGER);
    expect(formatYuan(Number.MAX_SAFE_INTEGER)).toBe('90071992547409.91');
    for (const value of ['1.005', '1e2', '0x10', '-1', '', '90071992547409.92']) {
      expect(yuanToMinor(value)).toBeUndefined();
    }
  });

  it('does not validate or submit hidden fixed postage after switching to free shipping', () => {
    const values = {accountId:'a',title:'商品',description:'',categoryCode:'',priceMinor:'',priceYuan:'12',postageMode:'free' as const,postageYuan:'1.234'};
    expect(validateProductForm(values)).toEqual({});
    expect(toDraftInput({...values,postageYuan:'3.45'}).publishMeta?.postageMinor).toBeUndefined();
  });

  it('requires postage when the official fixed-price mode is selected', () => {
    const errors = validateProductForm({ accountId: 'account-1', title: '商品', description: '描述', categoryCode: 'digital', priceMinor: '', priceYuan: '200', postageMode: 'fixed', postageYuan: '' });
    expect(errors.postageYuan).toBe('一口价模式必须填写邮费。');
  });
});
