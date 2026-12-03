import { generateHydrationScript, renderToString } from '@solidjs/web';
import { App } from './solid';
export const markup = renderToString(() => <App />);
export const head = generateHydrationScript();
