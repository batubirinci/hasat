import {coherentWorkspaceRead} from "../db";
import {bumpPairing,pairingEpoch} from "../workspace-events";
import {generationForReply,requestWorkspacePeer} from "./workspace-peer-source";
import {daemonCall,daemonConnected} from "./daemon";
import type {BridgeStatus} from "../sw/bridge";
type Mode=()=>BridgeStatus|null;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
let last:{local:number;generation:string}|undefined,order=0,accepted=0;
const pending=()=>Error("workspace:pending");
async function peer(mode:Mode,signal?:AbortSignal){
 signal?.throwIfAborted();
 const local=pairingEpoch(),seq=++order;
 const state=mode()??(await daemonConnected()?"connected":"unpaired");
 signal?.throwIfAborted();
 if(state!=="connected"){
   // A temporarily lost daemon may show its old snapshot labelled disconnected.
   // Explicit unpair/reconfigure never inherits that cache.
   if(local!==pairingEpoch())throw pending();
   const generation=state==="connecting"&&last?.local===local?last.generation:"no-peer";
   return {key:local+":"+generation,generation,live:false};
 }
 let g:unknown;try{g=(await requestWorkspacePeer(signal))?.generation;}catch{signal?.throwIfAborted();throw pending();}
 signal?.throwIfAborted();
 if(typeof g!=="string"||!uuid.test(g)||local!==pairingEpoch())throw pending();
 if(seq<accepted&&last?.generation!==g)throw pending();
 if(last?.local===local&&last.generation!==g){
   // Invalidate all views before accepting data from the successor DB. Older ongoing
   // requests cannot roll it back, even if a late response has the original UUID.
   last=undefined;accepted=seq;bumpPairing();throw pending();
 }
 accepted=Math.max(accepted,seq);last={local,generation:g};return {key:local+":"+g,generation:g,live:true};
}
/** A combined read must belong to ONE local publication and ONE paired daemon session.
 * Old/incompatible services without the identity capability fail closed on such views. */
export type BoundRead=<T>(tool:string,args?:object)=>Promise<T>;
export async function coherentPairedRead<T>(load:(key:string,live:boolean,call:BoundRead)=>Promise<T>,mode:Mode=()=>"connected",signal?:AbortSignal){
 signal?.throwIfAborted();
 const {value:r}=await coherentWorkspaceRead(async local=>{
   signal?.throwIfAborted();
   const a=await peer(mode,signal),key=local+"|"+a.key;
   signal?.throwIfAborted();
   const call:BoundRead=async<T>(tool:string,args?:object)=>{
     signal?.throwIfAborted();
     if(!a.live)throw pending();
     let v:T;try{v=await daemonCall<T>(tool,args,signal);}
     catch(e){signal?.throwIfAborted();if(generationForReply(e)!==a.generation)throw pending();throw e;}
     signal?.throwIfAborted();
     if(generationForReply(v)!==a.generation)throw pending();return v;
   };
   const value=await load(key,a.live,call),b=await peer(mode,signal);
   if(a.key!==b.key||a.live!==b.live)throw pending();
   return {revision:key,value,epoch:pairingEpoch()};
 });
 signal?.throwIfAborted();
 if(r.epoch!==pairingEpoch())throw pending();
 return {revision:r.revision,value:r.value};
}
