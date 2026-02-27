const fs = require("fs");
const path = require("path");
const { EmbedBuilder } = require("discord.js");

// Paths to JSON files
const MEME_FILE = path.join(__dirname, "memes.json");
const CONFIG_FILE = path.join(__dirname, "memeConfig.json");

// Load memes
let memes = [];
if (fs.existsSync(MEME_FILE)) {
  try {
    const raw = fs.readFileSync(MEME_FILE, "utf8");
    memes = raw ? JSON.parse(raw) : [];
  } catch (err) {
    console.error("Failed to load memes.json", err);
    memes = [];
  }
}

// Load config or set default
let config = { enabled: true, channelId: null, memesSentToday: 0, lastSentDay: null };
if (fs.existsSync(CONFIG_FILE)) {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, "utf8");
    config = raw ? JSON.parse(raw) : config;
  } catch {
    console.error("Failed to load memeConfig.json, using defaults.");
  }
}

// Save functions
function saveConfig() { fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2)); }
function saveMemes() { fs.writeFileSync(MEME_FILE, JSON.stringify(memes, null, 2)); }

module.exports = (client) => {

  // ------------------- Function to send a meme -------------------
  function sendMeme() {
    if (!config.enabled) return;
    if (!config.channelId) return;
    if (!memes.length) return;

    const today = new Date().getDate();
    if (config.lastSentDay !== today) {
      config.memesSentToday = 0;
      config.lastSentDay = today;
      saveConfig();
    }

    if (config.memesSentToday >= 2) return; // limit 2 per day

    const channel = client.channels.cache.get(config.channelId);
    if (!channel) return;

    const index = Math.floor(Math.random() * memes.length);
    const memeUrl = memes[index];

    const embed = new EmbedBuilder()
      .setColor(0xffd700)
      .setImage(memeUrl)
      .setFooter({ text: "Scheduled Meme" })
      .setTimestamp();

    channel.send({ embeds: [embed] }).catch(console.error);

    memes.splice(index, 1);
    saveMemes();

    config.memesSentToday++;
    saveConfig();
  }

  // ------------------- Schedule meme at specific time -------------------
  // Set your target hour and minute (24h format)
  const targetHour = 12; // 12:00 PM
  const targetMinute = 0;

  function scheduleNextMeme() {
    const now = new Date();
    const next = new Date();

    next.setHours(targetHour, targetMinute, 0, 0); // set target time today

    // If the target time already passed today, schedule for tomorrow
    if (next <= now) next.setDate(next.getDate() + 1);

    const msUntilNext = next.getTime() - now.getTime();

    setTimeout(() => {
      sendMeme();
      setInterval(sendMeme, 24 * 60 * 60 * 1000); // repeat every 24h
    }, msUntilNext);
  }

  scheduleNextMeme();

  // ------------------- Commands -------------------
  client.on("messageCreate", async message => {
    if (!message.guild || message.author.bot) return;

    const prefix = "$";
    if (!message.content.startsWith(prefix)) return;

    const args = message.content.slice(prefix.length).trim().split(/ +/);
    const command = args.shift().toLowerCase();

    if (command === "memesenable") {
      config.enabled = true;
      saveConfig();
      return message.channel.send("✅ Meme sending **enabled**.");
    }

    if (command === "memesdisable") {
      config.enabled = false;
      saveConfig();
      return message.channel.send("❌ Meme sending **disabled**.");
    }

    if (command === "memeschannel") {
      const channel = message.mentions.channels.first() || message.guild.channels.cache.get(args[0]);
      if (!channel) return message.channel.send("Please mention a valid channel.");
      config.channelId = channel.id;
      saveConfig();
      return message.channel.send(`✅ Meme channel set to ${channel}`);
    }

    if (command === "sendmeme") {
      if (!memes.length) return message.channel.send("No memes left!");
      const index = Math.floor(Math.random() * memes.length);
      const memeUrl = memes[index];

      const embed = new EmbedBuilder()
        .setColor(0xffd700)
        .setImage(memeUrl)
        .setFooter({ text: "Random Meme" })
        .setTimestamp();

      message.channel.send({ embeds: [embed] });
      memes.splice(index, 1);
      saveMemes();
    }

    if (command === "testmeme") {
      if (!memes.length) return message.channel.send("No memes available for testing!");
      const index = Math.floor(Math.random() * memes.length);
      const memeUrl = memes[index];

      const embed = new EmbedBuilder()
        .setColor(0xffd700)
        .setImage(memeUrl)
        .setFooter({ text: "Test Meme" })
        .setTimestamp();

      message.channel.send({ embeds: [embed] });
    }
  });
};