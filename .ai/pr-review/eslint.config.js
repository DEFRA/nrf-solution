import globals from '../../frontend/node_modules/globals/index.js'
import frontend from '../../frontend/eslint.config.js'
import { maxOwnLinesPlugin } from './eslint-rules/max-own-lines.js'
import { maxParamsPlugin } from './eslint-rules/max-params-named.js'

// The frontend's config (neostandard, no-secrets, no {object} JSDoc types),
// run with the frontend's ESLint (npm run lint), less its rules for the
// services, plus two of the team's rules it doesn't have yet.
export default [
  ...frontend,
  {
    // The frontend's service rules (ECS-style logging, nrf-library's
    // formatters, bounded Joi schemas, comment wording, named JSDoc shapes) are for the
    // services.
    // The bridge logs to the console, and has no nrf-library or Joi, so its
    // lint doesn't follow them.
    rules: {
      'no-restricted-syntax': 'off',
      'no-restricted-properties': 'off',
      'no-restricted-imports': 'off',
      'local/no-path-or-ticket-in-comment': 'off',
      'local/joi-bounded': 'off',
      'local/no-inline-jsdoc-shape': 'off'
    }
  },
  {
    plugins: { pr: maxParamsPlugin },
    rules: { 'pr/max-params-named': 'error' }
  },
  {
    // Test files are describe and it blocks, which run as long as their tests.
    files: [
      'src/**/*.js',
      'scripts/**/*.js',
      'web/**/*.js',
      'eslint-rules/**/*.js'
    ],
    plugins: { lines: maxOwnLinesPlugin },
    rules: { 'lines/max-own-lines': ['error', { max: 40 }] }
  },
  {
    // The pages' shared helpers: a classic script in the browser, used by
    // each page's own script, which sets TOKEN.
    files: ['web/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: { ...globals.browser, TOKEN: 'readonly' }
    },
    rules: { 'no-unused-vars': ['error', { vars: 'local' }] }
  }
]
