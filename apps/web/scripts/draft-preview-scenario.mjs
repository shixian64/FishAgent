import assert from 'node:assert/strict';

export async function draftPreviewScenario({f, run, click, fill, until}) {
  const title = 'input[placeholder="输入清晰、可检索的商品标题"]';
  const upload = () => run(`(() => {
    const file = document.querySelector('input[type=file]'), dt = new DataTransfer();
    dt.items.add(new File(['fixture'],'photo.png',{type:'image/png'}));
    file.files = dt.files; file.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const shown = () => run('document.querySelector(".product-publish-official-specs")?.innerText ?? ""');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let finishLast;
  const lastGate = new Promise(resolve => { finishLast = resolve; });
  let requests = 0;
  f.runtime.productPublisher.preview = async ({title}) => {
    if (++requests === 1) await gate;
    if (title === '未识别款') await lastGate;
    const option = {text:title, valueId:title};
    return {category:{catId:'1',channelCatId:'1',catName:title},imageUrls:[],replay:{source:'fixture',steps:[]},
      specs:[{propertyId:'same-id',propertyName:'款式',selected:option,options:[option]}]};
  };
  await click('发布商品');
  // Observe receipt and rendering of the deferred response, not just server completion.
  await run(`(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (response.url.endsWith('/products/publish/preview')) {
        const json = response.json.bind(response);
        response.json = async () => {
          const data = await json();
          requestAnimationFrame(() => requestAnimationFrame(() => {window.previewReceived = true;}));
          return data;
        };
      }
      return response;
    };
  })()`);
  try {
    await fill(title,'旧款'); await fill('textarea[aria-label="商品描述"]','隔离测试'); await upload();
    await until(()=>requests === 1,'pending preview');
    await run('document.querySelector(".product-publish-attachment-remove").click()');
  } finally { release(); }
  await until(()=>run('window.previewReceived'),'preview response handled');
  assert.equal(await shown(),'','removed image must invalidate pending preview');
  await upload(); await until(async()=>(await shown()).includes('旧款'),'preview after adding an image');
  await fill(title,'新款');
  await until(async()=>(await shown()).includes('新款'),'new recommendation for the same property');
  assert.ok(!(await shown()).includes('旧款'));
  let submission;
  f.runtime.productPublisher.publish = async input => {
    submission = input;
    throw Error('fixture: captured without publishing');
  };
  try {
    await fill('input[aria-label="售价"]','12');
    await fill(title,'未识别款');
    await until(()=>requests === 4,'replacement preview pending');
    await click('发布到闲鱼'); await click('确认发布');
    await until(()=>submission,'fixture captured publish request');
    assert.equal(submission.title,'未识别款');
    assert.deepEqual(submission.specOverrides ?? [],[],'pending preview must not submit the last product specs');
  } finally { finishLast(); }
  console.log('PASS obsolete preview ignored, defaults refreshed and stale publish overrides omitted');
}
