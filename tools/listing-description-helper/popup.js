import { fillDescription } from './fill.mjs';
const button = document.querySelector('#fill'), status = document.querySelector('#status');
button.onclick = async () => {
  button.disabled = true;
  try {
    const file = document.querySelector('#file').files[0];
    if (!file || file.size > 300000) throw Error('请选择有效的描述草稿 JSON 文件。');
    const draft = JSON.parse(await file.text());
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (!tab?.id || !['https://www.goofish.com','https://goofish.com'].includes(new URL(tab.url).origin)) throw Error('请切换到闲鱼原商品的官方编辑页。');
    const [reply] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:fillDescription,args:[draft]});
    status.textContent = reply?.result || '无法识别编辑页面，请手动复制文案。';
  } catch(e) { status.textContent = e instanceof Error ? e.message : '填写失败。'; }
  finally {button.disabled=false;}
};
