// QA t_9bf1a659: retainer chains of the string(s) whose name contains a marker, in a V8 .heapsnapshot.
// usage: node retainers.mjs <file.heapsnapshot> <marker>
// Prints, for each matching node, the shortest retainer path towards a GC root (BFS over reverse edges),
// with node type/name (names cut to 80 chars, the marker and what follows it masked).
import { readFileSync } from 'node:fs';

const [file, marker] = process.argv.slice(2);
const snap = JSON.parse(readFileSync(file, 'utf8'));
const m = snap.snapshot.meta;
const NF = m.node_fields.length;
const EF = m.edge_fields.length;
const nTypes = m.node_fields.indexOf('type');
const nName = m.node_fields.indexOf('name');
const nEdgeCount = m.node_fields.indexOf('edge_count');
const nId = m.node_fields.indexOf('id');
const eType = m.edge_fields.indexOf('type');
const eName = m.edge_fields.indexOf('name_or_index');
const eTo = m.edge_fields.indexOf('to_node');
const nodeTypeNames = m.node_types[nTypes];
const edgeTypeNames = m.edge_types[eType];
const { nodes, edges, strings } = snap;
const nodeCount = nodes.length / NF;

const firstEdge = new Uint32Array(nodeCount + 1);
for (let i = 0, e = 0; i < nodeCount; i++) {
  firstEdge[i] = e;
  e += nodes[i * NF + nEdgeCount] * EF;
  firstEdge[i + 1] = e;
}
// reverse edges
const revCount = new Uint32Array(nodeCount);
for (let e = 0; e < edges.length; e += EF) revCount[edges[e + eTo] / NF]++;
const revStart = new Uint32Array(nodeCount + 1);
for (let i = 0; i < nodeCount; i++) revStart[i + 1] = revStart[i] + revCount[i];
const revFrom = new Uint32Array(revStart[nodeCount]);
const revEdge = new Uint32Array(revStart[nodeCount]);
const fill = revStart.slice(0, nodeCount);
for (let i = 0; i < nodeCount; i++) {
  for (let e = firstEdge[i]; e < firstEdge[i + 1]; e += EF) {
    const to = edges[e + eTo] / NF;
    revFrom[fill[to]] = i;
    revEdge[fill[to]] = e;
    fill[to]++;
  }
}
const mask = (s) => {
  const k = s.indexOf(marker);
  const t = k >= 0 ? s.slice(0, k) + '<MARKER…>' : s;
  return t.length > 80 ? t.slice(0, 80) + '…' : t;
};
const label = (i) => `${nodeTypeNames[nodes[i * NF + nTypes]]}:${mask(String(strings[nodes[i * NF + nName]])).replace(/\n/g, '\\n').replace(/:\/\//g, ' (scheme) ')} #${nodes[i * NF + nId]}`;
const edgeLabel = (e) => {
  const t = edgeTypeNames[edges[e + eType]];
  const n = edges[e + eName];
  return `${t}[${t === 'element' || t === 'hidden' ? n : String(strings[n]).slice(0, 40)}]`;
};

const targets = [];
for (let i = 0; i < nodeCount; i++) if (String(strings[nodes[i * NF + nName]]).includes(marker)) targets.push(i);
console.log(`nodes=${nodeCount} targets-with-marker=${targets.length}`);
for (const t of targets.slice(0, 5)) {
  console.log(`\nTARGET ${label(t)} (self_size field omitted)`);
  // BFS toward roots (node 0 = synthetic root)
  const prev = new Int32Array(nodeCount).fill(-1);
  const prevE = new Int32Array(nodeCount).fill(-1);
  const q = [t];
  prev[t] = t;
  let found = -1;
  while (q.length) {
    const x = q.shift();
    if (x === 0) { found = x; break; }
    for (let r = revStart[x]; r < revStart[x + 1]; r++) {
      const from = revFrom[r];
      const et = edgeTypeNames[edges[revEdge[r] + eType]];
      if (et === 'weak') continue;
      if (prev[from] !== -1) continue;
      prev[from] = x;
      prevE[from] = revEdge[r];
      q.push(from);
    }
  }
  if (found < 0) { console.log('  no strong path to the root'); continue; }
  const chain = [];
  for (let x = found; x !== t; x = prev[x]) chain.push(`${label(x)} --${edgeLabel(prevE[x])}-->`);
  chain.push(label(t));
  console.log(chain.slice(-14).map((c) => '  ' + c).join('\n'));
  // direct retainers of the target
  const direct = [];
  for (let r = revStart[t]; r < revStart[t + 1]; r++) direct.push(`${label(revFrom[r])} via ${edgeLabel(revEdge[r])}`);
  console.log(`  direct retainers (${direct.length}): ${direct.slice(0, 8).join(' | ')}`);
}
