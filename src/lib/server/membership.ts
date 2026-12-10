import {runtimeEnv} from '#lib/server/cloudflare.ts';
import {ConvexHttpClient} from 'convex/browser';
import {anyApi} from 'convex/server';
import type {RequestEvent} from '@sveltejs/kit';
import {readWalletSubscription,viewerEmail} from '#lib/server/wallet-billing.ts';
async function walletFallback(event:RequestEvent):Promise<{active:boolean;role:string;expiresAt?:number|null}|null>{
 try{
  const email=await viewerEmail(event);if(!email)return null;
  const record=await readWalletSubscription(event.platform,email);
  if(record?.status==='active')return {active:true,role:'subscriber',expiresAt:record.expiresAt};
 }catch{/* billing store unavailable — Convex result stands */}
 return null;
}
export async function membership(event:RequestEvent):Promise<{active:boolean;role:string;token?:string;expiresAt?:number|null}>{
 const env=runtimeEnv(event.platform) as Record<string,string|undefined>;
 const site=env?.PUBLIC_CONVEX_SITE_URL||import.meta.env.PUBLIC_CONVEX_SITE_URL;
 const cloud=env?.PUBLIC_CONVEX_URL||import.meta.env.PUBLIC_CONVEX_URL;
 if(!site||!cloud||!event.request.headers.get('cookie'))return (await walletFallback(event))??{active:false,role:'guest'};
 try{const response=await event.fetch(`${site}/api/auth/convex/token`,{headers:{cookie:event.request.headers.get('cookie')??'','x-better-auth-forwarded-host':event.url.host,'x-better-auth-forwarded-proto':event.url.protocol.slice(0,-1)},signal:AbortSignal.timeout(10000)});if(!response.ok)return {active:false,role:'guest'};const result=await response.json();if(typeof result.token!=='string')return {active:false,role:'guest'};const client=new ConvexHttpClient(cloud);client.setAuth(result.token);return {...await client.query(anyApi.access.role,{}),token:result.token};}catch{return {active:false,role:'guest'};}
}
