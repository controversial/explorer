import { defineConfig } from 'eslint/config';

import pluginImportX from 'eslint-plugin-import-x';

// Leaves import resolution checking to typescript
export default defineConfig(
  {
    name: 'import-x',
    plugins: {
      import: pluginImportX,
    },
    rules: {
      'import/export': 'error',
      'import/no-duplicates': 'warn',
      'import/no-extraneous-dependencies': ['error', { devDependencies: true }], // allow importing devDependencies
      'import/no-anonymous-default-export': ['error', { allowObject: true, allowArray: true }],
    },
  },
);
