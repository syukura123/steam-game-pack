# Steamゲームパック

Steamのゲームがランダムに出るカードパック開封サイト。

## 使い方

```sh
npm run data   # Steamから集計して public/games.json を作る（約2分）
npm start      # http://localhost:5173 で表示
```

依存パッケージはありません（Node.js 18以上）。

## データの自動更新と公開

`.github/workflows/update-data.yml` が毎日 05:00 JST に `npm run data` を実行し、
`public/games.json` に変更があればコミットして、`public/` を GitHub Pages に公開します。
main への push でも公開し直します。Actionsタブの「Update data & deploy」から手動でも実行できます。

## データについて

- 収録対象：Steam日本ストアの売れ筋上位（成人向けを除く、レビュー300件以上）
- レア度：レビュー件数（英語＋日本語）の順位。上位1% LR / 4% UR / 12% SSR / 30% SR / 60% R / 残り N
- 価格・セール：集計時点の日本円価格

Valve / Steam とは関係のないファンメイドです。

## ファイル

- `public/` … サイト本体（index.html, games.json）
- `scripts/build-data.mjs` … 集計スクリプト
- `scripts/serve.mjs` … ローカル用サーバー
- `data/image-cache.json` … 画像の有無のキャッシュ
- `mock/` … 初期のモック
