import prettier from 'eslint-config-prettier';
import js from '@eslint/js';
import { includeIgnoreFile } from '@eslint/compat';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-eslint';
import svelteConfig from './svelte.config.js';

const gitignorePath = fileURLToPath(new URL('./.gitignore', import.meta.url));

export default ts.config(
	includeIgnoreFile(gitignorePath),
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs.recommended,
	prettier,
	...svelte.configs.prettier,
	{
		languageOptions: {
			globals: { ...globals.browser, ...globals.node }
		},
		rules: {
			'no-undef': 'off',
			'@typescript-eslint/no-empty-object-type': [
				'error',
				{ allowInterfaces: 'with-single-extends' }
			],
			'@typescript-eslint/no-unused-vars': [
				'error',
				{ argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
			],
			// Camera control is centralized in ViewportManager (the single VPM
			// authority). Feature code receives the raw map as `map`/`m` from
			// MapShell's onmapready/overlay — calling flyTo/easeTo/jumpTo/fitBounds/
			// stop on it bypasses that authority and fights user-driven camera moves.
			// Route through the ViewportManager handle instead.
			'no-restricted-syntax': [
				'error',
				{
					selector:
						'CallExpression[callee.object.name=/^(map|m)$/][callee.property.name=/^(flyTo|easeTo|jumpTo|fitBounds|stop)$/]',
					message:
						'Raw map camera control is centralized in ViewportManager — call the ViewportManager handle, not map.flyTo/easeTo/jumpTo/fitBounds/stop.'
				}
			]
		}
	},
	{
		// ViewportManager is the sole authority permitted to drive the raw map camera.
		files: ['src/lib/utils/viewport/ViewportManager.ts'],
		rules: { 'no-restricted-syntax': 'off' }
	},
	{
		files: ['**/*.cjs'],
		rules: { '@typescript-eslint/no-require-imports': 'off' }
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		ignores: ['eslint.config.js', 'svelte.config.js'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				parser: ts.parser,
				svelteConfig
			}
		}
	}
);
