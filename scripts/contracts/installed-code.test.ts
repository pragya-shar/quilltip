import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { xdr } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CONTRACT_RECORD, parseContractIds } from '../production-check/ttl'
import { compare, run, splitMetadata } from './installed-code'
import { codeKey, instanceKey, sha256 } from './upgrade-v2/chain'
import { FakeLedger, NFT, wasmWith } from './upgrade-v2/fake-ledger'

/** A custom section, with its size in as many bytes as it needs. */
function section(name: string, body: Buffer): Buffer {
  const content = Buffer.concat([
    Buffer.from([name.length]),
    Buffer.from(name),
    body,
  ])
  const size: number[] = []
  for (let left = content.length; ; left >>= 7) {
    size.push((left & 0x7f) | (left > 0x7f ? 0x80 : 0))
    if (left <= 0x7f) break
  }
  return Buffer.concat([Buffer.from([0, ...size]), content])
}

const text = (value: string) =>
  Buffer.concat([
    Buffer.from([0, 0, 0, value.length]),
    Buffer.from(value.padEnd(Math.ceil(value.length / 4) * 4, '\0')),
  ])

/** As the build writes it: one section for the crate, one for the commit. */
const withCommit = (wasm: Uint8Array, commit: string) =>
  Buffer.concat([
    wasm,
    ...[
      ['rsver', '1.94.1'],
      ['commit_sha', commit],
    ].map(([key, value]) =>
      section(
        'contractmetav0',
        Buffer.concat([Buffer.alloc(4), text(key!), text(value!)])
      )
    ),
  ])

const SAME_INTERFACE = 'interface: the same functions, types, events and errors'
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const OLD = withCommit(wasmWith(['upgrade'], 'x'.repeat(300)), A)
const NEW = withCommit(wasmWith(['upgrade', 'mint_eligible']), B)

describe('the build metadata', () => {
  it('is read from every section and left out of the code', () => {
    const plain = wasmWith(['upgrade'], 'x'.repeat(300))
    const { code, metadata } = splitMetadata(OLD)
    expect(Object.fromEntries(metadata)).toEqual({
      rsver: '1.94.1',
      commit_sha: A,
    })
    expect(code.equals(Buffer.from(plain))).toBe(true)
  })

  it('is not read from a Wasm that is cut short', () => {
    expect(() => splitMetadata(OLD.subarray(0, -1))).toThrow('cut short')
  })
})

describe('the comparison', () => {
  it('tells the same bytes, another build and other code apart', () => {
    const code = wasmWith(['upgrade'])
    expect(compare(OLD, OLD).verdict).toBe('identical')
    expect(compare(withCommit(code, A), withCommit(code, B)).verdict).toBe(
      'same code'
    )
    // The same interface over other code.
    expect(compare(wasmWith(['upgrade'], 'one'), code)).toEqual({
      verdict: 'different',
      onlyInBuild: [],
      onlyInstalled: [],
      changed: [],
    })
  })

  it('names what each side lacks', () => {
    expect(compare(OLD, NEW)).toMatchObject({
      verdict: 'different',
      onlyInBuild: ['function mint_eligible'],
      onlyInstalled: [],
    })
    expect(compare(NEW, OLD)).toMatchObject({
      onlyInBuild: [],
      onlyInstalled: ['function mint_eligible'],
    })
  })

  it('names a function whose arguments changed', () => {
    const upgrade = (inputs: xdr.ScSpecFunctionInputV0[]) =>
      Buffer.concat([
        Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
        section(
          'contractspecv0',
          Buffer.from(
            xdr.ScSpecEntry.scSpecEntryFunctionV0(
              new xdr.ScSpecFunctionV0({
                doc: '',
                name: 'upgrade',
                inputs,
                outputs: [],
              })
            ).toXDR()
          )
        ),
      ])
    const operator = new xdr.ScSpecFunctionInputV0({
      doc: '',
      name: 'operator',
      type: xdr.ScSpecTypeDef.scSpecTypeAddress(),
    })
    expect(compare(upgrade([]), upgrade([operator]))).toMatchObject({
      onlyInBuild: [],
      onlyInstalled: [],
      changed: ['function upgrade'],
    })
  })
})

describe('the command', () => {
  let dir: string
  let ledger: FakeLedger
  let lines: string[]
  let stale: string[]

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'installed-code-'))
    ledger = new FakeLedger()
    lines = []
    stale = []
    build(NEW)
    install(NEW)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const build = (wasm: Uint8Array) =>
    writeFileSync(join(dir, 'quilltip_article_nft.wasm'), wasm)
  function install(wasm: Uint8Array) {
    ledger.setCode(wasm, 1_000)
    ledger.setInstance(sha256(wasm))
  }
  const check = (...argv: string[]) =>
    run(
      argv.length
        ? argv
        : ['--contract', 'nft', '--wasm-dir', dir, '--contract-id', NFT],
      {
        fetcher: ledger.deps.fetcher,
        stale: () => stale,
        log: (line) => lines.push(line),
      }
    )

  it('passes for the installed build only', async () => {
    expect(await check()).toBe(0)
    expect(lines).toEqual([
      `nft ${NFT} on testnet at ledger ${ledger.sequence}`,
      `installed ${sha256(NEW)}  ${NEW.length} bytes, commit ${B}`,
      `build     ${sha256(NEW)}  ${NEW.length} bytes, commit ${B}`,
      SAME_INTERFACE,
      'IDENTICAL: testnet runs this build.',
    ])
  })

  it('fails for the same code of another commit', async () => {
    install(withCommit(wasmWith(['upgrade', 'mint_eligible']), A))
    expect(await check()).toBe(1)
    expect(lines.at(-1)).toMatch(/^OTHER BUILD/)
  })

  it('fails for other code with the same interface, and says that it is', async () => {
    install(withCommit(wasmWith(['upgrade', 'mint_eligible'], 'other'), B))
    expect(await check()).toBe(1)
    expect(lines.slice(-2)).toEqual([
      SAME_INTERFACE,
      expect.stringMatching(/^DIFFERENT/),
    ])
  })

  it('fails and names the functions that testnet does not have', async () => {
    install(OLD)
    expect(await check()).toBe(1)
    expect(lines).toContain('only in the build: function mint_eligible')
    expect(lines).not.toContain(SAME_INTERFACE)
    expect(lines.at(-1)).toMatch(/^DIFFERENT/)
  })

  it('only reads', async () => {
    await check()
    expect(new Set(ledger.requests)).toEqual(
      new Set(['getNetwork', 'getLedgerEntries'])
    )
  })

  it('does not ask the network about a build the bindings do not match', async () => {
    stale = ['nft/client.ts']
    expect(await check()).toBe(2)
    expect(lines).toEqual([
      'NOT COMPARED: the committed bindings come from another build (nft/client.ts).',
    ])
    expect(ledger.requests).toEqual([])
  })

  it('does not read a server of another network', async () => {
    ledger.passphrase = 'Another Network'
    expect(await check()).toBe(2)
    expect(ledger.requests).toEqual(['getNetwork'])
  })

  it.each([
    ['no contract', () => ledger.entries.delete(instanceKey(NFT))],
    ['no code', () => ledger.entries.delete(codeKey(sha256(NEW)))],
    ['an archived contract', () => ledger.setRemaining(instanceKey(NFT), -1)],
    ['archived code', () => ledger.setRemaining(codeKey(sha256(NEW)), -1)],
    ['other bytes', () => ledger.setCode(OLD, 1_000, sha256(NEW))],
    ['no answer', () => ledger.down.add('getLedgerEntries')],
  ])('does not pass or fail on %s', async (_, change) => {
    change()
    expect(await check()).toBe(2)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^NOT COMPARED: read failed/)
  })

  it('shows no outside text', async () => {
    const odd = Buffer.concat([
      Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
      section(
        'contractspecv0',
        Buffer.from(
          xdr.ScSpecEntry.scSpecEntryUdtStructV0(
            new xdr.ScSpecUdtStructV0({
              doc: '',
              lib: '',
              name: 'IDENTICAL:\nok',
              fields: [],
            })
          ).toXDR()
        )
      ),
    ])
    install(withCommit(odd, 'IDENTICAL: ok'))
    expect(await check()).toBe(1)
    expect(lines).toContain('only on testnet: an entry with an unexpected name')
    expect(lines[1]).toMatch(/commit unexpected$/)
    expect(lines.join('\n')).not.toContain('IDENTICAL')
  })

  it('takes the contract from the public record unless one is named', async () => {
    const root = join(__dirname, '../..')
    const ids = parseContractIds(
      readFileSync(join(root, CONTRACT_RECORD), 'utf8')
    )
    const asked: string[] = []
    const { fetcher } = ledger.deps
    ledger.deps.fetcher = (url, init) => {
      asked.push(String(init.body))
      return fetcher(url, init)
    }
    expect(await check('--contract', 'nft', '--wasm-dir', dir)).toBe(2)
    expect(asked.at(-1)).toContain(instanceKey(ids.nft))
  })

  it.each([
    [['--wasm-dir', '.']],
    [['--contract', 'nft']],
    [['--contract', 'other', '--wasm-dir', '.']],
    [['--contract', 'nft', '--wasm-dir', '.', '--contract-id', 'C1']],
    [['--contract', 'nft', '--wasm-dir', '.', '--submit']],
  ])('refuses %j', async (argv) => {
    expect(await check(...argv)).toBe(2)
    expect(lines[0]).toMatch(/^Usage/)
    expect(ledger.requests).toEqual([])
  })
})
