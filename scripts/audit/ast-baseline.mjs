#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';

const root = process.cwd();
const includeExtensions = new Set(['.ts', '.tsx', '.mts']);
const excluded = /(?:^|\/)(?:__generated__|generated|\.next|node_modules)(?:\/|$)|^src\/test\//;
const testFile = /(?:\.test|\.spec|\.integration\.test)\.[^.]+$/i;
const files = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    const rel = path.relative(root, full).split(path.sep).join('/');
    if (excluded.test(rel)) continue;
    if (entry.isDirectory()) walk(full);
    else if (includeExtensions.has(path.extname(entry.name)) && !testFile.test(entry.name)) files.push(full);
  }
}

walk(path.join(root, 'src'));
const stats = [];
const components = [];
const diagnostics = [];
const functionKinds = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
]);
const decisions = new Set([
  ts.SyntaxKind.IfStatement,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.ForStatement,
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.ForOfStatement,
  ts.SyntaxKind.WhileStatement,
  ts.SyntaxKind.DoStatement,
  ts.SyntaxKind.CatchClause,
]);
const hookPattern = /^use[A-Z0-9]/;

for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  for (const diagnostic of sourceFile.parseDiagnostics) {
    diagnostics.push({ file: path.relative(root, file), message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ') });
  }
  const lineOffsets = [0];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) lineOffsets.push(i + 1);
  const lineAt = (position) => {
    let low = 0; let high = lineOffsets.length;
    while (low < high) { const mid = (low + high) >>> 1; if (lineOffsets[mid] <= position) low = mid + 1; else high = mid; }
    return low;
  };
  const visit = (node) => {
    if (functionKinds.has(node.kind) && node.body) {
      let complexity = 1;
      let hooks = Object.create(null);
      let hasJsx = false;
      const count = (child) => {
        if (child !== node && functionKinds.has(child.kind)) return;
        if (decisions.has(child.kind)) complexity++;
        if (child.kind === ts.SyntaxKind.CaseClause && child.expression) complexity++;
        if (child.kind === ts.SyntaxKind.BinaryExpression) {
          const operator = child.operatorToken.kind;
          if (operator === ts.SyntaxKind.AmpersandAmpersandToken
            || operator === ts.SyntaxKind.BarBarToken
            || operator === ts.SyntaxKind.QuestionQuestionToken) complexity++;
        }
        if ([ts.SyntaxKind.JsxElement, ts.SyntaxKind.JsxSelfClosingElement, ts.SyntaxKind.JsxFragment].includes(child.kind)) hasJsx = true;
        if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && hookPattern.test(child.expression.text)) {
          const name = child.expression.text;
          hooks[name] = (hooks[name] || 0) + 1;
        }
        ts.forEachChild(child, count);
      };
      count(node);
      const start = node.getStart(sourceFile);
      const end = node.end;
      let name = node.name?.getText(sourceFile);
      if (!name && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) name = node.parent.name.text;
      if (!name) name = '<anonymous>';
      const record = {
        file: path.relative(root, file).split(path.sep).join('/'),
        name,
        lineStart: lineAt(start),
        lineEnd: lineAt(end),
        physicalLines: lineAt(end) - lineAt(start) + 1,
        complexity,
      };
      stats.push(record);
      if (/^[A-Z]/.test(name) && hasJsx) components.push({ ...record, hooks });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

const output = {
  schemaVersion: 1,
  metadata: {
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    measuredAt: new Date().toISOString(),
    tool: `TypeScript ${ts.version} JavaScript compiler API`,
    configuration: 'scripts/audit/ast-baseline.mjs; source scope and complexity/hooks rules recorded below',
  },
  method: {
    parser: `TypeScript ${ts.version} createSourceFile`,
    scope: 'src/**/*.ts,tsx,mts excluding test/spec/integration.test files and generated directories',
    functionUnits: 'Each function-like declaration, expression, arrow, method, constructor, accessor; nested functions counted separately.',
    complexity: '1 + if/conditional/loop/catch + non-default case clauses + &&, ||, ??; switch itself and ternary are counted as stated; nested functions excluded from the parent score.',
    component: 'PascalCase function with JSX in its body; hook calls counted in that function body excluding nested function-like bodies.',
    hooks: 'All calls whose identifier matches /^use[A-Z0-9]/; not limited to React imports.',
    lines: 'Physical source lines including comments and whitespace, start-to-end inclusive.',
  },
  files: files.length,
  parseErrors: diagnostics,
  functionCount: stats.length,
  functions: stats.sort((a, b) => b.physicalLines - a.physicalLines || b.complexity - a.complexity).slice(0, 100),
  complexityOver10: stats.filter((item) => item.complexity > 10).length,
  complexityOver20: stats.filter((item) => item.complexity > 20).length,
  complexityOver50: stats.filter((item) => item.complexity > 50).length,
  functionsOver100Lines: stats.filter((item) => item.physicalLines > 100).length,
  components: components.sort((a, b) => b.physicalLines - a.physicalLines || b.complexity - a.complexity).slice(0, 50),
};
const destination = process.argv[2];
const json = JSON.stringify(output, null, 2) + '\n';
if (destination) fs.writeFileSync(destination, json);
else process.stdout.write(json);
