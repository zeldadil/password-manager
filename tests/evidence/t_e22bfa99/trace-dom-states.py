"""Rebuild Playwright DOM snapshots (subtree references) and report the page state
at each snapshot in a time window: h1 text, whether the resource form is mounted,
loading hints, and the document height measured nowhere (DOM only)."""
import json, sys
d = sys.argv[1]
lo, hi = float(sys.argv[2]), float(sys.argv[3])
snaps = []  # per frame list
for line in open(d + '/1-trace.trace'):
    e = json.loads(line)
    if e.get('type') == 'frame-snapshot':
        snaps.append(e['snapshot'])
byframe = {}
for s in snaps:
    byframe.setdefault(s['frameId'], []).append(s)

def is_ref(n):
    return isinstance(n, list) and len(n) > 0 and isinstance(n[0], list)

def nodes_of(s):
    if '_nodes' not in s:
        out = []
        def v(n):
            if isinstance(n, str):
                out.append(n)
            elif isinstance(n, list) and not is_ref(n):
                for c in n[2:]:
                    v(c)
                out.append(n)
        v(s['html'])
        s['_nodes'] = out
    return s['_nodes']

def resolve(lst, idx, n):
    if is_ref(n):
        ri = idx - n[0][0]
        nodes = nodes_of(lst[ri])
        return resolve(lst, ri, nodes[n[0][1]])
    if isinstance(n, str):
        return n
    return [n[0], n[1]] + [resolve(lst, idx, c) for c in n[2:]]

def text(n):
    if isinstance(n, str):
        return n
    return ''.join(text(c) for c in n[2:])

def find(n, pred, acc):
    if isinstance(n, list):
        if pred(n):
            acc.append(n)
        for c in n[2:]:
            find(c, pred, acc)
    return acc

for fid, lst in byframe.items():
    for i, s in enumerate(lst):
        ts = s.get('timestamp', 0)
        if not (lo <= ts <= hi):
            continue
        tree = resolve(lst, i, s['html'])
        h1 = [text(x).strip() for x in find(tree, lambda n: str(n[0]).upper() == 'H1', [])]
        form = find(tree, lambda n: isinstance(n[1], dict) and 'resource-form' == n[1].get('class', ''), [])
        rows = find(tree, lambda n: str(n[0]).upper() == 'TR', [])
        full = text(tree)
        print(round(ts, 1), s.get('callId'), s.get('snapshotName'), 'h1=', h1, 'form=', len(form), 'tr=', len(rows),
              'loadingFolders' if 'Loading folders' in full else '', 'loadingTags' if 'Loading tags' in full else '')
