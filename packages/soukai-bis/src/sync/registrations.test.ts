import { bootModels, FilesSyncStrategies } from 'soukai-bis';
import { describe, expect, it } from 'vite-plus/test';

import { getSyncApplicationModels, getSyncDeclaration } from './registrations';
import Sync from './Sync';
import FakeSyncStorageProvider from './testing/FakeSyncStorageProvider';
import ConfiguredModel from './testing/stubs/ConfiguredModel';
import ContainerFilesModel from './testing/stubs/ContainerFilesModel';
import InheritedModel from './testing/stubs/InheritedModel';
import PlainModel from './testing/stubs/PlainModel';
import RemoteModel from './testing/stubs/RemoteModel';
import StringFilesModel from './testing/stubs/StringFilesModel';
import SyncedModel from './testing/stubs/SyncedModel';
import UnsyncedModel from './testing/stubs/UnsyncedModel';

describe('Sync declarations', () => {
    it('reads own sync declarations without inheriting from parent classes', () => {
        expect(getSyncDeclaration(PlainModel)).toBeUndefined();
        expect(getSyncDeclaration(SyncedModel)).toBe(true);
        expect(getSyncDeclaration(InheritedModel)).toBeUndefined();
        expect(getSyncDeclaration(UnsyncedModel)).toBe(false);
    });

    it('converts model declarations into application models', () => {
        // Act
        const models = getSyncApplicationModels([
            PlainModel,
            SyncedModel,
            InheritedModel,
            UnsyncedModel,
            RemoteModel,
            ConfiguredModel,
            ContainerFilesModel,
            StringFilesModel,
        ]);

        // Assert
        expect(models).toEqual([
            { model: PlainModel, registration: false, files: undefined },
            {
                model: SyncedModel,
                registration: { path: undefined, public: undefined, mode: 'container' },
                files: undefined,
            },
            { model: InheritedModel, registration: false, files: undefined },
            {
                model: ConfiguredModel,
                registration: { path: '/custom/', public: true, mode: 'instance' },
                files: [
                    { fields: ['posterUrl'], strategy: FilesSyncStrategies.Document },
                    { availableOffline: true, strategy: FilesSyncStrategies.Container },
                ],
            },
            {
                model: ContainerFilesModel,
                registration: { path: undefined, public: undefined, mode: 'container' },
                files: [{ strategy: FilesSyncStrategies.Container }],
            },
            {
                model: StringFilesModel,
                registration: { path: undefined, public: undefined, mode: 'container' },
                files: [{ strategy: FilesSyncStrategies.Document }],
            },
        ]);
    });

    it('discovers booted models automatically when Sync.boot() omits models', async () => {
        // Arrange
        bootModels({ ConfiguredModel, RemoteModel, SyncedModel, UnsyncedModel });

        // Act
        await Sync.boot({ storageProvider: new FakeSyncStorageProvider() });

        // Assert
        expect(Sync.models.find(({ model }) => model === SyncedModel)).toEqual({
            model: SyncedModel,
            registration: { path: undefined, public: undefined, mode: 'container' },
            files: undefined,
        });
        expect(Sync.models.find(({ model }) => model === ConfiguredModel)).toEqual({
            model: ConfiguredModel,
            registration: { path: '/custom/', public: true, mode: 'instance' },
            files: [
                { fields: ['posterUrl'], strategy: FilesSyncStrategies.Document },
                { availableOffline: true, strategy: FilesSyncStrategies.Container },
            ],
        });
        expect(Sync.models.find(({ model }) => model === UnsyncedModel)).toBeUndefined();
        expect(Sync.models.find(({ model }) => model === RemoteModel)).toBeUndefined();
    });
});
