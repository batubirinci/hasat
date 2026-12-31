import {expect,it} from "vitest";import {createHash} from "node:crypto";import {openStore} from "../src/store";import {PAGE_TOOLS,type Deps} from "../src/api";import {recipeSchema} from "../src/recipe";import type {Recipe} from "@hasat/shared";
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
export function source(){const s=openStore(":memory:"),rids=["catalog-1","catalog-2","catalog-3","catalog-4","catalog-5"];for(const [i,id] of rids.entries()){
 const core={id,name:i<2?"Katalog İstanbul":"Ürün "+(i+1),mode:"json",start:{urls:["https://catalog.example.invalid/products"]},key:"sku"};
 const r=i===3?{...core,start:{},urlsFrom:{recipeId:rids[0],column:"link"}}:i===4?{...core,mode:"join",start:{},base:{recipeId:rids[1]},join:[{recipeId:rids[2],on:{sku:"sku"},columns:["price","currency"]}]}:core;s.saveRecipe(recipeSchema.parse(r) as Recipe);
 for(let j=0;j<2;j++){const n=2*i+j+1,run=String(n);s.createRun(run,"none","{}",id);s.addRows(run,0,[{sku:n,price:3.5,note:'İstanbul "kupa"\nürün notu',available:true,link:"https://catalog.example.invalid/products/1"},{sku:String(n),price:"3.5",note:"",available:false,link:null}]);s.finishRun(run,"completed",null);}
 }const panels=Array.from({length:10},(_,i)=>{const rows=i?[{sku:"SKU-"+(i+1),available:i%2===1,note:'İzmir "ürün"\nnot',price:5.5}]:[];return {meta:{id:i+1,name:"Panel "+(i+1),kind:"list",url:"https://catalog.example.invalid/products",createdAt:1700000000000+i,columns:["sku","available","note","price"],rowCount:rows.length,status:"completed"},rows}});return {s,rids,panels};}
const call=(s:ReturnType<typeof openStore>,a:any)=>{const api=(x:any)=>PAGE_TOOLS.workspace_transfer({store:s} as Deps,x) as any;if((a.action==="import"||a.action==="prepare")&&!Object.hasOwn(a,"if_generation"))a={...a,if_generation:api({action:"identity"}).generation};return api(a);};
it("two namespace types, public Unicode typed row cells and recipe graph: prepare is invisible, commit is exactly-once even if ack is lost",()=>{
 const {s,rids,panels}=source(),dest=openStore(":memory:");try{const {file}=call(s,{action:"export",recipe_ids:rids,history:true,panels});const e=JSON.parse(file);expect(e.version).toBe(2);expect(e.data.panels).toEqual(panels);expect(e.data.runs.length).toBe(10);expect(e.digest).toBe(sha(JSON.stringify(e.data)));const p=call(dest,{action:"prepare",file});expect(p.state).toBe("prepared");expect(dest.countRuns()).toBe(0);expect(dest.listRecipes()).toHaveLength(0);
 expect(call(dest,{action:"status",ticket:p.ticket,digest:p.digest}).state).toBe("prepared");const result=call(dest,{action:"commit",ticket:p.ticket,file});expect(result.state).toBe("committed");expect(call(dest,{action:"status",ticket:p.ticket,digest:p.digest}).state).toBe("committed");expect(call(dest,{action:"commit",ticket:p.ticket,file}).state).toBe("committed");expect(dest.countRuns()).toBe(10);const h=dest.recipeRuns(rids[0],20);expect(h).toHaveLength(2);expect(h.map(x=>JSON.parse(x.spec).source_id).sort()).toEqual(["1","2"]);expect(h.every(x=>/^[a-f\d-]{36}$/.test(x.id))).toBe(true);expect(dest.getRecipe(rids[4])?.base).toEqual({recipeId:rids[1]});expect(dest.getRecipe(rids[3])?.urlsFrom).toEqual({recipeId:rids[0],column:"link"});
 expect(()=>call(dest,{action:"import",file})).toThrow();}finally{s.close();dest.close();}});

it("never duplicates an existing native legacy identity even when its mapped UUID is vacant",()=>{
 const {s,rids,panels}=source(),dst=openStore(":memory:");try{const {file}=call(s,{action:"export",recipe_ids:rids,history:true,panels});dst.createRun("1","none","{}",rids[0]);const before=dst.countRuns();expect(call(dst,{action:"preview",file}).conflictIds).toContain("1");expect(()=>call(dst,{action:"prepare",file})).toThrow("workspace:conflict");expect(dst.countRuns()).toBe(before);expect(dst.listRecipes()).toEqual([]);}finally{s.close();dst.close()}
});
it("upper-case v4 source id survives lowercase UI route mapping and re-export and accepts canonical json path",()=>{
 const src=openStore(":memory:"),dst=openStore(":memory:");const id="catalog-42",sum="ABCDEFAB-0000-4000-8000-000000000001";try{src.saveRecipe(recipeSchema.parse({name:"Katalog",id,mode:"json",start:{urls:["https://catalog.example.invalid/products"]},json:{itemsPath:"$.data.items"},key:"sku"}) as Recipe);src.createRun(sum,"none","{}",id);src.addRows(sum,0,[{sku:"SKU-42"}]);src.finishRun(sum,"completed",null);const {file}=call(src,{action:"export",recipe_ids:[id],history:true});call(dst,{action:"import",file});expect(dst.getRun(sum.toLowerCase())?.row_count).toBe(1);expect(JSON.parse(dst.getRun(sum.toLowerCase())!.spec).source_id).toBe(sum);expect(call(dst,{action:"export",recipe_ids:[id],history:true}).file).toBe(file);expect(call(dst,{action:"export",recipe_ids:[id],history:true,run_ids:[sum]}).file).toBe(file);}finally{src.close();dst.close()}
});
it("untrusted graph and active/unknown panel data are rejected before any record is inserted",()=>{
 const {s,rids,panels}=source(),dst=openStore(":memory:");try{const {file}=call(s,{action:"export",recipe_ids:rids,history:true,panels});
 for(const change of [(d:any)=>d.recipes[0].urlsFrom={recipeId:rids[3],column:"link"},(d:any)=>d.recipes[3].urlsFrom.recipeId="catalog-400",(d:any)=>d.panels[2].meta.recipe={mode:"json",start:{urls:["https://catalog.example.invalid/products"]},headers:{private:"not-to-export"}},(d:any)=>d.panels[1].rows[0].note="unverified private text",(d:any)=>d.panels[0].meta.id=Number.MAX_SAFE_INTEGER,(d:any)=>d.panels.push(d.panels[0]),(d:any)=>d.panels[1].meta.columns.push("email"),(d:any)=>d.runs[2].rows[0].note="123 456 7890"]){const e=JSON.parse(file);change(e.data);e.digest=sha(JSON.stringify(e.data));for(const action of ["preview","prepare"])expect(()=>call(dst,{action,file:JSON.stringify(e)})).toThrow();expect(dst.countRuns()).toBe(0);expect(dst.listRecipes()).toHaveLength(0);}
 }finally{s.close();dst.close()}
});
it("reviewed public catalog text and legacy recipe aliases keep graph identity without exposing native slugs; exact selection required",()=>{
 const src=openStore(":memory:"),dst=openStore(":memory:");const srcId="old-violet-source",joinId="old-ochre-link";try{const title="Seramik kupa koleksiyonu",record={sku:"SKU-8",note:"Kupa vitrinde sergilenir",available:true};
 src.saveRecipe(recipeSchema.parse({id:srcId,name:title,mode:"json",key:"sku",start:{urls:["https://catalog.example.invalid/products"]},json:{itemsPath:"$.data.items"}}) as Recipe);
 src.saveRecipe(recipeSchema.parse({id:joinId,name:"Katalog 5",mode:"json",key:"sku",start:{},urlsFrom:{recipeId:srcId,column:"link"}}) as Recipe);
 const native="144";src.createRun(native,"none","{}",srcId);src.addRows(native,0,[record]);src.finishRun(native,"completed",null);
 const args={action:"export",recipe_ids:[srcId,joinId],history:true};const challenge=call(src,args);expect(challenge.file).toBeUndefined();expect(challenge.review.items.map((x:any)=>x.value)).toContain(record.note);expect(dst.countRuns()).toBe(0);
 const {file}=call(src,{...args,review_digest:challenge.review.digest});expect(file).not.toContain(srcId);expect(file).not.toContain(joinId);const env=JSON.parse(file),aliases=env.data.aliases;expect(aliases).toHaveLength(2);const baseFp=sha("hasat/workspace:id:v2:recipe\\0".replace("\\0","\0")+srcId);const base=aliases.find((x:any)=>x.fingerprint===baseFp).target;const child=env.data.recipes.find((r:any)=>r.urlsFrom);expect(child.urlsFrom.recipeId).toBe(base);expect(env.data.runs[0].recipe_id).toBe(base);
 const preview=call(dst,{action:"preview",file});expect(preview.review.items).toEqual(challenge.review.items);expect(()=>call(dst,{action:"prepare",file})).toThrow("workspace:review");const prepared=call(dst,{action:"prepare",file,review_digest:preview.review.digest});call(dst,{action:"commit",ticket:prepared.ticket,file});const out=call(dst,{action:"export",recipe_ids:env.data.recipes.map((r:any)=>r.id),history:true});expect(out.review.digest).toBe(challenge.review.digest);expect(call(dst,{action:"export",recipe_ids:env.data.recipes.map((r:any)=>r.id),history:true,review_digest:out.review.digest}).file).toBe(file);
 src.replaceRows(native,[{...record,note:"Kupa farklı vitrinde sergilenir"}]);expect(()=>call(src,{...args,review_digest:challenge.review.digest})).toThrow("workspace:changed");for(const note of ["Kupa için iletişim: buyer@example.invalid","Kupa telefon: 555 123 45 67","unscoped unrelated words"]){src.replaceRows(native,[{...record,note}]);expect(()=>call(src,{...args,review_digest:challenge.review.digest})).toThrow();}
 }finally{src.close();dst.close()}
});
it("review candidate: ordinary public catalogue annotations may contain a short ideographic quantity; not names or arbitrary Han text",()=>{
 const {s,rids,panels}=source();const src={action:"export",recipe_ids:rids,history:true,panels};try{
 for(const note of ["Bursa “örnek”\n三","Konya “İç Anadolu”\nyerel seri 三","Porselen kupa, yirmi adet · 二十枚", "Ankara küçük kutu · 兩個"]){panels[1].rows[0].note=note;const challenge=call(s,src);expect(challenge.file).toBeUndefined();expect(challenge.review.items).toContainEqual({field:"note",value:note});const {file}=call(s,{...src,review_digest:challenge.review.digest});expect(JSON.parse(file).data.panels[1].rows[0].note).toBe(note);}
 for(const title of ["İkili set","Üçlü mutfak seti"]){const r=s.getRecipe(rids[0])!;s.saveRecipe({...r,name:title});const result=call(s,src);expect(result.review.items).toContainEqual({field:"recipe.name",value:title});}
 for(const note of ["Bursa Selim Arslan · 三","Bursa · 張偉", "Seramik · 一二三四五六七八九", "Bursa · 私人", "Bursa şahsi müşteri notu 二", "Ayşe Yılmaz 二"]){panels[1].rows[0].note=note;expect(()=>call(s,src)).toThrow();}
 }finally{s.close();}
});
it("local preview belongs to the exact live database: re-pair to another valid store never prepares or exports old approval",()=>{
 const {s,rids}=source(),a=openStore(":memory:"),b=openStore(":memory:");try{
 const {file}=call(s,{action:"export",recipe_ids:rids,history:true});const pa=call(a,{action:"preview",file}),pb=call(b,{action:"preview",file});
 expect(pa.generation).toMatch(/^[a-f0-9-]{36}$/);expect(pa.generation).not.toBe(pb.generation);expect(call(a,{action:"identity"})).toEqual({generation:pa.generation});
 expect(()=>call(b,{action:"prepare",file,if_generation:pa.generation})).toThrow("workspace:changed");expect(b.countRuns()).toBe(0);
 const receipt=call(a,{action:"prepare",file,if_generation:pa.generation});expect(call(b,{action:"commit",file,ticket:receipt.ticket}).state).toBe("unknown");expect(b.countRuns()).toBe(0);
 expect(()=>call(s,{action:"export",recipe_ids:rids,history:true,if_generation:pa.generation})).toThrow("workspace:changed");
 expect(call(a,{action:"commit",file,ticket:receipt.ticket}).state).toBe("committed");expect(a.countRuns()).toBe(10);
 }finally{s.close();a.close();b.close();}
});
it("a reviewed city-and-district catalogue label uses an offline public parent relation, not arbitrary names",()=>{
 const {s,rids,panels}=source();try{for(const note of ["Konya “Selçuklu”\nbölge 三","Mersin “Tarsus”\nyerel kayıt 二","Bursa “Nilüfer”\nmağaza etiketi 五"]){panels[1].rows[0].note=note;const q=call(s,{action:"export",recipe_ids:rids,history:true,panels});expect(q.review.items).toContainEqual({field:"note",value:note});expect(q.file).toBeUndefined();}
 for(const note of ["Konya “Nilüfer”\nbölge 三","Bursa “Ayşe Yılmaz”\nnot 五","Mersin Tarsus sokak 25"]){panels[1].rows[0].note=note;expect(()=>call(s,{action:"export",recipe_ids:rids,history:true,panels})).toThrow();}
 }finally{s.close();}
});
it("a bounded public regional catalogue has reviewed Unicode variant labels, not personal initials",()=>{
 const {s,rids,panels}=source();try{
 for(const note of ["Konya Selçuklu “Ñ”\n三","Mersin Tarsus “Ω”\n二","Bursa Nilüfer “甲”\n一","Bursa Nilüfer ‘E\u0301’\n五","Konya Selçuklu varyant Ż · 三"]){panels[1].rows[0].note=note;const action={action:"export",recipe_ids:rids,history:true,panels};const ask=call(s,action);expect(ask.file).toBeUndefined();expect(ask.review.items).toContainEqual({field:"note",value:note});expect(JSON.parse(call(s,{...action,review_digest:ask.review.digest}).file).data.panels[1].rows[0].note).toBe(note);}
 for(const note of ["“Ω” · 二","Mersin Tarsus “王明” · 二","Konya Selçuklu kişi adı “Ñ” 535 123 45 67","Bursa Nilüfer “A. B.”\n五","Mersin Tarsus bilinmeyen özel kimlik “C” 五"]){panels[1].rows[0].note=note;expect(()=>call(s,{action:"export",recipe_ids:rids,history:true,panels})).toThrow();}
 }finally{s.close();}
});
