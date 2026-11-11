const fs = require('fs');
const data = JSON.parse(fs.readFileSync('figma_data/nodes.json', 'utf8'));

const summary = [];

function collectTexts(node, texts = []) {
  if (node.type === 'TEXT') {
    texts.push({
      text: node.characters,
      fontSize: node.style?.fontSize,
      fontName: node.style?.fontFamily,
      fontWeight: node.style?.fontWeight,
      color: node.fills?.[0]?.color
    });
  }
  if (node.children) {
    for (const child of node.children) {
      collectTexts(child, texts);
    }
  }
  return texts;
}

function collectColors(node, colors = new Set()) {
  if (node.fills && Array.isArray(node.fills)) {
    for (const fill of node.fills) {
      if (fill.type === 'SOLID' && fill.color) {
        const { r, g, b } = fill.color;
        const hex = '#' + [r, g, b].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
        colors.add(hex);
      }
    }
  }
  if (node.children) {
    for (const child of node.children) {
      collectColors(child, colors);
    }
  }
  return colors;
}

for (const [id, node] of Object.entries(data.nodes)) {
  const doc = node.document;
  const frameInfo = {
    id,
    name: doc.name,
    bounds: doc.absoluteBoundingBox,
    backgroundColor: doc.backgroundColor,
    children: (doc.children || []).map(c => ({
      id: c.id,
      name: c.name,
      type: c.type,
      bounds: c.absoluteBoundingBox,
      subChildren: (c.children || []).map(sc => ({
        id: sc.id,
        name: sc.name,
        type: sc.type,
        bounds: sc.absoluteBoundingBox
      }))
    })),
    textSamples: collectTexts(doc).slice(0, 30),
    colors: Array.from(collectColors(doc))
  };
  summary.push(frameInfo);
}

fs.writeFileSync('figma_data/summary.json', JSON.stringify(summary, null, 2));
console.log('Analyzed frames:', summary.length);
for (const f of summary) {
  console.log(`\nFrame [${f.id}] ${f.name} (${f.bounds?.width}x${f.bounds?.height})`);
  console.log('  Top components:');
  for (const c of f.children) {
    console.log(`    - ${c.name} [${c.type}] (${c.bounds?.width}x${c.bounds?.height})`);
  }
}
