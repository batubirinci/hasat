// All documents are synthesized here. The expected manual edit ledger is never provided to the product.
import assert from "node:assert/strict";
export function pdf(pages){
 const escape=s=>s.replace(/[\\()]/g,"\\$&");
 const objects=["<< /Type /Catalog /Pages 2 0 R >>","", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
 const ids=[];
 for(const page of pages){
  const id=objects.length+1;ids.push(id);
  const arr=Array.isArray(page)?page:page.lines;
  const body=arr.map((s,i)=>"BT /F1 12 Tf 1 0 0 1 56 "+(740-i*25)+" Tm ("+escape(s)+") Tj ET").join("\n")
   +(page.image?"\nq 20 0 0 20 20 20 cm /Im0 Do Q":"") + (page.folio?"\nBT /F1 9 Tf 1 0 0 1 220 30 Tm (Page "+ids.length+") Tj ET":"");
  objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "+(page.width??595)+" 810] /Resources << /Font << /F1 3 0 R >>"+(page.image?" /XObject << /Im0 "+(id+2)+" 0 R >>":"")+" >> /Contents "+(id+1)+" 0 R >>");
  objects.push("<< /Length "+Buffer.byteLength(body,"latin1")+" >>\nstream\n"+body+"\nendstream");
  if(page.image)objects.push("<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n0\nendstream");
 }
 objects[1]="<< /Type /Pages /Count "+ids.length+" /Kids ["+ids.map(n=>n+" 0 R").join(" ")+"] >>";
 let out="%PDF-1.4\n";const offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(out,"latin1"));out+=i+1+" 0 obj\n"+objects[i]+"\nendobj\n";}
 const start=Buffer.byteLength(out,"latin1");out+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Root 1 0 R /Size "+offsets.length+" >>\nstartxref\n"+start+"\n%%EOF\n";
 return Buffer.from(out,"latin1");
}
const seeds=[
 ["Notice within 12 days.","Notice within 18 days.","Blue cartons only.","Green cartons only."],
 ["Supplied labels use uppercase.","Supplied labels use lowercase.","Courier fee is EUR 15.","Courier fee is EUR 12."],
 ["Return time: seven days.","Return time: eight days.","Lock before transit.","Do not lock before transit."],
 ["Opening time is 08:00.","Opening time is 09:00.","Use two fixtures.","Use three fixtures."],
 ["Request a paper receipt.","Request a digital receipt.","Delivery on Monday.","Delivery on Tuesday."],
 ["Monthly limit: 30 units.","Monthly limit: 35 units.","Handle with care.",null],
 ["Invoice every 20 days.","Invoice every 25 days.",null,"Report unused parts."],
 ["Cotton sleeve required.",null,"Cap must be sealed.","Cap must not be sealed."],
 [null,"Use the amber lid.","Quote valid 21 days.","Quote valid 24 days."],
 ["Notify the catalog owner.","Notify the branch owner.","Payment by cheque.","Payment by transfer."]
];
export const corpus=seeds.map(([old1,new1,old2,new2],i)=>{
 const prefix=i%2?"Madde ":"Article ",c1=s=>s&&prefix+"2. "+s,c2=s=>s&&prefix+"4. "+s;
 const p1=prefix+"1. Store all records locally.",p3=prefix+"3. Inspect the shipment.",p5=prefix+"5. Archive this edition.";
 const old=[p1,c1(old1),p3,c2(old2),p5].filter(Boolean),now=[p1,c1(new1),p3,c2(new2),p5].filter(Boolean);
 const before=[{lines:old.slice(0,3),folio:true},{lines:old.slice(3),folio:true}];
 const after=[{lines:now.slice(0,1),folio:true},{lines:now.slice(1,3),folio:true},{lines:now.slice(3),folio:true}];
 const shifted=[{lines:old.slice(0,1),folio:true},{lines:old.slice(1,3),folio:true},{lines:old.slice(3),folio:true}];
 const find=(pages,str)=>str?{page:pages.findIndex(p=>p.lines.includes(str))+1,text:str}:null;
 const expected=[[c1(old1),c1(new1)],[c2(old2),c2(new2)]].map(([a,b])=>({kind:!a?"added":!b?"removed":"edited",before:find(before,a),after:find(after,b)}));
 return {id:i+1,old:pdf(before),now:pdf(after),shift:pdf(shifted),expected};
});
export function scores(actual,expected){let rem=actual.map(d=>({kind:d.kind,before:d.before?{page:d.before.parts[0].page,text:d.before.parts.map(p=>p.text).join("\n")}:null,after:d.after?{page:d.after.parts[0].page,text:d.after.parts.map(p=>p.text).join("\n")}:null}));const misses=[];
 for(const e of expected){const i=rem.findIndex(r=>JSON.stringify(e)===JSON.stringify(r));if(i>=0)rem.splice(i,1);else misses.push(e);}
 return {correct:expected.length-misses.length,misses,falsePositives:rem};
}
assert.equal(corpus.length,10);
