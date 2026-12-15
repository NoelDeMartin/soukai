import type { NetworkConnectionManager } from './NetworkConnectionManager';

export default class BrowserNetworkConnectionManager implements NetworkConnectionManager {
    public isOnline(): boolean {
        const onLine = globalThis.navigator?.onLine;

        return typeof onLine === 'boolean' ? onLine : true;
    }

    public listen(listener: (online: boolean) => unknown): () => void {
        if (typeof globalThis.addEventListener !== 'function') {
            return () => {};
        }

        const onOnline = () => listener(true);
        const onOffline = () => listener(false);

        globalThis.addEventListener('online', onOnline);
        globalThis.addEventListener('offline', onOffline);

        return () => {
            globalThis.removeEventListener('online', onOnline);
            globalThis.removeEventListener('offline', onOffline);
        };
    }
}
