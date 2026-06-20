'use strict';

// Pelicanのconsole outputはANSIカラーコードが混入することがあるため除去する
function stripAnsi(str) {
  // eslint-disable-next-line no-control-regex
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

// Vanilla/NeoForgeサーバーの標準ログフォーマットを想定
// 実際のフォーマット例:
//   [22:07:29] [Server thread/INFO] [minecraft/MinecraftServer]: <PlayerName> hello there
// "[Server thread/INFO]"の直後にロガー名のブラケット(例: [minecraft/MinecraftServer])が
// 挟まるため、これを許容する形にしている。
const LOGGER_PREFIX = /\[Server thread\/INFO\]\s*\[[^\]]+\]:\s*/;

const CHAT_RE = new RegExp(LOGGER_PREFIX.source + '<([^>]+)>\\s*(.+)$');
const JOIN_RE = new RegExp(LOGGER_PREFIX.source + '(\\S+) joined the game$');
const LEAVE_RE = new RegExp(LOGGER_PREFIX.source + '(\\S+) left the game$');

/**
 * コンソール1行をパースしてイベント種別を判定する
 * @param {string} rawLine
 * @returns {{type: 'chat', player: string, message: string} |
 *           {type: 'join', player: string} |
 *           {type: 'leave', player: string} |
 *           {type: 'other', line: string}}
 */
function parseLine(rawLine) {
  const line = stripAnsi(rawLine);

  const chatMatch = line.match(CHAT_RE);
  if (chatMatch) {
    return { type: 'chat', player: chatMatch[1], message: chatMatch[2] };
  }

  const joinMatch = line.match(JOIN_RE);
  if (joinMatch) {
    return { type: 'join', player: joinMatch[1] };
  }

  const leaveMatch = line.match(LEAVE_RE);
  if (leaveMatch) {
    return { type: 'leave', player: leaveMatch[1] };
  }

  return { type: 'other', line };
}

class PlayerTracker {
  constructor() {
    this.online = new Set();
  }

  handleLine(rawLine) {
    const parsed = parseLine(rawLine);
    if (parsed.type === 'join') this.online.add(parsed.player);
    if (parsed.type === 'leave') this.online.delete(parsed.player);
    return parsed;
  }

  list() {
    return Array.from(this.online);
  }
}

module.exports = { parseLine, stripAnsi, PlayerTracker };
