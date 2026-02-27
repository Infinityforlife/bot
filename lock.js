const fs = require("fs");
const path = require("path");

const lockFilePath = path.join(__dirname, "locks.json");

if (!fs.existsSync(lockFilePath)) {
  fs.writeFileSync(lockFilePath, JSON.stringify({}));
}

let scheduledLocks = JSON.parse(fs.readFileSync(lockFilePath));

function saveLocks() {
  fs.writeFileSync(lockFilePath, JSON.stringify(scheduledLocks, null, 2));
}

// Time parser (1s, 1m, 1h, 1d)
function parseTime(input) {
  const regex = /^(\d+)(s|m|h|d)$/;
  const match = input?.match(regex);
  if (!match) return null;

  const value = parseInt(match[1]);
  const unit = match[2];

  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000
  };

  return value * multipliers[unit];
}

const MAX_TIME = 30 * 24 * 60 * 60 * 1000; // 30 days

module.exports = (client) => {

  // 🔁 Restore scheduled locks on restart
  client.once("ready", async () => {
    for (const channelId in scheduledLocks) {
      const data = scheduledLocks[channelId];
      const remaining = data.executeAt - Date.now();

      if (remaining <= 0) {
        executeLock(client, channelId);
      } else {
        setTimeout(() => {
          executeLock(client, channelId);
        }, remaining);
      }
    }
  });

  client.on("messageCreate", async (message) => {
    if (!message.guild || message.author.bot) return;

    // =========================
    // $timelock (lock now)
    // =========================
    if (message.content.startsWith("$timelock")) {
      if (!message.member.permissions.has("ManageChannels")) return;

      const args = message.content.split(" ");
      const duration = parseTime(args[1]);

      if (!duration || duration > MAX_TIME) {
        return message.reply("Invalid time. Max is 30d. Example: $timelock 10m");
      }

      const everyone = message.guild.roles.everyone;

      await message.channel.permissionOverwrites.edit(everyone, {
        SendMessages: false,
      });

      message.channel.send("### <a:keylocked1:1476156532449349684> This channel has been locked.");

      setTimeout(async () => {
        await message.channel.permissionOverwrites.edit(everyone, {
          SendMessages: true,
        });

        message.channel.send("🔓 Channel unlocked.");
      }, duration);
    }

    // =========================
    // $lockin (schedule lock)
    // =========================
    if (message.content.startsWith("$lockin")) {
      if (!message.member.permissions.has("ManageChannels")) return;

      const args = message.content.split(" ");
      const delay = parseTime(args[1]);

      if (!delay || delay > MAX_TIME) {
        return message.reply("Invalid time. Max is 30d. Example: $lockin 1h");
      }

      const channelId = message.channel.id;

      if (scheduledLocks[channelId]) {
        return message.reply("This channel already has a scheduled lock.");
      }

      scheduledLocks[channelId] = {
        executeAt: Date.now() + delay
      };

      saveLocks();

      message.reply(`⏳ Channel will lock in ${args[1]}.`);

      setTimeout(() => {
        executeLock(client, channelId);
      }, delay);
    }

    // =========================
    // $unlock
    // =========================
    if (message.content === "$unlock") {
      if (!message.member.permissions.has("ManageChannels")) return;

      const everyone = message.guild.roles.everyone;

      await message.channel.permissionOverwrites.edit(everyone, {
        SendMessages: true,
      });

      delete scheduledLocks[message.channel.id];
      saveLocks();

      message.channel.send("🔓 Channel manually unlocked.");
    }
  });
};

// 🔒 Lock executor function
async function executeLock(client, channelId) {
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel) return;

    const everyone = channel.guild.roles.everyone;

    await channel.permissionOverwrites.edit(everyone, {
      SendMessages: false,
    });

    channel.send("### <a:keylocked1:1476156532449349684> This channel has been locked automatically.");

    delete scheduledLocks[channelId];
    fs.writeFileSync(path.join(__dirname, "locks.json"), JSON.stringify(scheduledLocks, null, 2));

  } catch (err) {
    console.error("Lock error:", err);
  }
}