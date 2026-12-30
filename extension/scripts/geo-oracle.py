"""H07 independent axis-aligned reference: inequalities only, no polygon algorithm."""
import csv, io, json, sys
from pathlib import Path
d=Path(sys.argv[1]);d.mkdir(parents=True,exist_ok=True);rows=[];selected=[];boundary=[]
for i in range(50):
 x,y=(((i%7-3)/2,(i%3-1)/2) if i<24 else ([(-2,0),(2,0),(0,-1),(0,1),(-2,1)][i%5] if i<34 else [(4,0),(-4,-2),(0,2)][i%3]))
 x=int(x) if int(x)==x else x;y=int(y) if int(y)==y else y
 r={"id":i+1,"name":('İçi, "çeşit"\n2' if i==0 else '=SUM(1)' if i==1 else f"satır-{i+1}"),"latitude":y,"longitude":x};rows.append(r)
 if abs(x)<=2 and abs(y)<=1:
  selected.append(r)
  if abs(x)==2 or abs(y)==1:boundary.append(i+1)
for a,b in [(None,0),(1,None),("bad",1),(91,0)]:rows.append({"id":len(rows)+1,"name":"no-point","latitude":a,"longitude":b})
assert len(selected)==34 and len(boundary)==10 and len(rows)==54
s=io.StringIO(newline="");w=csv.writer(s,lineterminator="\r\n");w.writerow(rows[0])
for r in selected:w.writerow(["'"+v if isinstance(v,str) and v.startswith("=") else v for v in r.values()])
(d/"reference.csv").write_bytes(b"\xef\xbb\xbf"+s.getvalue()[:-2].encode())
for name,obj in [("source.json",rows),("expected.json",{"selected":[r["id"] for r in selected],"boundary":boundary,"missing":2,"invalid":2,"outside":16,"inside":24})]:(d/name).write_text(json.dumps(obj,ensure_ascii=False),encoding="utf-8")
