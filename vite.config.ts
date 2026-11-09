import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { svelteTesting } from '@testing-library/svelte/vite';
import { defineConfig } from 'vitest/config';

// adapter-node no longer reads ORIGIN at runtime: the public origin is baked in at build time.
// Without ORIGIN the origin comes from the Host header and PROTOCOL_HEADER (default https).
const publicOrigin = process.env.ORIGIN || undefined;

export default defineConfig({
	plugins: [
		sveltekit({ adapter: adapter(), ...(publicOrigin ? { paths: { origin: publicOrigin } } : {}) }),
		svelteTesting()
	],
	test: {
		include: ['tests/**/*.test.ts'],
		env: {
			IDENTITY_DB_URL:
				process.env.IDENTITY_DB_URL ?? 'postgres://sotto:sotto-dev@localhost:5433/sotto_identity',
			ANSWER_DB_URL:
				process.env.ANSWER_DB_URL ?? 'postgres://sotto:sotto-dev@localhost:5434/sotto_answer'
		}
	}
});
