const { EmbedBuilder, PermissionsBitField } = require("discord.js");

module.exports = (client) => {

  // ================= CONFIG =================
  // Add one or more role IDs to make users immune
  const IMMUNITY_ROLE_IDS = ["1468751367500861552"]; 
  const LOG_CHANNEL_ID = "1469560318341550194";

  // Progressive punishments in minutes
  const punishments = {
    2: 10,
    3: 30,
    4: 60,
    5: 1440 // 24 hours
  };

  // Track offenses in memory
  const ghostPingMap = new Map();

  console.log("✅ Ghost ping system loaded with immunity and hierarchy checks.");

  client.on("messageDelete", async (message) => {
    try {

      if (!message.guild) return;
      if (message.partial) return;
      if (!message.author || message.author.bot) return;
      if (!message.mentions.users.size) return;

      // Ignore reply pings
      if (message.reference) return;

      const member = await message.guild.members.fetch(message.author.id).catch(() => null);
      if (!member) return;

      // ================= IMMUNITY CHECK =================
      const isImmune = member.roles.cache.some(r => IMMUNITY_ROLE_IDS.includes(r.id));
      if (isImmune) return; // DO NOT send messages or punish immune users

      // Ignore self pings
      const mentionedUsers = message.mentions.users.filter(u => u.id !== message.author.id);
      if (!mentionedUsers.size) return;

      const userId = message.author.id;
      const now = Date.now();

      const data = ghostPingMap.get(userId) || { count: 0, lastOffense: 0 };

      // Reset after 24 hours
      if (now - data.lastOffense > 24 * 60 * 60 * 1000) data.count = 0;

      data.count++;
      data.lastOffense = now;
      ghostPingMap.set(userId, data);

      const offenseCount = data.count;

      let actionText = "Warning Issued";
      let timeoutMinutes = null;

      // ================= FIRST OFFENSE =================
      if (offenseCount === 1) {

        await message.channel.send({
          flags: 32768,
          components: [{
            type: 17,
            accent_color: 16711683,
            components: [{
              type: 10,
              content:
`<:Warning:1476084832705577030> <@${userId}> **Ghost ping detected.**

Please avoid ghost pinging members. Repeated violations will result in a timeout.`
            }]
          }]
        });

      }

      // ================= TIMEOUT =================
      else {

        timeoutMinutes = punishments[offenseCount] || punishments[5];
        const duration = timeoutMinutes * 60 * 1000;

        // Fetch bot member to check hierarchy
        const botMember = await message.guild.members.fetch(client.user.id);

        const botHighestRole = botMember.roles.highest;
        const targetHighestRole = member.roles.highest;

        const isOwner = member.id === message.guild.ownerId;
        const hasAdmin = member.permissions.has(PermissionsBitField.Flags.Administrator);

        const roleHierarchyBlocked = targetHighestRole.position >= botHighestRole.position;

        if (isOwner || hasAdmin || roleHierarchyBlocked) {
          actionText = "⚠ Cannot timeout (Owner/Admin/Hierarchy)";
        } else {
          await member.timeout(duration, `Ghost ping offense #${offenseCount}`);
          actionText = `Timeout: ${timeoutMinutes} minute(s)`;
        }

        await message.channel.send({
          flags: 32768,
          components: [{
            type: 17,
            accent_color: 16711683,
            components: [{
              type: 10,
              content:
`<:Warning:1476084832705577030> <@${userId}> **Ghost ping detected.**

${actionText.startsWith("⚠")
  ? "Timeout could not be applied due to role hierarchy or admin protection."
  : `You have been timed out for **${timeoutMinutes} minute(s)**.`}

Further violations will result in longer punishments.`
            }]
          }]
        });

      }

      // ================= LOG EMBED =================
      const logChannel = message.guild.channels.cache.get(LOG_CHANNEL_ID);

      if (logChannel) {

        const logEmbed = new EmbedBuilder()
          .setColor(0xff0000)
          .setTitle("⚠ Ghost Ping Detected")
          .addFields(
            { name: "User", value: `<@${userId}>`, inline: true },
            { name: "User ID", value: userId, inline: true },
            { name: "Offense #", value: offenseCount.toString(), inline: true },
            { name: "Action Taken", value: actionText, inline: false },
            { name: "Channel", value: `<#${message.channel.id}>`, inline: true },
            {
              name: "Pinged Members",
              value: mentionedUsers.map(u => `<@${u.id}>`).join(", ") || "None",
              inline: false
            }
          )
          .setTimestamp();

        await logChannel.send({ embeds: [logEmbed] });
      }

    } catch (err) {
      console.error("Ghost ping system error:", err);
    }
  });

};