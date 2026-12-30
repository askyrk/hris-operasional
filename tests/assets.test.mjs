import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const pages = {
  index: ['config', 'js/storage-helper', 'emp'],
  admin: ['js/admin-sso', 'config', 'js/storage-helper', 'js/hr-ui', 'hr', 'js/hr-dashboard',
    'js/hr-settings', 'js/quick-eval-indicators', 'js/hr-quick-eval', 'js/hr-eval'],
  monitor: ['config', 'js/monitor'],
  eval: ['config', 'js/storage-helper', 'js/eval'],
  'quick-eval': ['config', 'js/quick-eval-indicators', 'js/quick-eval'],
  saran: ['config', 'js/storage-helper', 'js/saran']
};

test('local scripts keep the zero-build load order, one version and no orphaned assets', () => {
  const version = '?v=20261231-3';
  const used = new Set();
  for (const [page, scripts] of Object.entries(pages)) {
    const html = source(page + '.html');
    const urls = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)]
      .map(m => m[1]).filter(url => !url.startsWith('https://'));
    assert.deepEqual(urls, scripts.map(name => '/' + name + '.js' + version), page);
    for (const url of urls) used.add(url.split('?')[0].slice(1));
  }
  const files = ['config.js', 'emp.js', 'hr.js', ...readdirSync(new URL('../js/', import.meta.url))
    .filter(name => name.endsWith('.js')).map(name => 'js/' + name)];
  for (const file of files) {
    for (const [, url] of source(file).matchAll(/["'`](\/?(?:js\/)?[\w.-]+\.js(?:\?[^"'`]*)?)["'`]/g)) {
      assert.ok(url.endsWith(version), file + ' loads ' + url);
      used.add(url.split('?')[0].replace(/^\//, ''));
    }
  }
  assert.match(source('emp.js'), /script\.src\s*=\s*'\/js\/emp-eval\.js\?v=20261231-3'/);
  assert.deepEqual([...used].sort(), files.sort());
});
