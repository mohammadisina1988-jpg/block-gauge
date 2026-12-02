# BlockGauge

**A sealed forecast round for finalized Gnosis block gas utilization.**

[![GenVM checks](https://github.com/mohammadisina1988-jpg/block-gauge/actions/workflows/checks.yml/badge.svg)](https://github.com/mohammadisina1988-jpg/block-gauge/actions/workflows/checks.yml)
[Contract](contracts/block_gauge.py) · [StudioNet](https://explorer-studio.genlayer.com/address/0xA0d74d2960Ae902f7E822cB39e3fA70753dd12D3) · [Proof](proofs/studionet.json) · [Submission](SUBMISSION.md)

BlockGauge lets forecasters compare sealed estimates of how full a future Gnosis block will be. Each round has a fixed block height, a commit deadline, and a reveal deadline. The finalized external block determines the observed result and every participant's score.

```mermaid
flowchart LR
  O[Open round] --> C[Commit hash]
  C --> R[Reveal prediction and salt]
  R --> F[Verify finalized target block]
  F --> S[Score valid forecasts]
  F --> I[Reject a target from before the reveal deadline]
```

| Method | Effect |
| --- | --- |
| `open_round(height, commit_until, reveal_until)` | Create a round for the target height and Unix deadlines. At creation, committing must have at least 60 seconds left and revealing must have its own 60-second window. |
| `commit(round_id, digest)` | Store the caller's one commitment before the commit deadline. |
| `reveal(round_id, prediction_bps, salt)` | Verify the caller's commitment during the reveal window. Predictions range from 0 to 10,000 basis points. |
| `resolve(round_id)` | Acquire and verify the finalized Gnosis block after reveals close. |
| `get_round(round_id)` and `standing(round_id, account)` | Read the verified observation, phase timestamps, and per-wallet score. |

### Commitment format

Use the lowercase SHA-256 hex digest of this ASCII string. `chain_id` and `contract_address` come from `commitment_domain()`. Addresses and the 32-byte salt use lowercase hexadecimal, with `0x` on addresses only. Deadlines, heights, and predictions use decimal in the round ID and commitment.

```text
blockgauge-v1|<chain_id>|<contract_address>|<round_id>|<wallet_address>|<prediction_bps>|<salt_hex>
```

### Evidence and scoring

The leader and every validator independently query two public Gnosis RPC providers inside GenVM. Each requires chain ID `100` and a finalized head at or above the target height. The providers must agree on the target block hash, timestamp, gas used, and gas limit. Advancing head heights can differ once both reach the target. Exact validator equivalence covers the normalized block and whether its timestamp qualifies the round for scoring. [Gnosis network documentation](https://docs.gnosis.io/about/networks/mainnet) · [GenLayer equivalence](https://docs.genlayer.com/developers/intelligent-contracts/equivalence-principle)

The observed utilization is `floor(10,000 × gas_used / gas_limit)`. A reveal earns `100,000,000 − (prediction_bps − utilization_bps)²`. A missing reveal earns zero in a valid round. A target with a timestamp before the reveal deadline voids scoring for the round. BlockGauge relies on the public RPC providers' finality and block reports. It awards scores without transferring assets.

## StudioNet proof

Two faucet-funded wallets committed and revealed their forecasts before Gnosis block 49,582,389 was produced. The finalized block measured 4,538 basis points of gas utilization. The 3,200 and 6,800 basis-point forecasts scored 98,209,756 and 94,883,356 respectively. [Gnosis block](https://gnosisscan.io/block/49582389)

| Finalized transaction | Agree votes |
| --- | ---: |
| [Deploy](https://explorer-studio.genlayer.com/tx/0x5d85375521946de5842ea976290d70352856040c066cbad7aaa2532211c32bb1) | 4 / 5 |
| [Open round](https://explorer-studio.genlayer.com/tx/0x68f160bb3cc13b5aedb8c3d97ae8f2f4264eb9854d46f5c458ea63c19fc078f2) | 4 / 5 |
| [Commit 3,200](https://explorer-studio.genlayer.com/tx/0x1a7c2bb4915b7bc853d6f9c3998c54106744e2f23a01aae1fa0a97e1b866bda5) | 3 / 5 |
| [Commit 6,800](https://explorer-studio.genlayer.com/tx/0x515909de7272297349648a4efe26fd332baaf8265868baaa3da7a30ddd61af5b) | 3 / 5 |
| [Reveal 3,200](https://explorer-studio.genlayer.com/tx/0xb7b4dfe363c49dccbc8c9db7cf4a766a263acd2b174ee6388252ec086c707151) | 3 / 5 |
| [Reveal 6,800](https://explorer-studio.genlayer.com/tx/0x0742c6573bf4b762724c2502139da2a405f71ddb9a10a01a086454b0a5dd3685) | 4 / 5 |
| [Resolve](https://explorer-studio.genlayer.com/tx/0xdb4dae79d5815e9e88815f54d369a4380ed9c162b3c919a3348ae490a73f15b1) | 3 / 5 |

The read-only verifier checks the deployed source, seven finalized receipts, commitment preimages, reveal timing, both Gnosis RPC responses, and onchain scores. The hosted proof executed the complete live round. [Hosted verification](https://github.com/mohammadisina1988-jpg/block-gauge/actions/runs/46904923834)

```sh
npm ci
npm run verify
```

The repository's hosted replay runs the same read-only check when a local network cannot reach both Gnosis RPC providers. [Replay StudioNet proof](https://github.com/mohammadisina1988-jpg/block-gauge/actions/workflows/proof-replay.yml)

## Checks

```sh
python -m pip install -r requirements-dev.txt
genvm-lint download --version v0.2.16
genvm-lint check contracts/block_gauge.py
python -m pytest tests/direct -q
```
