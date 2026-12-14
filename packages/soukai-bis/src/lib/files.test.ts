import { FakeResponse, FakeServer, fakeContainerUrl } from '@noeldemartin/testing';
import { setRemoteEngine } from 'soukai-bis/engines/state';
import FileNotFoundError from 'soukai-bis/errors/FileNotFoundError';
import { engine } from 'soukai-bis/testing/utils/engines';
import { describe, expect, it } from 'vite-plus/test';

import { readFile, readFileIfExists } from './files';

describe('Files', () => {
    it('reads files from local engines', async () => {
        // Arrange
        const url = `${fakeContainerUrl()}001.png`;

        await engine.writeFile(url, new Blob(['page'], { type: 'image/png' }));

        // Act
        const blob = await readFile(url);

        // Assert
        expect(await blob.text()).toEqual('page');
        expect(FakeServer.getRequests()).toHaveLength(0);
    });

    it('reads files without local contents from the remote engine', async () => {
        // Arrange
        const url = `${fakeContainerUrl()}001.png`;

        await engine.updateFile(url, { mimeType: 'image/png', availableOffline: false });

        FakeServer.respondOnce(url, new Response('page'));

        // Act
        const blob = await readFile(url);

        // Assert
        expect(await blob.text()).toEqual('page');
        expect(FakeServer.getRequests()).toHaveLength(1);
    });

    it('reads unknown files from the remote engine', async () => {
        // Arrange
        const url = `${fakeContainerUrl()}001.png`;

        FakeServer.respondOnce(url, new Response('page'));

        // Act
        const blob = await readFile(url);

        // Assert
        expect(await blob.text()).toEqual('page');
    });

    it('does not read deleted files', async () => {
        // Arrange
        const url = `${fakeContainerUrl()}001.png`;

        await engine.writeFile(url, new Blob(['page']));
        await engine.deleteFile(url, { localChanges: () => ({ resources: { [url]: { deletedAt: new Date() } } }) });

        // Act & Assert
        expect(await readFileIfExists(url)).toBeNull();
        await expect(readFile(url)).rejects.toThrow(FileNotFoundError);
        expect(FakeServer.getRequests()).toHaveLength(0);
    });

    it('does not read local urls from the remote engine', async () => {
        // Act & Assert
        expect(await readFileIfExists('local://pages/001.png')).toBeNull();
        expect(FakeServer.getRequests()).toHaveLength(0);
    });

    it('does not read from the remote engine if there is none', async () => {
        // Arrange
        const url = `${fakeContainerUrl()}001.png`;

        setRemoteEngine(null);

        // Act & Assert
        expect(await readFileIfExists(url)).toBeNull();
    });

    it('returns null for missing remote files', async () => {
        // Arrange
        const url = `${fakeContainerUrl()}001.png`;

        FakeServer.respondOnce(url, FakeResponse.notFound());

        // Act & Assert
        expect(await readFileIfExists(url)).toBeNull();
    });
});
