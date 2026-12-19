"""Check local handbook links, page registration and planning records."""
from pathlib import Path
import re

root = Path(__file__).resolve().parents[1]
book = root / 'handbook'
index = (book/'README.md').read_text()
docs = list(book.rglob('*.md'))
for page in docs:
    if page != book/'README.md':
        assert f'({page.relative_to(book)})' in index, page
for page in docs + list(root/name for name in ('AGENTS.md','CONTEXT.md','README.md','COMPATIBILITY.md','CONTRIBUTING.md','SECURITY.md','CODE_OF_CONDUCT.md','DISCLAIMER.md','NOTICE.md','PLUGIN_POLICY.md','ROADMAP.md')):
    for link in re.findall(r'\]\(([^)]+)\)',page.read_text()):
        if link.startswith(('https://','http://','#')):
            continue
        target = (page.parent/link.split('#')[0]).resolve()
        assert target.is_relative_to(root) and target.exists(), (page,link)
for name,prefix,count in [('roadmap','P',11),('decisions','D',10),('pending-decisions','Q',10),('pending-manual-tests','M',12)]:
    items = re.findall(r'^\| ('+prefix+r'\d+)(?= )',(book/'planning'/(name+'.md')).read_text(),re.M)
    assert len(items)==len(set(items)) and len(items)>=count,(name,items)
phase = re.compile(r'当前阶段 · (P[0-9]+)')
current = phase.search((root/'ROADMAP.md').read_text()).group(1)
engineering = (book/'planning/roadmap.md').read_text()
assert f'| {current} ' in engineering
assert phase.search(engineering).group(1) == current
tasks = re.findall(r'^\| (P[0-9]+-[0-9]+) ',engineering,re.M)
assert len(tasks)==len(set(tasks)) and any(item.startswith(current+'-') for item in tasks)
assert (root/'LICENSE').is_file()
print('PASS handbook links and records',len(docs),'pages')
