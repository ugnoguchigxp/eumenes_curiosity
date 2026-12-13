# Eumenes Curiosity

Eumenes は、**知っていることと、まだ確かめる必要があることを、一つのナレッジグラフに持ちます。** 本人から新しい指示がなく、登録目標もないときでも、自分の理解に残る疑問を見つけ、許された範囲で自ら確かめます。

たとえば、現地開催と収録には同じ会場が必要で、配信には回線が必要だと分かっています。会場の空きも回線の手配状況も分かりません。会場台帳だけを読めるとき、どのように理解が変わるでしょうか。

| 時点 | 分かっていること | 未解決のこと |
| --- | --- | --- |
| 照合前 | 開催と収録が同じ会場に依存し、配信は回線に依存する | 会場の空きと回線の手配の2件 |
| 台帳で空きなしを確認 | 会場の条件を満たせず、両方の活動に影響する | 確認方法のない回線の1件 |
| 台帳が空きありに訂正 | 両方の活動が会場の条件を満たす。開催に必要なほかの条件は別途確認する | 回線の1件 |

空きが分からない間も、空きがないと分かった後も、会場についての命題の ID は同じです。根拠が失効すれば再び未確認になります。採用後に承認規程が追加されれば、さらに承認の有無や確認に必要な担当者を調べる理由が生まれます。

[実装計画](spec/implementation-plan.md) · [グラフの契約](spec/plan/graph-contracts.md) · [受入条件](spec/plan/graph-acceptance.md) · [検索と保存](spec/plan/graph-search.md) · [検証結果と範囲](spec/plan/graph-progress.md)

## まず試す

`eumenes-curiosity` 0.4.0 は実行時の外部依存がない ESM パッケージです。Bun 1.4.4 と TypeScript 5.9.3 で検証しました。以下は手元のチェックアウトで実行できます。API キーや Eumenes 本体は不要です。

```sh
bun install --frozen-lockfile --ignore-scripts
bun -e 'import { explore } from "./examples/graph.ts"; console.log(JSON.stringify([explore(false), explore(true)]))'
```

[会場台帳の例](examples/graph.ts)は、空きなしと空きありの二つの独立した実行です。どちらも照合は一回で、会場に依存する二つの判断が更新されます。

```json
[
  { "before": 2, "checked": "room", "effects": ["violated", "violated"], "remaining": 1 },
  { "before": 2, "checked": "room", "effects": ["satisfied", "satisfied"], "remaining": 1 }
]
```

## 予測外の観測からもう一度調べる

[音声トレースの実行例](examples/forecast.ts)では、最長の区間をサーバー処理かクライアント処理と予測します。最長が通信区間だった場合に限り、別の原典で確かめます。

```sh
bun -e 'import {compareForecasts} from "./examples/forecast.ts"; console.log(["server","transport"].map(compareForecasts))'
```

二つの原典がともに通信区間を示すと、観測は `settled`、照合は `corroborated`、説明は `unexplained` です。原因を特定するにはさらに根拠が要ります。照合済みの入力は `Policy.completed`、費用と回数は `maxCost` と `remainingChecks` で渡します。順位は既定のまま使えます。仮説を絞る `balance`、期限内の特定を優先する `deadline`、情報利得単価を最大化する `value` は任意です。`Policy.focus`・`remainingBudget`・`deadlineAt`・`unavailableBackoff` と `changes.recovered` により、探索枠の分離や一時障害からの再調査を制御できます。

[実装と検証記録](spec/plan/curiosity-0.4.md) · [改善計画](spec/plan/curiosity-improvements.md) · [本体への取り込み](integration/eumenes/README.md)

## 既知と未知を横断して探す

「市民ホール」で検索すると、講演にそのホールが必要という既知の関係と、予約できるかという未確認の問いが同じ結果に並びます。「会場の空き状況」という別の表現で探す場合は、Ruri で意味の近い命題を探せます。検索で見つけた問いは、証拠を確認するまで未確認のままです。

| `mode` | 検索方法 | モデル |
| --- | --- | --- |
| `fulltext` | 日本語の隣接二文字と一文字検索、英数字の語を使った BM25。全角・半角と英字の大小を正規化 | 不要 |
| `embedding` | Ruri の検索語と文書のコサイン類似度 | 必要 |
| `hybrid` | 二つの順位を RRF で統合。各リストの `1 / (60 + 順位)` を命題ごとに合計 | 必要 |

```ts
import { createSearchIndex, type Embed } from "eumenes-curiosity/search";
import { inspectGraph, type Graph } from "eumenes-curiosity/graph";

async function discover(graph: Graph, embed: Embed) {
  const index = createSearchIndex(graph);
  const words = await index.search({ mode: "fulltext", text: "市民ホール" });
  const meaning = await index.search({ mode: "embedding", text: "会場の空き状況" }, embed);
  const both = await index.search({
    mode: "hybrid", text: "ホールの予約", statuses: ["open", "tentative", "disputed"], limit: 5
  }, embed);
  const first = both.hits[0];
  return { words, meaning, both, related: first && inspectGraph(graph, { id: first.id }) };
}
```

`statuses` を省くと検証済みの `settled` も含む全状態を対象にします。上限は既定で 10 件です。`minSimilarity` で埋め込み側の下限を指定できます。結果の `fulltext` と `embedding` には、該当した方式の順位と元のスコアが入ります。埋め込みが利用できない場合はエラーを返します。

検索対象は命題の対象・述語・関係先・期間・現在の回答などです。人が読む説明は [表示名の例](examples/search.ts) のように `createSearchIndex(graph, label)` で追加できます。許可された説明だけを渡してください。証拠本文、過去の回答、調査記録は検索に使いません。索引は一つの断面に対応します。`index.update(next, label?)` を使うと、同一スコープ内の変更命題だけを再インデックスし、未変更命題の埋め込みベクトルを再利用して新しい不変索引を構築できます。訂正、失効、忘却、閲覧範囲や表示名の変更があれば再構築または `update` を呼び出します。

### ローカルで試す

```sh
bun examples/search-local.ts fulltext 市民ホール
```

意味検索の例には `uv` と、[Ruri v3 のモデル](https://huggingface.co/cl-nagoya/ruri-v3-30m) を保存したディレクトリが必要です。次の例は `config.json` とモデルの重みを含むディレクトリを指定します。初回は `uv` が [推論用の依存関係](examples/ruri.py) を用意します。モデルはローカルから読み、CPU で実行します。

```sh
model_dir=/path/to/ruri-snapshot
bun examples/search-local.ts embedding 会場の空き状況 "$model_dir"
bun examples/search-local.ts hybrid 市民ホールの予約 "$model_dir"
bun run verify:ruri "$model_dir"
```

生のエンコーダーには `createRuriEmbedder({ space, dimension, encode })` が検索語と検索文書に応じた接頭辞を付けます。`space` はモデル、版、前処理を区別する識別子です。Eumenes の既存プロバイダーは `query` と `passage` を受け取るため、接頭辞はプロバイダー側で一度だけ付けます。

### Eumenes での保存先

**グラフと文書ベクトルは Eumenes 本体の SQLite に同居します。** tarball は DB を開きません。本体の Dialogue が既存のマイグレーションに `dialogue_curiosity_graphs` と `dialogue_curiosity_vectors` を追加し、既存の書き込みトランザクションで管理します。検索語や検索語ベクトルは保存しません。全文検索の転置索引は、閲覧を許可された現在のグラフからメモリ上に構築します。

本体で検索を接続するときは `createGraphDrive` に `search.authorize` と、意味検索を許可する場合は保存済み接続の `search.embed` を渡します。`drive.search(conversationId, query, signal)` で検索します。停止中、閲覧権限の喪失、処理途中の版の変更では結果を返しません。通常起動時の自発実行は無効のままです。

## 既知と未知を扱う API

```ts
import {
  reconcileGraph, inspectGraph, selectInquiry, reviewEvidence,
  propositionId, measurementGraph, compileGraph, createCatalog,
  reconcilePartitioned, reconcileIncremental
} from "eumenes-curiosity/graph";
```

| 操作 | 役割 |
| --- | --- |
| `reconcileGraph({ world, previous, changes, limits, attempts })` | 許可された世界の断面から命題と依存関係を構成し、発見・解明・再開と影響範囲を返す |
| `inspectGraph(graph, { entity })` | 既知の関係、未確認の前提、仮説、根拠、確認方法を両方向にたどる。`{ id }` で命題を起点にもできる |
| `selectInquiry(graph, policy)` | 予算・手段・試行を照合し、理解が変わる検証を最大一件選ぶ。手段のない問いと保留理由も返す |
| `reviewEvidence({ graph, candidate, policy, result })` | 最新の版、条件、証拠の型、取得元を照合し、採用案か棄却理由と試行記録を返す |
| `propositionId(scope, target)` | 主体・範囲・対象・述語・条件・期間などから命題を識別する |
| `measurementGraph(input, previous)` | 従来の計測定義・観測を同じグラフに写し、区間の導出と次の問いをたどれるようにする |
| `compileGraph(graph)` | 同一断面での `inspect` / `select` / `review` 用に事前索引化した不変ハンドルを返す |
| `createCatalog(spec)` | 述語・対象・`analogyKey` カタログに基づき LLM 提案を厳密な `Proposal` へ接地（または保留）する |
| `reconcilePartitioned(inputs)` | 独立パーティションごとに完全性を判定し、`partial` な他区画で止めずに候補を選定する |
| `reconcileIncremental(input)` | 変更出典・命題（提案・評価・導出を含む）の閉包だけを再計算し、非対応条件時は全量再計算へ安全にフォールバックする |

[公開型](src/graph/types.ts)の `World` は、その時点で参照できる範囲の断面です。差分だけを渡すと欠けた情報を復元できません。内容が変わるたびに新しい版を与えます。`partial` では行動を選びません。件数上限で中断した場合は同じ版・時刻の断面と前回のグラフで再開できます。

`open` は未確認、`tentative` は推定・仮説、`settled` は検証済み、`disputed` は有効な証拠の対立です。複数回答の一部だけが分かった場合は、判明した関係と一覧の未完了を同時に持ちます。取得失敗や空振りは否定の証拠になりません。

### 本体との分担

ライブラリは問いの発見・照会・候補選択・証拠の照合を行います。モデルの提案には、許可された資料の参照と、その資料に支えられた起点が必要です。仮説の提案だけでは事実の採用や調査実行はできません。

Eumenes 側は、本人の作業、別の会話の約束、停止、権限、予算を確認します。取得した証拠を正本に採用してから、新しい版でグラフを更新します。[本体用差分](integration/eumenes/README.md)を適用すると、通常の Agency 起動時に Curiosity が接続されます。自主行動が許可されていて Memory が利用可能なら、空き時間に記憶や World の出典を本人の会話と照合します。出典の一致と内容の真偽は分けて扱います。

## 音声の遅延を切り分ける例

読み上げるテキストが確定したのは 900 ms、再生が始まったのは 1,900 ms です。この 1,000 ms のうち、どこで時間がかかったのでしょうか。

最初の候補は「先頭の音声チャンクがホストに届いた時刻」です。その時刻を一度だけ模擬照合すると、長いほうの区間をさらに分けるための次の候補が決まります。

| ホスト到着時刻 | 確定から到着まで | 到着から再生まで | 次に確かめる時刻 |
| ---: | ---: | ---: | --- |
| 1,100 ms | 200 ms | 800 ms | ブラウザー受信（`receive`） |
| 1,750 ms | 850 ms | 150 ms | TTS 要求送信（`send`） |

各例の照合は一回で止まり、次の候補が残ります。到着時刻を 1,100 ms から 1,750 ms に訂正した場合も、追加取得なしで後者の結果に更新します。ここで分かるのは区間の長さまでです。

```sh
bun -e 'import { replay } from "./examples/roundtrip.ts"; console.log(JSON.stringify([replay(1100), replay(1750)]))'
```

[実行例](examples/roundtrip.ts)の出力です。`intervals` は全体、前半、後半の順で、単位は ms です。

```json
[
  { "value": 1100, "intervals": [1000, 200, 800], "next": "receive" },
  { "value": 1750, "intervals": [1000, 850, 150], "next": "send" }
]
```

### 計測版の互換 API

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
bun run verify:learning
bun run verify:ab
(cd artifacts/pack && shasum -a 256 -c eumenes-curiosity-0.4.0.tgz.sha256)
```

`verify` は型検査、部分試験、結合試験、通し試験、ビルドと梱包、空のプロジェクトでのオフライン導入試験を順に実行します。生成物は Git の管理対象から外しています。

| 生成先 | 内容 |
| --- | --- |
| `artifacts/pack/` | tarball、SHA-256、公開 API とソースのハッシュを記録した manifest |
| `artifacts/verification/` | 集計 `result.json` とケース別の記録 `cases.jsonl` |

### 配布物だけで実行する

上の検証後、リポジトリのルートから次の手順を実行すると、空の一時ディレクトリに配布物と利用例だけをコピーして、検索、グラフ、計測の例を再生できます。

```sh
demo_dir="$(mktemp -d)"
cp artifacts/pack/eumenes-curiosity-0.4.0.tgz artifacts/pack/eumenes-curiosity-0.4.0.tgz.sha256 examples/roundtrip.ts examples/graph.ts examples/search.ts "$demo_dir/"
(
  set -e
  cd "$demo_dir"
  shasum -a 256 -c eumenes-curiosity-0.4.0.tgz.sha256
  printf '%s\n' '{"private":true,"type":"module","dependencies":{"eumenes-curiosity":"file:./eumenes-curiosity-0.4.0.tgz"}}' > package.json
  bun install --offline --ignore-scripts
  bun --no-install -e 'import { eventIndex } from "./search.ts"; console.log((await eventIndex().search({mode:"fulltext",text:"市民ホール"})).hits.map(h => h.status))'
  bun --no-install -e 'import { explore } from "./graph.ts"; console.log(JSON.stringify([explore(false), explore(true)]))'
  bun --no-install -e 'import { replay } from "./roundtrip.ts"; console.log(JSON.stringify([replay(1100), replay(1750)]))'
)
```

## 検証範囲

ライブラリは[検索16項目](spec/plan/graph-search.md)、グラフ87項目、[計測版の41項目](spec/plan/acceptance.md)の計144項目を検証しています。配布物からの再生36項目は同じ試験の再確認です。また `bun run verify:ab` により、シャドーモードを含む多領域の合成 A/B 比較を再現できます。0.4.0 は本体の隔離コピーで、通常のサービス組み立て、出典照合、次の判断への反映と、固定応答からの問いの採用を確認しました。[過去の実モデルの記録](spec/plan/graph-progress.md)とは区別しています。実資料の自発的な読み取り、実音声・機器、製品 DB の運用は対象外です。

## ライセンス

[MIT License](LICENSE) © 2026 y.noguchi
