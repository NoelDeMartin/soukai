export interface NetworkConnectionManager {
    isOnline(): boolean;
    listen?(listener: (online: boolean) => unknown): () => void;
}
