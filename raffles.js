// raffles.js

const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

module.exports = (client, { config, prizes, msgLog, saveConfig, savePrizes, saveMsgLog, isBotManager, generateUniqueId }) => {

  // ────────────────────────────────────────────────────────────────
  // Helpers used only by raffles
  // ────────────────────────────────────────────────────────────────

  function weightedRandom(weights) {
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < weights.length; i++) {
      if (r < weights[i]) return i;
      r -= weights[i];
    }
    return 0;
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

  function getNextDrawTime(timeStr = "10:00", daysLater) {
    if (!timeStr || !/^([01]\d|2[0-3]):([0-5]\d)$/.test(timeStr)) timeStr = "10:00";
    const [h, m] = timeStr.split(':').map(Number);
    const now = new Date();
    let target = new Date(now);
    target.setUTCHours(h, m, 0, 0);
    if (target <= now) target.setUTCDate(target.getUTCDate() + daysLater);
    return target;
  }

  // ────────────────────────────────────────────────────────────────
  // Core draw function (daily & weekly)
  // ────────────────────────────────────────────────────────────────

  async function runDraw(type) {
    try {
      const r = config[type];
      if (!r || !r.active || !r.channelId) return;
      const ch = client.channels.cache.get(r.channelId);
      if (!ch) return;

      const since = new Date(Date.now() - (type === 'weekly' ? 7 : 1) * 86400000);
      const msgs = await fetchAllMessagesAfter(ch, since.getTime());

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
            { type: 10, content: winnersList }
          ]
        }]
      };

      await ch.send(winnersV2);

      // Reset counts
      const instanceId = r.instanceId;
      if (instanceId && msgLog[type]?.[instanceId]) {
        delete msgLog[type][instanceId];
        await saveMsgLog();
      }

      // Auto restart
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
          accent_color: 16711742,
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

  // ────────────────────────────────────────────────────────────────
  // Auto-check for draw time every 60 seconds
  // ────────────────────────────────────────────────────────────────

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

  // ────────────────────────────────────────────────────────────────
  // Message counting for raffles (called from index.js messageCreate)
  // ────────────────────────────────────────────────────────────────

  client.onRaffleMessage = async (message) => {
    if (message.author.bot || !message.guild) return;
    if (config.chatLogChannel !== message.channel.id) return;

    const userId = message.author.id;
    const guildId = message.guild.id;
    const channelId = message.channel.id;
    const now = Date.now();

    for (const type of ['daily', 'weekly']) {
      const r = config[type];
      if (!r?.active || r.channelId !== channelId || !r.instanceId) continue;

      if (!msgLog[type][r.instanceId]) msgLog[type][r.instanceId] = {};
      if (!msgLog[type][r.instanceId][guildId]) msgLog[type][r.instanceId][guildId] = {};
      if (!msgLog[type][r.instanceId][guildId][channelId]) {
        msgLog[type][r.instanceId][guildId][channelId] = {};
      }

      const counts = msgLog[type][r.instanceId][guildId][channelId];
      if (!counts[userId]) counts[userId] = { count: 0, lastUpdated: 0 };
      counts[userId].count += 1;
      counts[userId].lastUpdated = now;
    }

    await saveMsgLog().catch(() => {});
  };

  // ────────────────────────────────────────────────────────────────
  // Slash commands — raffle related
  // ────────────────────────────────────────────────────────────────

  client.on('interactionCreate', async interaction => {
    if (!interaction.isChatInputCommand()) return;

    await interaction.deferReply({ ephemeral: false }).catch(() => {});

    const { commandName, member, options } = interaction;

    // ─── Start daily / weekly raffle ───────────────────────────────
    if (commandName === 'dailyraffle' || commandName === 'weeklyraffle') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.' });

      const type = commandName === 'weeklyraffle' ? 'weekly' : 'daily';

      const time = options.getString('time') || '10:00';
      const prize = options.getString('prize');
      const winners = options.getInteger('winners');
      const channel = options.getChannel('channel');

      if (!prize || !winners || !channel) {
        return interaction.editReply({ content: 'Missing fields.' });
      }

      const days = type === 'weekly' ? 7 : 1;
      const since = new Date(Date.now() - days * 86400000);
      const msgs = await fetchAllMessagesAfter(channel, since.getTime());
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
          accent_color: 16711742,
          components: [
            {
              type: 10,
              content: `## <a:emoji:1468753405316169967> ${type === 'weekly' ? 'Weekly' : 'Daily'} Chat Raffle\n**Prize**: ${prize}\n\n<:star:1468752797569908992> **${winners} ${winners === 1 ? 'WINNER' : 'WINNERS'} ${type.toUpperCase()}** <:star:1468752797569908992>`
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

    // ─── Stop raffle ────────────────────────────────────────────────
    if (commandName === 'rafflestop') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.' });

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
            await channel.send(`**${type.toUpperCase()} raffle ended and winners announced.**`);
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
                accent_color: 16711742,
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

    // ─── Killswitch ─────────────────────────────────────────────────
    if (commandName === 'killswitch') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.' });

      config.weekly.active = false;
      config.daily.active = false;
      config.weekly.nextDraw = null;
      config.daily.nextDraw = null;
      config.weekly.instanceId = null;
      config.daily.instanceId = null;
      // prizes = {};   // usually commented out or optional
      // msgLog = { daily: {}, weekly: {} };

      await saveConfig();
      // await savePrizes();
      await saveMsgLog();

      return interaction.editReply({ content: 'Killswitch activated — raffles stopped and reset.' });
    }

    // ─── Raffle entries check ───────────────────────────────────────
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

      return interaction.editReply({
        embeds: [{
          title: `${type.toUpperCase()} Raffle Entries`,
          description: `<@${target.id}> has **${userEntries}** entries.\nChance: **${chance}%**`,
          color: 0x00ff88
        }]
      });
    }

    // ─── Clear message counts ───────────────────────────────────────
    if (commandName === 'clearmsgs') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.' });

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
          if (config[type]?.instanceId && msgLog[type]?.[config[type].instanceId]?.[guildId]?.[channelId]) {
            delete msgLog[type][config[type].instanceId][guildId][channelId][target];
          }
        }
      }
      await saveMsgLog();
      return interaction.editReply({ content: `Cleared counts for user ${target}.` });
    }

    // ─── View message log ───────────────────────────────────────────
    if (commandName === 'viewmsglog') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.' });

      const type = options.getString('type');
      const target = options.getUser('user');
      const guildId = interaction.guild.id;
      const channelId = config.chatLogChannel;

      if (!channelId || !config[type]?.instanceId || !msgLog[type]?.[config[type].instanceId]?.[guildId]?.[channelId]) {
        return interaction.editReply({ content: `No data for ${type} yet.` });
      }

      const counts = msgLog[type][config[type].instanceId][guildId][channelId];

      let content = '';
      if (target) {
        const data = counts[target.id];
        content = data
          ? `**${target.tag}** (${target.id})\nMessages: **${data.count}**\nLast: ${data.lastUpdated ? `<t:${Math.floor(data.lastUpdated / 1000)}:R>` : 'never'}`
          : `${target} has **0** messages.`;
      } else {
        const sorted = Object.entries(counts)
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 10);

        content = sorted.map(([uid, data]) => {
          const last = data.lastUpdated ? `<t:${Math.floor(data.lastUpdated / 1000)}:R>` : 'never';
          return `<@${uid}> — **${data.count}** msgs — Last: ${last}`;
        }).join('\n') || 'No data yet.';
      }

      return interaction.editReply({
        embeds: [{
          title: `${type.toUpperCase()} Message Logs`,
          description: content,
          color: 0x7289da
        }]
      });
    }
  });

  console.log('[raffles.js] loaded');
};