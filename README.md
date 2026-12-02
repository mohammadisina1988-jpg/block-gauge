# BlockGauge

**A sealed forecast round for finalized Gnosis block gas utilization.**

[![GenVM checks](https://github.com/mohammadisina1988-jpg/block-gauge/actions/workflows/checks.yml/badge.svg)](https://github.com/mohammadisina1988-jpg/block-gauge/actions/workflows/checks.yml)
[Contract](contracts/block_gauge.py) · [Direct tests](tests/direct) · [Submission](SUBMISSION.md)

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

## Checks

```sh
python -m pip install -r requirements-dev.txt
genvm-lint download --version v0.2.16
genvm-lint check contracts/block_gauge.py
python -m pytest tests/direct -q
```
