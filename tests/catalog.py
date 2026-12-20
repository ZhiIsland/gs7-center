import gzip, json, re, sys, zlib
from pathlib import Path
root = Path(__file__).resolve().parents[1] / 'docs'
sys.dont_write_bytecode = True
sys.path.insert(0, str(root.parent/'tools'))
import plugin_sdk as sdk
assert not (root/'panels').is_symlink()
catalog = (root/'catalog.json').read_bytes()
assert len(catalog) <= 65536
data = json.loads(catalog)
assert set(data)=={'schema','plugins'} and data['schema']==1
items = data['plugins']
assert isinstance(items,list) and 0 < len(items) <= 100
ids = {'monitor','subnet','storage','accel','tools','memcheck','uptime'}
files = set()
for item in items:
    assert set(item)=={'id','name','version','description','metrics'}
    key = item['id']
    assert re.fullmatch('[a-z][a-z0-9-]{1,30}',key) and key not in ids
    ids.add(key)
    for field,limit in [('name',32),('description',160)]:
        assert item[field].strip() and len(item[field].encode('utf-16-le')) <= 2*limit
    assert re.fullmatch(r'[0-9]{1,4}(\.[0-9]{1,4}){1,2}',item['version'])
    metrics = item['metrics']
    assert isinstance(metrics,list) and 0<len(metrics)==len(set(metrics)) and set(metrics)<={'cpu','ram','free'}
    path = root/'panels'/(key+'.json')
    files.add(path)
    assert path.is_file() and not path.is_symlink() and path.stat().st_size<=4096
    assert json.loads(path.read_bytes())=={k:v for k,v in item.items() if k!='description'}
    archive = path.with_suffix('.tar.gz')
    assert archive.is_file() and not archive.is_symlink() and archive.stat().st_size<=4096
    raw = archive.read_bytes()
    assert raw[:8] == bytes.fromhex('1f8b080000000000')
    decoder = zlib.decompressobj(31)
    tar = decoder.decompress(raw, 10241)
    assert decoder.eof and not decoder.unused_data and len(tar)==10240
    assert tar == gzip.decompress(sdk.pack_panel(path.read_bytes()))
assert files | {p.with_suffix('.tar.gz') for p in files} == set((root/'panels').iterdir())
print('PASS catalog and',len(files),'offline panels in JSON and USTAR')

# Keep the old panel catalog independent of the public download restrictions.
from datetime import datetime, timezone
profile = root / 'compatibility.json'
assert profile.is_file() and not profile.is_symlink() and profile.stat().st_size <= 4096
policy = json.loads(profile.read_bytes())
assert set(policy) == {'schema', 'expires', 'target', 'listed'} and type(policy['schema']) is int
assert policy['schema'] == 1
assert policy['target'] == {'model':'GS7', 'architecture':'arm64',
                            'firmware':'3.0.0.6.102_58624', 'center':'0.1.0-dev'}
expires = datetime.strptime(policy['expires'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
assert expires > datetime.now(timezone.utc), 'Review compatibility before renewing the market'
reviewed = {'memcheck': {'1.0', '1.1'}, 'uptime': {'1.0', '1.1'}, 'ddns-go': {'6.18.2'},
            'cpu-pulse': {'1.0'}, 'ram-balance': {'1.0'}, 'system-pair': {'1.0'}}
assert isinstance(policy['listed'], dict)
for name, versions in policy['listed'].items():
    assert name in reviewed and isinstance(versions, list)
    assert len(versions) == len(set(versions)) and set(versions) <= reviewed[name]
for panel in items:
    assert panel['version'] in reviewed[panel['id']]
print('PASS GS7 static market profile and reviewed release subset')
