import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
	{
		ignores: [
			'**/dist/**',
			'**/node_modules/**',
			'.attest/**',
			'**/.svelte-kit/**',
			'docs/**',
			'tests/vite/**',
			'tests/package/fixture/node_modules/**',
		],
	},
	js.configs.recommended,
	tseslint.configs.recommended,
	{
		rules: {
			// `_`-prefixed names are intentionally unused (type-level `infer _X`, ignored parameters).
			'@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
		},
	},

	// Package sources: type-aware rules, using each package's tsconfig.
	{
		files: ['packages/*/src/**/*.{ts,tsx}'],
		extends: [tseslint.configs.recommendedTypeChecked],
		languageOptions: {
			globals: globals.browser,
			parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
		},
		rules: {
			// Fire-and-forget calls are explicit with `void`; everything else must be awaited or handled.
			'@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: true }],
			'@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
		},
	},
	{
		files: ['packages/core/src/worker/**/*.ts'],
		languageOptions: { globals: globals.worker },
	},
	{
		files: ['packages/react/src/**/*.{ts,tsx}'],
		plugins: { 'react-hooks': reactHooks },
		rules: reactHooks.configs.recommended.rules,
	},

	// Node scripts and configs.
	{
		files: ['**/*.{js,mjs,cjs}', 'scripts/**', '*.config.ts', 'packages/*/vite.config.ts'],
		languageOptions: { globals: globals.node },
	},
	{
		files: ['**/*.cjs'],
		languageOptions: { sourceType: 'commonjs' },
		rules: { '@typescript-eslint/no-require-imports': 'off' },
	},

	// Tests run in the browser (Vitest browser mode) or Node, and poke at worker globals through `any`.
	{
		files: ['tests/**'],
		languageOptions: { globals: { ...globals.browser, ...globals.node } },
		rules: { '@typescript-eslint/no-explicit-any': 'off' },
	},

	// Formatting is Prettier's job.
	prettier
);
