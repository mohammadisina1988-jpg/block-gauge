import hashlib
import json
import re
from datetime import datetime, timezone

import pytest


TARGET = 42_000_000
START = 1_766_000_000
COMMIT_END = START + 120
REVEAL_END = COMMIT_END + 90
SALT = "8f" * 32
URLS = ["https://rpc.gnosis.gateway.fm", "https://gnosis.drpc.org"]


def account_hex(account):
    return "0x" + account.hex() if isinstance(account, bytes) else str(account).lower()


def warp(vm, seconds):
    vm.warp(datetime.fromtimestamp(seconds, timezone.utc).isoformat())


@pytest.fixture
def contest(direct_deploy, direct_vm):
    contract = direct_deploy("contracts/block_gauge.py", sdk_version="v0.2.16")
    warp(direct_vm, START)
    return contract, contract.open_round(TARGET, COMMIT_END, REVEAL_END)


def commitment(contract, key, account, prediction, salt=SALT):
    domain = contract.commitment_domain()
    payload = f"blockgauge-v1|{domain['chain']}|{domain['contract']}|{key}|{account_hex(account)}|{prediction}|{salt}"
    return hashlib.sha256(payload.encode("ascii")).hexdigest()


def response(*, timestamp=REVEAL_END + 20, final=TARGET + 12, used=45, limit=100, chain=100):
    block = {"number": hex(TARGET), "hash": "0x" + "e1" * 32, "timestamp": hex(timestamp),
             "gasUsed": hex(used), "gasLimit": hex(limit)}
    return [{"jsonrpc": "2.0", "id": index, "result": data}
            for index, data in enumerate([hex(chain), {"number": hex(final)}, block], 1)]


def provide(vm, first, second=None):
    vm.clear_mocks()
    for url, rows in zip(URLS, [first, second if second is not None else first], strict=True):
        vm.mock_web(re.escape(url), {"method": "POST", "response": {
            "status": 200, "headers": {"content-type": "application/json"}, "body": json.dumps(rows).encode(),
        }})


def test_phase_boundaries_and_wallet_bound_reveal(contest, direct_vm, direct_alice, direct_bob):
    contract, key = contest
    digest = commitment(contract, key, direct_alice, 4000)
    with direct_vm.prank(direct_alice):
        contract.commit(key, digest)
        with direct_vm.expect_revert("Forecast already committed"):
            contract.commit(key, digest)
        with direct_vm.expect_revert("Reveal phase is not open"):
            contract.reveal(key, 4000, SALT)
    with direct_vm.prank(direct_bob):
        contract.commit(key, digest)
    warp(direct_vm, COMMIT_END)
    with direct_vm.prank(direct_bob), direct_vm.expect_revert("Reveal does not match commitment"):
        contract.reveal(key, 4000, SALT)
    with direct_vm.prank(direct_alice):
        with direct_vm.expect_revert("Commit phase closed"):
            contract.commit(key, digest)
        with direct_vm.expect_revert("Reveal does not match commitment"):
            contract.reveal(key, 4001, SALT)
        assert contract.reveal(key, 4000, SALT)["revealed_at"] == COMMIT_END
        with direct_vm.expect_revert("Forecast already revealed"):
            contract.reveal(key, 4000, SALT)
    with direct_vm.expect_revert("Reveal phase is still open"):
        contract.resolve(key)
    warp(direct_vm, REVEAL_END)
    with direct_vm.prank(direct_bob), direct_vm.expect_revert("Reveal phase is not open"):
        contract.reveal(key, 4000, SALT)


def test_scores_require_exact_evidence_and_finality(contest, direct_vm, direct_alice, direct_bob):
    contract, key = contest
    with direct_vm.prank(direct_alice):
        contract.commit(key, commitment(contract, key, direct_alice, 4000))
    with direct_vm.prank(direct_bob):
        contract.commit(key, commitment(contract, key, direct_bob, 8000))
    warp(direct_vm, COMMIT_END)
    with direct_vm.prank(direct_alice):
        contract.reveal(key, 4000, SALT)
    warp(direct_vm, REVEAL_END + 300)
    provide(direct_vm, response(), response(final=TARGET - 1))
    with direct_vm.expect_revert("Target block is not finalized by both providers"):
        contract.resolve(key)
    provide(direct_vm, response(), response(used=46))
    with direct_vm.expect_revert("Gnosis providers disagree on target block"):
        contract.resolve(key)
    assert contract.get_round(key)["result"] is None
    provide(direct_vm, response(), list(reversed(response(final=TARGET + 40))))
    result = contract.resolve(key)
    assert result["status"] == "scored" and result["block"]["utilization_bps"] == 4500
    assert direct_vm.run_validator() is True
    provide(direct_vm, response(used=46))
    assert direct_vm.run_validator() is False
    assert contract.standing(key, account_hex(direct_alice))["score"] == 99_750_000
    assert contract.standing(key, account_hex(direct_bob))["score"] == 0
    direct_vm.clear_mocks()
    assert contract.resolve(key) == result


def test_a_preknown_target_voids_the_round(contest, direct_vm, direct_alice):
    contract, key = contest
    with direct_vm.prank(direct_alice):
        contract.commit(key, commitment(contract, key, direct_alice, 4000))
    warp(direct_vm, REVEAL_END + 300)
    provide(direct_vm, response(timestamp=REVEAL_END - 1))
    assert contract.resolve(key)["status"] == "invalid_target_time"
    assert contract.standing(key, account_hex(direct_alice))["score"] is None


@pytest.mark.parametrize("change", [{"chain": 1}, {"limit": 0}, {"used": 101}])
def test_wrong_network_or_impossible_gas_fields_do_not_resolve(contest, direct_vm, change):
    contract, key = contest
    warp(direct_vm, REVEAL_END + 300)
    provide(direct_vm, response(**change))
    with direct_vm.expect_revert("Invalid Gnosis RPC evidence"):
        contract.resolve(key)
    assert contract.get_round(key)["result"] is None
