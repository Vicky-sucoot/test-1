# 將證基會題庫 PDF（pdftotext -layout 輸出）解析為 JSON：python3 tools/parse-sfi-pdf.py <輸入.txt> <輸出.json>
import re,sys,json
src,out=sys.argv[1],sys.argv[2]
lines=open(src,encoding='utf-8').read().split('\n')
qs=[];cur=None
head=re.compile(r'^\s*\(([1-4])\)\s+(\d{1,3})\s+(.*)$')
for ln in lines:
    if re.match(r'^\s*\d+\s*$',ln) or 'Part' in ln or re.match(r'^\s*答案\s+題號',ln): continue
    m=head.match(ln)
    if m:
        if cur: qs.append(cur)
        cur={'no':int(m.group(2)),'ans':int(m.group(1)),'raw':m.group(3).strip()}
    elif cur and ln.strip():
        cur['raw']+=ln.strip()
if cur: qs.append(cur)
bad=[]
for q in qs:
    t=q['raw']
    # find sequential markers (1)(2)(3)(4) taking the last (1) such that (2),(3),(4) follow
    pos=None
    for m1 in re.finditer(r'[（(]1[)）]',t):
        rest=t[m1.end():]
        m2=re.search(r'[（(]2[)）]',rest)
        if not m2: continue
        r2=rest[m2.end():]; m3=re.search(r'[（(]3[)）]',r2)
        if not m3: continue
        r3=r2[m3.end():]; m4=re.search(r'[（(]4[)）]',r3)
        if not m4: continue
        pos=(m1,m2,m3,m4); break
    if not pos: bad.append(q['no']); continue
    m1,m2,m3,m4=pos
    rest=t[m1.end():]; r2=rest[m2.end():]; r3=r2[m3.end():]
    q['stem']=t[:m1.start()].strip()
    q['options']=[rest[:m2.start()].strip(), r2[:m3.start()].strip(), r3[:m4.start()].strip(), r3[m4.end():].strip()]
    del q['raw']
nos=[q['no'] for q in qs]
print(len(qs),'parsed; bad',bad,'; missing',[n for n in range(1,max(nos)+1) if n not in nos][:20],'; dup',[n for n in set(nos) if nos.count(n)>1])
json.dump(qs,open(out,'w',encoding='utf-8'),ensure_ascii=False,indent=0)
