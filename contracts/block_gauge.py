# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }

import hashlib
import json
import re
from datetime import datetime, timezone

from genlayer import *


PROVIDERS = ("https://rpc.gnosis.gateway.fm", "https://gnosis.drpc.org")
SCALE = 10_000
MAX_SAFE = (1 << 53) - 1


def _now() -> int:
    return int(datetime.now(timezone.utc).timestamp())


def _encode(value) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _digest(value: str) -> bool:
    return len(value) == 64 and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _quantity(value) -> int:
    if not isinstance(value, str) or re.fullmatch(r"0x(?:0|[1-9a-f][0-9a-f]{0,15})", value) is None:
        raise ValueError("Expected a canonical hexadecimal quantity")
    return int(value, 16)


def _read_provider(url: str, height: int) -> dict:
    calls = [
        {"jsonrpc": "2.0", "id": 1, "method": "eth_chainId", "params": []},
        {"jsonrpc": "2.0", "id": 2, "method": "eth_getBlockByNumber", "params": ["finalized", False]},
        {"jsonrpc": "2.0", "id": 3, "method": "eth_getBlockByNumber", "params": [hex(height), False]},
    ]
    response = gl.nondet.web.request(url, method="POST", body=_encode(calls).encode("utf-8"),
                                     headers={"Content-Type": "application/json"})
    if response.status != 200 or len(response.body) > 524_288:
        raise gl.vm.UserError("Gnosis RPC unavailable")
    try:
        payload = json.loads(response.body.decode("utf-8"))
        if not isinstance(payload, list) or len(payload) != 3:
            raise ValueError("Expected three RPC responses")
        rows = {}
        for item in payload:
            identity = item["id"]
            if type(identity) is not int or identity not in (1, 2, 3) or identity in rows or item.get("jsonrpc") != "2.0" or "error" in item:
                raise ValueError("Invalid RPC envelope")
            rows[identity] = item["result"]
        if _quantity(rows[1]) != 100:
            raise ValueError("Wrong Gnosis chain id")
        if _quantity(rows[2]["number"]) < height:
            raise gl.vm.UserError("Target block is not finalized by both providers")
        block = rows[3]
        number, timestamp = _quantity(block["number"]), _quantity(block["timestamp"])
        used, limit = _quantity(block["gasUsed"]), _quantity(block["gasLimit"])
        block_hash = block["hash"]
        if number != height or not 0 < timestamp <= MAX_SAFE or not 0 <= used <= limit <= MAX_SAFE or limit == 0:
            raise ValueError("Invalid target block fields")
        if not isinstance(block_hash, str) or not block_hash.startswith("0x") or not _digest(block_hash[2:]):
            raise ValueError("Invalid block hash")
        return {"height": number, "timestamp": timestamp, "hash": block_hash,
                "gas_used": used, "gas_limit": limit, "utilization_bps": used * SCALE // limit}
    except (AttributeError, KeyError, TypeError, ValueError, RecursionError):
        raise gl.vm.UserError("Invalid Gnosis RPC evidence")


class BlockGauge(gl.Contract):
    rounds: TreeMap[str, str]
    forecasts: TreeMap[str, str]

    def __init__(self):
        pass

    def _round(self, key: str) -> dict:
        record = self.get_round(key)
        if record is None:
            raise gl.vm.UserError("Unknown round")
        return record

    @gl.public.write
    def open_round(self, height: u64, commit_until: u64, reveal_until: u64) -> str:
        now = _now()
        target, commit_end, reveal_end = int(height), int(commit_until), int(reveal_until)
        if not 0 < target <= MAX_SAFE or not 60 <= commit_end - now <= 604800 or not 60 <= reveal_end - commit_end <= 86400:
            raise gl.vm.UserError("Invalid target height or phase windows")
        key = f"{target}:{commit_end}:{reveal_end}"
        if key in self.rounds:
            raise gl.vm.UserError("Round already exists")
        self.rounds[key] = _encode({"height": target, "commit_until": commit_end, "reveal_until": reveal_end, "result": None})
        return key

    @gl.public.write
    def commit(self, key: str, digest: str) -> dict:
        record = self._round(key)
        now = _now()
        if now >= record["commit_until"]:
            raise gl.vm.UserError("Commit phase closed")
        if not _digest(digest):
            raise gl.vm.UserError("Expected a lowercase SHA-256 commitment")
        account = str(gl.message.sender_address).lower()
        index = key + "|" + account
        if index in self.forecasts:
            raise gl.vm.UserError("Forecast already committed")
        forecast = {"commitment": digest, "committed_at": now, "prediction_bps": None, "revealed_at": None}
        self.forecasts[index] = _encode(forecast)
        return forecast

    @gl.public.write
    def reveal(self, key: str, prediction_bps: u32, salt: str) -> dict:
        record = self._round(key)
        now = _now()
        if not record["commit_until"] <= now < record["reveal_until"]:
            raise gl.vm.UserError("Reveal phase is not open")
        prediction = int(prediction_bps)
        if not 0 <= prediction <= SCALE or not _digest(salt):
            raise gl.vm.UserError("Expected an integer basis-point prediction and a 32-byte lowercase hex salt")
        account = str(gl.message.sender_address).lower()
        index = key + "|" + account
        if index not in self.forecasts:
            raise gl.vm.UserError("No commitment for this forecaster")
        forecast = json.loads(self.forecasts[index])
        if forecast["revealed_at"] is not None:
            raise gl.vm.UserError("Forecast already revealed")
        contract = str(gl.message.contract_address).lower()
        chain = int(gl.message.chain_id)
        message = f"blockgauge-v1|{chain}|{contract}|{key}|{account}|{prediction}|{salt}"
        if hashlib.sha256(message.encode("ascii")).hexdigest() != forecast["commitment"]:
            raise gl.vm.UserError("Reveal does not match commitment")
        forecast.update(prediction_bps=prediction, revealed_at=now)
        self.forecasts[index] = _encode(forecast)
        return forecast

    @gl.public.write
    def resolve(self, key: str) -> dict:
        record = self._round(key)
        if record["result"] is not None:
            return record["result"]
        if _now() < record["reveal_until"]:
            raise gl.vm.UserError("Reveal phase is still open")
        height = record["height"]
        reveal_end = record["reveal_until"]

        def observe():
            first, second = (_read_provider(url, height) for url in PROVIDERS)
            if first != second:
                raise gl.vm.UserError("Gnosis providers disagree on target block")
            status = "scored" if first["timestamp"] >= reveal_end else "invalid_target_time"
            return _encode({"status": status, "block": first})

        def validate(leader):
            if not isinstance(leader, gl.vm.Return):
                return False
            try:
                return observe() == leader.calldata
            except gl.vm.UserError:
                return False

        result = json.loads(gl.vm.run_nondet_unsafe(observe, validate))
        record["result"] = result
        self.rounds[key] = _encode(record)
        return result

    @gl.public.view
    def get_round(self, key: str) -> dict | None:
        return json.loads(self.rounds[key]) if len(key) <= 52 and key in self.rounds else None

    @gl.public.view
    def commitment_domain(self) -> dict:
        return {"chain": int(gl.message.chain_id), "contract": str(gl.message.contract_address).lower()}

    @gl.public.view
    def standing(self, key: str, account: str) -> dict | None:
        record = self.get_round(key)
        if record is None or re.fullmatch(r"0x[0-9a-fA-F]{40}", account) is None:
            return None
        index = key + "|" + account.lower()
        if index not in self.forecasts:
            return None
        forecast = json.loads(self.forecasts[index])
        result, score = record["result"], None
        if result is not None and result["status"] == "scored":
            prediction = forecast["prediction_bps"]
            if prediction is None:
                score = 0
            else:
                actual = result["block"]["utilization_bps"]
                score = SCALE**2 - (prediction - actual)**2
        return {**forecast, "score": score}
