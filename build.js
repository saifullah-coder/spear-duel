'use strict';
// Minifies the inline CSS and JavaScript of src/index.html and writes public/index.html.
// Usage: npm run build   (the repository already contains a built public/index.html)
const fs = require('fs');
const esbuild = require('esbuild');
const src = fs.readFileSync('src/index.html', 'utf8');
const out = src
  .replace(/<style>([\s\S]*?)<\/style>/g, (m, css) => '<style>' + esbuild.transformSync(css, { loader: 'css', minify: true }).code.trim() + '</style>')
  .replace(/<script>([\s\S]*?)<\/script>/g, (m, js) => '<script>' + esbuild.transformSync(js, { minify: true, target: 'es2018' }).code.trim() + '</script>');
fs.writeFileSync('public/index.html', out);
console.log('public/index.html: ' + src.length + ' -> ' + out.length + ' bytes');
