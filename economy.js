const fs = require("fs").promises;
const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  Routes,
  REST
} = require("discord.js");

const PREFIX = "!";
const USERS_FILE = "./users.json";
const ITEMS_FILE = "./items.json";
const CODES_FILE = "./codes.json";

// Ensure files exist
(async () => {
  for (const file of [USERS_FILE, ITEMS_FILE, CODES_FILE]) {
    try { await fs.access(file); }
    catch { await fs.writeFile(file, JSON.stringify({}, null, 2)); }
  }
})();

async function loadUsers() {
  try { return JSON.parse(await fs.readFile(USERS_FILE, "utf8")); }
  catch { return {}; }
}
async function saveUsers(data) {
  await fs.writeFile(USERS_FILE, JSON.stringify(data, null, 2));
}

async function loadItems() {
  try { return JSON.parse(await fs.readFile(ITEMS_FILE, "utf8")); }
  catch { return {}; }
}
async function saveItems(data) {
  await fs.writeFile(ITEMS_FILE, JSON.stringify(data, null, 2));
}

function ensureUser(users, userId) {
  if (!users[userId]) {
    users[userId] = {
      cash: 0,
      bank: 0,
      inventory: {}
    };
  }
  return users[userId];
}

function totalBalance(user) {
  return (user.cash || 0) + (user.bank || 0);
}

module.exports = (client) => {

  // ───────────────────────── Slash Commands ─────────────────────────

  const commands = [
    new SlashCommandBuilder().setName("balance").setDescription("Check balance"),
    new SlashCommandBuilder().setName("inventory").setDescription("View inventory"),
    new SlashCommandBuilder()
      .setName("shop")
      .setDescription("View shop")
      .addIntegerOption(opt => opt.setName("page").setDescription("Page")),
  ].map(c => c.toJSON());

  client.once("clientReady", async () => {
    const rest = new REST({ version: "10" }).setToken(process.env.TOKEN);
    await rest.put(Routes.applicationCommands(client.user.id), { body: commands });
    console.log("[Economy] Commands registered");
  });

  // ───────────────────────── Interaction Handler ─────────────────────────

  client.on("interactionCreate", async interaction => {
    if (!interaction.isChatInputCommand() && !interaction.isButton()) return;

    try {
      // Always defer safely
      if (!interaction.deferred && !interaction.replied) {
        if (interaction.isButton()) {
          await interaction.deferUpdate();
        } else {
          await interaction.deferReply({ ephemeral: true });
        }
      }

      const users = await loadUsers();
      const items = await loadItems();

      // ───── BALANCE ─────
      if (interaction.commandName === "balance") {
        const user = ensureUser(users, interaction.user.id);
        const total = totalBalance(user);

        return interaction.editReply({
          content:
            `### ${interaction.user.username}'s Balance\n\n` +
            `Cash: ${user.cash}\n` +
            `Bank: ${user.bank}\n` +
            `Total: ${total}`
        });
      }

      // ───── INVENTORY ─────
      if (interaction.commandName === "inventory") {
        const user = ensureUser(users, interaction.user.id);
        const inv = user.inventory;

        const content = Object.entries(inv)
          .map(([n, q]) => `**${n}** x${q}`)
          .join("\n") || "Inventory empty.";

        return interaction.editReply({ content });
      }

      // ───── SHOP (Command OR Pagination Button) ─────
      if (
        interaction.commandName === "shop" ||
        (interaction.isButton() && interaction.customId.startsWith("shop_"))
      ) {
        let page = 1;

        if (interaction.isChatInputCommand()) {
          page = interaction.options.getInteger("page") || 1;
        } else {
          const [, direction, current] = interaction.customId.split("_");
          page = parseInt(current);
          if (direction === "next") page++;
          if (direction === "prev") page--;
        }

        if (page < 1) page = 1;

        const itemKeys = Object.keys(items).filter(k => !items[k]?.disabled);
        const perPage = 5;
        const maxPage = Math.max(1, Math.ceil(itemKeys.length / perPage));
        if (page > maxPage) page = maxPage;

        const start = (page - 1) * perPage;
        const pageItems = itemKeys.slice(start, start + perPage);

        const components = pageItems.map(name => ({
          type: 1,
          components: [{
            type: 2,
            style: 1,
            label: `${name} - ${items[name].cost}`,
            custom_id: `buy_${name}`
          }]
        }));

        components.push({
          type: 1,
          components: [
            {
              type: 2,
              style: 1,
              label: "Previous",
              custom_id: `shop_prev_${page}`,
              disabled: page <= 1
            },
            {
              type: 2,
              style: 1,
              label: "Next",
              custom_id: `shop_next_${page}`,
              disabled: page >= maxPage
            }
          ]
        });

        return interaction.editReply({
          content: `## Shop\nPage ${page}/${maxPage}`,
          components
        });
      }

      // ───── BUY BUTTON ─────
      if (interaction.isButton() && interaction.customId.startsWith("buy_")) {
        const name = interaction.customId.slice(4);
        if (!items[name]) {
          return interaction.editReply({ content: "Item not found." });
        }

        const user = ensureUser(users, interaction.user.id);
        const cost = items[name].cost;

        if (totalBalance(user) < cost) {
          return interaction.editReply({ content: "Not enough balance." });
        }

        if (user.cash >= cost) {
          user.cash -= cost;
        } else {
          const remain = cost - user.cash;
          user.cash = 0;
          user.bank -= remain;
        }

        user.inventory[name] = (user.inventory[name] || 0) + 1;
        await saveUsers(users);

        return interaction.editReply({
          content: `Bought **${name}** for ${cost}!`
        });
      }

    } catch (err) {
      console.error("Economy Error:", err);
      if (!interaction.replied && !interaction.deferred) {
        await interaction.reply({ content: "Error occurred.", ephemeral: true }).catch(() => {});
      } else {
        await interaction.editReply({ content: "Error occurred." }).catch(() => {});
      }
    }
  });
};