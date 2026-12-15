import test from 'node:test';
import assert from 'node:assert/strict';
import { clampImageTransform } from '../src/lib/imageTransform.js';

test('panning cannot move a zoomed photo completely out of view', () => {
  assert.deepEqual(clampImageTransform({ scale: 2, x: 10000, y: -10000 },
    { width: 800, height: 600 }, { width: 800, height: 450 }), { scale: 2, x: 400, y: -150 });
});
test('zooming out or resizing recenters axes that fit again', () => {
  assert.deepEqual(clampImageTransform({ scale: 1.5, x: 300, y: 200 },
    { width: 1000, height: 600 }, { width: 500, height: 400 }), { scale: 1.5, x: 0, y: 0 });
  assert.deepEqual(clampImageTransform({ scale: 1, x: 20, y: 20 },
    { width: 800, height: 600 }, { width: 800, height: 450 }), { scale: 1, x: 0, y: 0 });
});
test('invalid gesture coordinates never poison the transform', () => {
  assert.deepEqual(clampImageTransform({ scale: NaN, x: Infinity, y: NaN },
    { width: 800, height: 600 }, { width: 800, height: 450 }), { scale: 1, x: 0, y: 0 });
});
