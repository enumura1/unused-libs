<h1 align="center">unused-libs</h1>

<p align="center">
  <b>HTMLの <code>&lt;script src&gt;</code> で読み込んでいるのに、使われていないライブラリを見つけます。</b><br>
  <code>package.json</code> のないサイト（素のHTML、Go、Django、Jinjaのテンプレート）向けです。
</p>

<p align="center"><a href="README.md">English</a></p>

<p align="center"><img alt="サンプルページで未使用ライブラリを3件見つけ、理由と削減量を表示した画面" src="docs/demo.svg" width="860"></p>

## 使い方

> npmにはまだ公開していません。最初のリリースまでは、ソースから実行してください。Node 20.19以上の20系、または22.12以上が必要です。

```bash
git clone https://github.com/enumura1/unused-libs
cd unused-libs
npm ci && npm run build

node dist/cli.js examples             # 上の画像のページ
node dist/cli.js path/to/templates    # 自分のプロジェクト
```

設定は不要で、調べるプロジェクトには何も追加しません。

## なぜ必要か

古いページには `<script>` タグが溜まっていきます。グラフのライブラリを置き換えてもタグだけが残り、訪問者は毎回それをダウンロードします。サーバー側のテストはページのJavaScriptを見ませんし、`import` と `package.json` を比べるツールは `package.json` がないと使えません。

`unused-libs` はページそのものを読み、PRにそのまま書ける**理由と行番号**を示します。

## 推測ではなく、根拠を示す

AIに「このライブラリは使われている？」と聞けば、良い答えが返ることもあります。ただ、レビューする人がその答えを確かめるのは困難です。`unused-libs` はAIを使わず、コードを構文解析し、決まったルールで判定します。

- **再現できる**: 同じファイルなら、結果は毎回同じです。
- **確かめられる**: 理由と行番号に加え、調べたライブラリのSHA-256も記録します。
- **直せる**: 判定が間違っていたら、原因のルールを特定して直し、テストを足せます。

UNUSEDの意味は、**「読んだファイルの範囲で、動く可能性のあるコードからこのライブラリに届く経路がない」** です。見えないコードについての証明ではないので、[できないこと](#できないこと)もご確認ください。

## 結果の見方

| 結果 | 意味 | 次にすること |
|---|---|---|
| **UNUSED** | 使用箇所がなく、判定を妨げるものもない | 動作を確認してからタグを消す |
| **LIKELY** | 使用箇所は見つからないが、読めない場所がある（一覧を表示） | その場所を手で確認し、なければタグを消す |
| **REVIEW** | 呼び出しはないが、読み込むだけで動くか、ほかのライブラリが使う可能性がある | 理由を読んで判断する |
| **used** | 使われている | 残す |

誤ったUNUSEDはサイトを壊しかねません。そのため、少しでも疑いがあればLIKELYかREVIEWにします。

## PRとCIで使う

```bash
unused-libs templates --markdown    # PRに貼れる表を出す
unused-libs templates --fail        # 未使用があれば終了コード1
```

ほかのオプションは `--help` か[英語版README](README.md)をご覧ください。

## 対応しているページ

| ページ | あわせて調べるサーバー側のコード |
|---|---|
| 素のHTML | |
| Go `html/template` | `template.HTML`、`template.JS`、`text/template` |
| Django、Jinja（Flask、FastAPI） | `mark_safe`、`Markup`、`format_html`、`autoescape`、テンプレートの `\|safe` |
| ERB、PHPなど | 未対応（UNUSEDにはなりません） |

判定のルールは、サーバーの言語によらず共通です。違うのはテンプレートの記号だけです。

大きなDjangoサイトでは、データベースのHTMLを `mark_safe` で表示していることがよくあります。その中身はコードからは分からないので、確認箇所の一覧つきでLIKELYになります。

## 仕組み

1. **ページを読みます。** テンプレートの `if` / `else` はすべての分岐を調べ、共通レイアウトはそれを使うページとまとめて読みます。GoやPythonのコードも読み、スクリプトを差し込む可能性がないかを確かめます。
2. **ライブラリが作るグローバル変数を調べます。** コードは解析するだけで、**実行しません**。ダウンロード元は、許可を足さない限り主要な公開CDNだけです。
3. **ページのコードをたどります。** 読み込み時に動く処理から、関数呼び出しや `onclick` を通ってライブラリに届くかを調べます。

## 本当に見つけられるか

[実在するGoとPythonの100プロジェクト](survey/README.md)に、答えの分かっているライブラリを仕込んで測りました。

| | 結果 |
|---|---|
| 未使用のライブラリを見つけた数 | 97件中96件（UNUSED 37、LIKELY 59） |
| 使用中なのにUNUSEDと誤った数 | **582件中0件** |

## できないこと

- インストールしたGoやPythonのパッケージの中で作られるHTMLは見えません（`form.media` などのよく使う機能を除きます）。
- CSSは調べません。

## 協力のお願い

一番助かるのは、**間違った判定の報告**です。必要なライブラリがUNUSEDになったら、[Issue](https://github.com/enumura1/unused-libs/issues/new/choose)で教えてください。日本語でも構いません。

開発の手順とブランチのルールは[CONTRIBUTING.md](CONTRIBUTING.md)（英語）にあります。

## ライセンス

[MIT](LICENSE)
