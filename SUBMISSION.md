# BlockGauge

**Category** · Intelligent Contracts

BlockGauge is a sealed forecasting round for Gnosis block gas utilization. Participants commit wallet-bound hashes and reveal integer basis-point predictions before the target block is produced. Each round admits a fixed target and phase deadlines. A finalized block produced before the reveal deadline voids the round.

During settlement, the leader and each validator independently query two Gnosis RPC providers and verify the reported chain, finality, target identity, timestamp, gas used, and gas limit. Exact equivalence covers the normalized block and the scoring decision. The verified utilization drives squared-error scores for individual forecasts. The direct tests exercise phase boundaries, reveal theft, stale finality, conflicting evidence, preknown targets, and scoring.
