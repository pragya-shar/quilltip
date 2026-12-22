import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { contract, xdr } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CONTRACT_RECORD, parseContractIds } from '../production-check/ttl'
import { compare, run, splitMetadata } from './installed-code'
import { codeKey, instanceKey, sha256 } from './upgrade-v2/chain'
import { FakeLedger, NFT, wasmWith } from './upgrade-v2/fake-ledger'

/** A section, with its size in as many bytes as it needs. */
function numbered(id: number, content: Buffer): Buffer {
  const size: number[] = []
  for (let left = content.length; ; left >>= 7) {
    size.push((left & 0x7f) | (left > 0x7f ? 0x80 : 0))
    if (left <= 0x7f) break
  }
  return Buffer.concat([Buffer.from([id, ...size]), content])
}

const named = (name: string) =>
  Buffer.concat([Buffer.from([name.length]), Buffer.from(name)])

/** A custom section. */
const section = (name: string, body: Buffer) =>
  numbered(0, Buffer.concat([named(name), body]))

/** Empty functions exported under these names, or a memory in their place. */
const exporting = (names: string[], kind: 'function' | 'memory' = 'function') =>
  Buffer.concat([
    numbered(1, Buffer.from([1, 0x60, 0, 0])),
    numbered(3, Buffer.from([names.length, ...names.map(() => 0)])),
    numbered(5, Buffer.from([1, 0, 0])),
    numbered(
      7,
      Buffer.concat([
        Buffer.from([names.length]),
        ...names.flatMap((name, i) => [
          named(name),
          Buffer.from(kind === 'function' ? [0, i] : [2, 0]),
        ]),
      ])
    ),
    numbered(
      10,
      Buffer.from([names.length, ...names.flatMap(() => [2, 0, 11])])
    ),
  ])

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

/** The Tab that public testnet ran at ledger 6381651, byte for byte. */
const INSTALLED_TAB = readFileSync(
  join(__dirname, 'fixtures/tab_testnet_4bad87d0.wasm')
)

const CHECKED = ['deposit_checked', 'open_session_checked']

/** The interface entries of the two functions in the reviewed build. */
const DEPOSIT_CHECKED = Buffer.from(
  'AAAAAAAAADhBZGQgZnVuZHMgb25jZSwgY2FuY2VsbGluZyBvbmx5IHRoZSByZXZpZXdlZCB3aXRoZHJhd2FsLgAAAA9kZXBvc2l0X2NoZWNrZWQAAAAABQAAAAAAAAAGcmVhZGVyAAAAAAATAAAAAAAAAAZhbW91bnQAAAAAAAsAAAAAAAAAD2V4cGVjdGVkX3VubG9jawAAAAAEAAAAAAAAAAlyZWZlcmVuY2UAAAAAAAPuAAAAIAAAAAAAAAAKbGFzdF92YWxpZAAAAAAABAAAAAA=',
  'base64'
)
const OPEN_SESSION_CHECKED = Buffer.from(
  'AAAAAAAAAF1BZGQgZnVuZHMgYW5kIHJlZ2lzdGVyIHRoZSByZXZpZXdlZCBrZXkgYXRvbWljYWxseS4gVXNlIHJlZ2lzdGVyX2tleQpmb3IgYW4gdW5mdW5kZWQgc2Vzc2lvbi4AAAAAAAAUb3Blbl9zZXNzaW9uX2NoZWNrZWQAAAAIAAAAAAAAAAZyZWFkZXIAAAAAABMAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAKcHVibGljX2tleQAAAAAD7gAAACAAAAAAAAAAC3ZhbGlkX3VudGlsAAAAAAQAAAAAAAAAC3NwZW5kX2xpbWl0AAAAAAsAAAAAAAAAD2V4cGVjdGVkX3VubG9jawAAAAAEAAAAAAAAAAlyZWZlcmVuY2UAAAAAAAPuAAAAIAAAAAAAAAAKbGFzdF92YWxpZAAAAAAABAAAAAEAAAAE',
  'base64'
)

/** The same function without its last input, or without its result. */
function without(what: 'input' | 'result', entry: Buffer): Buffer {
  const decoded = xdr.ScSpecEntry.fromXDR(entry)
  if (decoded.type !== 'scSpecEntryFunctionV0') throw new Error('not reached')
  const { doc, name, inputs, outputs } = decoded.functionV0
  return Buffer.from(
    xdr.ScSpecEntry.scSpecEntryFunctionV0(
      new xdr.ScSpecFunctionV0({
        doc,
        name,
        inputs: what === 'input' ? inputs.slice(0, -1) : inputs,
        outputs: what === 'result' ? [] : outputs,
      })
    ).toXDR()
  )
}

/** The installed Tab's interface with these functions added, over `code`. */
const tabWith = (added: Buffer[], code = exporting(CHECKED)) =>
  Buffer.concat([
    Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
    code,
    section(
      'contractspecv0',
      Buffer.concat([
        ...contract.Spec.fromWasm(INSTALLED_TAB).entries.map((entry) =>
          Buffer.from(entry.toXDR())
        ),
        ...added,
      ])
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

  describe('for checked funding', () => {
    const FOR = ['--for', 'checked-funding']
    const checkTab = (built: Uint8Array, ...more: string[]) => {
      writeFileSync(join(dir, 'quilltip_tab.wasm'), built)
      return check(
        ...['--contract', 'tab', '--wasm-dir', dir, '--contract-id', NFT],
        ...more
      )
    }

    it('fails on the Tab of testnet, although its own build matches it', async () => {
      const record = join(__dirname, '../..', CONTRACT_RECORD)
      expect(readFileSync(record, 'utf8')).toContain(sha256(INSTALLED_TAB))
      install(INSTALLED_TAB)
      expect(await checkTab(INSTALLED_TAB)).toBe(0)
      expect(await checkTab(INSTALLED_TAB, ...FOR)).toBe(1)
      expect(lines.slice(-2)).toEqual([
        'IDENTICAL: testnet runs this build.',
        'NOT READY for checked-funding on testnet: deposit_checked is missing, open_session_checked is missing.',
      ])
    })

    it('reads the functions of the installed Tab, not of the build', async () => {
      install(INSTALLED_TAB)
      const built = tabWith([DEPOSIT_CHECKED, OPEN_SESSION_CHECKED])
      expect(await checkTab(built, ...FOR)).toBe(1)
      expect(lines).toContain(
        'only in the build: function deposit_checked, function open_session_checked'
      )
      expect(lines.at(-1)).toMatch(/^NOT READY/)
    })

    it('passes when the build is installed and has both functions', async () => {
      const wasm = tabWith([DEPOSIT_CHECKED, OPEN_SESSION_CHECKED])
      install(wasm)
      expect(await checkTab(wasm, ...FOR)).toBe(0)
      expect(lines.at(-1)).toBe(
        'checked-funding: the installed contract exports deposit_checked and open_session_checked as reviewed.'
      )
    })

    it('fails when both functions are installed from another build', async () => {
      const wasm = tabWith([DEPOSIT_CHECKED, OPEN_SESSION_CHECKED])
      install(withCommit(wasm, A))
      expect(await checkTab(withCommit(wasm, B), ...FOR)).toBe(1)
      expect(lines.at(-2)).toMatch(/^OTHER BUILD/)
    })

    it.each([
      ['open_session_checked is missing', [DEPOSIT_CHECKED]],
      ['deposit_checked is missing', [OPEN_SESSION_CHECKED]],
      [
        'deposit_checked has another signature',
        [without('input', DEPOSIT_CHECKED), OPEN_SESSION_CHECKED],
      ],
      [
        'open_session_checked has another signature',
        [DEPOSIT_CHECKED, without('result', OPEN_SESSION_CHECKED)],
      ],
    ])('fails when %s', async (reason, functions) => {
      const wasm = tabWith(functions)
      install(wasm)
      expect(await checkTab(wasm, ...FOR)).toBe(1)
      expect(lines.at(-1)).toBe(
        `NOT READY for checked-funding on testnet: ${reason}.`
      )
    })

    it.each([
      ['neither', exporting([]), CHECKED],
      ['a memory for each', exporting(CHECKED, 'memory'), CHECKED],
      ['only the first', exporting(CHECKED.slice(0, 1)), CHECKED.slice(1)],
      ['only the second', exporting(CHECKED.slice(1)), CHECKED.slice(0, 1)],
    ])(
      'fails when both are declared and the code exports %s',
      async (_, code, absent) => {
        const wasm = tabWith([DEPOSIT_CHECKED, OPEN_SESSION_CHECKED], code)
        install(wasm)
        expect(await checkTab(wasm, ...FOR)).toBe(1)
        expect(lines.slice(-2)).toEqual([
          'IDENTICAL: testnet runs this build.',
          `NOT READY for checked-funding on testnet: ${absent
            .map((fn) => `${fn} is declared but not exported`)
            .join(', ')}.`,
        ])
      }
    )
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
    [['--contract', 'tab', '--wasm-dir', '.', '--for', 'other']],
    [['--contract', 'tab', '--wasm-dir', '.', '--for', 'toString']],
    [['--contract', 'nft', '--wasm-dir', '.', '--for', 'checked-funding']],
  ])('refuses %j', async (argv) => {
    expect(await check(...argv)).toBe(2)
    expect(lines[0]).toMatch(/^Usage/)
    expect(ledger.requests).toEqual([])
  })
})
