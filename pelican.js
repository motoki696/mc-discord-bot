'use strict';

const WebSocket = require('ws');
const EventEmitter = require('events');

const PANEL_URL = process.env.PELICAN_PANEL_URL;
const API_KEY = process.env.PELICAN_API_KEY;
const SERVER_UUID = process.env.PELICAN_SERVER_UUID;

if (!PANEL_URL || !API_KEY || !SERVER_UUID) {
  throw new Error('PELICAN_PANEL_URL / PELICAN_API_KEY / PELICAN_SERVER_UUID が未設定です。.envを確認しろ。');
}

const API_BASE = `${PANEL_URL.replace(/\/$/, '')}/api/client`;

// コンテナ内では社内/etc/hostsの上書きが効かず、Pelican APIが返す
// WebSocket接続先(Wingsノードのホスト名)が外部の無関係なパブリックIPに
// 解決されてしまう環境がある。WINGS_DNS_OVERRIDE_HOST/IPが設定されていれば
// その部分だけ強制的にIPへ置換してから接続する。
const WINGS_OVERRIDE_HOST = process.env.WINGS_DNS_OVERRIDE_HOST;
const WINGS_OVERRIDE_IP = process.env.WINGS_DNS_OVERRIDE_IP;

function applyDnsOverride(socketUrl) {
  if (!WINGS_OVERRIDE_HOST || !WINGS_OVERRIDE_IP) return socketUrl;
  try {
    const u = new URL(socketUrl);
    if (u.hostname === WINGS_OVERRIDE_HOST) {
      u.hostname = WINGS_OVERRIDE_IP;
    }
    return u.toString();
  } catch {
    return socketUrl;
  }
}

async function apiFetch(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Pelican API error ${res.status}: ${body}`);
  }

  if (res.status === 204) return null;
  return res.json();
}

// 電源操作: signal は start / stop / restart / kill
async function setPowerState(signal) {
  return apiFetch(`/servers/${SERVER_UUID}/power`, {
    method: 'POST',
    body: JSON.stringify({ signal }),
  });
}

// サーバー詳細・現ステータス取得
async function getServerDetails() {
  return apiFetch(`/servers/${SERVER_UUID}`);
}

// リソース使用状況(CPU/メモリ/稼働状態)取得
async function getResources() {
  return apiFetch(`/servers/${SERVER_UUID}/resources`);
}

class PelicanConsole extends EventEmitter {
  constructor() {
    super();
    this.ws = null;
    this.tokenRefreshTimer = null;
    this._connecting = false;
    this._shouldReconnect = true;
  }

  async _fetchWebsocketCredentials() {
    const data = await apiFetch(`/servers/${SERVER_UUID}/websocket`);
    return data.data; // { token, socket }
  }

  async connect() {
    if (this._connecting) return;
    this._connecting = true;

    try {
      const { token, socket } = await this._fetchWebsocketCredentials();
      const wsUrl = applyDnsOverride(socket);
      // Node.jsのwsクライアントはデフォルトでOriginヘッダーを送らないため、
      // Wingsのallowed_originsに登録済みの値を明示的に付与する(403対策)。
      this.ws = new WebSocket(wsUrl, {
        headers: {
          Origin: process.env.PELICAN_PANEL_URL,
        },
      });

      this.ws.on('open', () => {
        this._send('auth', [token]);
      });

      this.ws.on('message', (raw) => {
        let payload;
        try {
          payload = JSON.parse(raw.toString());
        } catch (err) {
          this.emit('error', new Error(`WebSocketメッセージのJSONパース失敗: ${err.message}`));
          return;
        }
        this._handleEvent(payload);
      });

      this.ws.on('close', (code, reason) => {
        this.emit('disconnected', { code, reason: reason.toString() });
        this._connecting = false;
        if (this._shouldReconnect) {
          // 即時再接続はスパムになるため数秒待つ
          setTimeout(() => this.connect(), 5000);
        }
      });

      this.ws.on('error', (err) => {
        this.emit('error', err);
      });
    } catch (err) {
      this._connecting = false;
      this.emit('error', err);
      if (this._shouldReconnect) {
        setTimeout(() => this.connect(), 10000);
      }
    }
  }

  _handleEvent(payload) {
    const { event, args } = payload;

    switch (event) {
      case 'auth success':
        this._connecting = false;
        this.emit('ready');
        break;

      case 'token expiring':
      case 'token expired':
        // 再認証: 新規トークンを取得して auth を再送
        this._fetchWebsocketCredentials()
          .then(({ token }) => this._send('auth', [token]))
          .catch((err) => this.emit('error', err));
        break;

      case 'console output':
        this.emit('console', args[0]);
        break;

      case 'status':
        this.emit('status', args[0]);
        break;

      case 'stats':
        this.emit('stats', JSON.parse(args[0]));
        break;

      case 'daemon error':
      case 'jwt error':
        this.emit('error', new Error(`Pelican daemon error: ${args.join(', ')}`));
        break;

      default:
        // 未知のイベントは無視(将来の拡張に備えログだけ出す)
        this.emit('unknown-event', payload);
        break;
    }
  }

  _send(event, args = []) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify({ event, args }));
  }

  sendCommand(command) {
    this._send('send command', [command]);
  }

  disconnect() {
    this._shouldReconnect = false;
    if (this.ws) this.ws.close();
  }
}

module.exports = {
  setPowerState,
  getServerDetails,
  getResources,
  PelicanConsole,
};
