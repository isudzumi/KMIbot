# KMIbot

LINEのグループで、友人の口調で話すbotです。グループの過去の発言、画像、スタンプを調べて質問に答えます。

- メンションすると返事をします。「去年の旅行っていつだった？」「海の写真を探して」のように聞けます。
- グループに届いた発言、画像、スタンプを保存します。画像には説明をつけ、言葉で探せるようにします。
- 口調は、特徴のまとめ、実際の発言、似た話題での実際の返しの3つを毎回Claudeに見せて再現します。
- 月に1回くらい、自分から突飛なことを言います。

## 構成

AWSの東京リージョンに、CDKで作ります。使った分だけの料金で、常に動くサーバーはありません。

| 部品 | 役割 |
| --- | --- |
| Lambda `Receiver` | LINEの通知を受けて保存する。botが送る画像を配信する |
| Lambda `Worker` | 画像の保存と説明づけ、質問への回答、自発的な発言 |
| DynamoDB | botを入れたあとの発言 |
| S3 | 取り込んだ過去の履歴、口調の設定、画像 |
| EventBridge Scheduler | 自発的な発言のくじを1日1回引く |

回答はClaude Sonnet 5.6、画像の説明はClaude Haiku 5.5です。変えるときは `infra/stack.ts` の環境変数を直します。

## 用意するもの

- Node.js 22.18以上と、AWSの認証情報
- LINE公式アカウントとMessaging APIチャネル
- Claude APIキー

## 設定の手順

### 1. LINE

LINE公式アカウントの設定で、グループへの参加を許可し、応答メッセージとあいさつメッセージをオフにします。LINE Developersコンソールで、チャネルシークレットとチャネルアクセストークン（長期）を控えます。

### 2. 秘密情報

値をコマンドの履歴に残さないよう、AWSコンソールのパラメータストア（東京リージョン）で登録します。

| 名前 | 種類 |
| --- | --- |
| `/kmibot/line-access-token` | SecureString |
| `/kmibot/line-channel-secret` | SecureString |
| `/kmibot/anthropic-api-key` | SecureString |

### 3. デプロイ

```sh
npm ci
npx cdk bootstrap aws://<アカウントID>/ap-northeast-1   # 初回だけ
npm run deploy
```

表示された `WebhookUrl` をMessaging APIのWebhook URLに設定し、Webhookの利用をオンにします。

### 4. 過去の履歴と口調

LINEアプリでトーク履歴をテキストに書き出し、口調の設定と一緒に `data/` に置きます。**どちらも私的な内容なので、コミットしないでください**（`data/` は `.gitignore` に入っています）。

```json
{
  "name": "呼び名",
  "senders": ["履歴での発言者名"],
  "botSenders": ["履歴に出てくるbotの名前"],
  "since": "2024-01-01",
  "style": "口調のまとめ",
  "addresses": { "履歴での発言者名": "その人の呼び方" }
}
```

`botSenders` の発言は、メンバーの発言として扱わず、検索と集計と手本から除きます。`since` より前の発言は口調の手本にしません。検索の対象にはなります。`addresses` は省けます。

書き出した履歴の発言者名と、LINEのプロフィールの表示名が違う人は、botを入れたあと別の人として数えられます。`addresses` には両方の名前を書いてください。

```sh
npm run import -- --history data/history.txt --persona data/persona.json                        # 中身を確かめるだけ
npm run import -- --history data/history.txt --persona data/persona.json --bucket <BucketName>  # S3に置く
```

botを入れたあとの発言は自動でたまるので、取り込みは1回で済みます。

### 5. グループの許可

botをグループに招待して何か発言すると、`Receiver` のログに `許可していないグループからの通知を無視しました: C…` と出ます。この `C…` をパラメータストアの `/kmibot/allowed-group-id` に登録します。5分以内に反映されます。登録したグループ以外には反応しません。

使い始める前に、発言と画像がAWSに保存されること、質問に答えるときに発言の一部が、画像は届くたびにClaude APIに送られることを、メンバーに伝えてください。

## 知っておくこと

- LINEで送信を取り消すと、保存した発言と画像も消えます。
- botを入れる前の画像とスタンプは、書き出した履歴に中身がないので探せません。
- 返信は無料です。自発的な発言と、応答の期限（約1分）を過ぎた返信はプッシュメッセージになり、グループの人数分の通数を使います。
- 自発的な発言を止めるには `SPONTANEOUS_PROBABILITY` を `0` にします。
- スタックを消しても、DynamoDBのテーブルとS3のバケットは残ります。

## 開発

```sh
npm run typecheck
npm test
```

`*.integration.test.ts` は[DynamoDB Local](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.html)を起動し、`DYNAMODB_ENDPOINT=http://localhost:8000 npm test` とすると動きます。
