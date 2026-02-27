// info.js  — corrected version with immediate defer

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  RoleSelectMenuBuilder,
  ChannelSelectMenuBuilder,
  ChannelType,
} = require('discord.js');

module.exports = (client, { config, prizes, saveConfig, savePrizes, isBotManager }) => {

  client.on('interactionCreate', async interaction => {
    // ────────────────────────────────────────────────────────────────
    // 1. Handle only what we care about
    // ────────────────────────────────────────────────────────────────
    if (
      !interaction.isChatInputCommand() &&
      !interaction.isRoleSelectMenu() &&
      !interaction.isChannelSelectMenu() &&
      !interaction.isButton()
    ) {
      return;
    }

    // ────────────────────────────────────────────────────────────────
    // 2. DEFER IMMEDIATELY — this must be the first async action
    // ────────────────────────────────────────────────────────────────
    try {
      if (interaction.isChatInputCommand()) {
        await interaction.deferReply({ ephemeral: false });
      } else if (interaction.isButton() || interaction.isMessageComponent()) {
        await interaction.deferUpdate().catch(() => {});
      }
    } catch (err) {
      if (err.code === 10062) {
        console.warn('Interaction already expired before defer — ignored');
      } else {
        console.error('Defer failed:', err);
      }
      return; // Cannot do anything more — exit early
    }

    // ────────────────────────────────────────────────────────────────
    // Now it's safe to do slow work — we have ~13 more minutes
    // ────────────────────────────────────────────────────────────────

    const { commandName, member, options, guild, customId } = interaction;

    // /setup
    if (commandName === 'setup') {
      if (!isBotManager(member)) {
        return interaction.editReply({ content: 'No permission.', ephemeral: true });
      }

      const getRole = id => id && guild.roles.cache.get(id) ? `<@&${id}>` : 'None';
      const getChannel = id => id && guild.channels.cache.get(id) ? `<#${id}>` : 'None';

      const v2Panel = {
        flags: 32768,
        components: [{
          type: 17,
          accent_color: 16711680,
          components: [
            { type: 10, content: "# Ethan's Utilities 2.0\n### Bot Configuration Panel" },
            { type: 14 },
            { type: 10, content: "## Manager Roles" },
            { type: 10, content: `> **Bot Administrator**\n> Current: ${getRole(config.botManagerRole)}\n` },
            { type: 1, components: [new RoleSelectMenuBuilder().setCustomId('config_bot_manager').setPlaceholder('Select Bot Administrator Role').setMinValues(0).setMaxValues(1)] },
            { type: 10, content: `> **Raffle Manager**\n> Current: ${getRole(config.raffleManagerRole)}\n` },
            { type: 1, components: [new RoleSelectMenuBuilder().setCustomId('config_raffle_manager').setPlaceholder('Select Raffle Manager Role').setMinValues(0).setMaxValues(1)] },
            { type: 14 },
            { type: 10, content: "## Logging Configuration" },
            { type: 10, content: `> **Chat Logs Channel**\n> Current: ${getChannel(config.chatLogChannel)}\n` },
            { type: 1, components: [new ChannelSelectMenuBuilder().setCustomId('config_chat_log').setPlaceholder('Select Chat Logs Channel').setChannelTypes([ChannelType.GuildText]).setMinValues(0).setMaxValues(1)] },
            { type: 10, content: `> **Spam Detection Channel**\n> Current: ${getChannel(config.spamLogChannel)}` },
            { type: 1, components: [new ChannelSelectMenuBuilder().setCustomId('config_spam_log').setPlaceholder('Select Spam Detection Channel').setChannelTypes([ChannelType.GuildText]).setMinValues(0).setMaxValues(1)] },
            { type: 14 },
            { type: 10, content: "## Restrictions" },
            { type: 10, content: `> **Blacklist Role**\n> Members with this role cannot access raffles nor use the bot\n> Current: ${getRole(config.blacklistRole)}\n` },
            { type: 1, components: [new RoleSelectMenuBuilder().setCustomId('config_blacklist_role').setPlaceholder('Select Blacklist Role').setMinValues(0).setMaxValues(1)] },
            { type: 14 },
            { type: 12, items: [{ media: { url: "https://i.postimg.cc/Y28hX9Wb/Untitled-design_(4).gif" } }] }
          ]
        }]
      };

      await interaction.channel.send(v2Panel);

      return interaction.editReply({
        content: "Configuration panel sent below 👇\n\nAfter changing something → run /setup again to see updated values.",
        ephemeral: true
      });
    }

    // /serverinfo
    if (commandName === 'serverinfo') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'Only bot managers can use this command.', ephemeral: true });

      const owner = await guild.fetchOwner().catch(() => null);
      const ownerMention = owner ? `<@${owner.id}>` : 'Unknown';
      const ownerId = owner ? owner.id : 'Unknown';

      const created = guild.createdAt;
      const createdLong = `<t:${Math.floor(created / 1000)}:F>`;
      const createdRelative = `<t:${Math.floor(created / 1000)}:R>`;

      const serverIcon = guild.iconURL({ size: 512, format: 'png' }) || 'https://i.postimg.cc/Z55CNyKW/Untitled-design.gif';

      const content = `## ${guild.name} | Server Information\n\n<:Crown:1474953736466993162> **Owner:** ${ownerMention} (\`${ownerId}\`)\n**Server ID:** \`${guild.id}\`\n\n<:Created:1474954833718018079> **Created:** ${createdLong} - ${createdRelative}\n<:Member:1474955207124324555> **Members:** ${guild.memberCount}\n<:List:1474880289775030353> **Roles:** ${guild.roles.cache.size}\n<:BoostLevel:1474954504645644288> **Boost Level:** ${guild.premiumTier}`;

      return interaction.editReply({
        embeds: [{ description: content, color: 16777215, thumbnail: { url: serverIcon } }]
      });
    }

    // /infouser — this is the one that was crashing
    if (commandName === 'infouser') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'Only bot managers can use this command.', ephemeral: true });

      const target = options.getUser('user') || interaction.user;
      let memberTarget;
      try {
        memberTarget = await guild.members.fetch(target.id);
      } catch (err) {
        console.error('Member fetch failed:', err);
        return interaction.editReply({ content: 'Could not find that user in this server.', ephemeral: true });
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
        embeds: [{
          description: content,
          color: 16777215,
          thumbnail: { url: target.displayAvatarURL({ size: 512, format: 'png' }) }
        }],
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`p_ban_${target.id}`).setLabel("Ban").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`p_kick_${target.id}`).setLabel("Kick").setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`p_blacklist_${target.id}`).setLabel("Blacklist").setStyle(ButtonStyle.Secondary)
          )
        ]
      });
    }

    // /blacklist + /unblacklist
    if (commandName === 'blacklist' || commandName === 'unblacklist') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'Only bot managers can manage blacklists.', ephemeral: true });

      if (!config.blacklistRole) return interaction.editReply({ content: 'No blacklist role set. Use /setup.', ephemeral: true });

      const target = options.getMember('user');
      if (!target) return interaction.editReply({ content: 'Please provide a valid user.', ephemeral: true });

      try {
        if (commandName === 'blacklist') {
          await target.roles.add(config.blacklistRole);
          await interaction.editReply({ content: `<@${target.id}> has been **blacklisted**.` });
        } else {
          await target.roles.remove(config.blacklistRole);
          await interaction.editReply({ content: `<@${target.id}> has been **unblacklisted**.` });
        }
      } catch (err) {
        console.error('Role update failed:', err);
        await interaction.editReply({ content: 'Failed to update role — check bot permissions or role hierarchy.' });
      }
    }

    // /checkprizes
    if (commandName === 'checkprizes') {
      const target = options.getUser('user') || interaction.user;

      if (target.id !== interaction.user.id && !isBotManager(member)) {
        return interaction.editReply({ content: 'You can only view your own prizes.', ephemeral: true });
      }

      const list = (prizes[target.id] || []).map(p => `${p.prize} [${p.date}] \`${p.id}\``).join('\n') || 'No prizes yet.';

      return interaction.editReply({
        embeds: [{ title: `💸 - ${target.tag}`, description: list, color: 5763719 }]
      });
    }

    // /prizesclaimed
    if (commandName === 'prizesclaimed') {
      if (!isBotManager(member)) return interaction.editReply({ content: 'No permission.', ephemeral: true });

      const user = options.getUser('user');
      const idOrAll = options.getString('id')?.trim().toLowerCase();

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

    // Select menus (config)
    if (interaction.isRoleSelectMenu() || interaction.isChannelSelectMenu()) {
      if (!isBotManager(interaction.member)) return interaction.update({ content: 'No permission.', components: [] });

      let key, label;
      switch (customId) {
        case 'config_bot_manager':    key = 'botManagerRole'; label = 'Bot Administrator'; break;
        case 'config_raffle_manager': key = 'raffleManagerRole'; label = 'Raffle Manager'; break;
        case 'config_chat_log':       key = 'chatLogChannel'; label = 'Chat Logs Channel'; break;
        case 'config_spam_log':       key = 'spamLogChannel'; label = 'Spam Detection Channel'; break;
        case 'config_blacklist_role': key = 'blacklistRole'; label = 'Blacklist Role'; break;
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

    // Info user buttons
    if (interaction.isButton() && customId.startsWith('p_')) {
      await interaction.reply({ content: `Action queued: ${customId} (not implemented yet)`, ephemeral: true });
    } 
  });

  console.log('[info.js] loaded');
};