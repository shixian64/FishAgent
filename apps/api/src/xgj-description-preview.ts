import { createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import type { DescriptionDraft } from './listing-description.js';
import { ServiceError } from './services.js';

type Scope = {adminId: string; role: string; accountId: string; itemId: string};
type Binding = {adminId: string; accountId: string; authorizeId: string; appId: string; secret: string; writeItems?:string[]; products: Record<string,string>};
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

function run(request:object, write=false): Promise<unknown> {
  return new Promise((resolve,reject)=>{
    // Fixed executable/script; no shell, custom proxy, inherited secrets or temp files.
    const child=execFile('/usr/bin/python3',['-I','-B',write ? '/app/xgj/web_apply.py' : '/app/xgj/web_preview.py'],{
      env:{LANG:'C.UTF-8',HOME:'/var/lib/fishagent'},timeout:write ? 45000 : 25000,killSignal:'SIGKILL',maxBuffer:8192,encoding:'utf8'
    },(err,stdout)=>{
      if (err) return reject(unavailable());
      try {resolve(JSON.parse(stdout));} catch {reject(unavailable());}
    });
    child.stdin?.on('error',()=>reject(unavailable()));
    child.stdin?.end(JSON.stringify(request));
  });
}
export const writeEnabled=(binding:Binding,scope:Scope)=>process.env.XGJ_WEB_WRITE==='1' && Array.isArray(binding.writeItems) && binding.writeItems.includes(scope.itemId);
const ticketFormat=/^[0-9]{1,12}\.[0-9a-f]{64}$/;
const seal=(b:Binding,s:Scope,rev:number,token:string)=>createHmac('sha256',b.secret)
  .update(JSON.stringify([s.adminId,s.accountId,s.itemId,b.products[s.itemId],rev,token])).digest('hex');
let busy=false;
export async function previewXgjDraft(binding:Binding, scope:Scope, draft:DescriptionDraft, invoke=run) {
  if (!bindListing(binding,scope)) throw unavailable();
  if (busy) throw new ServiceError(429,'XGJ_BUSY','另一项管家核对正在进行，请稍后重试');
  const productId=binding.products[scope.itemId];
  busy=true;
  try {
    const result=await invoke({appId:binding.appId,secret:binding.secret,authorizeId:binding.authorizeId,
      productId,itemId:scope.itemId,issueTicket:writeEnabled(binding,scope),draft:{format:'fishagent-listing-description-v1',itemId:scope.itemId,base:draft.base,text:draft.text}});
    if (!obj(result) || !['matched','unchanged','conflict','unverified'].includes(String(result.state))
      || (result.state==='matched' && (result.productId!==productId || result.itemId!==scope.itemId))) throw unavailable();
    const token=result.ticket;
    const permit=result.state==='matched' && writeEnabled(binding,scope) && typeof token==='string' && ticketFormat.test(token)
      ? token+'.'+seal(binding,scope,draft.revision,token) : undefined;
    return {state:result.state as State,itemId:scope.itemId,revision:draft.revision,...(permit ? {permit}: {})};
  } finally {busy=false;}
}

export async function applyXgjDraft(binding:Binding,scope:Scope,draft:DescriptionDraft,permit:unknown,invoke=run) {
  if (!bindListing(binding,scope) || !writeEnabled(binding,scope) || typeof permit!=='string' || permit.length>144)
    throw new ServiceError(409,'XGJ_WRITE_DISABLED','写入未启用或缺少预览凭据');
  const [stamp,digest,mac,...rest]=permit.split('.');
  const token=stamp+'.'+digest;
  if(rest.length || !ticketFormat.test(token) || mac!==seal(binding,scope,draft.revision,token))
    throw new ServiceError(409,'XGJ_STALE_PREVIEW','预览与商品或草稿版本不符，请重新核对');
  const productId=binding.products[scope.itemId];
  try {
    const result=await invoke({appId:binding.appId,secret:binding.secret,authorizeId:binding.authorizeId,productId,
      itemId:scope.itemId,ticket:token,draft:{format:'fishagent-listing-description-v1',itemId:scope.itemId,base:draft.base,text:draft.text}},true);
    if(obj(result) && result.state==='accepted_pending' && result.itemId===scope.itemId && result.productId===productId)
      return {state:'accepted_pending' as const,itemId:scope.itemId};
  } catch { /* process or network failures are not evidence of rejection */ }
  throw new ServiceError(409,'XGJ_RESULT_UNCONFIRMED','未确认管家受理，请核对原商品和操作记录，不要重复提交');
}
