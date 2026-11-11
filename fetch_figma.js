const fs = require('fs');
const https = require('https');
const path = require('path');

const env = fs.readFileSync('.env', 'utf8');
const token = env.match(/FIGMA_TOKEN=(.*)/)?.[1]?.trim();
const fileKey = 'MuEDpT3CiYXiGc9AKLBPgJ';

function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'X-Figma-Token': token } }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch(e) { reject(new Error('Status: ' + res.statusCode + ' ' + data.slice(0, 300))); }
      });
    }).on('error', reject);
  });
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', reject);
  });
}

async function main() {
  if (!fs.existsSync('figma_data')) fs.mkdirSync('figma_data');
  if (!fs.existsSync('figma_data/images')) fs.mkdirSync('figma_data/images');

  const meta = JSON.parse(fs.readFileSync('figma_meta.json', 'utf8'));
  const frames = meta.pages[0].children;
  const ids = frames.map(f => f.id).join(',');

  console.log('Fetching nodes details for ids:', ids);
  const nodesData = await get(`https://api.figma.com/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(ids)}`);
  fs.writeFileSync('figma_data/nodes.json', JSON.stringify(nodesData, null, 2));
  console.log('Saved figma_data/nodes.json');

  console.log('Requesting export images...');
  const imgRes = await get(`https://api.figma.com/v1/images/${fileKey}?ids=${encodeURIComponent(ids)}&format=png&scale=1`);
  console.log('Image URLs received:', Object.keys(imgRes.images || {}).length);
  
  for (const frame of frames) {
    const imgUrl = imgRes.images[frame.id];
    if (imgUrl) {
      const safeName = frame.name.replace(/[^\w\u4e00-\u9fa5]/g, '_');
      const filename = path.join('figma_data', 'images', `${safeName}.png`);
      console.log(`Downloading ${frame.name} -> ${filename}`);
      await download(imgUrl, filename);
    }
  }
  console.log('All frames downloaded successfully!');
}

main().catch(console.error);
