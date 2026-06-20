'use strict';

require('dotenv').config();
const { Client, GatewayIntentBits, EmbedBuilder } = require('discord.js');
const { setPowerState, getServerDetails, getResources, PelicanConsole } = require('./pelican');
const { PlayerTracker, stripAnsi } = require('./consoleParser');

const BRIDGE_CHANNEL_ID = process.env.DISCORD_BRIDGE_CHANNEL_ID;

const discord = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

const pelican = new PelicanConsole();
const tracker = new PlayerTracker();

let lastStatus = 'unknown';
let pendingCapture = null; // /console コマンド実行中のコンソール出力キャプチャ用

/**
 * コマンドを送信し、一定時間コンソール出力を収集して返す
 * @param {string} command
 * @param {number} captureMs 出力収集時間(ms)
 * @returns {Promise<string[]>}
 */
function sendCommandAndCapture(command, captureMs = 1500) {
  return new Promise((resolve) => {
    // 既に別のキャプチャが進行中なら待たせず上書きしない(早い者勝ち)
    if (pendingCapture) {
      pelican.sendCommand(command);
      resolve([]);
      return;
    }

    pendingCapture = { lines: [] };
    pelican.sendCommand(command);

    setTimeout(() => {
      const result = pendingCapture ? pendingCapture.lines : [];
      pendingCapture = null;
      resolve(result);
    }, captureMs);
  });
}

// ---- Pelican WebSocket イベント ----

pelican.on('ready', () => {
  console.log('[pelican] WebSocket認証成功。コンソール購読中。');
});

pelican.on('status', (status) => {
  lastStatus = status;
  console.log(`[pelican] status changed: ${status}`);
});

/**
 * 指定した状態のいずれかになるまでstatusイベントを待つ
 * @param {string[]} targetStates 期待する状態(例: ['running'])
 * @param {number} timeoutMs
 * @returns {Promise<{status: string, reached: boolean}>}
 */
function waitForStatus(targetStates, timeoutMs = 30000) {
  return new Promise((resolve) => {
    if (targetStates.includes(lastStatus)) {
      resolve({ status: lastStatus, reached: true });
      return;
    }

    const onStatus = (status) => {
      if (targetStates.includes(status)) {
        cleanup();
        resolve({ status, reached: true });
      }
    };

    const timer = setTimeout(() => {
      cleanup();
      resolve({ status: lastStatus, reached: false });
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      pelican.off('status', onStatus);
    }

    pelican.on('status', onStatus);
  });
}

pelican.on('console', (line) => {
  const parsed = tracker.handleLine(line);

  // /console コマンドの応答キャプチャ中ならバッファに積む
  if (pendingCapture) {
    pendingCapture.lines.push(line);
  }

  if (!BRIDGE_CHANNEL_ID) return;
  const channel = discord.channels.cache.get(BRIDGE_CHANNEL_ID);
  if (!channel) return;

  if (parsed.type === 'chat') {
    channel.send(`**${parsed.player}**: ${parsed.message}`).catch((err) =>
      console.error('[discord] チャット転送失敗:', err.message)
    );
  } else if (parsed.type === 'join') {
    channel.send(`🟢 ${parsed.player} がサーバーに参加しました`).catch(() => {});
  } else if (parsed.type === 'leave') {
    channel.send(`🔴 ${parsed.player} がサーバーから退出しました`).catch(() => {});
  }
});

pelican.on('error', (err) => {
  console.error('[pelican] error:', err.message);
});

pelican.on('disconnected', ({ code, reason }) => {
  console.warn(`[pelican] WebSocket切断 (code=${code}, reason=${reason}) 5秒後に再接続`);
});

pelican.on('unknown-event', (payload) => {
  console.log('[pelican] unknown event:', payload.event);
});

// ---- Discord → Minecraft チャットブリッジ ----

discord.on('messageCreate', (message) => {
  if (message.author.bot) return;
  if (message.channelId !== BRIDGE_CHANNEL_ID) return;
  if (!message.content.trim()) return;

  // Minecraft側のチャットコマンドとして注入(say経由)
  const safeContent = message.content.replace(/"/g, "'");
  pelican.sendCommand(`say [Discord] ${message.author.username}: ${safeContent}`);
});

// ---- スラッシュコマンド処理 ----

discord.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  try {
    switch (interaction.commandName) {
      case 'start': {
        await interaction.deferReply();
        await setPowerState('start');
        const result = await waitForStatus(['running'], 60000);
        await interaction.editReply(
          result.reached
            ? '起動完了。状態: running'
            : `起動指示は送信したが、60秒以内に running を確認できなかった(現在: ${result.status})。Consoleで確認しろ。`
        );
        break;
      }

      case 'stop': {
        await interaction.deferReply();
        await setPowerState('stop');
        const result = await waitForStatus(['offline'], 60000);
        await interaction.editReply(
          result.reached
            ? '停止完了。状態: offline'
            : `停止指示は送信したが、60秒以内に offline を確認できなかった(現在: ${result.status})。Consoleで確認しろ。`
        );
        break;
      }

      case 'restart': {
        await interaction.deferReply();
        await interaction.editReply('再起動指示を送信。停止と再起動の完了を待機中...');
        await setPowerState('restart');
        // 一旦offlineを経由してからrunningに戻るため、まず停止確認(短いタイムアウト)、
        // その後running確認(長めのタイムアウト)を行う
        await waitForStatus(['offline', 'starting'], 30000);
        const result = await waitForStatus(['running'], 90000);
        await interaction.editReply(
          result.reached
            ? '再起動完了。状態: running'
            : `再起動指示は送信したが、90秒以内に running を確認できなかった(現在: ${result.status})。Consoleで確認しろ。`
        );
        break;
      }

      case 'console': {
        const command = interaction.options.getString('command', true);
        await interaction.deferReply();

        const rawLines = await sendCommandAndCapture(command);
        const cleanLines = rawLines.map(stripAnsi).filter((l) => l.trim().length > 0);

        if (cleanLines.length === 0) {
          await interaction.editReply(`コマンド送信: \`${command}\`(出力なし、またはキャプチャ漏れ)`);
          break;
        }

        // Discordのメッセージ上限(2000文字)に収める
        let output = cleanLines.join('\n');
        const HEADER = `コマンド送信: \`${command}\`\n\`\`\`\n`;
        const FOOTER = '\n```';
        const maxBody = 1900 - HEADER.length - FOOTER.length;
        if (output.length > maxBody) {
          output = `...(省略)\n${output.slice(-maxBody)}`;
        }

        await interaction.editReply(`${HEADER}${output}${FOOTER}`);
        break;
      }

      case 'status': {
        await interaction.deferReply();
        const [details, resources] = await Promise.all([getServerDetails(), getResources()]);
        const attrs = resources.attributes;
        const embed = new EmbedBuilder()
          .setTitle(details.attributes.name)
          .addFields(
            { name: '状態', value: attrs.current_state ?? lastStatus, inline: true },
            { name: 'CPU', value: `${(attrs.resources?.cpu_absolute ?? 0).toFixed(1)}%`, inline: true },
            {
              name: 'メモリ',
              value: `${Math.round((attrs.resources?.memory_bytes ?? 0) / 1024 / 1024)}MB`,
              inline: true,
            },
            { name: 'オンラインプレイヤー数', value: `${tracker.list().length}`, inline: true }
          );
        await interaction.editReply({ embeds: [embed] });
        break;
      }

      case 'players': {
        await interaction.deferReply();
        const players = tracker.list();
        const body = players.length ? players.join('\n') : '現在誰も接続していない。';
        await interaction.editReply(`**オンラインプレイヤー (${players.length})**\n${body}`);
        break;
      }

      default:
        await interaction.reply({ content: '未実装のコマンド。', ephemeral: true });
    }
  } catch (err) {
    console.error(`[discord] コマンド処理失敗 (${interaction.commandName}):`, err);
    const payload = { content: `エラーが発生した: ${err.message}` };
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(payload).catch(() => {});
    } else {
      await interaction.reply({ ...payload, ephemeral: true }).catch(() => {});
    }
  }
});

discord.once('ready', () => {
  console.log(`[discord] ログイン完了: ${discord.user.tag}`);
  pelican.connect();
});

discord.login(process.env.DISCORD_TOKEN);

// ---- 終了処理 ----
process.on('SIGTERM', () => {
  console.log('SIGTERM受信、終了処理中...');
  pelican.disconnect();
  discord.destroy();
  process.exit(0);
});
