import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { abi, createAccount, createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { keccak256 } from "viem";

const verify = process.argv.includes("--verify");
const resume = process.argv.includes("--resume");
const journal = verify ? "proofs/studionet.json" : "proofs/work/proof.json";
const endpoint = "https://studio.genlayer.com/api";
const client = createClient({ chain: studionet });
const contractCode = await readFile("contracts/block_gauge.py");
const sourceHash = createHash("sha256").update(contractCode).digest("hex");
const providers = ["https://rpc.gnosis.gateway.fm", "https://gnosis.drpc.org"];
const hash = value => createHash("sha256").update(value).digest("hex");
const unix = () => Math.floor(Date.now() / 1000);
const roles = ["deploy", "open", "commit-1", "commit-2", "reveal-1", "reveal-2", "resolve"];

async function rpc(method, params = []) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(25_000),
  });
  assert(response.ok, `RPC HTTP ${response.status}`);
  const result = await response.json();
  assert(!result.error, result.error?.message);
  return result.result;
}

async function read(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (attempt === 3 || !/429|50[0234]|internal|timeout|fetch failed|temporarily|abort/i.test(String(error))) throw error;
      await sleep(3000 * (attempt + 1));
    }
  }
}

function canonical(value) {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Map) return canonical(Object.fromEntries(value));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

async function gnosis(url, blockTag) {
  const calls = [
    { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] },
    { jsonrpc: "2.0", id: 2, method: "eth_getBlockByNumber", params: ["finalized", false] },
    { jsonrpc: "2.0", id: 3, method: "eth_getBlockByNumber", params: [blockTag, false] },
  ];
  return read(async () => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(calls), signal: AbortSignal.timeout(18_000) });
    assert(response.ok, `Gnosis RPC HTTP ${response.status} at ${url}`);
    const batch = await response.json();
    assert(Array.isArray(batch) && batch.length === 3);
    const result = id => {
      const item = batch.find(entry => entry.id === id);
      assert(item?.jsonrpc === "2.0" && !item.error, JSON.stringify(item));
      return item.result;
    };
    assert.equal(BigInt(result(1)), 100n);
    const finalizedHeight = Number(BigInt(result(2).number));
    const block = blockTag === "latest" || finalizedHeight >= Number(BigInt(blockTag)) ? result(3) : null;
    return { finalizedHeight, block };
  });
}

async function targetBlock(height) {
  const results = await Promise.all(providers.map(url => gnosis(url, "0x" + height.toString(16))));
  if (results.some(result => result.finalizedHeight < height)) return null;
  const observed = results.map(({ block }) => {
    const gas_used = Number(BigInt(block.gasUsed));
    const gas_limit = Number(BigInt(block.gasLimit));
    assert(gas_limit > 0 && gas_used <= gas_limit);
    return { height: Number(BigInt(block.number)), hash: block.hash, timestamp: Number(BigInt(block.timestamp)),
      gas_used, gas_limit, utilization_bps: Number(BigInt(gas_used) * 10_000n / BigInt(gas_limit)) };
  });
  assert.deepEqual(observed[0], observed[1]);
  assert.equal(observed[0].height, height);
  return observed[0];
}

async function finalized(hash) {
  for (let attempt = 0; attempt < 95; attempt++) {
    let receipt;
    try {
      receipt = await rpc("eth_getTransactionByHash", [hash]);
    } catch (error) {
      if (attempt === 94) throw error;
    }
    const status = receipt?.status_name ?? receipt?.status;
    if (status === "FINALIZED") return receipt;
    assert.notEqual(status, "CANCELED");
    await sleep(5000);
  }
  throw new Error(`Finalization timed out for ${hash}`);
}

function checkReceipt(receipt, entry, address) {
  assert.equal(receipt.hash ?? receipt.tx_id, entry.hash);
  assert.equal((receipt.to_address ?? receipt.recipient).toLowerCase(), address.toLowerCase());
  assert.equal((receipt.from_address ?? receipt.sender).toLowerCase(), entry.sender.toLowerCase());
  assert.equal(receipt.result_name ?? receipt.result, "MAJORITY_AGREE");
  const leader = receipt.consensus_data.leader_receipt[0];
  const votes = Object.values(receipt.consensus_data.votes);
  const agree = votes.filter(vote => vote === "agree").length;
  assert(agree > votes.length / 2);
  assert(["SUCCESS", "FINISHED_WITH_RETURN"].includes(leader.execution_result));
  return { status: "FINALIZED", execution: leader.execution_result, agree, votes: votes.length };
}

const heads = async () => Promise.all(providers.map(url => gnosis(url, "latest")));
if (process.argv.includes("--source-check")) {
  const candidates = [...providers, "https://gnosis-rpc.publicnode.com", "https://rpc.gnosischain.com", "https://gnosis.api.onfinality.io/public"];
  const result = await Promise.allSettled(candidates.map(url => gnosis(url, "latest")));
  for (const [index, test] of result.entries()) {
    console.log("Gnosis RPC", candidates[index], test.status === "fulfilled" ? test.value.finalizedHeight : String(test.reason));
  }
  assert(result.slice(0, providers.length).every(test => test.status === "fulfilled"));
  process.exit(0);
}

assert.equal(await read(() => rpc("eth_chainId")), "0xf22f", "StudioNet only");
if (!verify) assert.equal(BigInt(await read(() => rpc("eth_gasPrice"))), 0n);
const prior = verify || resume ? JSON.parse(await readFile(journal, "utf8")) : null;
const revision = prior?.revision ?? process.env.BLOCK_GAUGE_REVISION;
assert.match(revision, /^[a-f0-9]{40}$/);
const ledger = prior ?? { network: "studionet", revision, source_sha256: sourceHash, providers, transactions: [] };
assert.equal(ledger.source_sha256, sourceHash);
assert.deepEqual(ledger.providers, providers);
let tail = Promise.resolve();
const save = () => {
  const snapshot = JSON.stringify(ledger, null, 2) + "\n";
  tail = tail.then(() => writeFile(journal, snapshot));
  return tail;
};
const view = (functionName, args = []) => read(() => client.readContract({ address: ledger.contract, functionName, args })).then(canonical);
if (!prior) {
  await heads();
  await mkdir("proofs/work", { recursive: true });
  await writeFile(journal, JSON.stringify(ledger) + "\n", { flag: "wx" });
}

async function inspect(entry) {
  const receipt = await finalized(entry.hash);
  if (entry.label === "deploy") {
    const address = receipt.to_address ?? receipt.recipient;
    if (ledger.contract) assert.equal(ledger.contract, address);
    ledger.contract = address;
    assert.deepEqual(Buffer.from(receipt.data.contract_code, "base64"), contractCode);
    assert.equal(await read(() => client.getContractCode(address)), contractCode.toString("utf8"));
  }
  const checked = checkReceipt(receipt, entry, ledger.contract);
  if (entry.label !== "deploy") {
    const returned = Buffer.from(receipt.consensus_data.leader_receipt[0].result, "base64");
    assert.equal(returned[0], 0);
    checked.result = canonical(abi.calldata.decode(returned.subarray(1)));
  }
  if (verify) {
    for (const [field, value] of Object.entries(checked)) assert.deepEqual(entry[field], value);
  } else {
    Object.assign(entry, checked);
    await save();
  }
  console.log("Finalized", entry.label, entry.hash, checked.execution, `${checked.agree}/${checked.votes}`);
  return entry;
}

async function fund(account) {
  const balance = async () => BigInt(await rpc("eth_getBalance", [account.address, "latest"]));
  const minimumBalance = 1_000_000_000_000_000_000n;
  await read(async () => {
    if (await balance() < minimumBalance) await rpc("sim_fundAccount", [account.address, 1e18]);
  });
  assert(await read(balance) >= minimumBalance);
}

async function submit(label, account, method, args, budget) {
  assert(!ledger.transactions.some(entry => entry.label === label));
  const entry = { label, sender: account.address };
  ledger.transactions.push(entry);
  const signer = { ...account, async signTransaction(transaction) {
    assert.equal(transaction.chainId, studionet.id);
    assert(BigInt(transaction.value ?? 0) <= 250_000_000_000_000_000n);
    const signed = await account.signTransaction(transaction);
    entry.evm_hash = keccak256(signed);
    await save();
    return signed;
  } };
  const sender = createClient({ chain: studionet, account: signer });
  const quote = await read(() => sender.estimateTransactionFees({
    leaderTimeunitsAllocation: 100n, validatorTimeunitsAllocation: 200n, rotations: [0], ...budget,
  }));
  assert(quote.feeValue <= 250_000_000_000_000_000n);
  const options = { fees: { distribution: quote.distribution, feeValue: quote.feeValue }, consensusMaxRotations: 0 };
  entry.hash = await read(async () => {
    assert(!entry.evm_hash, `Inspect the previously signed transaction ${entry.evm_hash}`);
    return method
      ? sender.writeContract({ ...options, address: ledger.contract, functionName: method, args, value: 0n })
      : sender.deployContract({ ...options, code: contractCode, args: [] });
  });
  assert.match(entry.hash, /^0x[\da-f]{64}$/i);
  await save();
  console.log("Submitted", entry.label, entry.hash);
  return inspect(entry);
}

const digestFor = (key, address, prediction, salt) => hash(
  `blockgauge-v1|${studionet.id}|${ledger.contract.toLowerCase()}|${key}|${address.toLowerCase()}|${prediction}|${salt}`);

if (!verify && ledger.transactions.filter(entry => entry.hash).length < roles.length) {
  const relayer = createAccount();
  const accounts = [createAccount(), createAccount()];
  await Promise.all([relayer, ...accounts].map(fund));
  const deployed = ledger.transactions.find(entry => entry.label === "deploy");
  if (deployed) {
    if (!deployed.hash && deployed.evm_hash) {
      const receipt = await read(() => rpc("eth_getTransactionReceipt", [deployed.evm_hash]));
      assert.equal(receipt?.status, "0x1", `Inspect previously signed deployment ${deployed.evm_hash}`);
      deployed.hash = deployed.evm_hash;
    }
    assert(deployed.hash, "Deployment journal has no signed hash");
    await inspect(deployed);
    if (ledger.transactions.length > 1) {
      ledger.previous_round_attempts ??= [];
      ledger.previous_round_attempts.push({ round: ledger.round, transactions: ledger.transactions.slice(1) });
      ledger.transactions = [deployed];
    }
  } else {
    await submit("deploy", relayer, null, []);
  }
  const head = Math.max(...(await heads()).map(row => Number(BigInt(row.block.number))));
  const clock = unix();
  const height = head + 50;
  const commitUntil = clock + 110;
  const revealUntil = commitUntil + 75;
  const key = `${height}:${commitUntil}:${revealUntil}`;
  ledger.round = { key, height, commitUntil, revealUntil };
  ledger.participants = accounts.map((account, index) => ({ address: account.address, prediction: [3200, 6800][index] }));
  const salts = accounts.map(() => randomBytes(32).toString("hex"));
  await save();
  const open = await submit("open", relayer, "open_round", [height, commitUntil, revealUntil].map(BigInt));
  assert.equal(open.result, key);
  const together = async (method, argsFor) => {
    const requests = accounts.map((account, index) => submit(`${method}-${index + 1}`, account, method, argsFor(account, index)));
    const results = await Promise.allSettled(requests);
    for (const result of results) if (result.status === "rejected") throw result.reason;
  };
  await together("commit", (account, index) => [
    key, digestFor(key, account.address, ledger.participants[index].prediction, salts[index]),
  ]);
  await sleep(Math.max(0, (commitUntil + 2 - unix()) * 1000));
  await together("reveal", (_, index) => [key, BigInt(ledger.participants[index].prediction), salts[index]]);
  for (const [index, participant] of ledger.participants.entries()) participant.salt = salts[index];
  await save();
  for (let attempt = 0; ; attempt++) {
    const block = await targetBlock(height);
    if (block) {
      assert(block.timestamp >= revealUntil, "Target block predates the completed reveal window");
      break;
    }
    assert(attempt < 105, "Timed out waiting for both Gnosis finalized heads");
    if (attempt % 12 === 0) console.log("Waiting for Gnosis finality at", height);
    await sleep(5000);
  }
  await submit("resolve", relayer, "resolve", [key], { executionBudgetPerRound: 125_000_000_000_000_000n });
} else {
  for (const entry of ledger.transactions) await inspect(entry);
}

assert.deepEqual(ledger.transactions.map(entry => entry.label), roles);
const { key, height, commitUntil, revealUntil } = ledger.round;
const target = await targetBlock(height);
assert(target && target.timestamp >= revealUntil);
const outcome = canonical({ status: "scored", block: target });
assert.deepEqual(ledger.transactions.at(-1).result, outcome);
assert.deepEqual(await view("get_round", [key]), canonical({
  height, commit_until: commitUntil, reveal_until: revealUntil, result: outcome,
}));
const standings = [];
for (const [index, participant] of ledger.participants.entries()) {
  const standing = await view("standing", [key, participant.address]);
  assert(standing.committed_at < commitUntil && standing.revealed_at >= commitUntil && standing.revealed_at < revealUntil);
  assert.equal(standing.prediction_bps, participant.prediction);
  const commit = ledger.transactions.find(entry => entry.label === `commit-${index + 1}`);
  const reveal = ledger.transactions.find(entry => entry.label === `reveal-${index + 1}`);
  assert.equal(commit.sender, participant.address);
  assert.equal(reveal.sender, participant.address);
  assert.equal(standing.commitment, commit.result.commitment);
  assert.equal(standing.commitment, digestFor(key, participant.address, participant.prediction, participant.salt));
  assert.equal(standing.committed_at, commit.result.committed_at);
  assert.deepEqual(standing, canonical({ ...reveal.result, score: 100_000_000 - (participant.prediction - target.utilization_bps)**2 }));
  standings.push(standing);
}
if (verify) {
  assert.deepEqual(ledger.verified_outcome, outcome);
  assert.deepEqual(ledger.standings, standings);
} else {
  ledger.verified_outcome = outcome;
  ledger.standings = standings;
  await save();
}
console.log("Verified", ledger.contract, key, target.hash, target.utilization_bps, standings.map(row => row.score));
