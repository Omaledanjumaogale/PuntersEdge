/** Isolate output publication failures after the quota-metered ingest commits.
 * A retry of either publication reads retained R2 data, without refetching sports APIs.
 */
export async function publishIngestOutputs({refreshEvidence,publishPreview,settleRollover,progress=()=>{}}){
 const stages=[['evidence_catalog',refreshEvidence],['public_preview',publishPreview],...(settleRollover?[['rollover_settlement',settleRollover]]:[])];
 const outcomes=await Promise.allSettled(stages.map(async([name,run])=>{progress(name);return run();}));
 const describeError=(reason)=>{let message=String(reason?.message??reason??'Unknown error');for(const secret of [process.env.CONVEX_DEPLOY_KEY])if(secret)message=message.split(secret).join('[redacted]');return message.slice(0,300);};
 const outputs=Object.fromEntries(outcomes.map((outcome,i)=>[stages[i][0],outcome.status==='fulfilled'?outcome.value:{failed:true,errorType:outcome.reason?.name??'Error',errorMessage:describeError(outcome.reason)}]));
 return {...(settleRollover?{rollover:outputs.rollover_settlement}:{}),evidence:outputs.evidence_catalog,publicPreview:outputs.public_preview,failedStages:outcomes.flatMap((outcome,i)=>outcome.status==='rejected'?[stages[i][0]]:[])};
}
