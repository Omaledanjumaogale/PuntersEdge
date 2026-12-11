"use node";
import {internalAction} from './_generated/server';
import {makeFunctionReference} from 'convex/server';
import {v} from 'convex/values';
import {gunzipSync,createGzip} from 'node:zlib';
import {mergeTrainingRows,trainingDomain} from '../src/lib/engine/learning_data.js';
import {createHash} from 'node:crypto';
import {blobClient} from '../src/lib/feeds/blob-client.js';
const stateRef=makeFunctionReference<'query'>('learning:state'),patchRef=makeFunctionReference<'mutation'>('learning:patch');

// Streams each entry of the top-level "games" object from a gzipped store payload
// without materializing the parsed JSON graph (which can exceed the Node action
// memory limit). The payload is gunzipped once (bounded by the ingest-side 256MB
// cap), then decoded and scanned in slices with an offset pointer, dropping the
// consumed prefix as it goes — peak memory stays near the compressed+decompressed
// payload sizes instead of several times them.
function* streamStoreGames(bytes:Uint8Array):Generator<any>{
 const raw=gunzipSync(bytes,{maxOutputLength:256*1024*1024});
 const td=new TextDecoder('utf-8');
 let buf='',pos=0,offset=0;
 const BS=String.fromCharCode(92);
 const isWs=(c:string)=>c===' '||c.charCodeAt(0)===10||c.charCodeAt(0)===13||c.charCodeAt(0)===9;
 const fill=():boolean=>{
  if(pos>1048576){buf=buf.slice(pos);pos=0;}
  if(offset>=raw.length)return false;
  const end=Math.min(raw.length,offset+1048576);
  buf+=td.decode(raw.subarray(offset,end),{stream:true});
  offset=end;
  return true;
 };
 const skipWs=():boolean=>{for(;;){while(pos<buf.length&&isWs(buf[pos]))pos++;if(pos<buf.length)return true;if(!fill())return false;}};
 const scanString=():string=>{for(;;){let esc=false;for(let i=pos+1;i<buf.length;i++){const c=buf[i];if(esc)esc=false;else if(c===BS)esc=true;else if(c==='"'){const result=buf.slice(pos,i+1);pos=i+1;return result;}}if(!fill())throw new Error('Truncated JSON string in store payload');}};
 const scanValue=():string=>{if(!skipWs())throw new Error('Truncated JSON value in store payload');const first=buf[pos];if(first==='"')return scanString();if(first==='{'||first==='['){for(;;){let depth=0,inStr=false,esc=false;for(let i=pos;i<buf.length;i++){const c=buf[i];if(inStr){if(esc)esc=false;else if(c===BS)esc=true;else if(c==='"')inStr=false;}else if(c==='"')inStr=true;else if(c==='{'||c==='[')depth++;else if(c==='}'||c===']'){if(--depth===0){const result=buf.slice(pos,i+1);pos=i+1;return result;}}}if(!fill())throw new Error('Truncated JSON object in store payload');}}for(;;){let m=pos;while(m<buf.length&&buf[m]!==','&&buf[m]!=='}'&&buf[m]!==']'&&!isWs(buf[m]))m++;if(m<buf.length){const result=buf.slice(pos,m);pos=m;return result;}if(!fill()){const result=buf.slice(pos);pos=buf.length;if(result.trim())return result;throw new Error('Truncated JSON literal in store payload');}}};
 const expectChar=(ch:string)=>{if(!skipWs()||buf[pos]!==ch)throw new Error(`Expected '${ch}' in store payload`);pos++;};
 const skipCommas=():boolean=>{for(;;){if(!skipWs())return false;if(buf[pos]===','){pos++;continue;}return true;}};
 expectChar('{');
 for(;;){if(!skipCommas())return;if(buf[pos]==='}')return;const key=JSON.parse(scanString());expectChar(':');if(key==='games'){expectChar('{');for(;;){if(!skipCommas())return;if(buf[pos]==='}'){pos++;break;}scanString();expectChar(':');yield JSON.parse(scanValue());}}else scanValue();}
}
async function read(ctx:any,id:any,maxBytes=256*1024*1024){if(!id)return null;const b=await ctx.storage.get(id);return b?JSON.parse(gunzipSync(Buffer.from(await b.arrayBuffer()),{maxOutputLength:maxBytes}).toString()):null;}
type Push=(chunk:string)=>Promise<void>;
async function gzipStream(build:(push:Push)=>Promise<void>):Promise<Blob>{const gz=createGzip();const chunks: Uint8Array<ArrayBuffer>[]=[];const finished=new Promise<void>((resolve,reject)=>{gz.on('end',resolve);gz.on('error',reject);});gz.on('data',(c:Buffer)=>chunks.push(new Uint8Array(c)));const push:Push=(chunk)=>new Promise<void>((resolve,reject)=>{if(gz.write(chunk))resolve();else{gz.once('drain',resolve);gz.once('error',reject);}});await build(push);gz.end();await finished;return new Blob(chunks,{type:'application/gzip'});}
async function writeRowsJson(push:Push,rows:any[],hash?:{update:(s:string)=>unknown}){await push('[');hash?.update('[');for(let i=0;i<rows.length;i++){const text=JSON.stringify(rows[i]);if(i>0){await push(',');hash?.update(',');}hash?.update(text);await push(text);}await push(']');hash?.update(']');}
async function merge(ctx:any,rows:any[],state:any){let previous:any=await read(ctx,state.learning.corpusId)??[];const all=mergeTrainingRows(previous,rows,Date.now());previous=null;const corpusId=await ctx.storage.store(await gzipStream(push=>writeRowsJson(push,all)));await ctx.runMutation(patchRef,{data:{corpusId,rows:all.length,lastCollectedAt:Date.now()}});if(state.learning.corpusId)await ctx.storage.delete(state.learning.corpusId);return all;}
/** Deployment-admin seed of already licensed results; no provider calls. Sequential chunks only. */
export const seed=internalAction({args:{rows:v.array(v.any())},handler:async(ctx,{rows})=>{if(rows.length>1000)throw new Error('Maximum 1000 results per chunk');const state=await ctx.runQuery(stateRef,{});const all=await merge(ctx,rows,state);return {rows:all.length};}});
export const collect=internalAction({args:{},handler:async ctx=>{const state=await ctx.runQuery(stateRef,{});
 const rows:any[]=[];const addGame=(g:any)=>{if(g.status?.state!=='finished'||!g.homeId||!g.awayId||!trainingDomain(g,state.models))return;const pairs={full:{home:g.sport==='football'?(g.status.regHome??g.status.home):g.status.home,away:g.sport==='football'?(g.status.regAway??g.status.away):g.status.away},...(g.status.periodScores??{})};for(const [scope,score]of Object.entries(pairs))rows.push({id:g.ext?.as??g.ext?.public??g.uid,sport:g.sport,scope,league:g.league,homeId:g.homeId,awayId:g.awayId,kickoff:g.kickoff,availableAt:Math.max(g.kickoff+1,g.updated??Date.now()-1),status:score,availabilityBasis:'provider result observed'});};
 if(state.ingest.storeKey){const bytes=await blobClient(process.env.EDGE_DATA_URL,process.env.EDGE_DATA_SECRET).get(state.ingest.storeKey);if(!bytes)throw new Error('R2 training source unavailable');for(const g of streamStoreGames(bytes))addGame(g);}else{const stored=await read(ctx,state.ingest.storeId,256*1024*1024);for(const g of Object.values(stored?.games??{}) as any[])addGame(g);}
 const all=await merge(ctx,rows,state),models=state.models.filter((m:any)=>m.mode==='active'),hash=createHash('sha256');const datasetBlob=await gzipStream(async push=>{await push('{"rows":');await writeRowsJson(push,all,hash);await push(`,"incumbents":${JSON.stringify(models.map((m:any)=>({artifact:m.artifact,approved:m.approved})))},"collectedAt":${Date.now()}}`);});const fingerprint=hash.digest('hex');const datasetId=await ctx.storage.store(datasetBlob);await ctx.runMutation(patchRef,{data:{datasetId,fingerprint,status:'Collected; scheduled evaluation pending'}});if(state.learning.datasetId)await ctx.storage.delete(state.learning.datasetId);return {url:await ctx.storage.getUrl(datasetId),fingerprint,rows:all.length};
}});
