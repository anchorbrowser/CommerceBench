import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadShopper } from '../src/tasks.ts';

const root = path.resolve(import.meta.dirname, '..');

test('a shopper folder replaces only the regions it holds a file for', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shoppers-'));
  try {
    const own = { ...loadShopper('us', undefined, root), phone: '+15550100000' };
    fs.writeFileSync(path.join(dir, 'us.json'), JSON.stringify(own));
    assert.deepEqual(loadShopper('us', dir, root), own);
    assert.deepEqual(loadShopper('uk', dir, root), loadShopper('uk', undefined, root));
    assert.throws(() => loadShopper('fr', dir, root), /No shopper file for region "fr"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a shopper file replaces the shopper for every region', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shoppers-'));
  try {
    const file = path.join(dir, 'anyone.json');
    const own = { ...loadShopper('uk', undefined, root), phone: '+15550100001' };
    fs.writeFileSync(file, JSON.stringify(own));
    assert.deepEqual(loadShopper('us', file, root), own);
    assert.deepEqual(loadShopper('uk', file, root), own);
    assert.throws(() => loadShopper('us', path.join(dir, 'missing.json'), root), /No shopper file/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
