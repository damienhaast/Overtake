# Splitst de geometrie van een .gltf over meerdere .bin-bestanden die elk onder een limiet blijven
# (Cloudflare Pages: max 25 MiB per bestand). Gebruik: python3 tools/gltf/split-buffer.py <model.gltf> [MB]
import json, os, sys
path = sys.argv[1]; limit = int(float(sys.argv[2] if len(sys.argv) > 2 else 20) * 1024 * 1024)
d = os.path.dirname(path); base = os.path.splitext(os.path.basename(path))[0]
g = json.load(open(path))
bufs = [open(os.path.join(d, b['uri']), 'rb').read() for b in g['buffers']]
views = [bufs[v['buffer']][v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']] for v in g['bufferViews']]
parts = [bytearray()]
for v, data in zip(g['bufferViews'], views):
    if len(parts[-1]) and len(parts[-1]) + len(data) > limit: parts.append(bytearray())
    p = parts[-1]
    while len(p) % 4: p.append(0)
    v['buffer'] = len(parts) - 1; v['byteOffset'] = len(p); p.extend(data)
for f in {b['uri'] for b in g['buffers']}: os.remove(os.path.join(d, f))
g['buffers'] = []
for i, p in enumerate(parts):
    name = f'{base}.bin' if i == 0 else f'{base}-{i + 1}.bin'
    open(os.path.join(d, name), 'wb').write(p); g['buffers'].append({'uri': name, 'byteLength': len(p)})
    print(name, f'{len(p) / 1e6:.1f} MB')
json.dump(g, open(path, 'w'), separators=(',', ':'))
