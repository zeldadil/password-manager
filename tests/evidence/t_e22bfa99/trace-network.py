import json, sys, glob
d = sys.argv[1]
for line in open(d + '/1-trace.network'):
    e = json.loads(line)
    s = e.get('snapshot', {})
    url = s.get('request', {}).get('url', '')
    if '/api/' in url or '/folders' in url or '/tags' in url or '/resources' in url:
        st = s.get('startedDateTime')
        t = s.get('time')
        mono = e.get('snapshot', {}).get('_monotonicTime')
        print(st, mono, round(t or 0), s.get('request', {}).get('method'), url, s.get('response', {}).get('status'))
