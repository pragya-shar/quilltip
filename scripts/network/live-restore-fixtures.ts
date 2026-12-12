import { spawnSync } from 'child_process'
import { systemBinary } from '../lib/live-window-build'

export const identityMembers = [
  ['users/documents.jsonl', ''],
  ['authAccounts/documents.jsonl', ''],
] as const

type Member = readonly [string, string]
type ArchiveLayout = {
  members: readonly Member[]
  zip64?: boolean
  symlink?: boolean
  largeMemberCount?: boolean
  largeCentralDirectory?: boolean
  largeDocumentDeclaration?: boolean
  largeExpandedDeclaration?: boolean
  largeRowCount?: boolean
  invalidUtf8?: boolean
}

const writeZip = `
import json
import pathlib
import stat
import struct
import sys
import warnings
import zipfile

warnings.simplefilter("ignore", UserWarning)
file = pathlib.Path(sys.argv[1])
layout = json.load(sys.stdin)
with zipfile.ZipFile(file, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for name, body in layout["members"]:
        archive.writestr(name, body)
    if layout.get("symlink"):
        link = zipfile.ZipInfo("linked/documents.jsonl")
        link.create_system = 3
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        archive.writestr(link, "target")
    if layout.get("largeMemberCount"):
        for i in range(16384):
            archive.writestr(f"other/{i}", "")
    if layout.get("largeCentralDirectory"):
        for i in range(129):
            entry = zipfile.ZipInfo(f"other/{i}")
            entry.comment = b"c" * 65535
            archive.writestr(entry, "")
    if layout.get("invalidUtf8"):
        archive.writestr("other/documents.jsonl", bytes([0xff, 0x0a]))
    if layout.get("largeExpandedDeclaration"):
        archive.writestr("_storage/fixture-a", "")
        archive.writestr("_storage/fixture-b", "")
    if layout.get("largeRowCount"):
        archive.writestr("many/documents.jsonl", "{}\\n" * 2000001)

if layout.get("zip64") or layout.get("largeDocumentDeclaration") or layout.get("largeExpandedDeclaration"):
    data = bytearray(file.read_bytes())
    _, disk, start, count_on_disk, count, length, offset, _ = struct.unpack(
        "<4s4H2LH", data[-22:]
    )
    if layout.get("largeDocumentDeclaration"):
        struct.pack_into("<L", data, offset + 24, 512 * 1024**2 + 1)
    if layout.get("largeExpandedDeclaration"):
        for i in range(count):
            name, extra, comment = struct.unpack_from("<3H", data, offset + 28)
            if i >= count - 2:
                struct.pack_into("<L", data, offset + 24, 3 * 1024**3)
            offset += 46 + name + extra + comment
    if layout.get("zip64"):
        tail = bytes(data[-22:])
        high = struct.pack("<4sQ2H2L4Q", b"PK\\x06\\x06", 44, 45, 45,
                           disk, start, count_on_disk, count, length, offset)
        where = struct.pack("<4sLQL", b"PK\\x06\\x07", 0, len(data) - 22, 1)
        data[-22:] = high + where + tail
    file.write_bytes(data)
`

/** Creates only synthetic ZIP members. Neither child's stream reaches the test output. */
export function writeRestoreFixture(file: string, layout: ArchiveLayout) {
  const python = systemBinary('python3')
  if (!python)
    throw new Error('Python is required for synthetic restore fixtures.')
  const result = spawnSync(python, ['-I', '-S', '-c', writeZip, file], {
    input: JSON.stringify(layout),
    env: { LC_ALL: 'C', NODE_ENV: 'test' },
    cwd: '/',
    stdio: ['pipe', 'ignore', 'ignore'],
    timeout: 20_000,
  })
  if (result.status !== 0 || result.error) {
    throw new Error('Could not create the synthetic restore fixture.')
  }
}
