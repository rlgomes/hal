import globals from 'globals'
import pluginJs from '@eslint/js'
import tseslint from 'typescript-eslint'
import stylistic from '@stylistic/eslint-plugin'
import { safetyPlugin } from './scripts/eslint-safety-plugin.mjs'

export default [
  { ignores: ['dist/**'] },
  { files: ['**/*.{js,mjs,cjs,ts}'] },
  { languageOptions: { globals: globals.node } },
  pluginJs.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: {
      '@stylistic': stylistic,
      'hal-safety': safetyPlugin
    },
    rules: {
      '@typescript-eslint/no-dupe-class-members': 'error',
      'hal-safety/no-infinite-self-recursion': 'error',
      'complexity': ['warn', 25],
      // Added to eslint:recommended in ESLint 10; keep off until existing code is cleaned up
      'no-useless-assignment': 'off',
      'no-unassigned-vars': 'off',
      '@stylistic/semi': ['error', 'never'],
      '@stylistic/indent': ['error', 2],
      '@stylistic/type-annotation-spacing': ['error'],
      '@stylistic/quotes': ['error', 'single', { avoidEscape: true }],
      '@stylistic/no-trailing-spaces': ['error'],
      '@stylistic/no-tabs': ['error'],
      '@stylistic/no-multiple-empty-lines': ['error', { max: 2, maxEOF: 0 }],
      '@stylistic/no-multi-spaces': ['error', { ignoreEOLComments: true }],
      '@stylistic/eol-last': ['error', 'always'],
    }
  }
]
