// Bundles index.html + styles.css + app.js into spendtrack.html.  Run: node build.js
const fs = require('fs');
const read = f => fs.readFileSync(__dirname + '/' + f, 'utf8');
const out = read('index.html')
  .replace('<link rel="stylesheet" href="styles.css">', () => '<style>\n' + read('styles.css') + '</style>')
  .replace('<script src="app.js"></script>', () => '<script>\n' + read('app.js') + '\n</script>');
fs.writeFileSync(__dirname + '/spendtrack.html', out);
