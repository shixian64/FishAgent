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

type Caps={preview:boolean;write:boolean};
let cached: {expires:number;result:Promise<Caps>} | undefined;
function capabilities(): Promise<Caps> {
  const now=Date.now();
  if(cached && cached.expires>now) return cached.result;
  const result=new Promise<Caps>(resolve=>{
    execFile('/usr/bin/python3',['-I','-B','/app/xgj/check_runtime.py'],{
      env:{LANG:'C.UTF-8',HOME:'/var/lib/fishagent'},timeout:4000,maxBuffer:2048,encoding:'utf8'
    },(err,stdout)=>{
      if(!err) try {
        const v=JSON.parse(stdout);
        if(v.preview===true) {resolve({preview:true,write:v.write===true});return;}
      } catch { /* invalid response: keep feature disabled */ }
      resolve({preview:false,write:false});
    });
  });
  cached={expires:now+10000,result};
  return result;
}

export function usableBinding(binding:Binding | undefined,caps:Caps):Binding | undefined {
  if(!binding || !caps.preview) return;
  // A missing journal must not grant write permits, nor disable read-only mapping checks.
  return caps.write ? binding : {...binding,writeItems:[]};
}

export async function previewBinding(scope:Scope) {
  if (process.env.XGJ_WEB_PREVIEW !== '1' || scope.role !== 'admin') return;
  try {
    const raw=await readFile('/run/secrets/fishagent-xgj.json','utf8');
    if (raw.length <= 131072) {
      const binding=bindListing(JSON.parse(raw),scope);
      if(binding) return usableBinding(binding,await capabilities());
    }
  } catch { /* absent or invalid: feature stays disabled */ }
}

function run(request:object, write:boolean|'reconcile'=false): Promise<unknown> {
  return new Promise((resolve,reject)=>{
    // Fixed executable/script; no shell, custom proxy, inherited secrets or temp files.
    const child=execFile('/usr/bin/python3',['-I','-B',write ? '/app/xgj/web_apply.py' : '/app/xgj/web_preview.py',...(write==='reconcile' ? ['--reconcile'] : [])],{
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
      itemId:scope.itemId,adminId:scope.adminId,accountId:scope.accountId,ticket:token,draft:{format:'fishagent-listing-description-v1',itemId:scope.itemId,base:draft.base,text:draft.text}},true);
    if(obj(result) && result.state==='accepted_pending' && result.itemId===scope.itemId && result.productId===productId)
      return {state:'accepted_pending' as const,itemId:scope.itemId};
  } catch { /* process or network failures are not evidence of rejection */ }
  throw new ServiceError(409,'XGJ_RESULT_UNCONFIRMED','未确认管家受理，请核对原商品和操作记录，不要重复提交');
}

type ReconcileState='no_pending'|'previously_confirmed'|'operator_required'|'pending'|'matched'|'seller_confirmed';
export async function reconcileXgjDraft(binding:Binding,scope:Scope,liveDescription:string,confirmOperation:unknown,invoke=run) {
  if (!bindListing(binding,scope) || !writeEnabled(binding,scope) || (confirmOperation!==undefined &&
      (typeof confirmOperation!=='string' || !/^[0-9a-f]{64}$/.test(confirmOperation))))
    throw new ServiceError(409,'XGJ_VERIFY_INVALID','操作或商品绑定无效，不能确认');
  const productId=binding.products[scope.itemId];
  try {
    const result=await invoke({adminId:scope.adminId,accountId:scope.accountId,itemId:scope.itemId,productId,
      authorizeId:binding.authorizeId,appId:binding.appId,secret:binding.secret,liveDescription,confirmOperation},'reconcile');
    if(obj(result) && result.itemId===scope.itemId && result.productId===productId &&
      ['no_pending','previously_confirmed','operator_required','pending','matched','seller_confirmed'].includes(String(result.state)) &&
      (result.state!=='seller_confirmed' || confirmOperation!==undefined) &&
      (result.state!=='matched' || (typeof result.operation==='string' && /^[0-9a-f]{64}$/.test(result.operation)))) {
      return {state:result.state as ReconcileState,itemId:scope.itemId,
        ...(result.state==='matched' ? {operation:result.operation as string} : {})};
    }
  } catch { /* never leak the original text or signed request */ }
  throw new ServiceError(503,'XGJ_VERIFY_FAILED','无法取得核对结果，请稍后重新核对，不要重新提交修改');
}
