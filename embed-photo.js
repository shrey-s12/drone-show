// Turns a photo into photo.js, so index.html works by double-clicking it.
// Usage: node embed-photo.js [photo file]     (default: Shrey.png)
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');

const input = path.resolve(process.argv[2] || path.join(__dirname, 'Shrey.png'));
const types = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
let mime = types[path.extname(input).toLowerCase()];
if (!mime) { console.error('Please use a PNG, JPEG or WebP photo.'); process.exit(1); }
let bytes = fs.readFileSync(input);

// On a Mac, shrink opaque photos to a compact JPEG. Transparent ones stay as they are (JPEG has no transparency).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drone-'));
try {
  if (/hasAlpha: no/.test(execFileSync('sips', ['-g', 'hasAlpha', input]).toString())) {
    const out = path.join(dir, 'photo.jpg');
    execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '90', input, '--out', out], { stdio: 'ignore' });
    bytes = fs.readFileSync(out);
    mime = 'image/jpeg';
  }
} catch (e) { /* no sips on this computer: embed the original file */ }
fs.rmSync(dir, { recursive: true, force: true });

fs.writeFileSync(path.join(__dirname, 'photo.js'), `window.PHOTO_SRC = "data:${mime};base64,${bytes.toString('base64')}";\n`);
console.log(`photo.js written (${Math.round(bytes.length / 1024)} KB photo)`);
