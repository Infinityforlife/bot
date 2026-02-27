const { EmbedBuilder } = require("discord.js");
const fs = require("fs");
const path = require("path");

const FILE_PATH = path.join(__dirname, "reactionSnipes.json");

let snipesData = {};
if (fs.existsSync(FILE_PATH)) {
  try {
    const raw = fs.readFileSync(FILE_PATH, "utf8");
    snipesData = raw ? JSON.parse(raw) : {};
  } catch (err) {
    console.error("Failed to parse reactionSnipes.json, starting fresh.", err);
    snipesData = {};
  }
}

// Helper to format emoji safely
function formatEmoji(emojiName, emojiId, animated) {
  if (emojiId) {
    try {
      return `<${animated ? "a" : ""}:${emojiName}:${emojiId}>`;
    } catch {
      return `:${emojiName}:`;
    }
  }
  return emojiName; // standard Unicode emoji
}

module.exports = (client) => {
  client.on("messageReactionRemove", async (reaction, user) => {
    try {
      if (reaction.partial) await reaction.fetch();
      if (reaction.message.partial) await reaction.message.fetch();
      if (user.partial) await user.fetch();

      if (!reaction.message.guild) return;
      if (user.bot) return;

      const channelId = reaction.message.channel.id;
      if (!snipesData[channelId]) snipesData[channelId] = [];

      const removedAt = Math.floor(Date.now() / 1000); // Unix timestamp in seconds

      snipesData[channelId].unshift({
        emojiName: reaction.emoji.name,
        emojiId: reaction.emoji.id,
        animated: reaction.emoji.animated || false,
        userTag: user.tag,
        userId: user.id,
        messageId: reaction.message.id,
        content: reaction.message.content || "No text",
        timestamp: removedAt
      });

      if (snipesData[channelId].length > 10) snipesData[channelId].pop();

      fs.writeFileSync(FILE_PATH, JSON.stringify(snipesData, null, 2));
    } catch (err) {
      console.error("Reaction snipe error:", err);
    }
  });

  client.on("messageCreate", async (message) => {
    if (!message.guild || message.author.bot) return;

    const prefix = "$";
    if (!message.content.startsWith(prefix)) return;

    const args = message.content.slice(prefix.length).trim().split(/ +/);
    const command = args.shift().toLowerCase();

    if (command === "reactionsnipe") {
      const channelSnipes = snipesData[message.channel.id];
      if (!channelSnipes || !channelSnipes.length) return message.channel.send("No reactions to snipe!");

      let index = 0;
      if (args[0]) {
        const parsed = parseInt(args[0], 10) - 1;
        if (!isNaN(parsed) && parsed >= 0 && parsed < channelSnipes.length) index = parsed;
      }

      const sniped = channelSnipes[index];
      const emojiDisplay = formatEmoji(sniped.emojiName, sniped.emojiId, sniped.animated);

      const embed = new EmbedBuilder()
        .setColor(0xffd700)
        .setTitle(`🎯 Reaction Snipe #${index + 1}`)
        .addFields(
          { name: "User", value: `<@${sniped.userId}> (${sniped.userTag})`, inline: true },
          { name: "Emoji", value: emojiDisplay, inline: true },
          { name: "Message Content", value: sniped.content, inline: false },
          { name: "Message Link", value: `[Jump to message](https://discord.com/channels/${message.guild.id}/${message.channel.id}/${sniped.messageId})`, inline: false },
          { name: "Removed", value: `<t:${sniped.timestamp}:R>`, inline: true } // Discord relative timestamp
        )
        .setTimestamp(sniped.timestamp * 1000);

      message.channel.send({ embeds: [embed] });
    }
  });
};