# Shell Test Scripts

Integration tests for a running KalaMaps stack and a Traccar with OIDC. Run them against a test instance only: they create users and devices in Traccar.

They take addresses and OIDC settings from the root `.env` and fall back to `http://localhost:27155` (KalaMaps) and `http://localhost:27889` (Traccar); `test_oidc_security.sh` always uses `localhost:27155` for KalaMaps. The test user is `hammer`: its password is generated into `.hammer_password` on first use, and `KM_TEST_PASSWORD` overrides it.

```bash
cd kalaMaps_webservice/tests/shell
./basic_setup_tests.sh
```

## Scripts

- `basic_setup_tests.sh`: runs `setup_test_users.sh` and `test_oidc_flow.sh`, then checks container health. Installs `jq` with `sudo apt-get` when it is missing.
- `setup_test_users.sh`: creates the test user and devices through the Traccar API.
- `test_oidc_flow.sh`: the OIDC authorisation-code flow end to end.
- `test_oidc_security.sh`: OIDC login and redirect attacks.
- `test_mvt_filtering.sh`: the tile endpoint's device permissions and input checks.
- `lib_test_users.sh`: helpers the tests source.
- `osmand_replay.py`: replays `utrecht_trace_80k.sql.gz` against `/api/osmand`; not part of the orchestrator (usage in its docstring).

## Fixtures

`generate_hovering_positions.py` writes `hovering_20k.sql.gz` and, in its seeded `route` mode, `utrecht_trace_80k.sql.gz`: rows of Traccar's `tc_positions`. `import_utrecht_positions.sql` and `import_10k_positions.sh` load positions into such a table.
