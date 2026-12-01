import type { Command, Reply } from '../protocol';
import { createWorkerHost } from './host';

const host = createWorkerHost((reply: Reply) => postMessage(reply));

addEventListener('message', (event: MessageEvent<Command>) => host.dispatch(event.data));
postMessage({ type: 'READY' });
