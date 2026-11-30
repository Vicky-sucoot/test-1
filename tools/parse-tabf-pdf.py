#!/usr/bin/env python3
"""解析台灣金融研訓院信託業務專業測驗歷屆試題 PDF（pdftotext -raw 輸出）。
用法：python3 -I tools/parse-tabf-pdf.py <期別> <法規.pdf> <實務.pdf> <答案.pdf> <輸出.json>"""
import json, re, subprocess, sys

def raw(path):
    return subprocess.run(['pdftotext', '-raw', path, '-'], capture_output=True, text=True, check=True).stdout

def parse_questions(text, total):
    lines = [l.strip() for l in text.replace('\f', '\n').split('\n')]
    # 合併被逗號斷行的片段
    body = []
    for l in lines:
        if not l or l.startswith('【請接續背面】') or l.startswith('【請') : continue
        body.append(l)
    joined = '\n'.join(body)
    qs = []
    pos = 0
    starts = []
    for n in range(1, total + 1):
        m = re.compile(r'(?m)^' + str(n) + r'\.(?!\d)').search(joined, pos)
        if not m: raise SystemExit(f'找不到第 {n} 題')
        starts.append(m.start()); pos = m.end()
    starts.append(len(joined))
    for i in range(total):
        chunk = joined[starts[i]:starts[i + 1]]
        chunk = re.sub(r'^\d+\.', '', chunk, count=1)
        flat = re.sub(r'\s*\n\s*', '', chunk)
        flat = re.sub(r'【請接續背面】.*$', '', flat)
        parts = re.split(r'\(([1-4])\)', flat)
        stem = parts[0].strip()
        opts = {}
        for k in range(1, len(parts) - 1, 2): opts[int(parts[k])] = parts[k + 1].strip()
        if sorted(opts) != [1, 2, 3, 4]: raise SystemExit(f'第 {i+1} 題選項解析失敗：{flat[:80]}')
        # 去掉最後一個選項後頁尾雜訊
        opts[4] = re.split(r'(台灣金融研訓院|第 ?\d+ ?期信託業)', opts[4])[0].strip()
        qs.append({'no': i + 1, 'stem': stem, 'options': [opts[k] for k in range(1, 5)]})
    return qs

def parse_answers(text):
    law, prac = {}, {}
    for l in text.split('\n'):
        m = re.match(r'^(\d+) ([1-4](?:、[1-4])*)(?: ([1-4](?:、[1-4])*))?$', l.strip())
        if not m: continue
        n = int(m.group(1))
        if m.group(3): law[n] = m.group(2); prac[n] = m.group(3)
        else: prac[n] = m.group(2)
    return law, prac

period, f1, f2, f3, out = sys.argv[1:6]
law_ans, prac_ans = parse_answers(raw(f3))
res = {'period': period, 'law': parse_questions(raw(f1), 50), 'practice': parse_questions(raw(f2), 80)}
for key, ans in (('law', law_ans), ('practice', prac_ans)):
    for q in res[key]:
        a = ans.get(q['no'])
        if not a: raise SystemExit(f'{key} 第 {q["no"]} 題沒有答案')
        q['answer'] = a
json.dump(res, open(out, 'w'), ensure_ascii=False, indent=1)
print(period, len(res['law']), len(res['practice']), 'multi:', [(k, q['no'], q['answer']) for k in ('law', 'practice') for q in res[k] if '、' in q['answer']])
