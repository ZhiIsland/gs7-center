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
for page in docs + list(root/name for name in ('AGENTS.md','CONTEXT.md','README.md','COMPATIBILITY.md','CONTRIBUTING.md')):
    for link in re.findall(r'\]\(([^)]+)\)',page.read_text()):
        if link.startswith(('https://','http://','#')):
            continue
        target = (page.parent/link.split('#')[0]).resolve()
        assert target.is_relative_to(root) and target.exists(), (page,link)
for name,prefix,count in [('roadmap','P',11),('decisions','D',9),('pending-decisions','Q',9),('pending-manual-tests','M',12)]:
    items = re.findall(r'^\| ('+prefix+r'\d+)\b',(book/'planning'/(name+'.md')).read_text(),re.M)
    assert len(items)==len(set(items)) and len(items)>=count,(name,items)
print('PASS handbook links and records',len(docs),'pages')
