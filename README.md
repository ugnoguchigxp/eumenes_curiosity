# Eumenes Curiosity

手元の計測記録から、**次に何を確かめれば判断が変わるか**を一件に絞る TypeScript ライブラリです。観測が足りない箇所を探し、過去の試行で見落とした仮説や、検証済みの取得方法を同じ候補にまとめます。

`eumenes-curiosity` 0.1.2 は、実行時の外部依存がない ESM パッケージです。入力が同じなら結果も同じです。照合の実行、許可の判断、状態の保存は呼び出し側が担当します。

## 音声の遅延を切り分ける例

読み上げるテキストが確定したのは 900 ms、再生が始まったのは 1,900 ms です。この 1,000 ms のうち、どこで時間がかかったのでしょうか。

最初の候補は「先頭の音声チャンクがホストに届いた時刻」です。その時刻を一度だけ模擬照合すると、長いほうの区間をさらに分けるための次の候補が決まります。

| ホスト到着時刻 | 確定から到着まで | 到着から再生まで | 次に確かめる時刻 |
| ---: | ---: | ---: | --- |
| 1,100 ms | 200 ms | 800 ms | ブラウザー受信（`receive`） |
| 1,750 ms | 850 ms | 150 ms | TTS 要求送信（`send`） |

各例の照合は一回で止まり、次の候補が残ります。到着時刻を 1,100 ms から 1,750 ms に訂正した場合も、追加取得なしで後者の結果に更新します。ここで分かるのは区間の長さまでです。

## 試す

Bun 1.4.4 と TypeScript 5.9.3 で検証しています。API キーや Eumenes 本体のセットアップは不要です。

```sh
git clone https://github.com/ugnoguchigxp/eumenes_curiosity.git
cd eumenes_curiosity
bun install --frozen-lockfile --ignore-scripts
bun -e 'import { replay } from "./examples/roundtrip.ts"; console.log(JSON.stringify([replay(1100), replay(1750)]))'
```

[実行例](examples/roundtrip.ts)の出力です。`intervals` は全体、前半、後半の順で、単位は ms です。

```json
[
  { "value": 1100, "intervals": [1000, 200, 800], "next": "receive" },
  { "value": 1750, "intervals": [1000, 850, 150], "next": "send" }
]
```

## 公開 API

```ts
import { evaluate, resolve } from "eumenes-curiosity";
```

| 操作 | 使う時点 | 結果 |
| --- | --- | --- |
| `evaluate({ snapshot, previous, changes, limits })` | 計測定義、観測、試行履歴、利用可能な方法を渡すとき | `candidate` は候補一件、`deferred` は理由付きの保留、`none` は解決済みまたは対象なし |
| `resolve({ candidate, current, result, limits })` | ホストが許可した照合の結果を、採用直前の入力と突き合わせるとき | `proposed` は採用可能な観測と次の評価結果、`rejected` は棄却理由と試行記録 |

- **調査の開始**　ホストが主体、スコープ、権限、上位作業、予算を確認します。候補を採用したら `operationKey` と受付を記録し、受付が不明な間は再発行しません。識別子には計測条件が含まれるため、外部に公開しないでください。
- **結果の保存**　受付が有効な `proposed` では `observation` と `next.state` をまとめて保存します。`rejected` では該当する受付を確認して `attempt` を `previous.attempts` に残し、同じ出典への再取得を防ぎます。
- **訂正と忘却**　現行版の観測を渡すと、変更の影響を受けた値や候補を `invalidated`、再計算した値の ID を `recomputed` で確認できます。忘却や権限喪失では `changes.forgotten` または `changes.revoked` に出典 ID を指定し、ホスト側でも該当データを除外します。
- **計算上限**　`maxDepth: 1` で親から長い側の子まで展開します。`maxNodes` は展開する異なる区間の件数を制限します。上限に達しても保存値の整合性と根拠の有効性は確認します。

入力の各項目は[公開型](src/contracts.ts)と[処理規則](spec/plan/contracts.md)を参照してください。直接取得できないときに、別用途で見送った照合方法の検証済み能力を使う例は[通し試験](test/scenario/roundtrip.test.ts)にあります。

## 検証とローカル配布

リポジトリのルートで実行します。検証には Bun、`tar`、チェックサムの確認には `shasum` を使います。

```sh
bun run verify
(cd artifacts/pack && shasum -a 256 -c eumenes-curiosity-0.1.2.tgz.sha256)
```

`verify` は型検査、部分試験、結合試験、通し試験、ビルドと梱包、空のプロジェクトでのオフライン導入試験を順に実行します。生成物は Git の管理対象から外しています。

| 生成先 | 内容 |
| --- | --- |
| `artifacts/pack/` | tarball、SHA-256、公開 API とソースのハッシュを記録した manifest |
| `artifacts/verification/` | 集計 `result.json` とケース別の記録 `cases.jsonl` |

### 配布物だけで実行する

上の検証後、リポジトリのルートから次の手順を実行すると、空の一時ディレクトリに配布物と利用例だけをコピーして同じ二例を再生できます。

```sh
demo_dir="$(mktemp -d)"
cp artifacts/pack/eumenes-curiosity-0.1.2.tgz artifacts/pack/eumenes-curiosity-0.1.2.tgz.sha256 examples/roundtrip.ts "$demo_dir/"
(
  set -e
  cd "$demo_dir"
  shasum -a 256 -c eumenes-curiosity-0.1.2.tgz.sha256
  printf '%s\n' '{"private":true,"type":"module","dependencies":{"eumenes-curiosity":"file:./eumenes-curiosity-0.1.2.tgz"}}' > package.json
  bun install --offline --ignore-scripts
  bun --no-install -e 'import { replay } from "./roundtrip.ts"; console.log(JSON.stringify([replay(1100), replay(1750)]))'
)
```

## 検証範囲

[受入試験40項目](spec/plan/acceptance.md)は合成入力と一時 SQLite を使う試験ホストで確認しました。割り込み、再起動、二重取得の防止、訂正、忘却を含みます。Eumenes 本体への導入、実資料や音声機器を使った運用、異なる版の保存状態の移行は未検証です。[実装・検証記録](spec/plan/progress.md)に試験条件と修正履歴があります。

## ライセンス

[MIT License](LICENSE) © 2026 y.noguchi
