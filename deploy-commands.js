'use strict';

require('dotenv').config();
const { REST, Routes, SlashCommandBuilder } = require('discord.js');

const commands = [
  new SlashCommandBuilder().setName('start').setDescription('Minecraftサーバーを起動する'),
  new SlashCommandBuilder().setName('stop').setDescription('Minecraftサーバーを停止する'),
  new SlashCommandBuilder().setName('restart').setDescription('Minecraftサーバーを再起動する'),
  new SlashCommandBuilder()
    .setName('console')
    .setDescription('サーバーコンソールにコマンドを送信する')
    .addStringOption((opt) =>
      opt.setName('command').setDescription('実行するコマンド(例: say hello)').setRequired(true)
    ),
  new SlashCommandBuilder().setName('status').setDescription('サーバーのステータス・リソース使用状況を表示'),
  new SlashCommandBuilder().setName('players').setDescription('現在の接続プレイヤー一覧を表示'),
].map((c) => c.toJSON());

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_TOKEN);

(async () => {
  try {
    const clientId = process.env.DISCORD_CLIENT_ID;
    const guildId = process.env.DISCORD_GUILD_ID;

    if (!clientId || !guildId) {
      throw new Error('DISCORD_CLIENT_ID / DISCORD_GUILD_ID が未設定です。.envを確認しろ。');
    }

    console.log(`スラッシュコマンドを登録中... (guild: ${guildId})`);
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: commands });
    console.log('登録完了。');
  } catch (err) {
    console.error('コマンド登録に失敗:', err);
    process.exit(1);
  }
})();
