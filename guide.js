module.exports = (client) => {

  client.on("messageCreate", async (message) => {
    if (!message.guild || message.author.bot) return;

    if (message.content === "$e.guide") {

      // Admin only
      if (!message.member.permissions.has("Administrator")) {
        return message.reply("You must have Administrator permission to use this command.");
      }

      await message.channel.send({
        flags: 32768,
        components: [
          {
            type: 17,
            accent_color: 16252923,
            components: [
              {
                type: 10,
                content: "# <:manual:1476160255967891466> Ethan's Utilities 2.0 | Command Guide"
              },
              {
                type: 14
              },
              {
                type: 10,
                content: "## 🔒 Lock System (Admin Only)\n\n`$timelock <time>`\n`$lockin <time>`\n`$unlock`"
              },
              {
                type: 14
              },
              {
                type: 10,
                content: "## 😂 Meme System\n\n`$testmeme`\n`$sendmeme`\n`$memeschannel`\n`$togglememes`"
              },
              {
                type: 14
              },
              {
                type: 12,
                items: [
                  {
                    media: {
                      url: "https://i.postimg.cc/Z55CNyKW/Untitled_design.gif"
                    }
                  }
                ]
              }
            ]
          }
        ]
      });

    }
  });

};