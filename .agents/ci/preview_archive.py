#!/usr/bin/env python3
"""Transport reviewed native preview caches between workflow branch scopes.

The archive is only a transport. native_preview.py still validates the exact
native fingerprint and complete product inventory before any imported use.
"""
import argparse
from collections import deque
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import tarfile
import tempfile


KIND = 'doompile-native-preview-shell'
MAX_MEMBERS = 100_000
MAX_BYTES = 8 * 1024 ** 3
MAX_METADATA_BYTES = 16 * 1024 ** 2


def member_name(value):
    if len(value) > 4096 or '\0' in value:
        raise ValueError('Invalid preview archive path')
    name = value.rstrip('/')
    parts = name.split('/')
    if not name or name.startswith('/') or any(part in ('', '.', '..') for part in parts):
        raise ValueError('Unsafe preview archive path: ' + value)
    if parts[0] not in ('manifest.json', 'Products') or (parts[0] == 'manifest.json' and len(parts) != 1):
        raise ValueError('Unexpected preview archive entry: ' + value)
    return name


def validate_members(members):
    entries = {}
    total = 0
    for member in members:
        name = member_name(member.name)
        if name in entries:
            raise ValueError('Duplicate preview archive entry: ' + name)
        if member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE, tarfile.SYMTYPE):
            raise ValueError('Only files, directories and internal symlinks may be archived')
        if member.size < 0 or (not member.isfile() and member.size != 0):
            raise ValueError('Invalid preview archive member size')
        total += member.size
        if len(entries) >= MAX_MEMBERS or total > MAX_BYTES:
            raise ValueError('Preview archive exceeds its extraction limit')
        entries[name] = member
    manifest = entries.get('manifest.json')
    if manifest is None or not manifest.isfile() or manifest.size > MAX_METADATA_BYTES:
        raise ValueError('Preview archive requires a regular manifest.json')
    for name, member in entries.items():
        for parent in PurePosixPath(name).parents:
            ancestor = entries.get(str(parent))
            if ancestor is not None and not ancestor.isdir():
                raise ValueError('Preview archive path traverses a file or symlink: ' + name)
        if member.issym():
            resolve_link(name, entries)
    return entries


def resolve_link(name, entries):
    """Resolve link chains component by component, including .. after a link."""
    pending = deque(PurePosixPath(name).parts)
    resolved = []
    hops = 0
    while pending:
        part = pending.popleft()
        if part in ('', '.'):
            continue
        if part == '..':
            if not resolved:
                raise ValueError('Preview archive symlink escapes the cache: ' + name)
            resolved.pop()
            continue
        resolved.append(part)
        member = entries.get('/'.join(resolved))
        if member is not None and member.issym():
            if (not member.linkname or member.linkname.startswith('/')
                    or len(member.linkname) > 4096 or '\0' in member.linkname):
                raise ValueError('Preview archive symlinks must have relative targets: ' + name)
            hops += 1
            if hops > 40:
                raise ValueError('Preview archive symlink cycle: ' + name)
            resolved.pop()
            pending.extendleft(reversed(member.linkname.split('/')))


def validate_manifest(contents):
    if len(contents) > MAX_METADATA_BYTES:
        raise ValueError('Preview manifest exceeds its size limit')
    value = json.loads(contents)
    if not isinstance(value, dict) or value.get('kind') != KIND:
        raise ValueError('Archive is not a native preview shell cache')


def bounded_tarinfo():
    # tarfile consumes PAX/GNU metadata headers before yielding a member. Bound
    # those too, so an oversized hidden header cannot bypass member limits.
    class BoundedTarInfo(tarfile.TarInfo):
        headers = 0
        metadata_bytes = 0

        def _proc_member(self, archive):
            cls = type(self)
            cls.headers += 1
            if cls.headers > MAX_MEMBERS * 3:
                raise ValueError('Preview archive exceeds its header limit')
            if self.type in (tarfile.XHDTYPE, tarfile.XGLTYPE, tarfile.GNUTYPE_LONGNAME, tarfile.GNUTYPE_LONGLINK):
                cls.metadata_bytes += self.size
                if self.size < 0 or cls.metadata_bytes > MAX_METADATA_BYTES:
                    raise ValueError('Preview archive metadata exceeds its size limit')
            elif self.type not in (tarfile.REGTYPE, tarfile.AREGTYPE, tarfile.DIRTYPE, tarfile.SYMTYPE):
                raise ValueError('Only files, directories and internal symlinks may be archived')
            return super()._proc_member(archive)
    return BoundedTarInfo


def pack(cache, destination):
    if cache.is_symlink() or not cache.is_dir():
        raise ValueError('Expected a native preview cache directory')
    manifest = cache / 'manifest.json'
    if manifest.is_symlink() or not manifest.is_file():
        raise ValueError('Preview cache requires a regular manifest.json')
    if manifest.stat().st_size > MAX_METADATA_BYTES:
        raise ValueError('Preview manifest exceeds its size limit')
    validate_manifest(manifest.read_bytes())
    if destination.exists() or destination.is_symlink():
        raise ValueError('Archive destination must be new')
    if destination.resolve().is_relative_to(cache.resolve()):
        raise ValueError('Archive destination must be outside the cache')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='.preview-archive-', dir=destination.parent) as temporary:
        output = Path(temporary) / 'cache.tar.gz'
        with tarfile.open(output, 'w:gz', format=tarfile.PAX_FORMAT, dereference=False, compresslevel=1) as archive:
            members = []
            for base, directories, files in os.walk(cache, followlinks=False):
                for name in sorted(directories + files):
                    path = Path(base) / name
                    member = archive.gettarinfo(str(path), arcname=path.relative_to(cache).as_posix())
                    if member is None:
                        raise ValueError('Unsupported preview cache entry: ' + str(path))
                    # Store hardlinked regular files as independent file bodies;
                    # the transport intentionally never relies on hardlinks.
                    if member.islnk():
                        member.type, member.linkname, member.size = tarfile.REGTYPE, '', path.stat().st_size
                    member.uid = member.gid = 0
                    member.uname = member.gname = ''
                    member.mtime = 0
                    member.mode &= 0o777
                    members.append(member)
                    if len(members) > MAX_MEMBERS:
                        raise ValueError('Preview archive exceeds its extraction limit')
            validate_members(members)
            for member in members:
                if member.isfile():
                    with cache.joinpath(*PurePosixPath(member.name).parts).open('rb') as source:
                        archive.addfile(member, source)
                else:
                    archive.addfile(member)
        # Hard-linking the completed file makes creation atomic without ever
        # replacing an existing archive (including a dangling symlink).
        os.link(output, destination)


def unpack(source, destination):
    if destination.exists() or destination.is_symlink():
        raise ValueError('Cache destination must be new')
    with tarfile.open(source, 'r:gz', tarinfo=bounded_tarinfo()) as archive:
        members = []
        total = 0
        for member in archive:
            if member.size < 0:
                raise ValueError('Invalid preview archive member size')
            members.append(member)
            total += member.size
            if len(members) > MAX_MEMBERS or total > MAX_BYTES:
                raise ValueError('Preview archive exceeds its extraction limit')
        entries = validate_members(members)
        with archive.extractfile(entries['manifest.json']) as manifest:
            validate_manifest(manifest.read(MAX_METADATA_BYTES + 1))
        # Nothing from the archive is written until every path and link has
        # passed validation. A private sibling directory isolates extraction.
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='.preview-import-', dir=destination.parent) as temporary:
            staging = Path(temporary) / 'cache'
            staging.mkdir()
            for name, member in entries.items():
                path = staging.joinpath(*PurePosixPath(name).parts)
                path.parent.mkdir(parents=True, exist_ok=True)
                if member.isdir():
                    path.mkdir(exist_ok=True)
                elif member.isfile():
                    with archive.extractfile(member) as incoming, path.open('xb') as outgoing:
                        shutil.copyfileobj(incoming, outgoing, length=1024 * 1024)
                    if path.stat().st_size != member.size:
                        raise ValueError('Truncated preview archive member: ' + name)
                    path.chmod(member.mode & 0o777)
            for name, member in entries.items():
                if member.issym():
                    staging.joinpath(*PurePosixPath(name).parts).symlink_to(member.linkname)
            for name, member in sorted(entries.items(), key=lambda item: len(PurePosixPath(item[0]).parts), reverse=True):
                if member.isdir():
                    staging.joinpath(*PurePosixPath(name).parts).chmod(member.mode & 0o777)
            if destination.exists() or destination.is_symlink():
                raise ValueError('Cache destination must be new')
            staging.rename(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=('pack', 'unpack'))
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    try:
        (pack if args.operation == 'pack' else unpack)(args.source, args.destination)
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, 'Preview archive: ' + str(error) + '\n')
    print(json.dumps({'operation': args.operation, 'destination': str(args.destination)}))


if __name__ == '__main__':
    main()
