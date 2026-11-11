const fs = require('fs');

const data = JSON.parse(fs.readFileSync('figma_data/nodes.json', 'utf8'));

const colorFreq = {};

function countColor(c) {
  if (!c) return;
  const hex = '#' + [c.r, c.g, c.b].map(x => Math.round((x || 0) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
  colorFreq[hex] = (colorFreq[hex] || 0) + 1;
}

function walk(n) {
  if (n.fills) {
    for (const f of n.fills) {
      if (f.type === 'SOLID') countColor(f.color);
    }
  }
  if (n.strokes) {
    for (const s of n.strokes) {
      if (s.type === 'SOLID') countColor(s.color);
    }
  }
  if (n.children) n.children.forEach(walk);
}

for (const [id, node] of Object.entries(data.nodes)) {
  walk(node.document);
}

console.log('Top colors used in Figma:');
const sorted = Object.entries(colorFreq).sort((a, b) => b[1] - a[1]);
sorted.slice(0, 30).forEach(([hex, count]) => {
  console.log(`  ${hex}: ${count} times`);
});
