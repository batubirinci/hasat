import {daemonCall,responsePeer} from "./daemon";
export {responsePeer as generationForReply};
/** Verify the generation was issued by the responding authenticated service; neither
 * the JSON fields nor the transport address by themselves are authoritative. */
export async function requestWorkspacePeer(signal?:AbortSignal){
 const r=await daemonCall<{generation?:unknown}>("workspace_transfer",{action:"identity"},signal);
 if(responsePeer(r)!==r?.generation)throw Error("workspace:pending");return r;
}
