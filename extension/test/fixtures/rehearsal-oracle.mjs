// Frozen H03 contract: explicitly labelled synthetic inputs. No expected value comes from the extractor.
const layouts = [
  ["ul","li","b","i"],["section","article","strong","em"],["div","section","h3","span"],
  ["ol","li","a","small"],["main","article","h2","s"]
];
const defects = ["missing-field","wrong-value","ambiguous-field","row-count","wrong-value",
  "missing-container","row-count","ambiguous-container","missing-field","wrong-value",
  "wrong-value","ambiguous-field","row-count","missing-field","wrong-value",
  "ambiguous-container","wrong-value","missing-field","row-count","ambiguous-field"];
export function scenario(i, broken=false) {
  const [ct, it, tt, pt]=layouts[i%5], stamp=String(i+1).padStart(2,"0");
  const sel=value=>({candidates:[{type:"css",value}]});
  const fld=(name,attr,css)=>({name,attr,selector:sel(css),type:"text"});
  const recipe={kind:"hasat/recipe",schemaVersion:1,id:"r"+stamp,name:"Katalog "+stamp,mode:"list",
    list:{container:sel(".catalog"),item:it+".product",fields:[fld("sku","data-key",".title"),fld("name","text",".title"),fld("amount","text",".amount")]},
    start:{urls:["https://catalog.invalid/start"]},options:{concurrency:3,delayMs:1000,jitterPct:50,timeoutMs:30000},sinks:[{type:"csv"}]};
  const expected=[0,1].map(j=>({sku:"P-"+stamp+"-"+j,name:(j?"İnce":"Büyük")+" fincan "+stamp,amount:j?"0":"24,50 ₺"}));
  const defect=broken?defects[i]:null;
  const query=i%2?1:0;
  const cards=expected.map((row,j)=>{
    const hit=j===query, amount=hit&&defect==="wrong-value"?(i%3?"29,90 ₺":"24.500 €"):row.amount;
    const val='<'+pt+' class="amount">'+amount+'</'+pt+'>';
    return '<'+it+' class="product"><'+tt+' class="title" data-key="'+row.sku+'">'+row.name+'</'+tt+'>'+
      (hit&&defect==="missing-field"?"":val)+(hit&&defect==="ambiguous-field"?val:"")+'</'+it+'>';
  });
  if(defect==="row-count"){if(i%2)cards.pop();else cards.push(cards[0]);}
  let html='<'+ct+' class="'+(defect==='missing-container'?'moved':'catalog')+'">'+cards.join("")+'</'+ct+'>';
  if(defect==="ambiguous-container")html+=html;
  return {id:(broken?"B":"U")+stamp,expectedStatus:broken?"warning":"pass",reason:defect,recipe,sample:{kind:"hasat/rehearsal-sample",version:1,examples:[{name:"Example "+stamp,html,expected}]}};
}
export const suite=()=>[false,true].flatMap(kind=>Array.from({length:20},(_,i)=>scenario(i,kind)));
