import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { DescriptionDraft } from './listing-description.js';
import { ServiceError } from './services.js';

type Scope = {adminId: string; role: string; accountId: string; itemId: string};
type Binding = {adminId: string; accountId: string; authorizeId: string; appId: string; secret: string; products: Record<string,string>};
type State = 'matched' | 'unchanged' | 'conflict' | 'unverified';
const unavailable = () => new ServiceError(503,'XGJ_UNAVAILABLE','管家核对暂不可用，未提交修改');
const id = (v:unknown): v is string => typeof v === 'string' && /^[1-9][0-9]{0,18}$/.test(v) && BigInt(v) <= 9223372036854775807n;
const obj = (v:unknown): v is Record<string,unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function bindListing(value:unknown, s:Scope): Binding | undefined {
  if (!obj(value) || s.role !== 'admin' || s.adminId !== value.adminId || s.accountId !== value.accountId
    || !id(value.appId) || !id(value.authorizeId) || typeof value.secret !== 'string' || !value.secret.trim()
    || !obj(value.products) || !id(s.itemId) || !Object.hasOwn(value.products,s.itemId)) return;
  const entries=Object.entries(value.products);
  if (entries.some(([k,v])=>!id(k) || !id(v)) || new Set(entries.map(([,v])=>v)).size !== entries.length) return;
  return value as Binding;
}

export async function previewBinding(scope:Scope) {
  if (process.env.XGJ_WEB_PREVIEW !== '1' || scope.role !== 'admin') return;
  try {
    const raw=await readFile('/run/secrets/fishagent-xgj.json','utf8');
    if (raw.length <= 131072) return bindListing(JSON.parse(raw),scope);
  } catch { /* absent or invalid: feature stays disabled */ }
}

function run(request:object): Promise<unknown> {
  return new Promise((resolve,reject)=>{
    // Fixed executable/script; no shell, custom proxy, inherited secrets or temp files.
    const child=execFile('/usr/bin/python3',['-I','-B','/app/xgj/web_preview.py'],{
      env:{LANG:'C.UTF-8'},timeout:25000,killSignal:'SIGKILL',maxBuffer:8192,encoding:'utf8'
    },(err,stdout)=>{
      if (err) return reject(unavailable());
      try {resolve(JSON.parse(stdout));} catch {reject(unavailable());}
    });
    child.stdin?.on('error',()=>reject(unavailable()));
    child.stdin?.end(JSON.stringify(request));
  });
}
let busy=false;
export async function previewXgjDraft(binding:Binding, scope:Scope, draft:DescriptionDraft, invoke=run) {
  if (!bindListing(binding,scope)) throw unavailable();
  if (busy) throw new ServiceError(429,'XGJ_BUSY','另一项管家核对正在进行，请稍后重试');
  const productId=binding.products[scope.itemId];
  busy=true;
  try {
    const result=await invoke({appId:binding.appId,secret:binding.secret,authorizeId:binding.authorizeId,
      productId,itemId:scope.itemId,draft:{format:'fishagent-listing-description-v1',itemId:scope.itemId,base:draft.base,text:draft.text}});
    if (!obj(result) || !['matched','unchanged','conflict','unverified'].includes(String(result.state))
      || (result.state==='matched' && (result.productId!==productId || result.itemId!==scope.itemId))) throw unavailable();
    return {state:result.state as State,itemId:scope.itemId,revision:draft.revision};
  } finally {busy=false;}
}
