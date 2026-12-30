import {createHash} from "node:crypto";
const nonSource=new Set(["name","schedule","sinks","description"]);
/** Local provenance, not an access token. Never expose URLs or headers in a history response.
 * Bind to the recipe snapshot in the scheduler before it executes, not to a mutable recipe on completion.
 * Dynamic/join plans have no stable external source identity in v1. Never guess it. */
export function stockSource(snapshot: unknown): string|null {
 if(!snapshot||typeof snapshot!=="object")return null;
 const r=snapshot as Record<string,unknown>,start=r.start as {urls?:unknown}|undefined;
 if(typeof r.id!=="string"||typeof r.key!=="string"||!r.key.trim()||r.mode==="join"||r.urlsFrom||r.join||!start||!Array.isArray(start.urls)||!start.urls.length||start.urls.some(v=>typeof v!=="string"))return null;
 function canonical(x:unknown):unknown{return Array.isArray(x)?x.map(canonical):x&&typeof x==="object"?Object.fromEntries(Object.entries(x).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)])):x;}
 return "v1:"+createHash("sha256").update(JSON.stringify(canonical(Object.fromEntries(Object.entries(r).filter(([k])=>!nonSource.has(k)))))).digest("hex");
}
