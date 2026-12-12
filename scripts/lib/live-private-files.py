"""Publish or clean up an operator artifact relative to open directories."""

import hashlib
import json
import os
import signal
import stat
import sys


parent = 3
work = 4
entry = "result.zip"
directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def identity(info):
    return info.st_dev, info.st_ino


def require_directory(info):
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise PermissionError
    if stat.S_IMODE(info.st_mode) != 0o700:
        raise PermissionError


def check_parent(path):
    here = os.stat(path, follow_symlinks=False)
    require_directory(here)
    if identity(here) != identity(os.fstat(parent)) or os.path.realpath(path) != path:
        raise PermissionError


def check_work(name):
    opened = os.fstat(work)
    require_directory(opened)
    if identity(opened) != identity(os.stat(name, dir_fd=parent, follow_symlinks=False)):
        raise PermissionError


def require_absent(name):
    try:
        os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        return
    raise FileExistsError


def empty_directory(fd):
    for name in os.listdir(fd):
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
        if stat.S_ISDIR(info.st_mode):
            nested = os.open(name, directory_flags, dir_fd=fd)
            try:
                empty_directory(nested)
            finally:
                os.close(nested)
            os.rmdir(name, dir_fd=fd)
        else:
            os.unlink(name, dir_fd=fd)


def clean_up(name):
    try:
        check_work(name)
    except (FileNotFoundError, PermissionError):
        # Never remove a replacement. Clean through the original descriptor
        # even if the work directory has moved within the validated parent.
        empty_directory(work)
        expected = identity(os.fstat(work))
        for candidate in os.listdir(parent):
            if identity(os.stat(candidate, dir_fd=parent, follow_symlinks=False)) == expected:
                os.rmdir(candidate, dir_fd=parent)
                break
        return
    empty_directory(work)
    os.rmdir(name, dir_fd=parent)


def inspect(path, stage):
    check_parent(path)
    check_work(stage)
    if os.listdir(work) != [entry]:
        raise PermissionError
    fd = os.open(entry, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=work)
    with os.fdopen(fd, "rb") as source:
        original = os.fstat(source.fileno())
        if not stat.S_ISREG(original.st_mode) or original.st_nlink != 1 or original.st_uid != os.getuid():
            raise PermissionError
        os.fchmod(source.fileno(), 0o600)
        digest = hashlib.sha256()
        size = 0
        while True:
            data = source.read(65536)
            if not data:
                break
            digest.update(data)
            size += len(data)
        observed = os.stat(entry, dir_fd=work, follow_symlinks=False)
        if identity(observed) != identity(original) or observed.st_size != size or observed.st_mtime_ns != original.st_mtime_ns:
            raise PermissionError
        check_parent(path)
        check_work(stage)
    print(json.dumps({
        "bytes": size,
        "sha256": digest.hexdigest(),
        "identity": f"{original.st_dev}:{original.st_ino}",
    }))


def publish(path, stage, target, expected):
    check_parent(path)
    check_work(stage)
    observed = os.stat(entry, dir_fd=work, follow_symlinks=False)
    if f"{observed.st_dev}:{observed.st_ino}" != expected:
        raise PermissionError
    os.link(entry, target, src_dir_fd=work, dst_dir_fd=parent, follow_symlinks=False)


def rollback(target, expected):
    try:
        observed = os.stat(target, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        return
    if f"{observed.st_dev}:{observed.st_ino}" == expected:
        os.unlink(target, dir_fd=parent)


def main():
    action, path, stage, target, *extra = sys.argv[1:]
    # The wrapper owns interruption and rollback. Finish the short filesystem
    # steps even when the terminal sends the signal to the foreground group.
    if action != "inspect":
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    if action == "create":
        check_parent(path)
        require_absent(target)
        os.mkdir(stage, 0o700, dir_fd=parent)
    elif action == "check":
        check_parent(path)
        check_work(stage)
        require_absent(target)
    elif action == "write":
        check_parent(path)
        check_work(stage)
        fd = os.open(entry, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=work)
        with os.fdopen(fd, "wb") as target_file:
            target_file.write(sys.stdin.buffer.read())
    elif action == "inspect":
        inspect(path, stage)
    elif action == "publish":
        publish(path, stage, target, extra[0])
    elif action == "rollback":
        rollback(target, extra[0])
    elif action == "cleanup":
        clean_up(stage)
    elif action == "remove-empty":
        try:
            os.rmdir(stage, dir_fd=parent)
        except FileNotFoundError:
            pass
    else:
        raise ValueError


try:
    main()
except (OSError, ValueError):
    sys.exit(1)
