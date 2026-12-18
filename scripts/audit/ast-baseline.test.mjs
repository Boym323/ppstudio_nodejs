import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import { cyclomaticComplexity } from './ast-method.mjs';

test('cyclomatic score counts ternary expressions and excludes nested functions', () => {
  const file = ts.createSourceFile('fixture.ts', 'function sample(a:boolean,b:boolean) { if (a) return b ? 1 : 2; const inner = () => a && b; return 0; }', ts.ScriptTarget.Latest, true);
  let outer;
  const find = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'sample') outer = node;
    ts.forEachChild(node, find);
  };
  find(file);
  assert.ok(outer);
  assert.equal(cyclomaticComplexity(outer), 3); // base + if + ternary; nested && is excluded
});

test('logical operators contribute separately to the enclosing function score', () => {
  const file = ts.createSourceFile('fixture.ts', 'const sample = (a:boolean,b:boolean) => a && b ? 1 : 0;', ts.ScriptTarget.Latest, true);
  let arrow;
  const find = (node) => { if (ts.isArrowFunction(node)) arrow = node; ts.forEachChild(node, find); };
  find(file);
  assert.equal(cyclomaticComplexity(arrow), 3); // base + && + ternary
});
