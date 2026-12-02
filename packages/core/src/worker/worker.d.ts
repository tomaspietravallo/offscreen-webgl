import type { Reply } from '../protocol';

declare global {
	declare function postMessage(message: Reply, transfer?: Transferable[]): void;
}

export {};
