# Eumenes Curiosity 初版の実装計画

2026年12月13日　初版の C1〜C7 を実装し、0.1.2 で合成試験と MIT ライセンスの同梱を確認した。[実装・検証記録](plan/progress.md)に結果と未確認の範囲を記載した。

本人からの新しい指示も登録目標もないときに、どの観測が次の判断を変えるかを手元の証拠から一件に絞る。最初の実証では、音声がホストに届いた時刻を一度だけ模擬照合する。到着が早ければブラウザー受信、遅ければ TTS 要求送信へと次の問いが変わることを確かめる。

「無知の知」は欠けた観測の特定（C2）、「解蔽」は試していない対案の検査（C3）、「無用の用」は別の用途で見送った資産の転用（C4）に対応する。最初の二つが同じ観測を必要とするときは一件の問いに理由を二つ付け、転用はその問いを確かめる方法として示す。

[原案](../plan.md)の第3節に沿って作業を七段階に分けた。[入出力と処理規則](plan/contracts.md)と[受入ケース](plan/acceptance.md)を対応付け、各段階の終了条件を定めた。[利用手順](../README.md)から初版の配布物とコード例を参照できる。

## 1. 初版の完了条件

空のプロジェクトに `eumenes-curiosity` のローカル tarball 一つを導入し、公開 ESM と型宣言だけで次の結果をオフラインで再現する。合成入力、模擬照合、一時 DB は利用側の試験に置く。

| 同じ初期状態からの試験 | 確定から到着まで | 到着から再生まで | 残る問い | 取得 |
| --- | ---: | ---: | --- | ---: |
| 到着が 1,100 ms | 200 ms | 800 ms（親の80%） | ブラウザー受信時刻 | 1回 |
| 到着が 1,750 ms | 850 ms | 150 ms | TTS 要求送信時刻 | 1回 |
| 1,100 ms を新版の 1,750 ms に訂正 | 850 ms | 150 ms | 旧候補を失効し、TTS 要求送信時刻へ更新 | 訂正時は0回 |

初回入力に正解の問いを含めず、次の問いは実行しない。中断・再起動・再送があっても二重取得、二重報告、失効した結果の採用は各0件。訂正・忘却の影響を受けない値は維持する。上表、対照試験、配布物の検査をすべて通し、再実行できる記録を添えて初版完了とする。

## 2. 作業範囲と配置

変更先は `eumenes_curiosity/` 内に限る。計画時点では `plan.md` のみがあり、0.1.2 で Git 管理を開始した。隣接プロジェクトは設計とコードの参照に限る。

| 配置案 | 責務 |
| --- | --- |
| `src/index.ts`、`src/contracts.ts` | パッケージの公開入口。同期関数 `evaluate` と `resolve`、入力・結果・版付き参照の型を公開する。 |
| `src/` の内部モジュール | 定義と観測の照合、比較、候補統合、導出と失効を行う。状態は引数で受け取り、変更案を返す。 |
| `test/fixtures/`、`test/unit/` | 合成入力と期待値を分離し、公開入口から振る舞いを固定する。 |
| `test/support/`、`test/integration/`、`test/scenario/` | 時計、予算、権限、取消、受付、模擬取得を制御するテスト用ホストと通し試験を置く。 |
| `scripts/`、`test/consumer/`、`artifacts/` | ビルド、梱包、利用側からの検証、配布物と記録の生成を担う。 |

ホスト側の LLM が目的や仮説を意味づける。初版ではその入力を構造化データで与え、モデルを呼び出さない。ライブラリは DB、実時計、乱数、通信、プロセス起動、隣接ソースに依存しない。常駐処理、独自の実行台帳、グラフ DB は追加しない。製品 DB・設定・秘密・会話本文の持ち込み、本体への導入、Agency・WorldModel の改修、実資料・実機器での運用は対象外。

## 3. 実装順と各段階の終了判定

各段階で対象ケースを先に書き、対象の処理を欠いた状態で失敗することを確かめる。実装後にそのケースと先行段階を再検証する。ケース番号は[受入表](plan/acceptance.md)に対応する。

### C1　公開契約と試験環境を用意する

- `package.json`、`bun.lock`、`tsconfig.json`、`tsconfig.build.json`、公開入口と型を用意する。実行と試験には Bun を使い、TypeScript は `strict` を有効にする。開発時の試験も `eumenes-curiosity` から公開 API を読み込む。
- まず `test/unit/contract.test.ts` で二操作の入力と返り値、保留時に実行へ進めないことを型で確かめる。試験データを計測定義、観測、試行、手段、模擬応答に分ける。未実装の関数に成功結果を返させない。
- **U01〜U03**　隣接ソースなしで型検査と部分試験が通る。模擬応答を変えても初回の評価入力は同一になる。

### C2　既知の値を導出し、不足する観測を一つに絞る

- `src/evaluate.ts`、`src/measurements.ts` で参照範囲、現行版、条件、単位を照合する。親区間の両端から全長を求め、分割に必要な点を探す。正常な比較トレースを使う場合も観測点の構造だけを借りる。
- `src/identity.ts` で問いを識別する。試行履歴を空にして開始し、既知、未測定、計測手段自体がない場合、参照不足を分ける。C2・C3 では利用できる手段を空にして、保留した問いと理由までを検査する。
- **U04〜U06**　1,000 ms の区間と欠けた分割点を一つ特定できる。既知なら再取得せず、参照不足から欠測を作らない。

### C3　未検証の対案を見つけ、同じ問いに理由を追加する

- `src/alternatives.ts` で試行の比較可能性を検査し、操作と検証仮説を別々に集計する。対立する予測を評価するために必要な観測を計測定義から逆にたどる。
- `src/candidates.ts` で問いの ID ごとに根拠と理由を統合する。発話、哲学者名、音声固有の用語、試行回数の固定値で分岐しない。
- **U07〜U09**　停滞例で理由2件・問い1件。改善・反証・比較不能・範囲指定の対照で余計な理由を付けない。

### C4　取得方法を選び、一件の候補にまとめる

- `src/methods.ts` で十分な直接手段を優先する。転用時は能力、入出力、制限、成功試験の対応版を照合し、今回だけ役立つ理由と棄却条件を残す。
- `src/candidates.ts` で許可された範囲の候補を比較し、`src/identity.ts` で取得方法と入力版を含む操作キーを作る。実行方法のない問いは保留する。関連目標は参照に留める。
- **U10〜U12**　同予算の三条件を比較できる。改名しても選択は変わらず、能力削除・検証版違い・直接取得可能時には転用を選ばない。

### C5　結果を検査し、依存する値と次の問いを更新する

- `src/resolve.ts` で元の候補と現在の入力を照合し、型付きの解明条件を検査する。既知の値と新しい照合結果は同じ区間計算を通す。長い側を一段だけ展開する。
- `src/dependencies.ts` で版付きの導出元から影響範囲を求める。訂正・忘却は `evaluate` から同じ計算を再利用する。値、次の候補、未送信報告の失効対象をホストへ返す。
- **U13〜U21**　独立二例と訂正の数値・次の問いが第1節と一致する。無効な値は採用せず、循環と同値更新で停止する。

### C6　テスト用ホストで受付から再開まで通す

- `test/support/` に固定時計、読み取り専用の模擬照合、一時ファイルの SQLite、単一の書き込み経路を置く。無効・候補観測・模擬実行を切り替える。着手直前と採用直前の二度、前景世代、上位作業、権限、版、予算を調べる。
- 受付直後・結果受信後・採用直前で処理を止められるようにする。割り込みと再開を試験から制御し、時間待ちに頼らず競合を再現する。
- **H01〜H12 → E01〜E03**　結合試験で古い結果と重複を拒否した後、新しい一時 DB ごとに独立二例と訂正を再生する。

### C7　同じ試験を配布物から再生し、引き渡す

- `scripts/pack.ts` がビルド結果から配布用 `package.json`、公開値の一覧と契約版を含む `distribution-manifest.json` を作る。`dist/` の ESM と型宣言に `LICENSE` を添えて梱包し、ローカルに tgz と SHA-256 を出す。
- `test/consumer/` ではハッシュを確認してから空の一時プロジェクトに導入する。C6 の合成入力・試験ホスト・期待値を利用側の試験として一時プロジェクトに用意し、パッケージ名で読み込む。中断・再開を含む試験を同じ期待値で再生する。
- **P01〜P04**　ソース参照なしで型と動作を検証できる。配布物と記録のハッシュが一致する。公開レジストリへの送信は行わない。

## 4. 検証と引き渡し

最初に開発依存を固定してロックファイルを作る。以後、各段階で使えるようになったコマンドを順に実行する。C7 で `bun run verify` に下記の型検査以降をまとめる。

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test:unit
bun run test:integration
bun run test:scenario
bun run build
bun run pack:local
bun run test:consumer
```

- 部分 → 結合 → 通し → 配布物の順で確認する。失敗、対象0件、未実施の必須ケースを合格にしない。検証後は変更ファイル全体と tarball の収録一覧を確認する。
- `artifacts/pack/` に `eumenes-curiosity-<version>.tgz`、同名の `.sha256`、同梱版と同じ manifest を置く。ソースは相対パス順のファイルハッシュから識別し、Git のコミットが取得できない場合は `null` とする。
- `examples/` に公開 API の利用例、`artifacts/verification/` に[ケース別の検証記録](plan/acceptance.md)を残す。どの配布物で何が通ったかを照合できるようにする。合成データで確認できた範囲と未確認の実環境を分ける。

## 5. 隣接コードを確認して決めた境界

2026年12月13日に Eumenes `6ff5e3ebfddf`、Agency `624aa3824bfc`、WorldModel `0cfe91ec6f74` を参照した。本体の[依存指定](../../eumenes/package.json)と[ロック](../../eumenes/bun.lock)が指す配布物は、隣接する作業ツリーとは版の由来が異なる。[Agency 0.1.21](../../eumenes/vendor/agency/manifest.json) と [WorldModel 0.0.1](../../eumenes/vendor/world/manifest.json) の tgz の SHA-256 と該当箇所も確認した。

| 確認した実装 | 初版への反映 |
| --- | --- |
| [Agency の requestResearch](../../eumenes_agency/src/agenda/agent.ts) は通常の調査で `requested: false` でも本人発言を参照し、`promised: true` を立てる。[mayStep](../../eumenes/api/application/agency/always-on-cycle.ts) は会話中に待機中の調査を通す場合があり、[既定の調査先](../../eumenes/api/application/agency/research-admission.ts)は `web.note`。 | 通常の調査へ渡さない。本人発言の代用、約束、外部実行、発話を作らずに一巡させる。 |
| [目標処理](../../eumenes/api/application/agency/goal-agenda.ts)は登録0件で休む。[前景の監視](../../eumenes/api/application/agency/registered-goals.ts)は世代を更新して処理を取り消す。[受付照合](../../eumenes/api/application/agency/always-on-flow.ts)と[復旧](../../eumenes/api/application/agency/always-on-recovery.ts)は保存済みの仕事を照会する。 | 目標の起動に依存させず、前景世代と受付照合の考え方を試験ホストで再現する。 |
| [findResearchGaps](../../eumenes_world_model/src/domains/reasoning/service/gaps.ts) は非定量の因果関係に `MEASUREMENT_MISSING` を付ける。[本体の照会](../../eumenes/api/domains/world/service/world-query.ts)は条件評価と関係探索へ空の観測列を渡す。 | 個別の欠測は計測定義と観測から求める。`linkGaps` を使わない。将来の変換時は [Observation](../../eumenes_world_model/src/domains/conditions/contracts/condition.ts) と[採用時の再照合](../../eumenes/api/application/world/world-research-ports.ts)を参照する。 |
| WorldModel の[梱包処理](../../eumenes_world_model/scripts/pack.ts)と[利用側試験](../../eumenes_world_model/test/consumer/package.test.ts)は出所、公開値、型、インストール後の動作を検査する。 | 手順を再利用する。Curiosity は Memory の型配布物も SQLite の公開入口も要さず、tgz 一つで閉じる。 |

本体への取り込みは[本体側の設計案](../../eumenes/spec/curiosity-integration-2026-12-13.md)で別途扱う。[PW4](../../eumenes/spec/verification/agent-reliability/PW4.md) の正式比較は未判定、[PW5](../../eumenes/spec/verification/agent-reliability/PW5.md) の新規接続は保留中。既存機能の固定試験66件を Curiosity の実績に算入しない。
