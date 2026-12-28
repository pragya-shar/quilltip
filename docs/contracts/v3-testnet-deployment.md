# Payments v2 contract deployments (testnet)

Quilltip payments v2 contracts deployed to the **Stellar testnet** by
`scripts/contracts/deploy-v2-testnet.ts`
(docs/architecture/v2/08-testing-and-deployment.md, section 8.4). Testnet XLM has no monetary value. Each
contract set has its own keys and contracts. This file contains no secrets.

<!-- contract-set:v3:start -->

## Contract set: v3

- Network: Stellar testnet (`Test SDF Network ; September 2015`)
- Commit: `6bad610525085477353f2a7ab8fabe48567bf43b`
- Stellar CLI (operator): stellar 30.0.1 (f2a7b74175c34585f3b30a1abf42a2d41cbcc390)
- Rust toolchain: contracts/rust-toolchain.toml (1.94.1)
- Build image: `docker.io/library/rust@sha256:cf09adf8c3ebaba10779e5c23ff7fe4df4cccdab8a91f199b0c142c53fef3e1a`; Wasm built twice with identical hashes: yes
- `INDEXER_START_LEDGER`: 5954995 (the Core deployment ledger)

### Contracts

| Contract | ID                                                                                                                                                                      | Wasm                        | Wasm SHA-256                                                       | Bytes | Upload tx                                                                                                                      | Deploy and constructor tx                                                                                                      |  Ledger |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------ | ----: | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------: |
| core     | [`CDBOP4A7OWAYJZ7LTPG6BEDTRFZ5RDPXEEYIOTKSAAGZIJ6JE5Q5OPUW`](https://stellar.expert/explorer/testnet/contract/CDBOP4A7OWAYJZ7LTPG6BEDTRFZ5RDPXEEYIOTKSAAGZIJ6JE5Q5OPUW) | `quilltip_core.wasm`        | `59524f754b7f2b195d8bb34166badbddacfcc1164768c0c0438f1273e37872b0` | 31158 | [`4b2be53aaa6f…`](https://stellar.expert/explorer/testnet/tx/4b2be53aaa6f61a5499e41219da2956df9d3dc6b841b424d1780ab6de81ee05f) | [`fa9b659ef2cb…`](https://stellar.expert/explorer/testnet/tx/fa9b659ef2cb7a6ff19710d7e48571a6c3119b98301aec03babff49ef5a15713) | 5954995 |
| tab      | [`CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK`](https://stellar.expert/explorer/testnet/contract/CB2OJSZTDGEA2GPQ5TXXEWBVBDY4SS3XN4B46OTSNQHZNXFF4RBHTLFK) | `quilltip_tab.wasm`         | `2773ff1ef9c979a69f3977056da0a7339b600c620c9e1b44cdfd1ecc96cc207f` | 34807 | [`73ea45f6b798…`](https://stellar.expert/explorer/testnet/tx/73ea45f6b798da25d02367d8fc7acebf57f29dd7e99b7265c7d898b8b70d3e0d) | [`f9ded84d53d1…`](https://stellar.expert/explorer/testnet/tx/f9ded84d53d19541e944a7c142cae12ed0f021b0b8a0702830bee07117010f7d) | 5954997 |
| nft      | [`CDOAV7GS4XEPGIN4HSNFWPRBTPPLBH7474GJUVPIRRXPDY2F3UVSNHJE`](https://stellar.expert/explorer/testnet/contract/CDOAV7GS4XEPGIN4HSNFWPRBTPPLBH7474GJUVPIRRXPDY2F3UVSNHJE) | `quilltip_article_nft.wasm` | `8dd9df14445554b81ba0e4c6dcb58594dd811860a09f8d0b2ca90f347a1bbf0e` | 31890 | [`5beec8d855cb…`](https://stellar.expert/explorer/testnet/tx/5beec8d855cb59cb433aa4c0730efb9a65970f60c7a2ace3871b357f021cd2ca) | [`ca72e3954ad5…`](https://stellar.expert/explorer/testnet/tx/ca72e3954ad554f9edc48a1d4a1f881830c7a2e7e34007678790318b511112c7) | 5954998 |

The table records the first deployment. The Tab was upgraded in place on Stellar
testnet after it: the same contract ID now runs Wasm SHA-256
`4bad87d086677695c1454ffbf644c2de4699419b13884915ed1bc52a7f4ef28c`, read from the
contract instance through the public testnet RPC on 2026-12-16. The Tab's hash,
size and transactions in the table, and its read-back below, describe the code
before that upgrade. Core and the NFT still run the code in the table.

### Keys (public)

| Role     | Public key                                                 |
| -------- | ---------------------------------------------------------- |
| deployer | `GBTUNDQQHD76RV7VR5IPB6QKYXGUMKU3QNRSM25Z4MUPYDNB7EG2RJ4D` |
| admin    | `GBFGM66SS33NI2XY7UYKX564IBLV7XJJ34C4DKFZMSBG34D7WRW6RXMP` |
| pauser   | `GBGSIHW726ZRITT2N3BF4QHVCRVJWIFCRDLD5WUY3UYFRRK2QKRRXQVY` |
| upgrader | `GDSIOKTUG6QLHOGP3ZIE7CHUAGS45QX6UTMBAFLIPL7DKEATL7AB3KCW` |
| treasury | `GBOIJZCIJT5HEZPWRFKSIWZ62UH42DMFGK45UGSOOAUHGPFODX5ECQSJ` |
| settler  | `GAKUX7MOPWTNCHWNXBV2H4ACYDVFLN66UG4TQWAYZDWMQDREAQKPVEPQ` |
| acceptor | `GA34NNU6MOS3YQRFDBDYGXUKPIG5YH4F6PTN2ESY53ZJ5ITUNJPBEWMK` |

The acceptor key is registered in the Tab as raw ed25519 bytes; it is never funded.

### Configuration

- Token: native XLM Stellar Asset Contract `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`
- Core `min_tip`: 1000000 stroops (0.1 XLM); fee 250 bps
- Tab `max_balance`: 10000000000 stroops (1,000 XLM); `min_deposit`: 10000000 stroops (1 XLM)
- NFT threshold: 500000000 stroops (50 XLM) of XLM; `base_uri`: `https://www.quilltip.me/api/nft/`

### Read-back

37 of 37 checks match (2026-11-27T16:57:45.689Z).

| Check                     | Expected                                                                                                                                                                                                                                                                               | On chain                                                                                                                                                                                                                                                                               | Match |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| core.fee_bps              | `250`                                                                                                                                                                                                                                                                                  | `250`                                                                                                                                                                                                                                                                                  | yes   |
| core.min_tip(XLM)         | `"1000000"`                                                                                                                                                                                                                                                                            | `"1000000"`                                                                                                                                                                                                                                                                            | yes   |
| core.token_config(XLM)    | `{"enabled":true,"min_tip":"1000000"}`                                                                                                                                                                                                                                                 | `{"enabled":true,"min_tip":"1000000"}`                                                                                                                                                                                                                                                 | yes   |
| core.treasury             | `"GBOIJZCIJT5HEZPWRFKSIWZ62UH42DMFGK45UGSOOAUHGPFODX5ECQSJ"`                                                                                                                                                                                                                           | `"GBOIJZCIJT5HEZPWRFKSIWZ62UH42DMFGK45UGSOOAUHGPFODX5ECQSJ"`                                                                                                                                                                                                                           | yes   |
| tab.config                | `{"acceptor_keys":["37c6b69e63a5bc42251847835e8a7a0ddc1f85f3e6dd1258eef29ea2746a5e12"],"max_balance":"10000000000","min_deposit":"10000000","token":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC","treasury":"GBOIJZCIJT5HEZPWRFKSIWZ62UH42DMFGK45UGSOOAUHGPFODX5ECQSJ"}` | `{"acceptor_keys":["37c6b69e63a5bc42251847835e8a7a0ddc1f85f3e6dd1258eef29ea2746a5e12"],"max_balance":"10000000000","min_deposit":"10000000","token":"CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC","treasury":"GBOIJZCIJT5HEZPWRFKSIWZ62UH42DMFGK45UGSOOAUHGPFODX5ECQSJ"}` | yes   |
| nft.threshold             | `["CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC","500000000"]`                                                                                                                                                                                                             | `["CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC","500000000"]`                                                                                                                                                                                                             | yes   |
| nft.name                  | `"QuillTip Article"`                                                                                                                                                                                                                                                                   | `"QuillTip Article"`                                                                                                                                                                                                                                                                   | yes   |
| nft.symbol                | `"QTART"`                                                                                                                                                                                                                                                                              | `"QTART"`                                                                                                                                                                                                                                                                              | yes   |
| core.schema_version       | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| core.get_admin            | `"GBFGM66SS33NI2XY7UYKX564IBLV7XJJ34C4DKFZMSBG34D7WRW6RXMP"`                                                                                                                                                                                                                           | `"GBFGM66SS33NI2XY7UYKX564IBLV7XJJ34C4DKFZMSBG34D7WRW6RXMP"`                                                                                                                                                                                                                           | yes   |
| core.paused               | `false`                                                                                                                                                                                                                                                                                | `false`                                                                                                                                                                                                                                                                                | yes   |
| core.get_existing_roles   | `["pauser","upgrader"]`                                                                                                                                                                                                                                                                | `["pauser","upgrader"]`                                                                                                                                                                                                                                                                | yes   |
| core.role pauser holder   | `"GBGSIHW726ZRITT2N3BF4QHVCRVJWIFCRDLD5WUY3UYFRRK2QKRRXQVY"`                                                                                                                                                                                                                           | `"GBGSIHW726ZRITT2N3BF4QHVCRVJWIFCRDLD5WUY3UYFRRK2QKRRXQVY"`                                                                                                                                                                                                                           | yes   |
| core.role pauser count    | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| core.role upgrader holder | `"GDSIOKTUG6QLHOGP3ZIE7CHUAGS45QX6UTMBAFLIPL7DKEATL7AB3KCW"`                                                                                                                                                                                                                           | `"GDSIOKTUG6QLHOGP3ZIE7CHUAGS45QX6UTMBAFLIPL7DKEATL7AB3KCW"`                                                                                                                                                                                                                           | yes   |
| core.role upgrader count  | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| core.wasm sha256          | `"59524f754b7f2b195d8bb34166badbddacfcc1164768c0c0438f1273e37872b0"`                                                                                                                                                                                                                   | `"59524f754b7f2b195d8bb34166badbddacfcc1164768c0c0438f1273e37872b0"`                                                                                                                                                                                                                   | yes   |
| tab.schema_version        | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| tab.get_admin             | `"GBFGM66SS33NI2XY7UYKX564IBLV7XJJ34C4DKFZMSBG34D7WRW6RXMP"`                                                                                                                                                                                                                           | `"GBFGM66SS33NI2XY7UYKX564IBLV7XJJ34C4DKFZMSBG34D7WRW6RXMP"`                                                                                                                                                                                                                           | yes   |
| tab.paused                | `false`                                                                                                                                                                                                                                                                                | `false`                                                                                                                                                                                                                                                                                | yes   |
| tab.get_existing_roles    | `["pauser","settler","upgrader"]`                                                                                                                                                                                                                                                      | `["pauser","settler","upgrader"]`                                                                                                                                                                                                                                                      | yes   |
| tab.role pauser holder    | `"GBGSIHW726ZRITT2N3BF4QHVCRVJWIFCRDLD5WUY3UYFRRK2QKRRXQVY"`                                                                                                                                                                                                                           | `"GBGSIHW726ZRITT2N3BF4QHVCRVJWIFCRDLD5WUY3UYFRRK2QKRRXQVY"`                                                                                                                                                                                                                           | yes   |
| tab.role pauser count     | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| tab.role upgrader holder  | `"GDSIOKTUG6QLHOGP3ZIE7CHUAGS45QX6UTMBAFLIPL7DKEATL7AB3KCW"`                                                                                                                                                                                                                           | `"GDSIOKTUG6QLHOGP3ZIE7CHUAGS45QX6UTMBAFLIPL7DKEATL7AB3KCW"`                                                                                                                                                                                                                           | yes   |
| tab.role upgrader count   | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| tab.role settler holder   | `"GAKUX7MOPWTNCHWNXBV2H4ACYDVFLN66UG4TQWAYZDWMQDREAQKPVEPQ"`                                                                                                                                                                                                                           | `"GAKUX7MOPWTNCHWNXBV2H4ACYDVFLN66UG4TQWAYZDWMQDREAQKPVEPQ"`                                                                                                                                                                                                                           | yes   |
| tab.role settler count    | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| tab.wasm sha256           | `"2773ff1ef9c979a69f3977056da0a7339b600c620c9e1b44cdfd1ecc96cc207f"`                                                                                                                                                                                                                   | `"2773ff1ef9c979a69f3977056da0a7339b600c620c9e1b44cdfd1ecc96cc207f"`                                                                                                                                                                                                                   | yes   |
| nft.schema_version        | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| nft.get_admin             | `"GBFGM66SS33NI2XY7UYKX564IBLV7XJJ34C4DKFZMSBG34D7WRW6RXMP"`                                                                                                                                                                                                                           | `"GBFGM66SS33NI2XY7UYKX564IBLV7XJJ34C4DKFZMSBG34D7WRW6RXMP"`                                                                                                                                                                                                                           | yes   |
| nft.paused                | `false`                                                                                                                                                                                                                                                                                | `false`                                                                                                                                                                                                                                                                                | yes   |
| nft.get_existing_roles    | `["pauser","upgrader"]`                                                                                                                                                                                                                                                                | `["pauser","upgrader"]`                                                                                                                                                                                                                                                                | yes   |
| nft.role pauser holder    | `"GBGSIHW726ZRITT2N3BF4QHVCRVJWIFCRDLD5WUY3UYFRRK2QKRRXQVY"`                                                                                                                                                                                                                           | `"GBGSIHW726ZRITT2N3BF4QHVCRVJWIFCRDLD5WUY3UYFRRK2QKRRXQVY"`                                                                                                                                                                                                                           | yes   |
| nft.role pauser count     | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| nft.role upgrader holder  | `"GDSIOKTUG6QLHOGP3ZIE7CHUAGS45QX6UTMBAFLIPL7DKEATL7AB3KCW"`                                                                                                                                                                                                                           | `"GDSIOKTUG6QLHOGP3ZIE7CHUAGS45QX6UTMBAFLIPL7DKEATL7AB3KCW"`                                                                                                                                                                                                                           | yes   |
| nft.role upgrader count   | `1`                                                                                                                                                                                                                                                                                    | `1`                                                                                                                                                                                                                                                                                    | yes   |
| nft.wasm sha256           | `"8dd9df14445554b81ba0e4c6dcb58594dd811860a09f8d0b2ca90f347a1bbf0e"`                                                                                                                                                                                                                   | `"8dd9df14445554b81ba0e4c6dcb58594dd811860a09f8d0b2ca90f347a1bbf0e"`                                                                                                                                                                                                                   | yes   |

### Smoke transactions

Throwaway test accounts: author `GAMRJ4KDYYAQKUSMHDHR6K2UTRUFBCXQZFSTKU4XVI4O3B76SAF2A5K4`, tipper `GCBTPF5RY7CBYX7FPU26JYDDMJ53AYMN57H3OAHCO4RZQTXYRW7J2RH7`, reader `GDF2IFGT4HKWWHSXC5B3CJ7BAVR7TABJD5YRNE5AOPJPSPIR5HZZKVQ6`.

| Flow           | What it did                                                                      | Transaction                                                                                                                    |  Ledger |     Fee charged |
| -------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------: | --------------: |
| register       | Core register_article by the author, no splits                                   | [`f85f688d1114…`](https://stellar.expert/explorer/testnet/tx/f85f688d11146025f9694145d62e4278f8a15a3390e8fb53d456728e214d3c37) | 5955005 | 1054704 stroops |
| tip            | Core tip of 500000000 stroops (the NFT threshold)                                | [`d4baa6178a1d…`](https://stellar.expert/explorer/testnet/tx/d4baa6178a1da9e2c7b426b852a50938219ffba5942b1dbd9010176a424e9cbc) | 5955007 |  533526 stroops |
| highlight tip  | Core tip of 10000000 stroops with a highlight ID                                 | [`98e0af78af0b…`](https://stellar.expert/explorer/testnet/tx/98e0af78af0b6b49d60afd0335f7ad87d4e28de128a869fd94052589fea9fbec) | 5955008 |   19512 stroops |
| batch tip      | Core tip_batch with two items of 10000000 stroops                                | [`83ee2bc693ca…`](https://stellar.expert/explorer/testnet/tx/83ee2bc693cab0149d9869f2c8af9e4f149f13a376e9ec264f80a54594e714bc) | 5955009 |   28504 stroops |
| open tab       | Tab open_session: deposit 100000000 stroops, spend limit 50000000                | [`98f9e73ff9c1…`](https://stellar.expert/explorer/testnet/tx/98f9e73ff9c1a3d32e7f094b677c2afbd629acb64edf4f73c01d5e0b28a6c275) | 5955010 |  860457 stroops |
| tab tip        | Session key signs a voucher for cumulative 10000000 stroops (off chain)          | off chain                                                                                                                      |         |                 |
| settle         | Tab settle by the settler with the voucher                                       | [`8e3f7c59b3ae…`](https://stellar.expert/explorer/testnet/tx/8e3f7c59b3ae4a97702f30899955f45aa505644fc818f4cfbb005e80d45383cc) | 5955012 | 1177441 stroops |
| settle_own     | Tab settle_own by the writer, cumulative 20000000, countersigned by the acceptor | [`42d0e61ceeae…`](https://stellar.expert/explorer/testnet/tx/42d0e61ceeae296126a84461a267d1348d36661837d26f91cc8f92ea6bc21971) | 5955013 |   14466 stroops |
| claim          | Tab claim of the writer's claimable balance                                      | [`18a4bf49924d…`](https://stellar.expert/explorer/testnet/tx/18a4bf49924d285ae7b92246492145909e34fd5437f918825b144eb79bc26d23) | 5955015 |    8121 stroops |
| withdraw start | Tab withdraw_start by the reader                                                 | [`e6210f74d99d…`](https://stellar.expert/explorer/testnet/tx/e6210f74d99df54d0ed9d0291f456178d3c62c58d54f18882b21dcc982cd466d) | 5955016 |    4131 stroops |
| mint           | NFT mint by the author at the 50 XLM threshold                                   | [`30f5915bd41d…`](https://stellar.expert/explorer/testnet/tx/30f5915bd41d487a63449054c6db61fb8582bea122790409266629511b2b8c6f) | 5955018 | 2216045 stroops |
| transfer       | NFT transfer from the author to the tipper                                       | [`1efb0389a850…`](https://stellar.expert/explorer/testnet/tx/1efb0389a8500452cfdabeb8a94ff2cba4e8788a9b941f13ba5f33215a253e40) | 5955019 |  389056 stroops |

Read-back after the flows: `{"articleTotal":"530000000","paid":"20000000","nftOwner":"GCBTPF5RY7CBYX7FPU26JYDDMJ53AYMN57H3OAHCO4RZQTXYRW7J2RH7"}`

### Convex deployment (v3 set)

On 2026-11-27T16:59:55.161Z, these variables were set on the v3 Convex deployment (values for public IDs are listed above; secrets are not recorded): `CORE_CONTRACT_ID`, `TAB_CONTRACT_ID`, `NFT_CONTRACT_ID`, `TOKEN_CONTRACT_ID`, `INDEXER_START_LEDGER`, `TAB_SETTLER_SECRET`, `TAB_ACCEPTOR_SECRET`. `CHAIN_V2_ENABLED` and `SETTLEMENT_ENABLED` were left unchanged.

<!-- contract-set:v3:end -->

### Passkey accounts

Every passkey account is a contract of its own. All of them run the same code
and name the same verifier contract, which checks the passkey's signature.
Neither belongs to the contract set above. The hourly production check and
`contracts:extend-v2` need the values in this table.

| What                  | Value                                                              |
| --------------------- | ------------------------------------------------------------------ |
| passkey account code  | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| passkey verifier      | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`         |
| passkey verifier code | `e63a030d0f1a1481e36059a4837c433083b33e704c1f9625b7314795b6d72b76` |

They were read from the ledger on 2026-12-28, from a passkey account made for a
test. To check them again, take the address of any passkey account (`C...`). The
three commands only read, and need no key:

```bash
# The account's code
stellar contract info hash --network testnet --id <passkey account>
# Its first signer: "External", then the verifier's address, then the passkey
stellar contract read --network testnet --id <passkey account> --output json \
  --key-xdr AAAAEAAAAAEAAAACAAAADwAAAApTaWduZXJEYXRhAAAAAAADAAAAAA==
# The verifier's code
stellar contract info hash --network testnet --id <verifier>
```

An account whose first signer was removed has no such entry: take another one.
Change the table when the app makes its accounts from other code, or after a
testnet reset. Accounts made before still need the old code.

### Upgrading the Tab to the grant code

Upgrade in place only from the code first deployed here (WASM `2773ff1e…`), which has no grant entries. Never upgrade a Tab that ran an earlier build of the grant change, which kept granted marks in temporary storage, to this code: this code reads the marks from persistent storage, so every earlier granted key would read as an ordinary key and its gift could never be tipped or withdrawn. One such Tab exists on testnet, `CBCNPKXOYCF2EBL2QPV2QYWUZ2TKDACHGK6MY7KGJNBCVTGYZTI2WQT3`, deployed to time the grant; leave it as it is.

## Contract set v3: token allowlist and environment

### Testnet USDC in the Core allowlist

| Item                   | Value                                                           | Source                                                                                                                                                                                                                                                            |
| ---------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asset                  | `USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` | Circle, [USDC contract addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses), Testnet table, Stellar row                                                                                                                                  |
| Stellar Asset Contract | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`      | Derived from the asset with `stellar contract id asset` ([Stellar Asset Contract](https://developers.stellar.org/docs/tokens/stellar-asset-contract): every asset has a reserved contract address); on chain `name` returns the asset above, `decimals` returns 7 |
| Core `set_token`       | `min_tip` 100000 (0.01 USDC), enabled                           | [`dd78295b07d2…`](https://stellar.expert/explorer/testnet/tx/dd78295b07d2993a5310cb093ba51d6b2accace2b6faf0fdae298c25bd255d2b), ledger 5955170, signed by the v3 admin                                                                                            |

Read-back after the call: `token_config(USDC)` = `{"enabled":true,"min_tip":"100000"}`,
`token_config(XLM)` = `{"enabled":true,"min_tip":"1000000"}`.

### USDC Tab: not deployed

A Tab instance holds one token, fixed in its constructor. A second Tab for USDC
needs more than a configuration value in the deployment tool:

- a fourth contract entry (for example `tab-usdc`) in `CONTRACTS`,
  `WASM_FILES`, the constructor arguments, the read-back checks and the
  evidence table, reusing the uploaded Tab Wasm;
- USDC limits in token units (`max_balance`, `min_deposit`) instead of the XLM
  values;
- the extend, restore and redeploy tools and the TTL entry registry for the
  new instance, which today cover exactly Core, Tab and NFT;
- on the app side, one Tab contract per token (`TAB_CONTRACT_ID` is a single
  value), so the indexer, the settler and tab acceptance would also need a
  token-to-Tab mapping.

### Convex environment

Besides the contract values above, the v3 Convex deployment (`tacit-salmon-216`)
has `STELLAR_NETWORK=TESTNET`, the testnet RPC URL and passphrase,
`SITE_URL=http://localhost:3010`, `CHAIN_EPOCH=testnet-v3-2026-11-27`,
`CHAIN_V2_ENABLED=true`, `SETTLEMENT_ENABLED=true`,
`CHAIN_V1_PREPARES_ENABLED=false`, `ARWEAVE_ENABLED=false` and its own Convex
Auth signing keys (not recorded).
