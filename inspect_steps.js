const fs = require('fs');

function inspectFrame(fileName) {
  const content = JSON.parse(fs.readFileSync(`figma_data/${fileName}.json`, 'utf8'));
  console.log('======================================================');
  console.log(`FRAME: ${content.name}`);
  
  // Find all texts with coordinates
  const items = [];
  function walk(n) {
    if (n.characters) {
      items.push({
        name: n.name,
        text: n.characters.trim().replace(/\s+/g, ' '),
        box: n.bounds,
        size: n.style?.fontSize,
        weight: n.style?.fontWeight
      });
    }
    if (n.children) n.children.forEach(walk);
  }
  walk(content);

  // Group by rough regions (Top header y < 100, Left x < 350, Right x > 1250, Center in-between)
  // Note: figma coordinates have an offset based on frame bounds
  const frameY = content.bounds?.y || 0;
  const frameX = content.bounds?.x || 0;
  
  const header = items.filter(i => (i.box.y - frameY) < 80);
  const left = items.filter(i => (i.box.y - frameY) >= 80 && (i.box.x - frameX) < 320);
  const right = items.filter(i => (i.box.y - frameY) >= 80 && (i.box.x - frameX) >= 1260);
  const center = items.filter(i => (i.box.y - frameY) >= 80 && (i.box.x - frameX) >= 320 && (i.box.x - frameX) < 1260);

  console.log('--- HEADER ---');
  header.forEach(h => console.log(`  [${h.size}px] ${h.text}`));

  console.log('--- LEFT SIDEBAR ---');
  left.forEach(h => console.log(`  [${h.size}px] ${h.text}`));

  console.log('--- RIGHT PANEL ---');
  right.forEach(h => console.log(`  [${h.size}px] ${h.text}`));

  console.log('--- CENTER / WORKSPACE ---');
  center.forEach(h => console.log(`  [${h.size}px] ${h.text}`));
}

inspectFrame('WORKSPACE___01_模型导入与预处理');
inspectFrame('WORKSPACE___02_双向联动与切缝编辑');
inspectFrame('WORKSPACE___03_质量检测与修复');
inspectFrame('WORKSPACE___04_纸张排版___尺寸与预检');
inspectFrame('WORKSPACE___05_材质与纹理编辑');
inspectFrame('WORKSPACE___06_拼装说明与版本管理');
