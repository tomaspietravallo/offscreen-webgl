export default {
	branches: ['main'],
	plugins: [
		[
			'@semantic-release/commit-analyzer',
			{
				preset: 'conventionalcommits',
				releaseRules: [
					{ type: 'ci', release: false },
					{ type: 'test', release: false },
					{ type: 'docs', release: false },
					{ type: 'build', release: false },
					{ type: 'chore', release: false },
					{ type: 'hotfix', breaking: true, release: 'major' },
					{ type: 'hotfix', release: 'patch' },
					{ type: 'perf', breaking: true, release: 'major' },
					{ type: 'perf', release: false },
					{ revert: true, release: false },
				],
			},
		],
		[
			'@semantic-release/release-notes-generator',
			{
				preset: 'conventionalcommits',
				presetConfig: {
					types: [
						{ type: 'feat', section: 'Features' },
						{ type: 'fix', section: 'Bug fixes' },
						{ type: 'hotfix', section: 'Bug fixes' },
						{ type: 'perf', section: 'Performance improvements' },
					],
				},
			},
		],
		// Both packages are released together with the same version. Core publishes first, so the
		// React package never points at a core version that is not on the registry yet.
		['@semantic-release/npm', { pkgRoot: 'packages/core' }],
		['@semantic-release/npm', { pkgRoot: 'packages/react' }],
		'./scripts/release-pin-core.mjs',
		[
			'@semantic-release/git',
			{
				assets: ['packages/core/package.json', 'packages/react/package.json'],
				message: 'chore(release): ${nextRelease.version} [skip ci]',
			},
		],
		['@semantic-release/github', { successComment: false, failComment: false, releasedLabels: false, failTitle: false }],
	],
};
