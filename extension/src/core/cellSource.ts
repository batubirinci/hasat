import type { Row } from "@hasat/shared";

/** No URL, selectors, page/DOM copy, field names or duplicate values ever cross the boundary.
 * Column position is within THIS row at capture; persisted in the same IDB record as that row. */
const prices = [
  "Current price", "Sale price", "Old price", "Original price", "Member price", "Members only price",
  "Güncel fiyat", "Satış fiyatı", "İndirimli fiyat", "Eski fiyat", "Üye fiyatı", "Üyelere özel fiyat",
] as const;
const quantities = ["Quantity","Miktar","Stok adedi","Stock quantity"] as const;
const stocks = ["Availability","Stok durumu"] as const;
const colours = ["Color","Colour","Renk"] as const;
const labels = [...prices,...quantities,...stocks,...colours] as const;
type Label = typeof labels[number];
type Relation = "definition"|"aria"|"column"|"adjacent";
export type CellProof = [column: number, label: string, relation: Relation];
export type RowProof = CellProof[];
// Witnesses are in memory only, never serialized. In-place edits and reordered keys must not inherit evidence.
const attached = new WeakMap<Row, {proof:CellProof; key:string; value:unknown}[]>();
const hidden = '[hidden],[aria-hidden="true"],[inert],script,style,template,noscript,input,textarea,select,form,[contenteditable]:not([contenteditable=false])';
const currency = "(?:TRY|TL|USD|EUR|GBP|₺|€|£|\\$)";
const num = "(?:[0-9]{1,6}(?:[., ][0-9]{3}){0,2}(?:[.,][0-9]{1,2})?)";
const money = new RegExp("^(?:"+currency+" ?"+num+"|"+num+" ?"+currency+")$", "i");
const label = (s:string|null) => s && s.length<=30 && labels.some(l=>l.toLocaleLowerCase("tr")===s.toLocaleLowerCase("tr") || l.toLowerCase()===s.toLowerCase()) ? s : null;
const canonical = (s:string) => labels.find(l=>l.toLowerCase()===s.toLowerCase() || l.toLocaleLowerCase("tr")===s.toLocaleLowerCase("tr")) as Label;
function permitted(l:string, v:unknown) {
  if (typeof v!=="string" || !v || v.length>40 || !label(l)) return false;
  const k=canonical(l);
  if ((prices as readonly string[]).includes(k)) return money.test(v);
  if ((quantities as readonly string[]).includes(k)) return /^\d{1,5}$/.test(v);
  if ((stocks as readonly string[]).includes(k)) return /^(?:in stock|out of stock|stokta|tükendi|stokta yok)$/iu.test(v);
  return /^(?:red|blue|green|black|white|yellow|silver|grey|gray|orange|purple|pink|brown|kırmızı|mavi|yeşil|siyah|beyaz|sarı|gri|mor|pembe|kahverengi)$/iu.test(v);
}
function visible(e:Element) {
  if(e.closest(hidden))return false;
  const win=e.ownerDocument.defaultView;
  for(let n:Element|null=e;n;n=n.parentElement) {
    const s=win?.getComputedStyle(n) ?? (n as HTMLElement).style;
    if(s?.display==="none" || s?.visibility==="hidden" || s?.visibility==="collapse" || s?.opacity==="0") return false;
  }
  return true;
}
/** Fail closed: exact leaf text and an explicitly scoped known label. Never scrape neighbors for a quote. */
export function captureProof(e:Element|null, item:Element, value:string, attr:string, col:number):CellProof|undefined {
  if(!e || e.hasAttribute("headers") || e.hasAttribute("aria-labelledby") || attr!=="text" || !value || value.length>40 || e.children.length || e.textContent?.trim()!==value || !item.contains(e) || col<0) return;
  const pairs:[string,Relation][]=[];
  const add=(s:string|null,relation:Relation)=>{const l=label(s?.trim()??null);if(l)pairs.push([l,relation]);};
  const aria=e.getAttribute("aria-label");
  if(aria && !label(aria.trim()))return;
  add(aria,"aria");
  const prev=e.previousElementSibling;
  if(prev && item.contains(prev) && !prev.children.length && label(prev.textContent?.trim()??null) && visible(prev)) {
    if(e.localName==="dd" && prev.localName==="dt" && e.parentElement?.localName==="dl")add(prev.textContent,"definition");
    else if(prev.localName==="span" && e.parentElement?.children.length===2 && !/\S/.test(Array.from(e.parentElement.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent).join("")))add(prev.textContent,"adjacent");
  }
  if(e.localName==="td" && e.parentElement===item && item.localName==="tr") {
    const table=item.closest("table"), head=table?.tHead;
    if(table && head?.rows.length===1 && !table.querySelector("[rowspan],[colspan]")) {
      const h=head.rows[0].cells[(e as HTMLTableCellElement).cellIndex];
      if(h?.localName==="th" && (!h.hasAttribute("scope") || h.getAttribute("scope")==="col") && h.children.length===0 && visible(h))add(h.textContent,"column");
    }
  }
  if(!pairs.length || !permitted(pairs[0][0],value) || !visible(e))return;
  const k=canonical(pairs[0][0]); if(pairs.some(([x])=>canonical(x)!==k))return;
  if ((prices as readonly string[]).includes(k) && !["Old price","Original price","Eski fiyat"].includes(k)) {
    for(let p:Element|null=e; p; p=p.parentElement) {
      const style=p.ownerDocument.defaultView?.getComputedStyle(p) ?? (p as HTMLElement).style;
      if(p.matches("del,s,strike") || /line-through/.test((style?.textDecorationLine??"")+" "+(style?.textDecoration??"")))return;
      if(p===item)break;
    }
  }
  return [col,pairs[0][0],pairs[0][1]];
}
export function bindProof(r:Row, proof:RowProof|undefined) {
  attached.delete(r);
  if(!Array.isArray(proof))return;
  const keys=Object.keys(r);
  const valid=proof.slice(0,32).filter(x=>Array.isArray(x) && x.length===3 && Number.isInteger(x[0]) && x[0]>=0 && x[0]<keys.length && typeof x[1]==="string" && permitted(x[1],r[keys[x[0]]]) && ["definition","aria","column","adjacent"].includes(x[2]));
  if(valid.length)attached.set(r,valid.filter(p=>valid.filter(q=>q[0]===p[0]).length===1).map(proof=>({proof,key:keys[proof[0]],value:r[keys[proof[0]]]})));
}
export function rowProof(r:Row):RowProof|undefined {
  const witnesses=attached.get(r); if(!witnesses)return;
  const keys=Object.keys(r), proof=witnesses.filter(w=>keys[w.proof[0]]===w.key && r[w.key]===w.value).map(w=>w.proof);
  return proof.length ? proof : undefined;
}
export const cellProof=(r:Row,column:string)=>{ const keys=Object.keys(r);return rowProof(r)?.find(([i])=>keys[i]===column); };
/** Only captured values copied unchanged from this exact input row survive cleaning. */
export function keepSources(from:Row,to:Row):Row { transferProof(from,to);return to; }
export function transferProof(from:Row,to:Row) {
  const proof=rowProof(from); if(!proof || from===to)return;
  const old=Object.keys(from), now=Object.keys(to), next:RowProof=[];
  for(const [i,l,rel] of proof) {
    const key=old[i],index=now.indexOf(key);
    if(index>=0 && Object.hasOwn(to,key) && from[key]===to[key])next.push([index,l,rel]);
  }
  bindProof(to,next);
}
