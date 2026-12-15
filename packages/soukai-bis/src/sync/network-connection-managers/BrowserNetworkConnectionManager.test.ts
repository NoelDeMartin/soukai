import { describe, expect, it, vi } from 'vite-plus/test';

import BrowserNetworkConnectionManager from './BrowserNetworkConnectionManager';

describe('BrowserNetworkConnectionManager', () => {
    it('reads online status from navigator.onLine', () => {
        const manager = new BrowserNetworkConnectionManager();

        vi.stubGlobal('navigator', { onLine: false });
        expect(manager.isOnline()).toBe(false);

        vi.stubGlobal('navigator', { onLine: true });
        expect(manager.isOnline()).toBe(true);

        vi.stubGlobal('navigator', undefined);
        expect(manager.isOnline()).toBe(true);
    });

    it('listens for browser online and offline events and unsubscribes cleanly', () => {
        // Arrange
        const target = new EventTarget();
        const addEventListener = vi.fn(target.addEventListener.bind(target));
        const removeEventListener = vi.fn(target.removeEventListener.bind(target));
        const listener = vi.fn();
        const manager = new BrowserNetworkConnectionManager();

        vi.stubGlobal('addEventListener', addEventListener);
        vi.stubGlobal('removeEventListener', removeEventListener);

        // Act
        const unsubscribe = manager.listen(listener);

        target.dispatchEvent(new Event('offline'));
        target.dispatchEvent(new Event('online'));
        unsubscribe();
        target.dispatchEvent(new Event('offline'));

        // Assert
        expect(listener).toHaveBeenNthCalledWith(1, false);
        expect(listener).toHaveBeenNthCalledWith(2, true);
        expect(listener).toHaveBeenCalledTimes(2);
        expect(addEventListener).toHaveBeenCalledWith('online', expect.any(Function));
        expect(addEventListener).toHaveBeenCalledWith('offline', expect.any(Function));
        expect(removeEventListener).toHaveBeenCalledWith('online', expect.any(Function));
        expect(removeEventListener).toHaveBeenCalledWith('offline', expect.any(Function));
    });
});
