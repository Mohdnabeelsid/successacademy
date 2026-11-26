import fs from 'fs';

let html = fs.readFileSync('index.html', 'utf8');

html = html.replaceAll('style="text-align:center; margin-top:40px;"', 'class="text-center mt-40"');

fs.writeFileSync('index.html', html, 'utf8');
console.log('Final inline style cleared.');
