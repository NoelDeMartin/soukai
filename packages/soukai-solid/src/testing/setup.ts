import 'fake-indexeddb/auto';
import '@noeldemartin/testing/setup-vitest';
import { installVitestSolidMatchers } from '@noeldemartin/solid-utils/vitest';
import { bootSolidModels } from 'soukai-solid/models';
import FakeSolidEngine from 'soukai-solid/testing/fakes/FakeSolidEngine';
import { beforeAll, beforeEach } from 'vite-plus/test';

beforeAll(() => installVitestSolidMatchers());

beforeEach(() => {
    FakeSolidEngine.reset();

    bootSolidModels();
});
