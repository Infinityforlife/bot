// drops.js

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');

module.exports = (client, { config, activeDrops, saveGiveaways, isBotManager, generateUniqueId }) => {

  // ────────────────────────────────────────────────────────────────
  // Helper: Create and send a new Robux drop
  // ────────────────────────────────────────────────────────────────
  async function createNewDrop(channel) {
    const endTime = Date.now() + 30 * 60 * 1000; // 30 minutes

    const dropMsg = await channel.send({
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

    // Schedule end
    setTimeout(async () => {
      if (!activeDrops.has(dropMsg.id)) return;

      const data = activeDrops.get(dropMsg.id);
      const participants = [...data.participants];

      // Disable buttons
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

        await channel.send({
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

  // ────────────────────────────────────────────────────────────────
  // Exposed function so index.js can call it when conditions met
  // ────────────────────────────────────────────────────────────────
  client.triggerAutoDrop = async (channel) => {
    await createNewDrop(channel);
  };

  // ────────────────────────────────────────────────────────────────
  // Button & command handling
  // ────────────────────────────────────────────────────────────────
  client.on('interactionCreate', async interaction => {
    if (interaction.isButton()) {
      const { customId, message } = interaction;

      // Enter giveaway
      if (customId === 'drop_enter') {
        if (!activeDrops.has(message.id)) {
          return interaction.reply({ content: 'This giveaway has ended.', ephemeral: true });
        }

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
            ephemeral: true
          });
        }

        data.participants.add(interaction.user.id);
        await saveGiveaways();

        // Update participant count on button
        const updatedComponents = message.components.map(row => {
          if (row.type !== 1) return row;
          return new ActionRowBuilder().addComponents(
            row.components.map(comp => {
              const btn = ButtonBuilder.from(comp);
              if (btn.data.custom_id === 'drop_enter') {
                btn.setLabel(data.participants.size.toString());
              }
              return btn;
            })
          );
        });

        await message.edit({ components: updatedComponents }).catch(() => {});

        return interaction.reply({ content: 'You entered the giveaway!', ephemeral: true });
      }

      // Leave giveaway
      if (customId.startsWith('drop_leave_')) {
        const msgId = customId.split('_')[2];
        if (!activeDrops.has(msgId)) {
          return interaction.update({ content: 'Giveaway already ended.', components: [] });
        }

        const data = activeDrops.get(msgId);

        if (!data.participants.has(interaction.user.id)) {
          return interaction.update({ content: 'You were not entered anyway.', components: [] });
        }

        data.participants.delete(interaction.user.id);
        await saveGiveaways();

        const updatedComponents = message.components.map(row => {
          if (row.type !== 1) return row;
          return new ActionRowBuilder().addComponents(
            row.components.map(comp => {
              const btn = ButtonBuilder.from(comp);
              if (btn.data.custom_id === 'drop_enter') {
                btn.setLabel(data.participants.size.toString());
              }
              return btn;
            })
          );
        });

        await message.edit({ components: updatedComponents }).catch(() => {});

        return interaction.update({ content: 'You have left the giveaway.', components: [] });
      }

      if (customId === 'drop_stay') {
        return interaction.update({ content: 'You remain entered.', components: [] });
      }

      // Show participants list
      if (customId === 'drop_participants') {
        if (!activeDrops.has(message.id)) {
          return interaction.reply({ content: 'This giveaway has ended.', ephemeral: true });
        }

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

        const components = totalPages > 1 ? [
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
        ] : [];

        return interaction.reply({
          embeds: [{
            title: "Giveaway Participants",
            color: 8421504,
            description: desc,
            image: { url: "https://i.postimg.cc/BvfrLpXM/grey.png" }
          }],
          components,
          ephemeral: true
        });
      }

      // Pagination
      if (customId.startsWith('drop_prev_') || customId.startsWith('drop_next_')) {
        const dropId = customId.split('_')[2];
        if (!activeDrops.has(dropId)) {
          return interaction.reply({ content: 'Giveaway ended.', ephemeral: true });
        }

        const data = activeDrops.get(dropId);
        let page = data.page || 0;

        if (customId.startsWith('drop_prev_')) page = Math.max(0, page - 1);
        if (customId.startsWith('drop_next_')) page += 1;

        data.page = page;
        activeDrops.set(dropId, data);
        await saveGiveaways();

        await interaction.deferUpdate();
        const fake = { ...interaction, customId: 'drop_participants', message };
        client.emit('interactionCreate', fake);
      }
    }

    // ─── Reroll command ─────────────────────────────────────────────
    if (interaction.isChatInputCommand() && interaction.commandName === 'reroll') {
      if (!isBotManager(interaction.member)) {
        return interaction.reply({ content: 'No permission.', ephemeral: true });
      }

      const msgId = interaction.options.getString('message_id');

      const drop = activeDrops.get(msgId);
      if (!drop || drop.participants.size === 0) {
        return interaction.reply({ content: 'No active giveaway with participants found for that message ID.', ephemeral: true });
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

      return interaction.reply({ content: `Rerolled! New winner: <@${newWinnerId}>` });
    }
  });

  // ────────────────────────────────────────────────────────────────
  // Recover old drops on startup
  // ────────────────────────────────────────────────────────────────
  client.once('ready', async () => {
    for (const [msgId, data] of [...activeDrops.entries()]) {
      const remaining = data.endTime - Date.now();

      if (remaining <= 0) {
        // Already ended while bot was offline
        const ch = client.channels.cache.get(config.chatLogChannel);
        if (!ch) {
          activeDrops.delete(msgId);
          continue;
        }

        try {
          const m = await ch.messages.fetch(msgId);
          const participants = [...data.participants];

          const updatedComponents = m.components.map(row => {
            if (row.type === 1) {
              return new ActionRowBuilder().addComponents(
                row.components.map(c => ButtonBuilder.from(c).setDisabled(true))
              );
            }
            return row;
          });

          if (participants.length === 0) {
            await m.edit({ content: 'Giveaway ended — no one entered.', components: updatedComponents });
          } else {
            const winnerId = participants[Math.floor(Math.random() * participants.length)];
            await m.edit({
              content: null,
              embeds: [{ description: `**Winner:** <@${winnerId}>`, color: 5763719 }],
              components: updatedComponents
            });

            await ch.send({
              embeds: [{
                description: `<@${winnerId}> has won the giveaway of 100 Robux (recovered after restart)`,
                image: { url: "https://i.postimg.cc/zBFbCqYc/Untitled_design_(2).gif" },
                color: 5763719
              }]
            });
          }
        } catch (err) {
          console.error(`Failed to recover drop ${msgId}:`, err);
        }

        activeDrops.delete(msgId);
        await saveGiveaways();
      } else {
        // Still active → re-schedule timeout
        setTimeout(async () => {
          // same end logic as above — you can extract it to a function if you want
          // (for now kept inline to match original behavior)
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
            await m.edit({ content: 'Giveaway ended — no one entered.', components: updatedComponents });
          } else {
            const winnerId = participants[Math.floor(Math.random() * participants.length)];
            await m.edit({
              content: null,
              embeds: [{ description: `**Winner:** <@${winnerId}>`, color: 5763719 }],
              components: updatedComponents
            });

            await ch.send({
              embeds: [{
                description: `<@${winnerId}> has won the giveaway of 100 Robux`,
                image: { url: "https://i.postimg.cc/zBFbCqYc/Untitled_design_(2).gif" },
                color: 5763719
              }]
            });
          }

          activeDrops.delete(msgId);
          await saveGiveaways();
        }, remaining);
      }
    }
  });

  console.log('[drops.js] loaded');
};