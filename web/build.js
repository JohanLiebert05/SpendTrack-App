// Bundles index.html + styles.css + statement-parser.js + app.js + editorial images into standalone spendtrack.html.
const fs = require('fs');
const path = require('path');

const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
let out = read('index.html')
  .replace('<link rel="stylesheet" href="styles.css">', () => '<style>\n' + read('styles.css') + '\n</style>')
  .replace('<script src="statement-parser.js"></script>', () => '<script>\n' + read('statement-parser.js') + '\n</script>')
  .replace('<script src="app.js"></script>', () => '<script>\n' + read('app.js') + '\n</script>');

// Inline assets/*.jpg as data URIs so spendtrack.html remains fully self-contained offline
out = out.replace(/src="(assets\/[^"]+\.jpg)"/g, (match, rel) => {
  const fp = path.join(__dirname, rel);
  if (!fs.existsSync(fp)) return match;
  const b64 = fs.readFileSync(fp).toString('base64');
  return `src="data:image/jpeg;base64,${b64}"`;
});

fs.writeFileSync(path.join(__dirname, 'spendtrack.html'), out);
console.log(`Bundled spendtrack.html (${Math.round(Buffer.byteLength(out, 'utf8') / 1024)} KB)`);
