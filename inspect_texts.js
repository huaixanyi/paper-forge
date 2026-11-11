const fs = require('fs');
const path = require('path');

const files = fs.readdirSync('figma_data').filter(f => f.startsWith('WORKSPACE') || f.startsWith('00'));

for (const file of files) {
  if (!file.endsWith('.json')) continue;
  const content = JSON.parse(fs.readFileSync(path.join('figma_data', file), 'utf8'));
  console.log('==============================================');
  console.log(`FILE: ${file} | Title: ${content.name} | Bounds: ${content.bounds?.width}x${content.bounds?.height}`);
  
  // Extract text nodes with their hierarchy
  const texts = [];
  function extract(node, path = '') {
    const curPath = path ? `${path} > ${node.name}` : node.name;
    if (node.characters) {
      texts.push({
        text: node.characters.trim().replace(/\n/g, ' \\n '),
        path: curPath,
        size: node.style?.fontSize,
        bounds: node.bounds
      });
    }
    if (node.children) {
      for (const c of node.children) extract(c, curPath);
    }
  }
  extract(content);
  console.log(`Found ${texts.length} text elements. Sample texts:`);
  texts.slice(0, 18).forEach(t => {
    console.log(`  [${t.size}px] "${t.text}"`);
  });
}
