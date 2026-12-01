import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { escapeMarkdown, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';

const dataPath = resolve('state/aircraft.json');

export class TrackingError extends Error {}

export function availableAircraftTypes(planes) {
  return planes.filter(plane => !/barn find/i.test(plane.price));
}

export function findFleetPlane(planes, name) {
  const normalize = value => value.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const normalized = normalize(name);
  return planes.find(plane => normalize(plane.name) === normalized);
}

export function aircraftTypeChoices(planes, query) {
  const focused = query.trim().toLowerCase();
  return availableAircraftTypes(planes)
    .filter(plane => plane.name.toLowerCase().includes(focused))
    .sort((left, right) => left.name.localeCompare(right.name))
    .slice(0, 25)
    .map(plane => ({ name: plane.name, value: plane.name }));
}

export function createAircraftStore(path = dataPath) {
  function read() {
    let text;
    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const records = JSON.parse(text);
    if (!Array.isArray(records) || records.some(record =>
      !record || typeof record.guildId !== 'string' || typeof record.type !== 'string' ||
      typeof record.registration !== 'string' ||
      (record.pilotId !== null && typeof record.pilotId !== 'string')
    )) {
      throw new Error('Invalid aircraft tracking data');
    }
    return records;
  }

  function write(records) {
    mkdirSync(dirname(path), { recursive: true });
    const temporaryPath = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporaryPath, JSON.stringify(records, null, 2) + '\n', { flag: 'wx' });
    try {
      renameSync(temporaryPath, path);
    } catch (error) {
      unlinkSync(temporaryPath);
      throw error;
    }
  }

  function find(records, guildId, registration) {
    return records.find(record => record.guildId === guildId &&
      record.registration.toLowerCase() === registration.trim().toLowerCase());
  }

  return {
    list(guildId) {
      return read().filter(record => record.guildId === guildId)
        .sort((a, b) => a.registration.localeCompare(b.registration));
    },
    get(guildId, registration) {
      return find(read(), guildId, registration);
    },
    add(guildId, type, registration) {
      type = type.trim();
      registration = registration.trim();
      if (!type || !registration || /[\r\n]/.test(type + registration)) {
        throw new TrackingError('Plane type and registration must not be empty or contain line breaks.');
      }
      const records = read();
      if (find(records, guildId, registration)) {
        throw new TrackingError('That registration already exists in this server.');
      }
      const plane = { guildId, type, registration, pilotId: null };
      records.push(plane);
      write(records);
      return plane;
    },
    assign(guildId, registration, pilotId) {
      const records = read();
      const plane = find(records, guildId, registration);
      if (!plane) throw new TrackingError('That registration was not found.');
      if (plane.pilotId) throw new TrackingError('That plane already has a pilot. Remove them first.');
      plane.pilotId = pilotId;
      write(records);
      return plane;
    },
    unassign(guildId, registration) {
      const records = read();
      const plane = find(records, guildId, registration);
      if (!plane) throw new TrackingError('That registration was not found.');
      if (!plane.pilotId) throw new TrackingError('That plane has no assigned pilot.');
      plane.pilotId = null;
      write(records);
      return plane;
    },
  };
}

export const aircraftCommand = new SlashCommandBuilder()
  .setName('aircraft')
  .setDescription('Track aircraft and pilots')
  .setDMPermission(false)
  .addSubcommand(command => command.setName('add').setDescription('Add a plane (Chief Pilot only)')
    .addStringOption(option => option.setName('type').setDescription('Plane type')
      .setMaxLength(40).setRequired(true).setAutocomplete(true))
    .addStringOption(option => option.setName('registration').setDescription('Plane registration')
      .setMaxLength(24).setRequired(true)))
  .addSubcommand(command => command.setName('assign').setDescription('Assign a pilot (administrators only)')
    .addStringOption(option => option.setName('registration').setDescription('Plane registration')
      .setMaxLength(24).setRequired(true))
    .addUserOption(option => option.setName('pilot').setDescription('Pilot to assign').setRequired(true)))
  .addSubcommand(command => command.setName('unassign').setDescription('Remove a pilot (administrators only)')
    .addStringOption(option => option.setName('registration').setDescription('Plane registration')
      .setMaxLength(24).setRequired(true)))
  .addSubcommand(command => command.setName('list').setDescription('List planes and their pilots'))
  .addSubcommand(command => command.setName('request').setDescription('Request an unassigned plane')
    .addStringOption(option => option.setName('registration').setDescription('Plane registration')
      .setMaxLength(24).setRequired(true)));

export async function handleAircraftCommand(interaction, store, claimChannelId, planes) {
  if (!interaction.inGuild()) {
    await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
    return;
  }
  const action = interaction.options.getSubcommand();
  if (['assign', 'unassign'].includes(action) &&
      !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: 'Administrator permission is required.', ephemeral: true });
    return;
  }

  try {
    if (action === 'add') {
      const memberRoles = interaction.member?.roles;
      let isChiefPilot;
      if (Array.isArray(memberRoles)) {
        await interaction.deferReply({ ephemeral: true });
        const guild = interaction.guild ?? await interaction.client.guilds.fetch(interaction.guildId);
        const roles = await guild.roles.fetch();
        isChiefPilot = memberRoles.some(id => roles.get(id)?.name === 'Chief Pilot');
      } else {
        isChiefPilot = memberRoles?.cache.some(role => role.name === 'Chief Pilot');
      }
      if (!isChiefPilot) throw new TrackingError('The Chief Pilot role is required to add planes.');
    }

    const guildId = interaction.guildId;
    const registration = action === 'list' ? null : interaction.options.getString('registration', true);
    if (action === 'add') {
      const type = findFleetPlane(availableAircraftTypes(planes), interaction.options.getString('type', true));
      if (!type) throw new TrackingError('Choose a non-barn-find plane type from the wiki fleet list.');
      const plane = store.add(guildId, type.name, registration);
      const message = { content: `Added **${escapeMarkdown(plane.type)}** (${escapeMarkdown(plane.registration)}).`, allowedMentions: { parse: [] } };
      if (interaction.deferred) await interaction.editReply(message);
      else await interaction.reply(message);
    } else if (action === 'assign') {
      const pilot = interaction.options.getUser('pilot', true);
      if (!interaction.options.getMember('pilot') || pilot.bot) {
        throw new TrackingError('Choose a server member who is not a bot.');
      }
      const plane = store.assign(guildId, registration, pilot.id);
      await interaction.reply({ content: `Assigned <@${pilot.id}> to **${escapeMarkdown(plane.registration)}**.`, allowedMentions: { parse: [] } });
    } else if (action === 'unassign') {
      const plane = store.unassign(guildId, registration);
      await interaction.reply({ content: `Removed the pilot from **${escapeMarkdown(plane.registration)}**.`, allowedMentions: { parse: [] } });
    } else if (action === 'list') {
      const planes = store.list(guildId);
      const lines = planes.map(plane =>
        `**${escapeMarkdown(plane.registration)}** — ${escapeMarkdown(plane.type)} — ${plane.pilotId ? `<@${plane.pilotId}>` : 'Unassigned'}`
      );
      if (lines.length === 0) lines.push('No aircraft have been added.');
      const messages = [];
      let content = '**Aircraft**';
      for (const line of lines) {
        if (line.length > 2000) throw new TrackingError('An aircraft record is too long to display.');
        if (content.length + 1 + line.length > 2000) {
          messages.push(content);
          content = line;
        } else {
          content += `\n${line}`;
        }
      }
      messages.push(content);
      for (const [index, message] of messages.entries()) {
        const reply = { content: message, allowedMentions: { parse: [] } };
        if (index === 0) await interaction.reply(reply);
        else await interaction.followUp(reply);
      }
    } else if (action === 'request') {
      const plane = store.get(guildId, registration);
      if (!plane) throw new TrackingError('That registration was not found.');
      if (plane.pilotId) throw new TrackingError('That plane already has a pilot.');
      if (!claimChannelId) throw new TrackingError('The claim request channel is not configured.');

      await interaction.deferReply({ ephemeral: true });
      const channel = await interaction.guild.channels.fetch(claimChannelId);
      if (!channel || !channel.isTextBased() || !channel.isSendable()) {
        throw new TrackingError('The configured claim request channel was not found or cannot receive messages.');
      }
      const roles = (await interaction.guild.roles.fetch()).filter(role => role.name === 'Chief Pilot');
      if (roles.size !== 1) throw new TrackingError('Exactly one Chief Pilot role must exist in this server.');
      const role = roles.first();
      const botMember = interaction.guild.members.me ?? await interaction.guild.members.fetchMe();
      const permissions = channel.permissionsFor(botMember);
      if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) ||
          (!role.mentionable && !permissions.has(PermissionFlagsBits.MentionEveryone))) {
        throw new TrackingError('I need access to send messages and mention the Chief Pilot role in the claim channel.');
      }
      if (store.get(guildId, registration)?.pilotId) {
        throw new TrackingError('That plane already has a pilot.');
      }
      await channel.send({
        content: `<@&${role.id}> <@${interaction.user.id}> requests **${escapeMarkdown(plane.type)}** (${escapeMarkdown(plane.registration)}).`,
        allowedMentions: { roles: [role.id], users: [] },
      });
      await interaction.editReply('Your claim request was sent to the Chief Pilot.');
    }
  } catch (error) {
    if (!(error instanceof TrackingError)) console.error('Failed to handle aircraft command:', error);
    const content = error instanceof TrackingError ? error.message : 'Failed to process the aircraft command.';
    if (interaction.deferred || interaction.replied) await interaction.editReply(content);
    else await interaction.reply({ content, ephemeral: true });
  }
}
