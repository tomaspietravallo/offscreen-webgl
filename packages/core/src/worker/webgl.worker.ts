import type { Command, Reply } from '../protocol';
import { createWorkerHost } from './host';

const host = createWorkerHost({ post: (reply: Reply) => postMessage(reply) });

addEventListener('message', (event: MessageEvent<Command>) => host.dispatch(event.data));
