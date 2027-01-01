// jsdom 26 asks for parse5 7 and loads it with require(); package.json overrides it with the
// ESM-only parse5 8. This fails if that combination stops loading or parsing.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

describe('jsdom with the parse5 override', () => {
  it('uses parse5 8 or later', () => {
    // Resolved from jsdom, so a nested older copy under jsdom would be caught.
    const entry = require.resolve('parse5', { paths: [dirname(require.resolve('jsdom'))] });
    const root = entry.slice(0, entry.lastIndexOf('parse5') + 'parse5'.length);
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(Number(manifest.version.split('.')[0])).toBeGreaterThanOrEqual(8);
  });

  it('parses a document, repairing unclosed tags and decoding entities', () => {
    const doc = new DOMParser().parseFromString(
      '<title>A &amp; B</title><ul><li>One<li>Two &eacute;</ul><table><tr><td>x</table>',
      'text/html',
    );
    expect(doc.title).toBe('A & B');
    expect([...doc.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['One', 'Two é']);
    expect(doc.querySelector('table > tbody > tr > td')?.textContent).toBe('x');
  });

  it('parses and serialises a fragment', () => {
    const host = document.createElement('div');
    host.innerHTML = '<p class=a>1 &lt; 2<p>next<template><b>t</b></template>';
    expect(host.innerHTML).toBe(
      '<p class="a">1 &lt; 2</p><p>next<template><b>t</b></template></p>',
    );
    expect(host.querySelector('template')?.content.querySelector('b')?.textContent).toBe('t');
  });
});
