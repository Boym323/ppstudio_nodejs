module.exports = {
  forbidden: [
    {
      name: 'runtime-circular-dependency',
      severity: 'warn',
      from: { pathNot: '\\.(?:test|spec)\\.' },
      to: { circular: true, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'unresolved-import',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    doNotFollow: 'node_modules',
    exclude: { path: '(^|/)\\.next(/|$)|(^|/)src/generated/prisma(/|$)|^scripts/audit/|^tools/audit/' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
    },
  },
};
