import Post from 'soukai-bis/testing/stubs/Post';
import { describe, expect, it } from 'vite-plus/test';

import { restoreSyncSource, serializeSyncSource } from './sources';
import type { SyncSource } from './sources';

describe('Sources', () => {
    it('serializes sources', () => {
        // Arrange
        const containerSource: SyncSource = { containerUrl: 'https://bob.example/posts/', models: [Post] };
        const instanceSource: SyncSource = { instanceUrl: 'https://bob.example/profile#it', models: [Post] };

        // Act
        const serializedSources = [containerSource, instanceSource].map(serializeSyncSource);

        // Assert
        expect(serializedSources).toEqual([
            { containerUrl: 'https://bob.example/posts/', modelNames: ['Post'] },
            { instanceUrl: 'https://bob.example/profile#it', modelNames: ['Post'] },
        ]);
        expect(serializedSources.map(restoreSyncSource)).toEqual([containerSource, instanceSource]);
    });
});
