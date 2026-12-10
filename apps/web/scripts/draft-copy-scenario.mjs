import assert from 'node:assert/strict';

// Stub the provider, not the editor: input, API handling and React state run normally.
export async function draftCopyScenario({ f, run, click, fill, until }) {
  const title = 'input[placeholder="输入清晰、可检索的商品标题"]';
  const description = 'textarea[aria-label="商品描述"]';
  const read = () => run('document.querySelector('+JSON.stringify(description)+').value');
  const ready = () => until(() => run('!document.querySelector(".product-publish-ai-button").disabled'), 'optimizer idle');
  let finish, fail = false, count = 0;
  f.runtime.productPublisher.optimizeDescription = async () => {
    count++;
    await new Promise(resolve => { finish = resolve; });
    if (fail) throw Error('fixture provider unavailable');
    return { description:'建议文案', provider:'fixture', model:'fixture' };
  };
  const begin = async () => {
    const before = count;
    await click('AI 优化文案');
    await until(() => count === before + 1, 'fixture received draft');
  };
  try {
    await click('发布商品');
    await fill(title,'测试标题');
    await fill(description,'初稿');
    await begin();
    await fill(description,'人工补充：有划痕');
    finish(); await ready();
    assert.equal(await read(),'人工补充：有划痕','late generated copy must not replace typing');
    await click('采用建议文案');
    assert.equal(await read(),'建议文案');

    await fill(description,'标题变更测试');
    await begin();
    await fill(title,'新标题');
    finish(); await ready();
    await click('保留我的文案');
    assert.equal(await read(),'标题变更测试');

    fail = true; await begin();
    await fill(description,'继续编辑');
    finish(); await ready();
    assert.equal(await read(),'继续编辑','failed request must not restore its original input');
    assert.equal(await run('document.querySelector(".product-publish-drawer").innerText.includes("文案优化失败")'),true);
    assert.equal(await run('document.querySelector(".product-publish-drawer").innerText.includes("保存失败")'),false);

    fail = false; await begin(); finish(); await ready();
    assert.equal(await read(),'建议文案','unchanged input accepts a successful retry');
  } finally { finish?.(); }
  console.log('PASS late copy, explicit adoption, isolated failure and retry');
}
