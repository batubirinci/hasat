"""Rebuild H09's offline, coarse public place vocabulary. No network or personal data.
Download the pinned file described in docs/local-workspace-transfer.md separately, then:
python3 tools/workspace-public-districts.py FILE.xlsx > shared/src/workspace-districts.ts
Only province/district public labels, not areas, addresses, residents or agency contact details.
"""
import hashlib, json, pathlib, sys, unicodedata as ud, xml.etree.ElementTree as ET, zipfile
p=pathlib.Path(sys.argv[1])
assert hashlib.sha256(p.read_bytes()).hexdigest()=="e6054762f2e03e72b56ef85cb430ea00b012ccc5eba3a8fea08e3a631d3b6447"
ns={"s":"http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
def fold(s):
    return "".join(c for c in ud.normalize("NFKD",s).lower() if not ud.combining(c)).replace("ı","i")
with zipfile.ZipFile(p) as z:
    strings=["".join(n.itertext()).strip() for n in ET.fromstring(z.read("xl/sharedStrings.xml"))]
    groups={}
    for row in ET.fromstring(z.read("xl/worksheets/sheet1.xml")).findall(".//s:sheetData/s:row",ns):
        d={c.attrib["r"].rstrip("0123456789"):(strings[int(v.text)] if c.attrib.get("t")=="s" else v.text)
           for c in row if (v:=c.find("s:v",ns)) is not None}
        if set(d)=={"C","D"} and d["D"].replace(".","").isdigit(): province=fold(d["C"]);groups[province]=[]
        elif all(k in d for k in "ABCD") and d["A"].isdigit() and d["B"].isdigit(): groups[province].append(fold(d["C"]))
assert len(groups)==81 and sum(map(len,groups.values()))==973
print("// Generated from 2026 HGM province/district labels. See tools/workspace-public-districts.py.")
print("export const publicDistricts:Readonly<Record<string,readonly string[]>>={")
for province,districts in sorted(groups.items()):
    print(json.dumps(province)+":"+json.dumps(sorted(districts),ensure_ascii=False,separators=(",",":"))+",")
print("};")
