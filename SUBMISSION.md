# BlockGauge

**Category** · Intelligent Contracts

BlockGauge is a sealed forecasting round for Gnosis block gas utilization. Participants commit wallet-bound hashes and reveal integer basis-point predictions before the target block is produced. Each round admits a fixed target and phase deadlines. A finalized block produced before the reveal deadline voids the round.

During settlement, the leader and each validator independently query two Gnosis RPC providers and verify the reported chain, finality, target identity, timestamp, gas used, and gas limit. Exact equivalence covers the normalized block and the scoring decision. The verified utilization drives squared-error scores for individual forecasts. The direct tests exercise phase boundaries, reveal theft, stale finality, conflicting evidence, preknown targets, and scoring.

## Live evidence

Two test wallets committed and revealed before Gnosis block 49,582,389 was produced. The finalized block measured 4,538 basis points of utilization. Both providers and the contract agreed on the target data, and the two scores were verified from the disclosed predictions. [Gnosis block](https://gnosisscan.io/block/49582389)

- [Repository](https://github.com/mohammadisina1988-jpg/block-gauge)
- [StudioNet contract](https://explorer-studio.genlayer.com/address/0xA0d74d2960Ae902f7E822cB39e3fA70753dd12D3)
- [Finalized resolution](https://explorer-studio.genlayer.com/tx/0xdb4dae79d5815e9e88815f54d369a4380ed9c162b3c919a3348ae490a73f15b1)
- [All seven receipts and replayable proof](https://github.com/mohammadisina1988-jpg/block-gauge/blob/main/proofs/studionet.json)
- [Passing GenVM checks](https://github.com/mohammadisina1988-jpg/block-gauge/actions/runs/46904077029)
