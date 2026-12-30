"""Independent Python reference vector. No Hasat source, browser or production data is read."""
import csv, hashlib, io, json, pathlib, sys
out=pathlib.Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
def js(v):return json.dumps(v,ensure_ascii=False,separators=(',',':'))
rows=[dict(sku=f"S{i+1:04}",group="ABCDE"[i%5],value=('Türkçe, "mavi"\nçiçek' if i%9==0 else '=SYNTHETIC()' if i%3==0 else str(i))) for i in range(2000)]
cols=list(rows[0]);out.joinpath("source.json").write_text(js(rows),encoding='utf-8')
def roll(seed,key):
 m=0xffffffff;s=2166136261
 for b in js([seed,js(key)]).encode():s=((s^b)*16777619)&m
 while True:
  s=(s+0x6d2b79f5)&m;x=((s^(s>>15))*(s|1))&m;x=(x^((x+(((x^(x>>7))*(x|61))&m))&m))&m;yield (x^(x>>14))&m
def pick(group):
 pos=[i for i,r in enumerate(rows) if r['group']==group];r=roll('pilot',group)
 for j in range(20):
  b=len(pos)-j;limit=2**32-(2**32%b);n=next(r)
  while n>=limit:n=next(r)
  k=j+n%b;pos[j],pos[k]=pos[k],pos[j]
 return pos[:20]
idx=sorted(i for g in "ABCDE" for i in pick(g));assert len(set(idx))==100 and max(idx)>1800
data=io.StringIO(newline="");w=csv.writer(data,lineterminator="\r\n");w.writerow(cols)
for i in idx:w.writerow([("'"+rows[i][k] if rows[i][k].startswith('=') else rows[i][k]) for k in cols])
out.joinpath("reference.csv").write_bytes(('\ufeff'+data.getvalue()[:-2]).encode())
digest=hashlib.sha256(js([cols,[sorted(r.items()) for r in rows]]).encode()).hexdigest()
report=dict(schema="hasat.sample.v1",algorithm="utf8-fnv1a-mulberry32-partial-fisher-yates-v1",source="daemon:11111111-2222-4333-8444-555555555555",sourceSHA256=digest,
 sourceRows=len(rows),columns=cols,group="group",seed="pilot",mode="equal",requested=100,selected=100,shortfall=0,
 groups=[dict(value=g,total=400,target=20,selected=20) for g in "ABCDE"],positions=[i+1 for i in idx],positionBase=1)
out.joinpath("reference-report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding="utf-8")
