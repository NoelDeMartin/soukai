import { FakeResponse, FakeServer } from '@noeldemartin/testing';
import { forceEnv } from '@noeldemartin/utils';
import InvalidAttributesError from 'soukai-bis/errors/InvalidAttributesError';
import { requireBootedModel } from 'soukai-bis/models/registry';
import Delivery from 'soukai-bis/models/relations/testing/stubs/Delivery';
import Feed from 'soukai-bis/models/relations/testing/stubs/Feed';
import Invitation from 'soukai-bis/models/relations/testing/stubs/Invitation';
import Message from 'soukai-bis/models/relations/testing/stubs/Message';
import MessagesFolder from 'soukai-bis/models/relations/testing/stubs/MessagesFolder';
import MessageWithPriority from 'soukai-bis/models/relations/testing/stubs/MessageWithPriority';
import Reminder from 'soukai-bis/models/relations/testing/stubs/Reminder';
import ScheduledReminder from 'soukai-bis/models/relations/testing/stubs/ScheduledReminder';
import UrgentInvitation from 'soukai-bis/models/relations/testing/stubs/UrgentInvitation';
import { remote } from 'soukai-bis/models/remote';
import { engine } from 'soukai-bis/testing/utils/engines';
import { describe, expect, it } from 'vite-plus/test';

describe('Polymorphic relations', () => {
    it('reads related models as the most specific subclass they match', async () => {
        // Arrange
        const invitation = new Invitation({ text: 'Rehearsal on Friday', event: 'https://example.org/rehearsal' });

        // Act
        const delivery = await deliver(invitation);

        // Assert
        const message = delivery?.message;

        expect(message).toBeInstanceOf(Invitation);
        expect(message instanceof Invitation && message.event).toBe('https://example.org/rehearsal');
    });

    it('reads related models as the related class when the relation is not polymorphic', async () => {
        // Arrange
        const invitation = new Invitation({ text: 'Rehearsal on Friday', event: 'https://example.org/rehearsal' });

        // Act
        const delivery = await deliver(invitation);

        await delivery?.loadRelation('plainMessage');

        // Assert
        expect(delivery?.plainMessage?.constructor).toBe(Message);
    });

    it('falls back to the related class, ignoring subclasses that keep its RDF classes', async () => {
        // Arrange
        const message = new Message({ text: 'Hello' });

        // Act
        const delivery = await deliver(message);

        // Assert
        expect(requireBootedModel('MessageWithPriority')).toBe(MessageWithPriority);
        expect(delivery?.message?.constructor).toBe(Message);
        expect(delivery?.message?.text).toBe('Hello');
    });

    it('prefers deeper subclasses', async () => {
        // Arrange
        const invitation = new UrgentInvitation({ text: 'Rehearsal now', event: 'https://example.org/rehearsal' });

        // Act
        const delivery = await deliver(invitation);

        // Assert
        expect(delivery?.message?.constructor).toBe(UrgentInvitation);
    });

    it('prefers subclasses with more RDF classes at the same depth', async () => {
        // Arrange
        const reminder = new ScheduledReminder({ text: 'Bring your score' });

        // Act
        const delivery = await deliver(reminder);

        // Assert
        expect(delivery?.message?.constructor).toBe(ScheduledReminder);
    });

    it('resolves to remote subclasses for remote parents', async () => {
        // Arrange
        const documentUrl = 'https://example.org/deliveries/remote';

        FakeServer.respondWith(documentUrl, () =>
            FakeResponse.success(`
                @prefix ex: <https://example.org/> .

                <#it> a ex:Delivery ; ex:message <#message> .
                <#message> a ex:Message, ex:Invitation ;
                    ex:text "Rehearsal on Friday" ;
                    ex:event <https://example.org/rehearsal> .
            `),
        );

        // Act
        const delivery = await remote(Delivery).find(`${documentUrl}#it`);

        // Assert
        expect(delivery?.message?.constructor).toBe(remote(Invitation));
    });

    it('never resolves to remote variants', async () => {
        // Arrange
        remote(Message);
        remote(Invitation);

        const invitation = new Invitation({ text: 'Rehearsal on Friday', event: 'https://example.org/rehearsal' });

        // Act
        const delivery = await deliver(invitation);

        // Assert
        expect(delivery?.message?.constructor).toBe(Invitation);
    });

    it('resolves to the first booted subclass when several match equally', async () => {
        // Arrange
        const turtle = `
            @prefix ex: <https://example.org/> .

            <#it> a ex:Delivery ; ex:message <#message> .
            <#message> a ex:Message, ex:Invitation, ex:Reminder ;
                ex:text "Rehearsal on Friday" ;
                ex:event <https://example.org/rehearsal> .
        `;

        // Act
        const delivery = await Delivery.fromTurtle(turtle, { baseIRI: 'https://example.org/deliveries/1' }).find(
            'https://example.org/deliveries/1#it',
        );

        // Assert
        expect(delivery?.message?.constructor).toBe(Invitation);
    });

    it('reads many related models as their own subclasses', async () => {
        // Arrange
        const feed = new Feed();

        feed.relatedMessages.attach(new Invitation({ text: 'Rehearsal', event: 'https://example.org/rehearsal' }));
        feed.relatedMessages.attach(new Reminder({ text: 'Bring your score' }));
        feed.relatedMessages.attach(new Message({ text: 'Hello' }));

        await feed.save();

        // Act
        const found = await Feed.find(feed.requireUrl());

        // Assert
        const classNames = (found?.messages ?? []).map((message) => message.static().modelName).sort();

        expect(classNames).toEqual(['Invitation', 'Message', 'Reminder']);
    });

    it('reads related models in other documents as their subclasses', async () => {
        // Arrange
        const invitation = await Invitation.create({ text: 'Rehearsal', event: 'https://example.org/rehearsal' });
        const delivery = await Delivery.create({ linkedMessageUrl: invitation.requireUrl() });

        // Act
        await delivery.loadRelation('linkedMessage');

        // Assert
        expect(delivery.linkedMessage?.constructor).toBe(Invitation);
    });

    it('reads missing related models in other documents as null', async () => {
        // Arrange
        const delivery = await Delivery.create({ linkedMessageUrl: 'https://example.org/messages/missing#it' });

        // Act
        await delivery.loadRelation('linkedMessage');

        // Assert
        expect(delivery.linkedMessage).toBeNull();
    });

    it('handles invalid related models in other documents like find()', async () => {
        // Arrange
        const url = 'https://example.org/messages/invalid#it';

        await engine.createDocument('https://example.org/messages/invalid', {
            '@id': url,
            '@type': ['https://example.org/Message', 'https://example.org/Invitation'],
            'https://example.org/text': 'Rehearsal on Friday',
        });

        const delivery = await Delivery.create({ linkedMessageUrl: url });

        // Act
        const strictError = await delivery.loadRelation('linkedMessage').catch((error) => error);

        forceEnv('production');

        try {
            await delivery.loadRelation('linkedMessage');
        } finally {
            forceEnv('testing');
        }

        // Assert
        expect(strictError).toBeInstanceOf(InvalidAttributesError);
        await expect(Invitation.find(url)).rejects.toThrow(InvalidAttributesError);
        expect(delivery.linkedMessage).toBeNull();
    });

    it('reads related models in their container as their subclasses', async () => {
        // Arrange
        const feed = await Feed.create({});

        await Invitation.createAt(Message.defaultContainerUrl, {
            text: 'Rehearsal',
            event: 'https://example.org/rehearsal',
            feedUrl: feed.url,
        });
        await Reminder.createAt(Message.defaultContainerUrl, { text: 'Bring your score', feedUrl: feed.url });

        // Act
        await feed.loadRelation('publishedMessages');

        // Assert
        const classNames = (feed.publishedMessages ?? []).map((message) => message.static().modelName).sort();

        expect(classNames).toEqual(['Invitation', 'Reminder']);
    });

    it('reads contained models as their subclasses', async () => {
        // Arrange
        const folder = await MessagesFolder.create({ url: 'https://example.org/messages/' });
        const invitation = new Invitation({ text: 'Rehearsal', event: 'https://example.org/rehearsal' });
        const reminder = new Reminder({ text: 'Bring your score' });

        folder.relatedMessages.attach(invitation);
        folder.relatedMessages.attach(reminder);

        await folder.relatedMessages.save(invitation);
        await folder.relatedMessages.save(reminder);

        // Act
        const found = await MessagesFolder.find('https://example.org/messages/');

        await found?.loadRelation('messages');

        // Assert
        const classNames = (found?.messages ?? []).map((message) => message.static().modelName).sort();

        expect(classNames).toEqual(['Invitation', 'Reminder']);
    });

    it('reads containers as their subclasses', async () => {
        // Arrange
        await MessagesFolder.create({ url: 'https://example.org/messages/' });

        const message = await Message.createAt('https://example.org/messages/', { text: 'Hello' });

        // Act
        await message.loadRelation('folder');

        // Assert
        expect(message.folder?.constructor).toBe(MessagesFolder);
    });

    async function deliver(message: Message): Promise<Delivery | null> {
        const delivery = new Delivery();

        delivery.relatedMessage.attach(message);

        await delivery.save();

        return Delivery.find(delivery.requireUrl());
    }
});
