import { hydrate } from '@solidjs/web';
import { App } from './solid';
hydrate(() => <App />, document.getElementById('root')!);
