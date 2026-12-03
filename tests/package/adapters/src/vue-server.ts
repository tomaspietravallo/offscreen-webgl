import { renderToString } from '@vue/server-renderer';
import { app } from './vue';
export const markup = await renderToString(app());
