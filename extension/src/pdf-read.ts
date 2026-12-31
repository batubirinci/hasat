import {getDocument, OPS, type TextItem} from "unpdf/pdfjs";
import type {PdfPage,PdfLine} from "./pdf-clauses";
export const PDF_MAX_BYTES=12*1024*1024;
export class NoText extends Error {
 constructor(readonly pages:number[]){super("noText");}
}
const imageOps=new Set<number>([OPS.paintImageXObject,OPS.paintInlineImageXObject,OPS.paintImageXObjectRepeat,OPS.paintImageMaskXObject,OPS.paintSolidColorImageMask]);
const folio=/^(?:page|sayfa)\s+\d+(?:\s*(?:\/|of)\s*\d+)?$|^[-–]?\s*\d+\s*[-–]?$/iu;
export async function readPdf(bytes:Uint8Array):Promise<PdfPage[]> {
 if(!bytes.length||bytes.length>PDF_MAX_BYTES)throw Error("limit");
 if(!new TextDecoder("latin1").decode(bytes.subarray(0,1024)).trimStart().startsWith("%PDF-"))throw Error("invalid");
 const task=getDocument({data:Uint8Array.from(bytes),useWorkerFetch:false,useSystemFonts:false,disableFontFace:true,useWasm:false,stopAtErrors:true,disableAutoFetch:true,disableRange:true,disableStream:true,verbosity:0});
 try{
  const doc=await task.promise;if(doc.numPages>120)throw Error("limit");
  const pages:PdfPage[]=[];let budget=0,itemCount=0;
  for(let number=1;number<=doc.numPages;number++){
   const page=await doc.getPage(number);
   const {items}=await page.getTextContent({disableNormalization:true});itemCount+=items.length;if(itemCount>90000)throw Error("limit");
   const ops=await page.getOperatorList({annotationMode:0});
   const hasImage=ops.fnArray.some(n=>imageOps.has(n));
   const hidden=ops.fnArray.some((n,i)=>n===OPS.setTextRenderingMode&&[3,7].includes(ops.argsArray[i]?.[0]));
   const viewport=page.getViewport({scale:1});const lines:PdfLine[]=[];
   let lastY:number|undefined,lastEnd:number|undefined,lastH=0;
   let uncertain=hidden||hasImage||viewport.rotation!==0;
   for(const token of items){if(!("str" in token)||!token.str.trim())continue;const it=token as TextItem;
    const [a,b,c,d,x,y]=it.transform as number[],h=Math.abs(it.height)||Math.abs(d)||10;
    if(Math.abs(b)>.05||Math.abs(c)>.05||a<=0||d<=0||it.dir==="rtl"||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(it.str))uncertain=true;
    const same=lastY!==undefined&&Math.abs(y-lastY)<Math.max(1,.25*h);
    if(same&&lastEnd!==undefined&&Math.abs(x-lastEnd)>Math.max(4*h,28))uncertain=true; // ambiguous columns
    const s=it.str;budget+=s.length;if(budget>1_000_000)throw Error("limit");
    if(same&&lines.length){const l=lines.at(-1)!;l.text+=(lastEnd!==undefined&&x-lastEnd>h*.13&&!/\s$/u.test(l.text)&&!/^\s/u.test(s)?" ":"")+s;l.folio=false;}
    else {
     if(lastY!==undefined&&y-lastY>2*h)uncertain=true; // disordered/multicolumn streams
     lines.push({text:s,newBlock:lastY===undefined||Math.abs(lastY-y)>Math.max(h,lastH)*1.55,folio:(y<viewport.height*.1||y>viewport.height*.9)&&folio.test(s.trim())});
    }
    lastY=y;lastEnd=x+it.width;lastH=h;
   }
   if(!lines.some(l=>!l.folio)&&ops.fnArray.some(n=>n===OPS.constructPath))uncertain=true;
   pages.push({number,lines,uncertain});page.cleanup();
  }
  if(!pages.some(p=>p.lines.some(l=>!l.folio)&&!p.uncertain))throw new NoText(pages.map(p=>p.number));
  return pages;
 }finally{await task.destroy();}
}
