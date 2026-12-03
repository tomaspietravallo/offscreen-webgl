import { render } from 'svelte/server';
import App from './svelte.svelte';
export const markup = render(App).body;
