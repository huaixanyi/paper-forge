const fs = require('fs');
const data = JSON.parse(fs.readFileSync('figma_data/nodes.json', 'utf8'));

for (const [id, node] of Object.entries(data.nodes)) {
  const doc = node.document;
  const safeName = doc.name.replace(/[^\w\u4e00-\u9fa5]/g, '_');
  
  function dumpTree(n, depth = 0) {
    const item = {
      name: n.name,
      type: n.type,
      bounds: n.absoluteBoundingBox,
      fills: n.fills?.map(f => ({ type: f.type, color: f.color, opacity: f.opacity })),
      strokes: n.strokes?.map(s => ({ type: s.type, color: s.color })),
      characters: n.characters,
      style: n.style ? {
        fontFamily: n.style.fontFamily,
        fontWeight: n.style.fontWeight,
        fontSize: n.style.fontSize,
        textAlignHorizontal: n.style.textAlignHorizontal,
        lineHeightPx: n.style.lineHeightPx,
        letterSpacing: n.style.letterSpacing
      } : undefined,
      children: n.children ? n.children.map(c => dumpTree(c, depth + 1)) : undefined
    };
    return item;
  }

  const dumped = dumpTree(doc);
  fs.writeFileSync(`figma_data/${safeName}.json`, JSON.stringify(dumped, null, 2));
  console.log(`Saved figma_data/${safeName}.json`);
}
