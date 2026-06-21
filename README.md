# mc-discord-bot

PelicanパネルのMinecraftサーバーをDiscordから電源操作・コンソール送受信・チャット連携で管理するBot。
Pelican Egg(Node.js)として動作させる前提。Egg再インポート+本リポジトリの自動取得のみで復旧できる。

## 機能

- `/start` `/stop` `/restart` — 電源操作(実際の状態変化を確認してから応答)
- `/console <command>` — コンソールコマンド送信、実行直後の出力をキャプチャしてDiscordに返信
- `/status` — サーバー状態・CPU・メモリ・オンラインプレイヤー数
- `/players` — オンラインプレイヤー一覧
- MC⇄Discordチャット双方向連携、参加/退出通知

## 前提条件

- Pelican Panel(Client API利用可能なバージョン)
- 対象Minecraftサーバーに対する**スコープ済みSubuser APIキー**(Control権限: Console/Start/Stop/Restartのみ。オーナーの全権キーは絶対に使わない)
- Discord Bot Application(Message Content Intent有効化、`bot`+`applications.commands`スコープで招待済み)

## Pelican Egg変数

| 変数名 | 説明 |
|---|---|
| `GITHUB_REPO_URL` | 本リポジトリのclone URL |
| `GITHUB_BRANCH` | cloneするブランチ(通常`main`) |
| `DISCORD_TOKEN` | Discord Botトークン |
| `DISCORD_CLIENT_ID` | Discord Developer PortalのクライアントID(スラッシュコマンド登録用) |
| `DISCORD_GUILD_ID` | スラッシュコマンドを登録する対象Discordサーバー(Guild)ID |
| `DISCORD_BRIDGE_CHANNEL_ID` | MC⇄Discordチャット連携を行うテキストチャンネルID |
| `PELICAN_PANEL_URL` | Pelican PanelのURL。**コンテナ内で名前解決が失敗する場合はホスト名ではなくIPアドレス直指定を使うこと** |
| `PELICAN_API_KEY` | 対象サーバーのSubuser(Control権限のみ)で発行したAPIキー |
| `PELICAN_SERVER_UUID` | 制御対象サーバーのUUID |
| `WINGS_DNS_OVERRIDE_HOST` | コンテナ内で名前解決が外部IPに誤って解決される場合の置換対象ホスト名(例: 社内WingsノードのFQDN)。使わないなら空欄 |
| `WINGS_DNS_OVERRIDE_IP` | 上記ホスト名を置換するIPアドレス(例: 192.168.x.x)。使わないなら空欄 |

`DISCORD_TOKEN`と`PELICAN_API_KEY`は機密情報。Egg側で`user_viewable: false`にしてSubuserから値が見えないようにすること。

## セットアップ手順

### 1. Discord Bot Application作成

1. [Discord Developer Portal](https://discord.com/developers/applications)でApplication作成
2. Bot有効化、トークン発行
3. Privileged Gateway Intents → `Message Content Intent`をON
4. OAuth2 → URL Generator → スコープ`bot`+`applications.commands`、Bot Permissionsで以下を選択:
   - メッセージを送る / メッセージ履歴を読む / ウェブフックを管理 / チャンネルを表示 / スラッシュコマンドを使用
5. 生成されたURLで対象Discordサーバーに招待

### 2. Pelican側準備

1. Bot専用Pelicanアカウントを新規作成(既存アカウントの使い回し禁止)
2. 制御対象サーバーのSubuserとして追加、`Control`権限(Start/Stop/Restart/Console)のみ付与
3. そのアカウントでAPIキーを発行

### 3. Egg Import & サーバー作成

1. `egg-discord-control-bot.json`をPelican Panelにインポート
2. Servers → Create New → 上記Eggを選択
3. Egg変数を全て入力(表の通り)
4. リソース割り当て: Memory 512MB程度、CPU 50%程度で十分。Allocationsは1必須(ゲームポート不要だがPelican仕様上1個確保)

### 4. 動作確認

起動ログに以下が出れば成功:
```
[discord] ログイン完了: <BotTag>
[pelican] WebSocket認証成功。コンソール購読中。
BOT_READY: discord+pelican both connected
```

Discord側で `/status` を実行し、サーバー情報が返ってくれば疎通成功。

## Discordロール設計(推奨)

- `MC管理者`: `/start` `/stop` `/restart` `/console` の実行権限を付与(サーバー設定 → 連携サービス → Bot → コマンド権限管理で制限)
- `MCプレイヤー`: チャットブリッジチャンネルへの投稿権限のみ付与(チャンネル権限で`@everyone`の送信を拒否し、このロールにだけ許可)

## 既知の制約

- `/console`の出力キャプチャは送信後1.5秒固定。出力が多いコマンド(`/help`等)は末尾優先で2000文字に切り詰められる
- 複数人がほぼ同時に`/console`を実行すると、後発のキャプチャが空振りすることがある(早い者勝ち)
- チャット連携のパース処理はVanilla/NeoForge標準ログフォーマット(`[Server thread/INFO] [minecraft/MinecraftServer]: <player> message`)前提。ログフォーマットを変更するMODを導入する場合は`consoleParser.js`の正規表現を調整すること

## ローカル開発

```bash
cp .env.example .env
# .envを編集
npm install
npm run deploy-commands   # スラッシュコマンド登録(初回・コマンド変更時のみ)
npm start
```
