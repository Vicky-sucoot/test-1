#!/usr/bin/env python3
"""解析考選部國家考試試題 PDF 的測驗題部分（pdftotext -raw），選項符號為私用區字元 U+E18C–U+E18F（A–D）。
用法：python3 -I tools/parse-moex-pdf.py <試題.pdf> <答案.pdf> [更正答案.pdf] > out.json"""
import json, re, subprocess, sys

def raw(p, mode='-raw'):
    return subprocess.run(['pdftotext', mode, p, '-'], capture_output=True, text=True, check=True).stdout

MARK = {'': 0, '': 1, '': 2, '': 3}

def questions(text):
    body = text[text.index('乙、'):]
    lines = []
    for l in body.split('\n'):
        l = l.strip()
        if not l or re.match(r'^(代號|頁次|\d{4,5}$|：$)', l) or l.startswith('乙、') or '單一選擇題' in l or '每題1.25' in l or '不予計分' in l:
            continue
        lines.append(l)
    joined = '\n'.join(lines)
    out, pos = [], 0
    starts = []
    n = 1
    while True:
        m = re.compile(r'(?m)^' + str(n) + r' ').search(joined, pos)
        if not m: break
        starts.append(m.start()); pos = m.end(); n += 1
    starts.append(len(joined))
    for i in range(len(starts) - 1):
        chunk = joined[starts[i]:starts[i + 1]]
        chunk = re.sub(r'^\d+ ', '', chunk, count=1)
        parts = re.split('([-])', chunk)
        stem = re.sub(r'\s*\n\s*', '', parts[0]).strip()
        opts = {}
        for k in range(1, len(parts) - 1, 2):
            opts[MARK[parts[k]]] = re.sub(r'\s*\n\s*', '', parts[k + 1]).strip()
        if sorted(opts) != [0, 1, 2, 3]: raise SystemExit(f'第{i+1}題選項解析失敗：{chunk[:100]!r}')
        clean = lambda x: re.sub(r'\d+[－-]\d+$', '', x).strip()  # 去除黏在行尾的頁次（如 6－2）
        out.append({'no': i + 1, 'stem': clean(stem), 'options': [clean(opts[k]) for k in range(4)]})
    return out

def answers(text):
    ans = []
    for m in re.finditer(r'答案[ \t]+([A-D#](?:[ \t]+[A-D#])*)', text):
        ans += m.group(1).split()
    note = re.search(r'備\s*註：\s*(.*)', text)
    return ans, (note.group(1).strip() if note else '')

qs = questions(raw(sys.argv[1]))
ans, _ = answers(raw(sys.argv[2], '-layout'))
note = ''
if len(sys.argv) > 3:
    ans2, note = answers(raw(sys.argv[3], '-layout'))
    for i, a in enumerate(ans2):
        if a != '#': ans[i] = a
        else: ans[i] = '#'
    # 依備註更正：「第27題答Ｃ給分，第39題答Ｂ或Ｄ者均給分」
    full = note.translate(str.maketrans('ＡＢＣＤ', 'ABCD'))
    # 「第18題答Ｂ或Ｃ或BC者均給分」：拆成不重複的字母；「第22題一律給分」：四個選項皆給分
    for no, opts in re.findall(r'第(\d+)題答([A-D]+(?:或[A-D]+)*)', full):
        letters = []
        for tok in opts.split('或'):
            for ch in tok:
                if ch not in letters: letters.append(ch)
        ans[int(no) - 1] = '、'.join(letters)
    for no in re.findall(r'第(\d+)題一律給分', full):
        ans[int(no) - 1] = 'A、B、C、D'
if len(ans) != len(qs): raise SystemExit(f'題數 {len(qs)} 與答案數 {len(ans)} 不符')
for q, a in zip(qs, ans):
    if '#' in a: raise SystemExit(f'第{q["no"]}題更正答案未解析')
    q['answer'] = a
json.dump({'questions': qs, 'correctionNote': note}, sys.stdout, ensure_ascii=False, indent=1)
