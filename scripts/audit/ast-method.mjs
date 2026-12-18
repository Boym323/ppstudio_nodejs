import ts from 'typescript';

export function cyclomaticComplexity(node, typescript = ts) {
  const functionKinds = new Set([
    typescript.SyntaxKind.FunctionDeclaration, typescript.SyntaxKind.FunctionExpression,
    typescript.SyntaxKind.ArrowFunction, typescript.SyntaxKind.MethodDeclaration,
    typescript.SyntaxKind.Constructor, typescript.SyntaxKind.GetAccessor, typescript.SyntaxKind.SetAccessor,
  ]);
  const decisions = new Set([
    typescript.SyntaxKind.IfStatement, typescript.SyntaxKind.ConditionalExpression,
    typescript.SyntaxKind.ForStatement, typescript.SyntaxKind.ForInStatement,
    typescript.SyntaxKind.ForOfStatement, typescript.SyntaxKind.WhileStatement,
    typescript.SyntaxKind.DoStatement, typescript.SyntaxKind.CatchClause,
  ]);
  let complexity = 1;
  const count = (child) => {
    if (child !== node && functionKinds.has(child.kind)) return;
    if (decisions.has(child.kind)) complexity++;
    if (child.kind === typescript.SyntaxKind.CaseClause && child.expression) complexity++;
    if (child.kind === typescript.SyntaxKind.BinaryExpression) {
      const operator = child.operatorToken.kind;
      if (operator === typescript.SyntaxKind.AmpersandAmpersandToken
        || operator === typescript.SyntaxKind.BarBarToken
        || operator === typescript.SyntaxKind.QuestionQuestionToken) complexity++;
    }
    typescript.forEachChild(child, count);
  };
  count(node);
  return complexity;
}
