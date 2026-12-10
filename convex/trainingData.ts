"use node";
import {internalAction} from './_generated/server';
import {makeFunctionReference} from 'convex/server';
import {v} from 'convex/values';
import {gunzipSync,createGzip} from 'node:zlib';
import {mergeTrainingRows,trainingDomain} from '../src/lib/engine/learning_data.js';
import {createHash} from 'node:crypto';
import {blobClient} from '../src/lib/feeds/blob-client.js';
import {parseGzip} from '../src/lib/feeds/ingest-runtime.js';
const stateRef=makeFunctionReference<'query'>('learning:state'),patchRef=makeFunctionReference<'mutation'>('learning:patch');
async function read(ctx:any,id:any,maxBytes=256*1024*1024){if(!id)return null;const b=await ctx.storage.get(id);return b?JSON.parse(gunzipSync(Buffer.from(await b.arrayBuffer()),{maxOutputLength:maxBytes}).toString()):null;}
type Push=(chunk:string)=>Promise<void>;
async function gzipStream(build:(push:Push)=>Promise<void>):Promise<Blob>{const gz=createGzip();const chunks: Uint8Array<ArrayBuffer>[]=[];const finished=new Promise<void>((resolve,reject)=>{gz.on('end',resolve);gz.on('error',reject);});gz.on('data',(c:Buffer)=>chunks.push(new Uint8Array(c)));const push:Push=(chunk)=>new Promise<void>((resolve,reject)=>{if(gz.write(chunk))resolve();else{gz.once('drain',resolve);gz.once('error',reject);}});await build(push);gz.end();await finished;return new Blob(chunks,{type:'application/gzip'});}
async function writeRowsJson(push:Push,rows:any[],hash?:{update:(s:string)=>unknown}){await push('[');hash?.update('[');for(let i=0;i<rows.length;i++){const text=JSON.stringify(rows[i]);if(i>0){await push(',');hash?.update(',');}hash?.update(text);await push(text);}await push(']');hash?.update(']');}
async function merge(ctx:any,rows:any[],state:any){let previous:any=await read(ctx,state.learning.corpusId)??[];const all=mergeTrainingRows(previous,rows,Date.now());previous=null;const corpusId=await ctx.storage.store(await gzipStream(push=>writeRowsJson(push,all)));await ctx.runMutation(patchRef,{data:{corpusId,rows:all.length,lastCollectedAt:Date.now()}});if(state.learning.corpusId)await ctx.storage.delete(state.learning.corpusId);return all;}
/** Deployment-admin seed of already licensed results; no provider calls. Sequential chunks only. */
export const seed=internalAction({args:{rows:v.array(v.any())},handler:async(ctx,{rows})=>{if(rows.length>1000)throw new Error('Maximum 1000 results per chunk');const state=await ctx.runQuery(stateRef,{});const all=await merge(ctx,rows,state);return {rows:all.length};}});
export const collect=internalAction({args:{},handler:async ctx=>{const state=await ctx.runQuery(stateRef,{});let store:any;
 if(state.ingest.storeKey){const bytes=await blobClient(process.env.EDGE_DATA_URL,process.env.EDGE_DATA_SECRET).get(state.ingest.storeKey);if(!bytes)throw new Error('R2 training source unavailable');store=parseGzip(bytes);}else store=await read(ctx,state.ingest.storeId,256*1024*1024);const rows:any[]=[];
 for(const g of Object.values(store?.games??{}) as any[]){if(g.status?.state!=='finished'||!g.homeId||!g.awayId||!trainingDomain(g,state.models))continue;const pairs={full:{home:g.sport==='football'?(g.status.regHome??g.status.home):g.status.home,away:g.sport==='football'?(g.status.regAway??g.status.away):g.status.away},...(g.status.periodScores??{})};for(const [scope,score]of Object.entries(pairs))rows.push({id:g.ext?.as??g.ext?.public??g.uid,sport:g.sport,scope,league:g.league,homeId:g.homeId,awayId:g.awayId,kickoff:g.kickoff,availableAt:Math.max(g.kickoff+1,g.updated??Date.now()-1),status:score,availabilityBasis:'provider result observed'});}
 store=null;const all=await merge(ctx,rows,state),models=state.models.filter((m:any)=>m.mode==='active'),hash=createHash('sha256');const datasetBlob=await gzipStream(async push=>{await push('{"rows":');await writeRowsJson(push,all,hash);await push(`,"incumbents":${JSON.stringify(models.map((m:any)=>({artifact:m.artifact,approved:m.approved})))},"collectedAt":${Date.now()}}`);});const fingerprint=hash.digest('hex');const datasetId=await ctx.storage.store(datasetBlob);await ctx.runMutation(patchRef,{data:{datasetId,fingerprint,status:'Collected; scheduled evaluation pending'}});if(state.learning.datasetId)await ctx.storage.delete(state.learning.datasetId);return {url:await ctx.storage.getUrl(datasetId),fingerprint,rows:all.length};
}});
