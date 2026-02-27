require('dotenv').config();
const {
  Client,
  GatewayIntentBits,
  ActionRowBuilder,
  RoleSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  PermissionFlagsBits,
  ChannelType,
  SlashCommandBuilder,
  REST,
  Routes,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const fs = require('fs').promises;
const crypto = require('crypto');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ],
});

const CONFIG_PATH = './config.json';
const PRIZES_PATH = './prizes.json';
const MSGLOG_PATH = './msglog.json';
const GIVEAWAYS_PATH = './giveaways.json';

let config = {
  botManagerRole: null,
  raffleManagerRole: null,
  chatLogChannel: null,
  spamLogChannel: null,
  blacklistRole: null,
  weekly: { active: false, channelId: null, drawTime: null, prize: null, winners: null, nextDraw: null, instanceId: null },
  daily:  { active: false, channelId: null, drawTime: null, prize: null, winners: null, nextDraw: null, instanceId: null },
};

let prizes = {};
let msgLog = { daily: {}, weekly: {} };
const spamTracker = new Map();
let messageCounter = 0;

const activeDrops = new Map();

async function loadData() {
  try { config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8')); } catch {}
  try { prizes = JSON.parse(await fs.readFile(PRIZES_PATH, 'utf8')); } catch { prizes = {}; }
  try { msgLog = JSON.parse(await fs.readFile(MSGLOG_PATH, 'utf8')) || { daily: {}, weekly: {} }; } catch { msgLog = { daily: {}, weekly: {} }; }

  try {
    const giveawaysData = JSON.parse(await fs.readFile(GIVEAWAYS_PATH, 'utf8'));
    for (const [msgId, data] of Object.entries(giveawaysData)) {
      activeDrops.set(msgId, {
        participants: new Set(data.participants),
        endTime: data.endTime,
        message: null,
        page: data.page || 0
      });
    }
  } catch {}
}

async function saveConfig() { await fs.writeFile(CONFIG_PATH, JSON.stringify(config, null, 2)); }
async function savePrizes() { await fs.writeFile(PRIZES_PATH, JSON.stringify(prizes, null, 2)); }
async function saveMsgLog() { await fs.writeFile(MSGLOG_PATH, JSON.stringify(msgLog, null, 2)); }
async function saveGiveaways() {
  const data = {};
  for (const [msgId, drop] of activeDrops) {
    data[msgId] = {
      participants: [...drop.participants],
      endTime: drop.endTime,
      page: drop.page || 0
    };
  }
  await fs.writeFile(GIVEAWAYS_PATH, JSON.stringify(data, null, 2));
}

function isBotManager(member) {
  if (member.id === member.guild.ownerId) return true;
  if (!config.botManagerRole) return member.permissions.has(PermissionFlagsBits.Administrator);
  return member.roles.cache.has(config.botManagerRole);
}

function generateUniqueId() {
  return crypto.randomBytes(8).toString('hex').toUpperCase();
}

function getNextDrawTime(timeStr = "10:00", daysLater) {
  if (!timeStr || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(timeStr)) timeStr = "10:00";
  const [h, m] = timeStr.split(':').map(Number);
  const now = new Date();
  let target = new Date(now);
  target.setUTCHours(h, m, 0, 0);
  if (target <= now) target.setUTCDate(target.getUTCDate() + daysLater);
  return target;
}

async function fetchAllMessagesAfter(channel, since) {
  const messages = [];
  let lastId = null;
  try {
    while (true) {
      const batch = await channel.messages.fetch({ limit: 100, before: lastId, cache: false }).catch(() => new Map());
      if (!batch.size) break;
      lastId = batch.last()?.id;
      messages.push(...[...batch.values()].filter(m => m.createdTimestamp > since && !m.author.bot));
      if (batch.size < 100) break;
    }
  } catch (err) {
    console.error('Message fetch error:', err);
  }
  return messages;
}

async function runDraw(type) {
  try {
    const r = config[type];
    if (!r || !r.active || !r.channelId) return;
    const ch = client.channels.cache.get(r.channelId);
    if (!ch) return;

    const since = new Date(Date.now() - (type === 'weekly' ? 7 : 1) * 86400000);
    const msgs = await fetchAllMessagesAfter(ch, since);

    let winnersList = 'No messages this period → no winners.';
    let winnerPings = '';

    if (msgs.length > 0) {
      const count = new Map();
      msgs.forEach(m => count.set(m.author.id, (count.get(m.author.id) || 0) + 1));

      let users = [...count.keys()], weights = [...count.values()];
      const winners = [];
      for (let i = 0; i < r.winners && users.length; i++) {
        const idx = weightedRandom(weights);
        winners.push(users[idx]);
        users.splice(idx, 1);
        weights.splice(idx, 1);
      }

      const date = new Date().toISOString().split('T')[0];
      winnerPings = winners.map(id => `<@${id}>`).join('\n');

      for (const uid of winners) {
        if (!prizes[uid]) prizes[uid] = [];
        prizes[uid].push({ prize: r.prize, date, id: generateUniqueId() });
      }
      await savePrizes();

      const winnerWord = r.winners === 1 ? 'Winner' : 'Winners';
      winnersList = `**${type.toUpperCase()} Chat Raffle ${winnerWord}**\n\n${winnerPings}`;
    }

    const winnersV2 = {
      flags: 32768,
      components: [{
        type: 17,
        accent_color: 0xFF001E,
        components: [
          {
            type: 10,
            content: winnersList
          }
        ]
      }]
    };

    await ch.send(winnersV2);

    const instanceId = r.instanceId;
    if (instanceId && msgLog[type] && msgLog[type][instanceId]) {
      delete msgLog[type][instanceId];
      await saveMsgLog();
    }

    const days = type === 'weekly' ? 7 : 1;
    const newInstanceId = generateUniqueId();
    r.instanceId = newInstanceId;
    r.nextDraw = getNextDrawTime(r.drawTime, days).toISOString();
    r.active = true;
    await saveConfig();

    const nextDraw = new Date(r.nextDraw);
    const raffleV2 = {
      flags: 32768,
      components: [{
        type: 17,
        accent_color: 0xFF001E,
        components: [
          {
            type: 10,
            content: `## <a:emoji:1468753405316169967> ${type === 'weekly' ? 'Weekly' : 'Daily'} Chat Raffle\n**Prize**: ${r.prize}\n\n<:star:1468752797569908992> **${r.winners} ${r.winners === 1 ? 'WINNER' : 'WINNERS'} ${type.toUpperCase()}** <:star:1468752797569908992>`
          },
          { type: 14, spacing: 2 },
          {
            type: 10,
            content: "Every message sent is automatically included in each draw. If you win, please open a https://discord.com/channels/1178164148643823666/1183283096972427305 to claim your payment."
          },
          { type: 14, spacing: 2 },
          {
            type: 10,
            content: `Drawing: <t:${Math.floor(nextDraw.getTime() / 1000)}:R> <a:emoji:1468753405316169967>`
          },
          { type: 14, spacing: 2 },
          { type: 12, items: [{ media: { url: "https://infinityforlife.github.io/payouts/images/raffle.png" } }] }
        ]
      }]
    };

    await ch.send(raffleV2);
  } catch (err) {
    console.error('runDraw error:', err);
  }
}

function weightedRandom(weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < weights.length; i++) {
    if (r < weights[i]) return i;
    r -= weights[i];
  }
  return 0;
}

setInterval(async () => {
  const now = new Date();
  for (const type of ['weekly', 'daily']) {
    const r = config[type];
    if (r && r.active && r.nextDraw && now >= new Date(r.nextDraw)) {
      await runDraw(type).catch(console.error);
    }
  }
  await saveMsgLog().catch(console.error);
}, 60000);

client.on('messageCreate', async message => {
  if (message.author.bot || !message.guild || !message.channel) return;
  if (config.chatLogChannel !== message.channel.id) return;

  const userId = message.author.id;
  const now = Date.now();
  const channelId = message.channel.id;
  const guildId = message.guild.id;

  messageCounter++;
  if (messageCounter >= 2000 || Math.random() < 0.0005) {
    messageCounter = 0;

    const endTime = Date.now() + 30 * 60 * 1000;

    const dropMsg = await message.channel.send({
      flags: 32768,
      components: [
        {
          type: 17,
          accent_color: 5763719,
          components: [
            {
              type: 10,
              content: "## 100 Robux Drop \nClick 🎉 button to enter!\n**Winners:** 1\n**Ends:** <t:" + Math.floor(endTime / 1000) + ":R>"
            },
            {
              type: 12,
              items: [{ media: { url: "https://i.postimg.cc/gkwyj4vd/green.png" } }]
            }
          ]
        },
        {
          type: 1,
          components: [
            {
              style: 1,
              type: 2,
              label: "0",
              emoji: { name: "🎉" },
              custom_id: "drop_enter"
            },
            {
              style: 2,
              type: 2,
              label: "Participants",
              emoji: { name: "👥" },
              custom_id: "drop_participants"
            }
          ]
        }
      ]
    });

    activeDrops.set(dropMsg.id, {
      participants: new Set(),
      endTime,
      message: dropMsg,
      page: 0
    });
    await saveGiveaways();

    setTimeout(async () => {
      if (!activeDrops.has(dropMsg.id)) return;
      const data = activeDrops.get(dropMsg.id);
      const participants = [...data.participants];

      const updatedComponents = dropMsg.components.map(row => {
        if (row.type === 1) {
          return new ActionRowBuilder().addComponents(
            row.components.map(c => ButtonBuilder.from(c).setDisabled(true))
          );
        }
        return row;
      });

      if (participants.length === 0) {
        await dropMsg.edit({
          content: 'Giveaway ended — no one entered.',
          components: updatedComponents
        }).catch(console.error);
      } else {
        const winnerId = participants[Math.floor(Math.random() * participants.length)];
        await dropMsg.edit({
          content: null,
          embeds: [{ description: `**Winner:** <@${winnerId}>`, color: 5763719 }],
          components: updatedComponents
        }).catch(console.error);

        await message.channel.send({
          embeds: [{
            description: `<@${winnerId}> has won the giveaway of 100 Robux\n\n> Reroll Command. \`/reroll message_id:${dropMsg.id}\``,
            image: { url: "https://i.postimg.cc/zBFbCqYc/Untitled_design_(2).gif" },
            color: 5763719
          }]
        }).catch(console.error);
      }

      activeDrops.delete(dropMsg.id);
      await saveGiveaways();
    }, 30 * 60 * 1000);
  }

  if (!spamTracker.has(userId)) spamTracker.set(userId, []);
  const times = spamTracker.get(userId);
  times.push(now);
  while (times.length && times[0] < now - 60000) times.shift();

  const in10s = times.filter(t => t > now - 10000).length;
  const in60s = times.length;

  if (in10s >= 5 || in60s >= 25) {
    for (const type of ['daily', 'weekly']) {
      const r = config[type];
      if (r.active && r.channelId === channelId && r.instanceId && msgLog[type] && msgLog[type][r.instanceId] && msgLog[type][r.instanceId][guildId] && msgLog[type][r.instanceId][guildId][channelId]) {
        const counts = msgLog[type][r.instanceId][guildId][channelId];
        const entriesLost = counts[userId]?.count || 0;
        if (entriesLost > 0) {
          delete counts[userId];
          await saveMsgLog();

          if (config.spamLogChannel) {
            const spamChannel = client.channels.cache.get(config.spamLogChannel);
            if (spamChannel) {
              spamChannel.send({
                flags: 32768,
                components: [{
                  type: 17,
                  accent_color: 15548997,
                  components: [
                    { type: 10, content: "## <a:LINE:1468795406875103473> User Spam Detected <a:LINE:1468795406875103473>" },
                    { type: 14 },
                    {
                      type: 10,
                      content: `**User:** <@${userId}> (${userId})\n\n**Entries deducted:** ${entriesLost}\n\n**Reason:** Rapid messaging detected`
                    },
                    { type: 14 },
                    { type: 12, items: [{ media: { url: "https://i.postimg.cc/Y28hX9Wb/Untitled-design_(4).gif" } }] }
                  ]
                }]
              }).catch(() => {});
            }
          }
        }
      }
    }
    spamTracker.delete(userId);
  }

  for (const type of ['daily', 'weekly']) {
    const r = config[type];
    if (r.active && r.channelId === channelId && r.instanceId) {
      if (!msgLog[type]) msgLog[type] = {};
      if (!msgLog[type][r.instanceId]) msgLog[type][r.instanceId] = {};
      if (!msgLog[type][r.instanceId][guildId]) msgLog[type][r.instanceId][guildId] = {};
      if (!msgLog[type][r.instanceId][guildId][channelId]) msgLog[type][r.instanceId][guildId][channelId] = {};

      const counts = msgLog[type][r.instanceId][guildId][channelId];
      if (!counts[userId]) counts[userId] = { count: 0, lastUpdated: 0 };
      counts[userId].count += 1;
      counts[userId].lastUpdated = now;
    }
  }

  await saveMsgLog().catch(() => {});
});

client.on('interactionCreate', async interaction => {
  if (interaction.isButton()) {
    const { customId, message } = interaction;

    if (customId === 'drop_enter') {
      if (!activeDrops.has(message.id)) return interaction.reply({ content: 'This giveaway has ended.', flags: MessageFlags.Ephemeral });

      const data = activeDrops.get(message.id);
      if (data.participants.has(interaction.user.id)) {
        return interaction.reply({
          content: 'You are already entered. Do you want to leave?',
          components: [
            new ActionRowBuilder().addComponents(
              new ButtonBuilder()
                .setCustomId(`drop_leave_${message.id}`)
                .setLabel('Leave Giveaway')
                .setStyle(ButtonStyle.Danger),
              new ButtonBuilder()
                .setCustomId('drop_stay')
                .setLabel('Stay Entered')
                .setStyle(ButtonStyle.Secondary)
            )
          ],
          flags: MessageFlags.Ephemeral
        });
      }

      data.participants.add(interaction.user.id);
      await saveGiveaways();

      const updatedComponents = message.components.map((originalRow) => {
        if (originalRow.type === 1) {
          return new ActionRowBuilder().addComponents(
            originalRow.components.map((originalComp) => {
              const comp = ButtonBuilder.from(originalComp);
              if (comp.data.custom_id === 'drop_enter') {
                comp.setLabel(data.participants.size.toString());
              }
              return comp;
            })
          );
        }
        return originalRow;
      });

      await message.edit({ components: updatedComponents }).catch(console.error);

      return interaction.reply({ content: 'You entered the giveaway!', flags: MessageFlags.Ephemeral });
    }

    if (customId.startsWith('drop_leave_')) {
      const msgId = customId.split('_')[2];
      if (!activeDrops.has(msgId)) return interaction.update({ content: 'Giveaway already ended.', components: [] });

      const data = activeDrops.get(msgId);

      if (!data.participants.has(interaction.user.id)) {
        return interaction.update({ content: 'You were not entered anyway.', components: [] });
      }

      data.participants.delete(interaction.user.id);
      await saveGiveaways();

      const updatedComponents = message.components.map((originalRow) => {
        if (originalRow.type === 1) {
          return new ActionRowBuilder().addComponents(
            originalRow.components.map((originalComp) => {
              const comp = ButtonBuilder.from(originalComp);
              if (comp.data.custom_id === 'drop_enter') {
                comp.setLabel(data.participants.size.toString());
              }
              return comp;
            })
          );
        }
        return originalRow;
      });

      await message.edit({ components: updatedComponents }).catch(console.error);

      return interaction.update({
        content: 'You have left the giveaway.',
        components: []
      });
    }

    if (customId === 'drop_stay') {
      return interaction.update({ content: 'You remain entered.', components: [] });
    }

    if (customId === 'drop_participants') {
      if (!activeDrops.has(message.id)) return interaction.reply({ content: 'This giveaway has ended.', flags: MessageFlags.Ephemeral });

      const data = activeDrops.get(message.id);
      const participants = [...data.participants];
      const page = data.page || 0;
      const perPage = 10;
      const totalPages = Math.ceil(participants.length / perPage);
      const start = page * perPage;
      const end = start + perPage;
      const pageUsers = participants.slice(start, end);

      let desc = pageUsers.length > 0
        ? pageUsers.map(id => `- <@${id}> (${id})`).join('\n')
        : 'No participants yet.';

      await interaction.reply({
        embeds: [{
          title: "Giveaway Participants",
          color: 8421504,
          description: desc,
          image: { url: "https://i.postimg.cc/BvfrLpXM/grey.png" }
        }],
        components: totalPages > 1 ? [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId(`drop_prev_${message.id}`)
              .setEmoji('◀️')
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page === 0),
            new ButtonBuilder()
              .setCustomId(`drop_next_${message.id}`)
              .setEmoji('▶️')
              .setStyle(ButtonStyle.Secondary)
              .setDisabled(page >= totalPages - 1)
          )
        ] : [],
        flags: MessageFlags.Ephemeral
      });
    }

    if (customId.startsWith('drop_prev_') || customId.startsWith('drop_next_')) {
      const dropId = customId.split('_')[2];
      if (!activeDrops.has(dropId)) return interaction.reply({ content: 'Giveaway ended.', flags: MessageFlags.Ephemeral });

      const data = activeDrops.get(dropId);
      let page = data.page || 0;
      if (customId.startsWith('drop_prev_')) page = Math.max(0, page - 1);
      if (customId.startsWith('drop_next_')) page += 1;

      data.page = page;
      activeDrops.set(dropId, data);
      await saveGiveaways();

      await interaction.deferUpdate();
      const fakeInteraction = { ...interaction, customId: 'drop_participants', message };
      client.emit('interactionCreate', fakeInteraction);
    }
  }

  if (interaction.isChatInputCommand()) {
    await interaction.deferReply().catch(() => {});

    const { commandName, member, options, guild } = interaction;

    if (commandName === 'setup') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      const getRole = id => id && guild.roles.cache.get(id) ? `<@&${id}>` : 'None';
      const getChannel = id => id && guild.channels.cache.get(id) ? `<#${id}>` : 'None';

      const v2Panel = {
        flags: 32768,
        components: [{
          type: 17,
          accent_color: 16711680,
          components: [
            {
              type: 10,
              content: "# Ethan's Utilities 2.0\n### Bot Configuration Panel"
            },
            { type: 14 },
            {
              type: 10,
              content: "## Manager Roles\n"
            },
            {
              type: 10,
              content: `> **Bot Administrator**\n> Current: ${getRole(config.botManagerRole)}\n`
            },
            {
              type: 1,
              components: [
                new RoleSelectMenuBuilder()
                  .setCustomId('config_bot_manager')
                  .setPlaceholder('Select Bot Administrator Role')
                  .setMinValues(0)
                  .setMaxValues(1)
              ]
            },
            {
              type: 10,
              content: `> **Raffle Manager**\n> Current: ${getRole(config.raffleManagerRole)}\n`
            },
            {
              type: 1,
              components: [
                new RoleSelectMenuBuilder()
                  .setCustomId('config_raffle_manager')
                  .setPlaceholder('Select Raffle Manager Role')
                  .setMinValues(0)
                  .setMaxValues(1)
              ]
            },
            { type: 14 },
            {
              type: 10,
              content: "## Logging Configuration\n"
            },
            {
              type: 10,
              content: `> **Chat Logs Channel**\n> Current: ${getChannel(config.chatLogChannel)}\n`
            },
            {
              type: 1,
              components: [
                new ChannelSelectMenuBuilder()
                  .setCustomId('config_chat_log')
                  .setPlaceholder('Select Chat Logs Channel')
                  .setChannelTypes([ChannelType.GuildText])
                  .setMinValues(0)
                  .setMaxValues(1)
              ]
            },
            {
              type: 10,
              content: `> **Spam Detection Channel**\n> Current: ${getChannel(config.spamLogChannel)}`
            },
            {
              type: 1,
              components: [
                new ChannelSelectMenuBuilder()
                  .setCustomId('config_spam_log')
                  .setPlaceholder('Select Spam Detection Channel')
                  .setChannelTypes([ChannelType.GuildText])
                  .setMinValues(0)
                  .setMaxValues(1)
              ]
            },
            { type: 14 },
            {
              type: 10,
              content: "## Restrictions"
            },
            {
              type: 10,
              content: `> **Blacklist Role**\n> Members with this role cannot access raffles nor use the bot\n> Current: ${getRole(config.blacklistRole)}\n`
            },
            {
              type: 1,
              components: [
                new RoleSelectMenuBuilder()
                  .setCustomId('config_blacklist_role')
                  .setPlaceholder('Select Blacklist Role')
                  .setMinValues(0)
                  .setMaxValues(1)
              ]
            },
            { type: 14 },
            {
              type: 12,
              items: [{ media: { url: "https://i.postimg.cc/Y28hX9Wb/Untitled-design_(4).gif" } }]
            }
          ]
        }]
      };

      await interaction.channel.send(v2Panel);

      return interaction.editReply({
        content: "Configuration panel sent below 👇\n\nAfter changing something → run /setup again to see updated values.",
        flags: MessageFlags.Ephemeral
      });
    }

    if (interaction.isRoleSelectMenu() || interaction.isChannelSelectMenu()) {
      if (!isBotManager(interaction.member)) return interaction.reply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      let key, label;
      switch (interaction.customId) {
        case 'config_bot_manager':    key = 'botManagerRole';    label = 'Bot Administrator'; break;
        case 'config_raffle_manager': key = 'raffleManagerRole'; label = 'Raffle Manager'; break;
        case 'config_chat_log':       key = 'chatLogChannel';    label = 'Chat Logs Channel'; break;
        case 'config_spam_log':       key = 'spamLogChannel';    label = 'Spam Detection Channel'; break;
        case 'config_blacklist_role': key = 'blacklistRole';     label = 'Blacklist Role'; break;
        default: return;
      }

      const value = interaction.values[0] || null;
      config[key] = value;
      await saveConfig();

      await interaction.update({
        content: `✅ **${label}** set to ${value ? `<${key.includes('Channel') ? '#' : '&'}${value}>` : 'None'}\n\nRun /setup again to refresh the panel.`,
        components: []
      });
    }

    if (commandName === 'serverinfo') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'Only bot managers can use this command.', flags: MessageFlags.Ephemeral });

      const owner = await guild.fetchOwner().catch(() => null);
      const ownerMention = owner ? `<@${owner.id}>` : 'Unknown';
      const ownerId = owner ? owner.id : 'Unknown';

      const created = guild.createdAt;
      const createdLong = `<t:${Math.floor(created / 1000)}:F>`;
      const createdRelative = `<t:${Math.floor(created / 1000)}:R>`;

      const serverIcon = guild.iconURL({ size: 512, format: 'png' }) || 'https://i.postimg.cc/Z55CNyKW/Untitled-design.gif';

      const content = `## ${guild.name} | Server Information\n\n<:Crown:1474953736466993162> **Owner:** ${ownerMention} (\`${ownerId}\`)\n**Server ID:** \`${guild.id}\`\n\n<:Created:1474954833718018079> **Created:** ${createdLong} - ${createdRelative}\n<:Member:1474955207124324555> **Members:** ${guild.memberCount}\n<:List:1474880289775030353> **Roles:** ${guild.roles.cache.size}\n<:BoostLevel:1474954504645644288> **Boost Level:** ${guild.premiumTier}`;

      await interaction.editReply({
        flags: 32768,
        components: [{
          type: 17,
          accent_color: 16777215,
          components: [
            {
              type: 9,
              components: [{ type: 10, content }],
              accessory: { type: 11, media: { url: serverIcon } }
            },
            { type: 14 },
            {
              type: 12,
              items: [{ media: { url: "https://i.postimg.cc/Z55CNyKW/Untitled-design.gif" } }]
            }
          ]
        }]
      });
    }

    if (commandName === 'infouser') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'Only bot managers can use this command.', flags: MessageFlags.Ephemeral });

      const target = options.getUser('user') || interaction.user;
      let memberTarget;
      try {
        memberTarget = await guild.members.fetch(target.id);
      } catch {
        return interaction.editReply({ content: 'Could not find that user in this server.', flags: MessageFlags.Ephemeral });
      }

      const created = target.createdAt;
      const joined = memberTarget.joinedAt;
      const now = Date.now();

      const accountAgeDays = Math.floor((now - created) / 86400000);
      const suspicious = accountAgeDays < 30 ? '<:RedCheck:1474917760306778243>' : '<:GreenX:1474917900484608081>';

      const booster = memberTarget.premiumSince ? 'Yes' : 'No';

      const roles = memberTarget.roles.cache
        .filter(r => r.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .map(r => `\`${r.name}\``);

      let rolesStr = roles.slice(0, 10).join(' | ');
      if (roles.length > 10) rolesStr += ` | +${roles.length - 10} more`;

      const perms = memberTarget.permissions.toArray();
      const permsStr = perms.length > 0 ? perms.join(', ') : 'None';

      const invitedBy = 'Vanity / Unknown';

      const createdFull = `<t:${Math.floor(created / 1000)}:F> • <t:${Math.floor(created / 1000)}:R>`;
      const joinedFull = joined ? `<t:${Math.floor(joined / 1000)}:F>` : 'Unknown';

      const content = `## <:User:1474880643119976582> User Information\n### ${target.displayName}\n\n**Display Name:** ${target.displayName}\n**Username:** ${target.username}\n**User ID:** \`${target.id}\`\n\n<:Joined:1474881860982145114> **Account Created:** ${createdFull}\n📥 **Joined Server:** ${joinedFull}\n\n<:Booster:1474932880651194408> **Booster Status:** ${booster}\n<:UserWarning:1474919771601502473> Suspicious: ${suspicious}\n\n🤝 **Invited By:** ${invitedBy}\n\n━━━ Server Details ━━━\n<:List:1474880289775030353> **Roles:** ${rolesStr}\n\n<:Permissions:1474881511915524096> **Permissions:** ${permsStr}`;

      await interaction.editReply({
        flags: 32768,
        components: [{
          type: 17,
          accent_color: 16777215,
          components: [
            {
              type: 9,
              components: [{ type: 10, content }],
              accessory: { type: 11, media: { url: target.displayAvatarURL({ size: 512, format: 'png' }) } }
            },
            { type: 14 },
            {
              type: 1,
              components: [
                { style: 4, type: 2, label: "Ban", custom_id: `p_ban_${target.id}` },
                { style: 3, type: 2, label: "Kick", custom_id: `p_kick_${target.id}` },
                { style: 2, type: 2, label: "Blacklist", custom_id: `p_blacklist_${target.id}` }
              ]
            },
            { type: 14 },
            { type: 12, items: [{ media: { url: "https://i.postimg.cc/Z55CNyKW/Untitled-design.gif" } }] }
          ]
        }]
      });
    }

    if (commandName === 'blacklist' || commandName === 'unblacklist') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'Only bot managers can manage blacklists.', flags: MessageFlags.Ephemeral });

      if (!config.blacklistRole) return interaction.editReply({ content: 'No blacklist role set. Use /setup.', flags: MessageFlags.Ephemeral });

      const target = options.getMember('user');
      if (!target) return interaction.editReply({ content: 'Please provide a valid user.', flags: MessageFlags.Ephemeral });

      try {
        if (commandName === 'blacklist') {
          await target.roles.add(config.blacklistRole);
          await interaction.editReply({ content: `<@${target.id}> has been **blacklisted**.` });
        } else {
          await target.roles.remove(config.blacklistRole);
          await interaction.editReply({ content: `<@${target.id}> has been **unblacklisted**.` });
        }
      } catch (err) {
        console.error(err);
        await interaction.editReply({ content: 'Failed to update role — check bot permissions or role hierarchy.' });
      }
    }

    if (commandName === 'raffleentries') {
      const type = options.getString('type');
      const target = options.getUser('user') || interaction.user;

      if (!config[type] || !config[type].active || !config[type].instanceId) {
        return interaction.editReply({ content: `No active ${type} raffle right now.` });
      }

      const instanceId = config[type].instanceId;
      const guildId = interaction.guild.id;
      const channelId = config.chatLogChannel;

      if (!msgLog[type]?.[instanceId]?.[guildId]?.[channelId]) {
        return interaction.editReply({ content: `No entries yet for ${type}.` });
      }

      const counts = msgLog[type][instanceId][guildId][channelId];
      const userEntries = counts[target.id]?.count || 0;

      let totalEntries = 0;
      for (const uid in counts) totalEntries += counts[uid].count;

      const chance = totalEntries > 0 ? ((userEntries / totalEntries) * 100).toFixed(2) : 0;

      const entriesEmbed = {
        flags: 32768,
        components: [{
          type: 17,
          accent_color: 16777215,
          components: [
            {
              type: 9,
              components: [
                {
                  type: 10,
                  content: `### Raffle Entries Overview \n<@${target.id}> currently has **${userEntries}** entries in the raffle.\n\nTheir chances of winning is **${chance}%**`
                }
              ],
              accessory: {
                type: 11,
                media: { url: target.displayAvatarURL({ format: 'png', size: 128 }) }
              }
            },
            { type: 14 },
            {
              type: 12,
              items: [{ media: { url: "https://i.postimg.cc/Z55CNyKW/Untitled-design.gif" } }]
            }
          ]
        }]
      };

      return interaction.editReply(entriesEmbed);
    }

    if (commandName === 'weeklyraffle' || commandName === 'dailyraffle') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      const type = commandName === 'weeklyraffle' ? 'weekly' : 'daily';

      const time = options.getString('time') || '10:00';
      const prize = options.getString('prize');
      const winners = options.getInteger('winners');
      const channel = options.getChannel('channel');

      if (!prize || !winners || !channel) {
        return interaction.editReply({ content: 'Missing fields.', flags: MessageFlags.Ephemeral });
      }

      const days = type === 'weekly' ? 7 : 1;
      const since = new Date(Date.now() - days * 86400000);
      const msgs = await fetchAllMessagesAfter(channel, since);
      const activeUsers = new Set(msgs.map(m => m.author.id));
      const entryCount = activeUsers.size;

      const nextDraw = getNextDrawTime(time, days);
      const newInstanceId = generateUniqueId();

      config[type] = {
        active: true,
        channelId: channel.id,
        drawTime: time,
        prize,
        winners,
        nextDraw: nextDraw.toISOString(),
        instanceId: newInstanceId
      };
      await saveConfig();

      const raffleV2 = {
        flags: 32768,
        components: [{
          type: 17,
          accent_color: 0xFF001E,
          components: [
            {
              type: 10,
              content: `## 🎉 ${type === 'weekly' ? 'Weekly' : 'Daily'} Chat Raffle\n**Prize**: ${prize}\n\n<:star:1468752797569908992> **${winners} ${winners === 1 ? 'WINNER' : 'WINNERS'} ${type.toUpperCase()}** <:star:1468752797569908992>`
            },
            { type: 14, spacing: 2 },
            {
              type: 10,
              content: "Every message sent is automatically included in each draw. If you win, please open a https://discord.com/channels/1178164148643823666/1183283096972427305 to claim your payment."
            },
            { type: 14, spacing: 2 },
            {
              type: 10,
              content: `Drawing: <t:${Math.floor(nextDraw.getTime() / 1000)}:R> <a:emoji:1468753405316169967>`
            },
            { type: 14, spacing: 2 },
            { type: 12, items: [{ media: { url: "https://infinityforlife.github.io/payouts/images/raffle.png" } }] }
          ]
        }]
      };

      await channel.send(raffleV2);

      return interaction.editReply({
        content: `Started! Next draw: <t:${Math.floor(nextDraw.getTime() / 1000)}:R>\n\n**Entry check**: ${entryCount} active users in the last ${days} day(s) → ${entryCount} total entries.`
      });
    }

    if (commandName === 'rafflestop') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      const channel = options.getChannel('channel');
      const win = options.getBoolean('win') ?? true;
      const looped = options.getBoolean('looped') ?? false;
      const stopType = options.getString('type') || 'both';

      const typesToStop = [];
      if (stopType === 'daily' || stopType === 'both') typesToStop.push('daily');
      if (stopType === 'weekly' || stopType === 'both') typesToStop.push('weekly');

      for (const type of typesToStop) {
        const r = config[type];
        if (r.active && r.channelId === channel.id) {
          if (win) {
            await runDraw(type);
            await channel.send({ content: `**${type.toUpperCase()} raffle ended and winners announced.**` });
          }
          config[type].active = false;
          config[type].nextDraw = null;
          config[type].instanceId = null;
        }
      }
      await saveConfig();

      if (looped) {
        for (const type of typesToStop) {
          const r = config[type];
          if (!r.active) {
            const days = type === 'weekly' ? 7 : 1;
            const newInstanceId = generateUniqueId();
            config[type] = {
              active: true,
              channelId: channel.id,
              drawTime: r.drawTime || "10:00",
              prize: r.prize,
              winners: r.winners,
              nextDraw: getNextDrawTime(r.drawTime || "10:00", days).toISOString(),
              instanceId: newInstanceId
            };
            await saveConfig();

            const nextDraw = new Date(config[type].nextDraw);
            const raffleV2 = {
              flags: 32768,
              components: [{
                type: 17,
                accent_color: 0xFF001E,
                components: [
                  {
                    type: 10,
                    content: `## <a:emoji:1468753405316169967> ${type === 'weekly' ? 'Weekly' : 'Daily'} Chat Raffle\n**Prize**: ${config[type].prize}\n\n<:star:1468752797569908992> **${config[type].winners} ${config[type].winners === 1 ? 'WINNER' : 'WINNERS'} ${type.toUpperCase()}** <:star:1468752797569908992>`
                  },
                  { type: 14, spacing: 2 },
                  {
                    type: 10,
                    content: "Every message sent is automatically included in each draw. If you win, please open a https://discord.com/channels/1178164148643823666/1183283096972427305 to claim your payment."
                  },
                  { type: 14, spacing: 2 },
                  {
                    type: 10,
                    content: `Drawing: <t:${Math.floor(nextDraw.getTime() / 1000)}:R> <a:emoji:1468753405316169967>`
                  },
                  { type: 14, spacing: 2 },
                  { type: 12, items: [{ media: { url: "https://infinityforlife.github.io/payouts/images/raffle.png" } }] }
                ]
              }]
            };
            await channel.send(raffleV2);
          }
        }
      }

      return interaction.editReply({ content: 'Raffle(s) stopped successfully.' });
    }

    if (commandName === 'killswitch') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      config.weekly.active = false;
      config.daily.active = false;
      config.weekly.nextDraw = null;
      config.daily.nextDraw = null;
      config.weekly.instanceId = null;
      config.daily.instanceId = null;
      prizes = {};
      msgLog = { daily: {}, weekly: {} };

      await saveConfig();
      await savePrizes();
      await saveMsgLog();

      return interaction.editReply({ content: 'Killswitch activated — everything stopped and reset.' });
    }

    if (commandName === 'clearmsgs') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      const target = options.getString('target').toLowerCase();

      if (target === 'all') {
        msgLog = { daily: {}, weekly: {} };
        await saveMsgLog();
        return interaction.editReply({ content: 'Cleared all message counts.' });
      }

      const guildId = interaction.guild.id;
      const channelId = config.chatLogChannel;
      if (channelId) {
        for (const type of ['daily', 'weekly']) {
          if (config[type].instanceId && msgLog[type] && msgLog[type][config[type].instanceId] && msgLog[type][config[type].instanceId][guildId] && msgLog[type][config[type].instanceId][guildId][channelId]) {
            delete msgLog[type][config[type].instanceId][guildId][channelId][target];
          }
        }
      }
      await saveMsgLog();
      return interaction.editReply({ content: `Cleared counts for user ${target}.` });
    }

    if (commandName === 'viewmsglog') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      const type = options.getString('type');
      const target = options.getUser('user');
      const guildId = interaction.guild.id;
      const channelId = config.chatLogChannel;

      if (!channelId || !config[type]?.instanceId || !msgLog[type] || !msgLog[type][config[type].instanceId] || !msgLog[type][config[type].instanceId][guildId] || !msgLog[type][config[type].instanceId][guildId][channelId]) {
        return interaction.editReply({ content: `No data for ${type} yet.` });
      }

      const counts = msgLog[type][config[type].instanceId][guildId][channelId];

      let content = '';
      if (target) {
        const data = counts[target.id];
        content = data 
          ? `[@${target.username}] | ${target.id} | Messages: **${data.count}** | Last: ${data.lastUpdated ? `<t:${Math.floor(data.lastUpdated / 1000)}:R>` : 'never'}`
          : `${target} has **0** messages.`;
      } else {
        const sorted = Object.entries(counts)
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 10);

        content = sorted.map(([uid, data]) => {
          const last = data.lastUpdated ? `<t:${Math.floor(data.lastUpdated / 1000)}:R>` : 'never';
          return `[@<@${uid}>] | ${uid} | Messages: **${data.count}** | Last: ${last}`;
        }).join('\n') || 'No data yet.';
      }

      const viewEmbed = {
        flags: 32768,
        components: [{
          type: 17,
          accent_color: 16777215,
          components: [
            { type: 10, content: "## Raffle Message Logs" },
            { type: 14 },
            { type: 10, content: content },
            { type: 14 },
            { type: 12, items: [{ media: { url: "https://i.postimg.cc/Z55CNyKW/Untitled-design.gif" } }] }
          ]
        }]
      };

      return interaction.editReply(viewEmbed);
    }

    if (commandName === 'checkprizes') {
      const target = options.getUser('user') || interaction.user;
      if (target.id !== interaction.user.id && !isBotManager(member)) {
        return interaction.editReply({ content: 'You can only view your own prizes.', flags: MessageFlags.Ephemeral });
      }

      const list = (prizes[target.id] || []).map(p => `${p.prize} [${p.date}] \`${p.id}\``).join('\n') || 'No prizes yet.';

      const prizesV2 = {
        flags: 32768,
        components: [{
          type: 17,
          accent_color: 5763719,
          components: [
            { type: 10, content: `## 💸 - ${target}` },
            { type: 14 },
            { type: 10, content: list },
            { type: 14 },
            { type: 12, items: [{ media: { url: "https://i.postimg.cc/gkwyj4vd/green.png" } }] }
          ]
        }]
      };

      return interaction.editReply(prizesV2);
    }

    if (commandName === 'prizesclaimed') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      const user = options.getUser('user');
      const idOrAll = options.getString('id').trim().toLowerCase();

      if (!prizes[user.id]) return interaction.editReply({ content: 'No prizes found.' });

      if (idOrAll === 'all') {
        delete prizes[user.id];
        await savePrizes();
        return interaction.editReply({ content: `Cleared all prizes for ${user}.` });
      }

      const lenBefore = prizes[user.id].length;
      prizes[user.id] = prizes[user.id].filter(p => p.id !== idOrAll);
      if (prizes[user.id].length === lenBefore) return interaction.editReply({ content: 'Prize ID not found.' });
      if (prizes[user.id].length === 0) delete prizes[user.id];
      await savePrizes();

      return interaction.editReply({ content: `Removed prize \`${idOrAll}\` for ${user}.` });
    }

    if (commandName === 'reroll') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', flags: MessageFlags.Ephemeral });

      const msgId = options.getString('message_id');

      let drop = activeDrops.get(msgId);

      if (!drop) {
        let channel = interaction.channel;
        if (!channel && config.chatLogChannel) channel = client.channels.cache.get(config.chatLogChannel);
        if (!channel) return interaction.editReply({ content: 'Cannot find channel.' });

        let msg;
        try {
          msg = await channel.messages.fetch(msgId);
        } catch {
          return interaction.editReply({ content: 'Could not find that message.' });
        }

        if (msg.embeds?.[0]?.description?.includes('Winner:')) {
          return interaction.editReply({ content: 'Giveaway already ended. No reroll possible without saved participants.' });
        }

        return interaction.editReply({ content: 'No participant data found for that message ID.' });
      }

      if (drop.participants.size === 0) {
        return interaction.editReply({ content: 'No participants in this giveaway.' });
      }

      const participants = [...drop.participants];
      const newWinnerId = participants[Math.floor(Math.random() * participants.length)];

      await interaction.channel.send({
        embeds: [{
          description: `<@${newWinnerId}> has won the giveaway of 100 Robux (reroll)\n\n> Reroll Command. \`/reroll message_id:${msgId}\``,
          image: { url: "https://i.postimg.cc/zBFbCqYc/Untitled_design_(2).gif" },
          color: 5763719
        }]
      });

      return interaction.editReply({ content: `Rerolled! New winner: <@${newWinnerId}>` });
    }
  }
});

client.once('clientReady', async () => {
  await loadData();
  console.log(`Logged in as ${client.user.tag}`);

  client.user.setPresence({
    status: 'dnd',
    activities: [{ name: 'discord.gg/ethansworld', type: 4 }]
  });

  for (const [msgId, data] of activeDrops) {
    const remaining = data.endTime - Date.now();
    if (remaining <= 0) {
      const ch = client.channels.cache.get(config.chatLogChannel);
      if (ch) {
        const dropMsg = await ch.messages.fetch(msgId).catch(() => null);
        if (dropMsg) {
          const participants = [...data.participants];
          const updatedComponents = dropMsg.components.map(row => {
            if (row.type === 1) {
              return new ActionRowBuilder().addComponents(
                row.components.map(c => ButtonBuilder.from(c).setDisabled(true))
              );
            }
            return row;
          });

          if (participants.length === 0) {
            await dropMsg.edit({ content: 'Giveaway ended — no one entered.', components: updatedComponents }).catch(console.error);
          } else {
            const winnerId = participants[Math.floor(Math.random() * participants.length)];
            await dropMsg.edit({
              content: null,
              embeds: [{ description: `**Winner:** <@${winnerId}>`, color: 5763719 }],
              components: updatedComponents
            }).catch(console.error);

            await ch.send({
              embeds: [{
                description: `<@${winnerId}> has won the giveaway of 100 Robux (recovered after restart)`,
                image: { url: "https://i.postimg.cc/zBFbCqYc/Untitled_design_(2).gif" },
                color: 5763719
              }]
            }).catch(console.error);
          }
        }
      }
      activeDrops.delete(msgId);
      await saveGiveaways();
    } else {
      setTimeout(async () => {
        if (!activeDrops.has(msgId)) return;
        const d = activeDrops.get(msgId);
        const ch = client.channels.cache.get(config.chatLogChannel);
        if (!ch) return;
        const m = await ch.messages.fetch(msgId).catch(() => null);
        if (!m) return;

        const participants = [...d.participants];
        const updatedComponents = m.components.map(row => {
          if (row.type === 1) {
            return new ActionRowBuilder().addComponents(
              row.components.map(c => ButtonBuilder.from(c).setDisabled(true))
            );
          }
          return row;
        });

        if (participants.length === 0) {
          await m.edit({ content: 'Giveaway ended — no one entered.', components: updatedComponents }).catch(console.error);
        } else {
          const winnerId = participants[Math.floor(Math.random() * participants.length)];
          await m.edit({
            content: null,
            embeds: [{ description: `**Winner:** <@${winnerId}>`, color: 5763719 }],
            components: updatedComponents
          }).catch(console.error);

          await ch.send({
            embeds: [{
              description: `<@${winnerId}> has won the giveaway of 100 Robux`,
              image: { url: "https://i.postimg.cc/zBFbCqYc/Untitled_design_(2).gif" },
              color: 5763719
            }]
          }).catch(console.error);
        }

        activeDrops.delete(msgId);
        await saveGiveaways();
      }, remaining);
    }
  }

  const commands = [
    new SlashCommandBuilder()
      .setName('setup')
      .setDescription('Open bot configuration panel')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName('serverinfo')
      .setDescription('View server information panel (bot managers only)')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName('infouser')
      .setDescription('Show detailed user information panel (admin only)')
      .addUserOption(o => o.setName('user').setDescription('The user to inspect').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName('blacklist')
      .setDescription('Blacklist a user (adds blacklist role)')
      .addUserOption(o => o.setName('user').setDescription('User to blacklist').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName('unblacklist')
      .setDescription('Unblacklist a user (removes blacklist role)')
      .addUserOption(o => o.setName('user').setDescription('User to unblacklist').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName('weeklyraffle')
      .setDescription('Start weekly raffle')
      .addStringOption(o => o.setName('time').setDescription('Draw time HH:MM (default 10:00)'))
      .addStringOption(o => o.setName('prize').setDescription('Prize (custom emojis supported)'))
      .addIntegerOption(o => o.setName('winners').setDescription('1-10 winners').setMinValue(1).setMaxValue(10))
      .addChannelOption(o => o.setName('channel').setDescription('Channel for raffle').addChannelTypes(ChannelType.GuildText)),

    new SlashCommandBuilder()
      .setName('dailyraffle')
      .setDescription('Start daily raffle')
      .addStringOption(o => o.setName('time').setDescription('Draw time HH:MM (default 10:00)'))
      .addStringOption(o => o.setName('prize').setDescription('Prize (custom emojis supported)'))
      .addIntegerOption(o => o.setName('winners').setDescription('1-10 winners').setMinValue(1).setMaxValue(10))
      .addChannelOption(o => o.setName('channel').setDescription('Channel for raffle').addChannelTypes(ChannelType.GuildText)),

    new SlashCommandBuilder()
      .setName('rafflestop')
      .setDescription('Stop a raffle')
      .addChannelOption(o => o.setName('channel').setDescription('The raffle channel').setRequired(true).addChannelTypes(ChannelType.GuildText))
      .addBooleanOption(o => o.setName('win').setDescription('Run draw and announce winners?'))
      .addBooleanOption(o => o.setName('looped').setDescription('Restart new raffle after stop?'))
      .addStringOption(o => o.setName('type').setDescription('daily / weekly / both').addChoices(
        { name: 'daily', value: 'daily' },
        { name: 'weekly', value: 'weekly' },
        { name: 'both', value: 'both' }
      )),

    new SlashCommandBuilder()
      .setName('raffleentries')
      .setDescription('View raffle entries')
      .addStringOption(o => o.setName('type').setDescription('daily or weekly').setRequired(true)
        .addChoices({name:'daily',value:'daily'},{name:'weekly',value:'weekly'}))
      .addUserOption(o => o.setName('user').setDescription('User to check (optional)')),

    new SlashCommandBuilder()
      .setName('killswitch')
      .setDescription('Emergency stop + reset everything')
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName('clearmsgs')
      .setDescription('Clear message counts')
      .addStringOption(o => o.setName('target').setDescription('user ID or "all"').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName('viewmsglog')
      .setDescription('View message counts')
      .addStringOption(o => o.setName('type').setDescription('daily or weekly').setRequired(true)
        .addChoices({name:'daily',value:'daily'},{name:'weekly',value:'weekly'}))
      .addUserOption(o => o.setName('user').setDescription('User to check (optional)'))
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    new SlashCommandBuilder()
      .setName('checkprizes')
      .setDescription('View your prizes')
      .addUserOption(o => o.setName('user').setDescription('User (Bot Managers only)')),

    new SlashCommandBuilder()
      .setName('prizesclaimed')
      .setDescription('Mark prize claimed')
      .addUserOption(o => o.setName('user').setDescription('User').setRequired(true))
      .addStringOption(o => o.setName('id').setDescription('Prize ID or "all"').setRequired(true)),

    new SlashCommandBuilder()
      .setName('reroll')
      .setDescription('Reroll giveaway winner')
      .addStringOption(o => o.setName('message_id').setDescription('Original giveaway message ID').setRequired(true))
      .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  ].map(c => c.toJSON());

  const rest = new REST({ version: '10' }).setToken(process.env.TOKEN);
  try {
    await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
    console.log('Commands registered');
  } catch (err) {
    console.error('Command registration failed:', err);
  }
});

require("./ghostping.js")(client);
require("./reactionsnipe.js")(client);
require("./memes.js")(client);
require("./lock.js")(client);
require("./guide.js")(client);
require("./economy.js")(client);

client.login(process.env.TOKEN).catch(console.error);