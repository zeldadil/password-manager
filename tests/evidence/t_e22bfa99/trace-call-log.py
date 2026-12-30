import json, sys
d = sys.argv[1]
lo, hi = float(sys.argv[2]), float(sys.argv[3])
ids = set()
for line in open(d + '/1-trace.trace'):
    e = json.loads(line)
    ty = e.get('type')
    if ty == 'before' and lo <= e.get('startTime', 0) <= hi:
        ids.add(e['callId'])
        print('BEFORE', round(e['startTime'], 1), e['callId'], e.get('method'), json.dumps(e.get('params', {}))[:120])
    elif ty == 'log' and e.get('callId') in ids:
        print('   LOG', round(e.get('time', 0), 1), e.get('message', '')[:300])
    elif ty == 'after' and e.get('callId') in ids:
        print('  AFTER', round(e.get('endTime', 0), 1), json.dumps(e.get('result'))[:300])
