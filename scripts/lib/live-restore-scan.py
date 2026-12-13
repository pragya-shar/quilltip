"""Stream strictly parsed snapshot rows through the wrapper's private pipe."""

import json
import math
import os
import re
import stat
import struct
import sys
import zipfile

MAX_ARCHIVE_BYTES = 2 * 1024**3
MAX_CENTRAL_BYTES = 8 * 1024**2
MAX_MEMBERS = 16_384
MAX_EXPANDED_BYTES = 4 * 1024**3
MAX_DOCUMENT_BYTES = 512 * 1024**2
MAX_LINE_BYTES = 8 * 1024**2
END = struct.Struct("<4s4H2LH")
END64 = struct.Struct("<4sQ2H2L4Q")
LOCATOR64 = struct.Struct("<4sLQL")
CENTRAL = struct.Struct("<4s6H3L5H2L")
TABLE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
IDENTITY_TABLES = {"users", "authAccounts"}
IDENTITY_NAMES = {table.casefold() for table in IDENTITY_TABLES}


def check_directory(source):
    """Bound metadata before ZipFile materializes a list of entries."""
    size = os.fstat(source.fileno()).st_size
    if not END.size <= size <= MAX_ARCHIVE_BYTES:
        raise ValueError
    source.seek(-min(size, END.size + 65535), os.SEEK_END)
    tail = source.read()
    at = tail.rfind(b"PK\x05\x06")
    if at < 0 or at + END.size > len(tail):
        raise ValueError
    _, disk, start_disk, local, count, length, offset, comment = END.unpack_from(tail, at)
    end_offset = size - len(tail) + at
    if at + END.size + comment != len(tail) or disk or start_disk:
        raise ValueError
    if end_offset >= END64.size + LOCATOR64.size:
        source.seek(end_offset - LOCATOR64.size)
        tag, zip64_disk, zip64_offset, disks = LOCATOR64.unpack(source.read(LOCATOR64.size))
        if tag == b"PK\x06\x07":
            if zip64_disk or disks != 1 or zip64_offset != end_offset - LOCATOR64.size - END64.size:
                raise ValueError
            source.seek(zip64_offset)
            tag, record_size, _, _, disk, start_disk, local64, count64, length64, offset64 = END64.unpack(
                source.read(END64.size)
            )
            if (
                tag != b"PK\x06\x06" or record_size != END64.size - 12 or disk or start_disk
                or local not in (local64, 0xffff) or count not in (count64, 0xffff)
                or length not in (length64, 0xffffffff) or offset not in (offset64, 0xffffffff)
            ):
                raise ValueError
            local, count, length, offset = local64, count64, length64, offset64
            end_offset = zip64_offset
    if (
        disk or start_disk or local != count or not 0 < count <= MAX_MEMBERS
        or not 0 < length <= MAX_CENTRAL_BYTES or offset + length != end_offset
    ):
        raise ValueError
    source.seek(offset)
    for _ in range(count):
        position = source.tell()
        entry = CENTRAL.unpack(source.read(CENTRAL.size))
        name_len, extra_len, comment_len, member_disk = entry[10:14]
        next_position = position + CENTRAL.size + name_len + extra_len + comment_len
        if entry[0] != b"PK\x01\x02" or member_disk or not name_len or next_position > end_offset:
            raise ValueError
        source.seek(next_position)
    if source.tell() != end_offset:
        raise ValueError
    return count


def document_entries(archive, expected_members):
    entries = {}
    names = set()
    expanded_bytes = document_bytes = 0
    members = archive.infolist()
    if len(members) != expected_members:
        raise ValueError
    for info in members:
        name = info.orig_filename
        key = name.removesuffix("/")
        mode = stat.S_IFMT(info.external_attr >> 16)
        parts = key.split("/")
        if (
            key in names or any(part in ("", ".", "..") for part in parts)
            or "\\" in name or ":" in name or any(ord(ch) < 32 or ord(ch) == 127 for ch in name)
            or mode not in (0, stat.S_IFDIR if info.is_dir() else stat.S_IFREG)
            or info.flag_bits & 1 or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
        ):
            raise ValueError
        # Inside an identity namespace allow only its directory, canonical
        # document stream, and generated schema. This also excludes case
        # aliases, nested aliases, and flat identity-table files.
        identity_member = any(
            part.split(".", 1)[0].casefold() in IDENTITY_NAMES for part in parts
        )
        if identity_member and not (
            parts[0] in IDENTITY_TABLES and (
                (len(parts) == 1 and info.is_dir()) or
                (len(parts) == 2 and not info.is_dir() and
                 parts[1] in {"documents.jsonl", "generated_schema.jsonl"})
            )
        ):
            raise ValueError
        names.add(key)
        expanded_bytes += info.file_size
        if parts[-1] != "documents.jsonl":
            continue
        if len(parts) != 2 or info.is_dir() or not TABLE.fullmatch(parts[0]):
            raise ValueError
        document_bytes += info.file_size
        entries[parts[0]] = info
    if expanded_bytes > MAX_EXPANDED_BYTES or document_bytes > MAX_DOCUMENT_BYTES:
        raise ValueError
    if not IDENTITY_TABLES.issubset(entries):
        raise ValueError
    return entries


def unique_object(pairs):
    obj = {}
    for name, value in pairs:
        if name in obj:
            raise ValueError
        obj[name] = value
    return obj


def reject_constant(_):
    raise ValueError


def finite_float(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError
    return number


def bounded_int(value):
    # Snapshot JSON numbers occupy the ordinary JSON numeric range. Convex
    # represents its distinct 64-bit integer type through generated schemas.
    if len(value) > 309 or not math.isfinite(float(value)):
        raise ValueError
    return int(value)


def scan(archive, entries, audited, max_rows, pipe):
    total_bytes = total_rows = 0
    for table, entry in entries.items():
        with archive.open(entry) as documents:
            while True:
                raw = documents.readline(MAX_LINE_BYTES + 1)
                if not raw:
                    break
                total_bytes += len(raw)
                total_rows += 1
                if len(raw) > MAX_LINE_BYTES or total_bytes > MAX_DOCUMENT_BYTES or total_rows > max_rows:
                    raise ValueError
                row = json.loads(
                    raw.decode("utf-8"),
                    object_pairs_hook=unique_object,
                    parse_constant=reject_constant,
                    parse_float=finite_float,
                    parse_int=bounded_int,
                )
                if not isinstance(row, dict):
                    raise ValueError
                # Strict UTF-8 cannot represent isolated surrogate values.
                encoded = json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
                if table in audited:
                    # This pipe reaches only the wrapper's validator. Neither
                    # the stream nor the archive data is sent to the terminal.
                    prefix = f'["{table}",'.encode("ascii")
                    pipe.write(prefix + encoded + b"]\n")
    pipe.write(b"null\n")


try:
    with open(sys.argv[1], "rb") as source, os.fdopen(3, "wb") as pipe:
        count = check_directory(source)
        with zipfile.ZipFile(source) as archive:
            # A missing or bad row bound exits non-zero, which the caller refuses.
            scan(archive, document_entries(archive, count), set(sys.argv[3:]), int(sys.argv[2]), pipe)
except (OSError, ValueError, RuntimeError, struct.error, zipfile.BadZipFile):
    sys.exit(1)
