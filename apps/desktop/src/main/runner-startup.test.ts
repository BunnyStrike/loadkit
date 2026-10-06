// @vitest-environment node
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('keeps runner creation and awaited migration within the Electron singleton ready gate before install IPC exposure', () => {
  const source = ts.createSourceFile('index.ts', readFileSync(new URL('./index.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => { if (ts.isCallExpression(node)) calls.push(node); ts.forEachChild(node, visit); }; visit(source);
  const named = (name: string) => calls.filter(call => call.expression.getText(source) === name);
  const runners = named('createRunnerService'); expect(runners).toHaveLength(1);
  const runner = runners[0], migration = named('migrateLegacyInstallJobs')[0], expose = named('registerManagedGameInstallIpc')[0];
  const parents = (node: ts.Node) => { const found: ts.Node[] = []; for (let next = node.parent; next; next = next.parent) found.push(next); return found; };
  for (const call of [runner, migration, expose]) {
    const ancestors = parents(call);
    expect(ancestors.some(node => ts.isIfStatement(node) && node.expression.getText(source) === '!gotLock'
      && !!node.elseStatement && call.pos >= node.elseStatement.pos && call.end <= node.elseStatement.end)).toBe(true);
    expect(ancestors.some(node => ts.isCallExpression(node) && node.expression.getText(source) === 'app.whenReady().then')).toBe(true);
  }
  expect(ts.isAwaitExpression(migration.parent)).toBe(true);
  expect(runner.pos).toBeLessThan(migration.pos); expect(migration.pos).toBeLessThan(named('createManagedGogInstallService')[0].pos);
  expect(migration.pos).toBeLessThan(expose.pos);
  expect(named('app.requestSingleInstanceLock')[0].pos).toBeLessThan(runner.pos);
});
