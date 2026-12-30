import json, sys, base64
rep = json.load(open(sys.argv[1]))
def walk(suite):
    for s in suite.get('suites', []):
        yield from walk(s)
    for sp in suite.get('specs', []):
        for t in sp.get('tests', []):
            for r in t.get('results', []):
                for a in r.get('attachments', []):
                    if a.get('name') == 'a11y-routes.json' and a.get('body'):
                        yield sp['title'], t.get('projectName'), r.get('retry'), json.loads(base64.b64decode(a['body']))
for title, proj, retry, recs in walk({'suites': rep['suites']}):
    for r in recs:
        if r['route'] == '/resources/new':
            print(proj, 'retry', retry, r['theme'], r['state'], 'vh=', r['viewportHeight'], 'inc=', r['incompleteIds'])
