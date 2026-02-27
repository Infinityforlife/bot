// index.js

require('dotenv').config();
const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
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

// ─── File paths ─────────────────────────────────────────────────────
const CONFIG_PATH    = './config.json';
const PRIZES_PATH    = './prizes.json';
const MSGLOG_PATH    = './msglog.json';
const GIVEAWAYS_PATH = './giveaways.json';

// ─── Global state ───────────────────────────────────────────────────
let config = {
  botManagerRole: null,
  raffleManagerRole: null,
  chatLogChannel: null,
  spamLogChannel: null,
  blacklistRole: null,
  weekly:  { active: false, channelId: null, drawTime: null, prize: null, winners: null, nextDraw: null, instanceId: null },
  daily:   { active: false, channelId: null, drawTime: null, prize: null, winners: null, nextDraw: null, instanceId: null },
};

let prizes = {};
let msgLog = { daily: {}, weekly: {} };
const spamTracker = new Map();
let messageCounter = 0;

const activeDrops = new Map(); // msgId → { participants: Set, endTime, page }

// ─── Load / Save ────────────────────────────────────────────────────
async function loadData() {
  try { config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8')); } catch {}
  try { prizes = JSON.parse(await fs.readFile(PRIZES_PATH, 'utf8')); } catch { prizes = {}; }
  try { msgLog = JSON.parse(await fs.readFile(MSGLOG_PATH, 'utf8')) || { daily: {}, weekly: {} }; } catch {}
  try {
    const data = JSON.parse(await fs.readFile(GIVEAWAYS_PATH, 'utf8'));
    for (const [id, v] of Object.entries(data)) {
      activeDrops.set(id, { ...v, participants: new Set(v.participants) });
    }
  } catch {}
}

async function saveConfig()    { await fs.writeFile(CONFIG_PATH,    JSON.stringify(config, null, 2));    }
async function savePrizes()    { await fs.writeFile(PRIZES_PATH,    JSON.stringify(prizes, null, 2));    }
async function saveMsgLog()    { await fs.writeFile(MSGLOG_PATH,    JSON.stringify(msgLog, null, 2));    }
async function saveGiveaways() {
  const data = {};
  for (const [id, drop] of activeDrops) {
    data[id] = { participants: [...drop.participants], endTime: drop.endTime, page: drop.page || 0 };
  }
  await fs.writeFile(GIVEAWAYS_PATH, JSON.stringify(data, null, 2));
}

// ─── Helpers ────────────────────────────────────────────────────────
function isBotManager(member) {
  if (member.id === member.guild.ownerId) return true;
  if (!config.botManagerRole) return member.permissions.has(PermissionFlagsBits.Administrator);
  return member.roles.cache.has(config.botManagerRole);
}

function generateUniqueId() {
  return crypto.randomBytes(8).toString('hex').toUpperCase();
}

// ─── Load data on startup ───────────────────────────────────────────
loadData().catch(console.error);

// ─── Load feature modules ───────────────────────────────────────────
require('./raffles')(client, {
  config, prizes, msgLog, saveConfig, savePrizes, saveMsgLog, isBotManager, generateUniqueId
});

require('./drops')(client, {
  config, activeDrops, saveGiveaways, isBotManager, generateUniqueId
});

require('./info')(client, {
  config, prizes, saveConfig, savePrizes, isBotManager
});

// ─── Ready event ────────────────────────────────────────────────────
client.once('ready', async () => {
  console.log(`Logged in as ${client.user.tag}`);

  client.user.setPresence({
    status: 'dnd',
    activities: [{ name: 'discord.gg/ethansworld', type: 4 }]
  });

  // ─── Register slash commands ──────────────────────────────────────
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

// ─── Main message handler ───────────────────────────────────────────
client.on('messageCreate', async message => {
  if (message.author.bot || !message.guild || !message.channel) return;
  if (config.chatLogChannel !== message.channel.id) return;

  const userId = message.author.id;
  const now = Date.now();
  const guildId = message.guild.id;
  const channelId = message.channel.id;

  // Auto drop trigger
  messageCounter++;
  if (messageCounter >= 2000 || Math.random() < 0.0005) {
    messageCounter = 0;
    client.triggerAutoDrop(message.channel);
  }

  // Spam detection
  if (!spamTracker.has(userId)) spamTracker.set(userId, []);
  const times = spamTracker.get(userId);
  times.push(now);
  while (times.length && times[0] < now - 60000) times.shift();

  const in10s = times.filter(t => t > now - 10000).length;
  const in60s = times.length;

  if (in10s >= 5 || in60s >= 25) {
    for (const type of ['daily', 'weekly']) {
      const r = config[type];
      if (r?.active && r.channelId === channelId && r.instanceId && msgLog[type]?.[r.instanceId]?.[guildId]?.[channelId]) {
        const counts = msgLog[type][r.instanceId][guildId][channelId];
        const lost = counts[userId]?.count || 0;
        if (lost > 0) {
          delete counts[userId];
          await saveMsgLog();

          if (config.spamLogChannel) {
            const spamCh = client.channels.cache.get(config.spamLogChannel);
            if (spamCh) {
              spamCh.send({
                content: `**Spam detected** <@${userId}> — **${lost}** raffle entries removed`,
              }).catch(() => {});
            }
          }
        }
      }
    }
    spamTracker.delete(userId);
  }

  // Raffle counting
  await client.onRaffleMessage(message).catch(() => {});
});

// ─── Other modules ──────────────────────────────────────────────────
require("./ghostping.js")(client);
require("./reactionsnipe.js")(client);
require("./memes.js")(client);
require("./lock.js")(client);
require("./guide.js")(client);
require("./economy.js")(client);

// ─── Login ──────────────────────────────────────────────────────────
client.login(process.env.TOKEN).catch(console.error);