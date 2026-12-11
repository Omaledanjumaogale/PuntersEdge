"use node";
import {internalAction} from './_generated/server';
import {makeFunctionReference} from 'convex/server';
import {v} from 'convex/values';
import {gunzipSync,createGzip,createGunzip} from 'node:zlib';
import {mergeTrainingRows,trainingDomain} from '../src/lib/engine/learning_data.js';
import {createHash} from 'node:crypto';
import {blobClient} from '../src/lib/feeds/blob-client.js';
const stateRef=makeFunctionReference<'query'>('learning:state'),patchRef=makeFunctionReference<'mutation'>('learning:patch');

// Streams each entry of the top-level "games" object from a gzipped store payload
// without materializing the whole decompressed JSON, which can exceed the Node
// action memory limit when parsed at once. Offset-pointer scanner fed by a
// pause/resume zlib event queue (bounded buffering); consumed prefix dropped in
// amortized batches so scanning stays linear.
async function* streamStoreGames(bytes:Uint8Array):AsyncGenerator<any>{
 const gz=createGunzip();let buf='',pos=0,drained=false,queueErr:any=null;const queue:Buffer[]=[];let notify:(()=>void)|null=null;
 gz.on('data',(c:Buffer)=>{queue.push(c);if(queue.length>64)gz.pause();if(notify){const n=notify;notify=null;n();}});
 gz.on('end',()=>{drained=true;if(notify){const n=notify;notify=null;n();}});
 gz.on('error',(e:Error)=>{queueErr=e;drained=true;if(notify){const n=notify;notify=null;n();}});
 gz.end(bytes);
 const td=new TextDecoder('utf-8');
 const BS=String.fromCharCode(92);
 const isWs=(c:string)=>c===' '||c.charCodeAt(0)===10||c.charCodeAt(0)===13||c.charCodeAt(0)===9;
 const compact=()=>{if(pos>1048576&&pos>buf.length/2){buf=buf.slice(pos);pos=0;}};
 const fill=async():Promise<boolean>=>{compact();while(!queue.length&&!drained)await new Promise<void>((r)=>{notify=r;});if(queueErr)throw queueErr;const chunk=queue.shift();if(chunk===undefined){buf+=td.decode();return false;}if(queue.length<=32)gz.resume();buf+=td.decode(chunk,{stream:true});return true;};
 const skipWs=async():Promise<boolean>=>{for(;;){while(pos<buf.length&&isWs(buf[pos]))pos++;if(pos<buf.length)return true;if(!(await fill()))return false;}};
 const scanString=async():Promise<string>=>{for(;;){let esc=false;for(let i=pos+1;i<buf.length;i++){const c=buf[i];if(esc)esc=false;else if(c===BS)esc=true;else if(c==='"'){const raw=buf.slice(pos,i+1);pos=i+1;return raw;}}if(!(await fill()))throw new Error('Truncated JSON string in store payload');}};
 const scanValue=async():Promise<string>=>{if(!(await skipWs()))throw new Error('Truncated JSON value in store payload');const first=buf[pos];if(first==='"')return await scanString();if(first==='{'||first==='['){for(;;){let depth=0,inStr=false,esc=false;for(let i=pos;i<buf.length;i++){const c=buf[i];if(inStr){if(esc)esc=false;else if(c===BS)esc=true;else if(c==='"')inStr=false;}else if(c==='"')inStr=true;else if(c==='{'||c==='[')depth++;else if(c==='}'||c===']'){if(--depth===0){const raw=buf.slice(pos,i+1);pos=i+1;return raw;}}}if(!(await fill()))throw new Error('Truncated JSON object in store payload');}}for(;;){let m=pos;while(m<buf.length&&buf[m]!==','&&buf[m]!=='}'&&buf[m]!==']'&&!isWs(buf[m]))m++;if(m<buf.length){const raw=buf.slice(pos,m);pos=m;return raw;}if(!(await fill())){const raw=buf.slice(pos);pos=buf.length;if(raw.trim())return raw;throw new Error('Truncated JSON literal in store payload');}}};
 const expectChar=async(ch:string)=>{if(!(await skipWs())||buf[pos]!==ch)throw new Error(`Expected '${ch}' in store payload`);pos++;};
 const skipCommas=async():Promise<boolean>=>{for(;;){if(!(await skipWs()))return false;if(buf[pos]===','){pos++;continue;}return true;}};
 await expectChar('{');
 for(;;){if(!(await skipCommas()))return;if(buf[pos]==='}')return;const key=JSON.parse(await scanString());await expectChar(':');if(key==='games'){await expectChar('{');for(;;){if(!(await skipCommas()))return;if(buf[pos]==='}'){pos++;break;}await scanString();await expectChar(':');yield JSON.parse(await scanValue());}}else await scanValue();}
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
 if(state.ingest.storeKey){const bytes=await blobClient(process.env.EDGE_DATA_URL,process.env.EDGE_DATA_SECRET).get(state.ingest.storeKey);if(!bytes)throw new Error('R2 training source unavailable');for await(const g of streamStoreGames(bytes))addGame(g);}else{const stored=await read(ctx,state.ingest.storeId,256*1024*1024);for(const g of Object.values(stored?.games??{}) as any[])addGame(g);}
 const all=await merge(ctx,rows,state),models=state.models.filter((m:any)=>m.mode==='active'),hash=createHash('sha256');const datasetBlob=await gzipStream(async push=>{await push('{"rows":');await writeRowsJson(push,all,hash);await push(`,"incumbents":${JSON.stringify(models.map((m:any)=>({artifact:m.artifact,approved:m.approved})))},"collectedAt":${Date.now()}}`);});const fingerprint=hash.digest('hex');const datasetId=await ctx.storage.store(datasetBlob);await ctx.runMutation(patchRef,{data:{datasetId,fingerprint,status:'Collected; scheduled evaluation pending'}});if(state.learning.datasetId)await ctx.storage.delete(state.learning.datasetId);return {url:await ctx.storage.getUrl(datasetId),fingerprint,rows:all.length};
}});
