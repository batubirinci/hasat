// Notifications are only hints to re-read, never a source of truth.
const name="hasat-workspace-changed";
let channel:BroadcastChannel|undefined,subscribers=0;
export function onWorkspaceChange(fn:()=>void,focus=true){
 armPairing();window.addEventListener(name,fn);if(focus)window.addEventListener("focus",fn);
 if(++subscribers===1&&typeof BroadcastChannel!=="undefined")try{
   channel=new BroadcastChannel(name);channel.onmessage=()=>window.dispatchEvent(new Event(name));
 }catch{/* focus/poll + durable revision still work */}
 return ()=>{window.removeEventListener(name,fn);window.removeEventListener("focus",fn);if(--subscribers===0){channel?.close();channel=undefined;}};
}
export function workspaceChanged(){
 if(typeof window!=="undefined")window.dispatchEvent(new Event(name));
 if(typeof BroadcastChannel!=="undefined")try{
   const ch=channel??new BroadcastChannel(name);ch.postMessage(1);if(!channel)ch.close();
 }catch{/* no permission to broadcast; durable revision remains authoritative */}
}

const pairingName="hasat-pairing-changed";
let serial=0, socketEpoch:string|undefined, armed:unknown;
function armPairing(){
 const events=globalThis.chrome?.storage?.onChanged;
 if(!events||events===armed)return;
 events.addListener((changes,area)=>{
   // Inspect only changed KEY NAMES. No credential values are read, persisted or published.
   if(area==="local"&&["daemonPort","daemonToken","instance"].some(k=>Object.hasOwn(changes,k)))bumpPairing();
 });
 armed=events;
}
export function pairingEpoch(){armPairing();return serial;}
export function onPairingChange(fn:()=>void){
 armPairing();window.addEventListener(pairingName,fn);return ()=>window.removeEventListener(pairingName,fn);
}
export function bumpPairing(){serial++;if(typeof window!=="undefined"){window.dispatchEvent(new Event(pairingName));window.dispatchEvent(new Event(name));}}
/** A new authenticated transport, even at the same endpoint, is not a continuation of the old read. */
export function observeBridgeEpoch(value:unknown){
 if(typeof value!=="string"||!value)return;
 const previous=socketEpoch;socketEpoch=value;if(previous&&previous!==value)bumpPairing();
}
