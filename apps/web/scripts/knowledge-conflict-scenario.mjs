import assert from 'node:assert/strict';

export async function knowledgeConflictScenario({ f, a, old, run, click, fill, until }) {
  const editor = '[data-testid=product-knowledge-base-input]';
  const local = '只支持同城自提', remote = '可在工作日自提';
  await click('知识库');
  await fill(editor,local);
  const current = () => f.runtime.store.getProduct(a.id,old.id);
  const change = async text => f.runtime.store.updateProduct({adminId:a.id,productId:old.id,
    expectedConfigVersion:(await current()).configVersion,patch:{knowledgeBase:text}});
  await change(remote);
  await run('document.querySelector("[data-testid=refresh-products]").click()');
  await until(()=>run('document.querySelector(".products-knowledge-base")?.title === '+JSON.stringify(remote)),'refreshed catalog');
  assert.equal(await run('document.querySelector("'+editor+'")?.value'), local, 'refresh must preserve unsaved knowledge');
  const saveDisabled = () => run('document.querySelector("[data-testid=save-product-knowledge-base]").disabled');
  assert.equal(await saveDisabled(),true);
  await click('已核对，保留我的草稿');
  // An unseen second writer wins before the first save. The optimistic guard
  // must refuse it, expose the new version and keep the local text for merging.
  await change('周一不营业');
  await click('保存知识库');
  await until(()=>run('document.querySelector(".product-knowledge-base-modal pre")?.textContent === "周一不营业"'),'conflict reread');
  assert.equal((await current()).knowledgeBase,'周一不营业');
  assert.equal(await saveDisabled(),true);
  assert.equal(await run('document.querySelector("'+editor+'").value'),local);
  await fill(editor,'周二至周五同城自提');
  await click('已核对，保留我的草稿'); await click('保存知识库');
  await until(()=>run('!document.querySelector(".product-knowledge-base-modal")'),'merged and saved');
  assert.equal((await current()).knowledgeBase,'周二至周五同城自提');
  await click('知识库'); await click('编辑知识库');
  await fill(editor,'准备丢弃的草稿');
  await change('最新营业时间');
  await run('document.querySelector("[data-testid=refresh-products]").click()');
  await click('放弃草稿，使用最新内容');
  assert.equal(await run('document.querySelector("'+editor+'").value'),'最新营业时间');
  await click('取消');
  assert.equal(await run('!!document.querySelector(".product-knowledge-base-modal")'),false);
  console.log('PASS refreshed and conflicting knowledge drafts survive until explicit merge');
}
