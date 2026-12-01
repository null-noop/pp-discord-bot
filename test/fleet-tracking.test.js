import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { Collection, PermissionFlagsBits } from 'discord.js';
import {
  aircraftCommand, aircraftTypeChoices, createAircraftStore,
  handleAircraftCommand as handleCommand,
} from '../fleet-tracking.js';

const fleetPlanes = JSON.parse(readFileSync(new URL('../data/fleet.json', import.meta.url), 'utf8')).planes;
const handleAircraftCommand = (interaction, store, channelId) =>
  handleCommand(interaction, store, channelId, fleetPlanes);

const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function makeStore() {
  const directory = mkdtempSync(join(tmpdir(), 'aircraft-test-'));
  directories.push(directory);
  const path = join(directory, 'state', 'aircraft.json');
  return { path, store: createAircraftStore(path) };
}

function interaction(action, options = {}, admin = false) {
  return {
    guildId: 'guild-1',
    inGuild: () => true,
    memberPermissions: { has: permission => admin && permission === PermissionFlagsBits.Administrator },
    options: {
      getSubcommand: () => action,
      getString: name => options[name] ?? null,
      getInteger: name => options[name] ?? null,
      getMember: name => options[name] ?? null,
      getUser: name => options[name]?.user ?? null,
    },
    user: { id: '123' },
    async reply(message) { this.response = message; this.replied = true; },
    async followUp(message) { (this.followUps ??= []).push(message); },
    async deferReply() { this.deferred = true; },
    async editReply(message) { this.response = message; },
  };
}

test('registrations are case-insensitively unique per guild and changes persist', () => {
  const { path, store } = makeStore();
  store.add('guild-1', ' Sparrow ', ' N123 ');
  assert.throws(() => store.add('guild-1', 'Other', 'n123'), /already exists/);
  store.add('guild-2', 'Other', 'n123');
  store.assign('guild-1', 'n123', 'pilot-1');
  assert.throws(() => store.assign('guild-1', 'N123', 'pilot-2'), /already has a pilot/);
  assert.equal(createAircraftStore(path).get('guild-1', 'N123').pilotId, 'pilot-1');
  assert.equal(store.get('guild-2', 'N123').pilotId, null);
  store.unassign('guild-1', 'N123');
  assert.throws(() => store.unassign('guild-1', 'N123'), /no assigned pilot/);
  store.assign('guild-1', 'N123', 'pilot-2');
  assert.equal(JSON.parse(readFileSync(path, 'utf8'))[0].pilotId, 'pilot-2');
  assert.throws(() => store.add('guild-1', ' ', 'N124'), /must not be empty/);
  assert.throws(() => store.add('guild-1', 'Plane\nOther', 'N124'), /line breaks/);
});

test('aircraft and assignments survive a process restart', () => {
  const { path } = makeStore();
  const moduleUrl = new URL('../fleet-tracking.js', import.meta.url).href;
  const run = script => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script, path], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  run(`import { createAircraftStore } from ${JSON.stringify(moduleUrl)};
    const store = createAircraftStore(process.argv[1]);
    store.add('guild-1', 'Sparrow', 'N123');
    store.assign('guild-1', 'N123', 'pilot-1');`);
  const output = run(`import { createAircraftStore } from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify(createAircraftStore(process.argv[1]).list('guild-1')));`);
  assert.deepEqual(JSON.parse(output), [{
    guildId: 'guild-1', type: 'Sparrow', registration: 'N123', pilotId: 'pilot-1',
  }]);
});

test('invalid persisted data fails explicitly instead of being overwritten', () => {
  const { path, store } = makeStore();
  store.add('guild-1', 'Sparrow', 'N123');
  writeFileSync(path, '{}');
  assert.throws(() => store.add('guild-1', 'Other', 'N124'), /Invalid aircraft tracking data/);
  assert.equal(readFileSync(path, 'utf8'), '{}');
});

test('administrator checks are enforced', async () => {
  const { store } = makeStore();
  const denied = interaction('assign', { registration: 'N123' });
  await handleAircraftCommand(denied, store);
  assert.match(denied.response.content, /Administrator/);
  assert.equal(store.list('guild-1').length, 0);

});

test('listing shows the complete fleet without sending mentions', async () => {
  const { store } = makeStore();
  for (let i = 0; i < 35; i++) {
    const registration = `REG${String(i).padStart(3, '0')}`;
    store.add('guild-1', '@everyone ' + '*'.repeat(30), registration);
    store.assign('guild-1', registration, '123456789012345678');
  }
  const list = interaction('list');
  await handleAircraftCommand(list, store);
  const messages = [list.response, ...list.followUps];
  assert.ok(messages.length > 1);
  for (const message of messages) {
    assert.ok(message.content.length <= 2000);
    assert.deepEqual(message.allowedMentions, { parse: [] });
  }
  const text = messages.map(message => message.content).join('\n');
  assert.doesNotMatch(text, /Page \d/);
  assert.match(text, /<@123456789012345678>/);
  for (let i = 0; i < 35; i++) {
    assert.equal(text.split(`**REG${String(i).padStart(3, '0')}**`).length - 1, 1);
  }
  const command = aircraftCommand.toJSON().options.find(option => option.name === 'list');
  assert.equal(command.options.length, 0);
});

test('empty aircraft list displays an explanatory message', async () => {
  const { store } = makeStore();
  const list = interaction('list');
  await handleAircraftCommand(list, store);
  assert.match(list.response.content, /No aircraft have been added/);
  assert.deepEqual(list.response.allowedMentions, { parse: [] });
});

test('administrators can assign and unassign a server member, but not a bot', async () => {
  const { store } = makeStore();
  store.add('guild-1', 'Sparrow', 'N123');
  const assign = interaction('assign', {
    registration: 'N123',
    pilot: { user: { id: '456', bot: false } },
  }, true);
  await handleAircraftCommand(assign, store);
  assert.equal(store.get('guild-1', 'N123').pilotId, '456');
  assert.match(assign.response.content, /Assigned/);
  const unassign = interaction('unassign', { registration: 'N123' }, true);
  await handleAircraftCommand(unassign, store);
  assert.equal(store.get('guild-1', 'N123').pilotId, null);
  const bot = interaction('assign', {
    registration: 'N123',
    pilot: { user: { id: '789', bot: true } },
  }, true);
  await handleAircraftCommand(bot, store);
  assert.match(bot.response.content, /not a bot/);
  assert.equal(store.get('guild-1', 'N123').pilotId, null);
});

test('only members with the Chief Pilot role can add planes', async () => {
  const { store } = makeStore();
  const denied = interaction('add', { type: 'Sparrow', registration: 'N123' }, true);
  denied.member = { roles: { cache: new Collection([['role-1', { name: 'Captain' }]]) } };
  await handleAircraftCommand(denied, store);
  assert.match(denied.response.content, /Chief Pilot role is required/);
  assert.equal(store.list('guild-1').length, 0);

  const allowed = interaction('add', { type: 'Sparrow', registration: 'N123' });
  allowed.member = { roles: { cache: new Collection([['role-2', { name: 'Chief Pilot' }]]) } };
  await handleAircraftCommand(allowed, store);
  assert.match(allowed.response.content, /Added/);
  assert.equal(store.list('guild-1').length, 1);

  const uncached = interaction('add', { type: 'Skylark', registration: 'N124' });
  uncached.member = { roles: ['role-2'] };
  uncached.client = { guilds: { fetch: async () => ({
    roles: { fetch: async () => new Collection([['role-2', { name: 'Chief Pilot' }]]) },
  }) } };
  await handleAircraftCommand(uncached, store);
  assert.match(uncached.response.content, /Added/);
  assert.equal(store.list('guild-1').length, 2);
});

test('plane type suggestions use the wiki fleet and exclude barn finds', () => {
  const choices = aircraftTypeChoices(fleetPlanes, '');
  assert.equal(choices.length, 25);
  assert.ok(aircraftTypeChoices(fleetPlanes, 'spar').some(choice => choice.value === 'Sparrow'));
  assert.deepEqual(aircraftTypeChoices(fleetPlanes, 'barnstormer'), []);
  for (const plane of fleetPlanes) {
    const matches = aircraftTypeChoices(fleetPlanes, plane.name);
    assert.equal(matches.some(choice => choice.value === plane.name), !/barn find/i.test(plane.price));
  }
  const add = aircraftCommand.toJSON().options.find(option => option.name === 'add');
  assert.equal(add.options.find(option => option.name === 'type').autocomplete, true);
  const incompleteBarnFind = [{ name: 'Barnstormer', price: 'Barn Find', restorationCost: null }];
  assert.deepEqual(aircraftTypeChoices(incompleteBarnFind, ''), []);
  assert.deepEqual(aircraftTypeChoices([{ name: 'New plane', price: '$100' }], 'new'), [
    { name: 'New plane', value: 'New plane' },
  ]);
});

test('adding a plane validates the current fleet and stores the canonical type', async () => {
  const { store } = makeStore();
  const chief = { roles: { cache: new Collection([['role-1', { name: 'Chief Pilot' }]]) } };
  const valid = interaction('add', { type: '  sparrow  ', registration: 'N123' });
  valid.member = chief;
  await handleAircraftCommand(valid, store);
  assert.equal(store.get('guild-1', 'N123').type, 'Sparrow');

  for (const type of ['Barnstormer', 'Made-up plane']) {
    const invalid = interaction('add', { type, registration: 'N124' });
    invalid.member = chief;
    await handleAircraftCommand(invalid, store);
    assert.match(invalid.response.content, /non-barn-find plane type/);
    assert.equal(store.get('guild-1', 'N124'), undefined);
  }

  const refreshed = interaction('add', { type: 'New plane', registration: 'N124' });
  refreshed.member = chief;
  await handleCommand(refreshed, store, null, [{ name: 'New plane', price: '$100' }]);
  assert.equal(store.get('guild-1', 'N124').type, 'New plane');
  assert.equal(store.get('guild-1', 'N123').type, 'Sparrow');
});

test('requests notify only Chief Pilot and never assign the plane', async () => {
  const { store } = makeStore();
  store.add('guild-1', 'Sparrow', 'N123');
  const request = interaction('request', { registration: 'n123' });
  const sent = [];
  const channel = {
    isTextBased: () => true,
    isSendable: () => true,
    permissionsFor: () => ({ has: () => true }),
    async send(message) { sent.push(message); },
  };
  request.guild = {
    channels: { fetch: async id => id === 'claim-channel' ? channel : null },
    roles: { fetch: async () => new Collection([['role-1', { id: 'role-1', name: 'Chief Pilot', mentionable: false }]]) },
    members: { me: {} },
  };
  await handleAircraftCommand(request, store, 'claim-channel');
  assert.equal(request.response, 'Your claim request was sent to the Chief Pilot.');
  assert.match(sent[0].content, /<@&role-1> <@123> requests/);
  assert.deepEqual(sent[0].allowedMentions, { roles: ['role-1'], users: [] });
  assert.equal(store.get('guild-1', 'N123').pilotId, null);

  store.assign('guild-1', 'N123', 'pilot-1');
  const occupied = interaction('request', { registration: 'N123' });
  await handleAircraftCommand(occupied, store, 'claim-channel');
  assert.match(occupied.response.content, /already has a pilot/);
  assert.equal(sent.length, 1);
});

test('claim requests report configuration or role failures without reporting success', async () => {
  const { store } = makeStore();
  store.add('guild-1', 'Sparrow', 'N123');
  const missingChannel = interaction('request', { registration: 'N123' });
  await handleAircraftCommand(missingChannel, store);
  assert.match(missingChannel.response.content, /not configured/);

  const missingRole = interaction('request', { registration: 'N123' });
  missingRole.guild = {
    channels: { fetch: async () => ({ isTextBased: () => true, isSendable: () => true }) },
    roles: { fetch: async () => new Collection() },
  };
  await handleAircraftCommand(missingRole, store, 'claim-channel');
  assert.match(missingRole.response, /Exactly one Chief Pilot role/);

  const noMentionPermission = interaction('request', { registration: 'N123' });
  noMentionPermission.guild = {
    channels: { fetch: async () => ({
      isTextBased: () => true,
      isSendable: () => true,
      permissionsFor: () => ({ has: permission => Array.isArray(permission) }),
    }) },
    roles: { fetch: async () => new Collection([['role-1', { id: 'role-1', name: 'Chief Pilot', mentionable: false }]]) },
    members: { me: {} },
  };
  await handleAircraftCommand(noMentionPermission, store, 'claim-channel');
  assert.match(noMentionPermission.response, /mention the Chief Pilot role/);
});
