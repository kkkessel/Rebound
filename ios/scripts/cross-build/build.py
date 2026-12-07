#!/usr/bin/env python3
"""Build the unsigned Rebound executable with Clang/LLVM 19 and verify its imports."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
API = json.loads((HERE / "imports.json").read_text())
SOURCE = HERE.parents[1] / "Native" / "main.m"


def verify(path):
    """Check Mach-O headers, deployment target, entry point, dyld and library ordinals."""
    data = path.read_bytes()
    magic, cpu, subtype, kind, ncmd, command_bytes, flags, _ = struct.unpack_from("<8I", data)
    if (magic, cpu, subtype, kind) != (0xfeedfacf, 0x0100000c, 0, 2):
        raise ValueError("Expected a thin arm64 executable")
    if flags & 0x200085 != 0x200085:
        raise ValueError("Expected PIE with two-level system imports")
    cursor = 32
    dylibs = []
    commands = {}
    text_end = None
    for _ in range(ncmd):
        cmd, size = struct.unpack_from("<II", data, cursor)
        if size < 8 or cursor + size > 32 + command_bytes:
            raise ValueError("Invalid load command bounds")
        commands[cmd] = cursor
        if cmd == 0xc:
            off = struct.unpack_from("<I", data, cursor + 8)[0]
            dylibs.append(data[cursor + off:cursor + size].split(b"\0", 1)[0].decode())
        if cmd == 0x19 and data[cursor + 8:cursor + 24].rstrip(b"\0") == b"__TEXT":
            fileoff, filesize = struct.unpack_from("<QQ", data, cursor + 40)
            if fileoff != 0:
                raise ValueError("Unexpected __TEXT start")
            text_end = filesize
        cursor += size
    expected = {lib["install_name"] for lib in API.values()}
    if cursor != 32 + command_bytes or set(dylibs) != expected or len(dylibs) != len(expected):
        raise ValueError("Unexpected linked libraries or load command size")
    platform, minos, sdk = struct.unpack_from("<III", data, commands[0x32] + 8)
    entry = struct.unpack_from("<Q", data, commands[0x80000028] + 8)[0]
    if (platform, minos, sdk) != (2, 15 << 16, (16 << 16) + (1 << 8)):
        raise ValueError("Expected iOS 15.0 target and 16.1 interfaces")
    if text_end is None or not cursor <= entry < text_end:
        raise ValueError("Entry is outside executable text")
    if 0x1d in commands or 0x80000034 not in commands:
        raise ValueError("Expected unsigned executable with chained fixups")
    loader = commands[0xe]
    off = struct.unpack_from("<I", data, loader + 8)[0]
    if data[loader + off:].split(b"\0", 1)[0] != b"/usr/lib/dyld":
        raise ValueError("Unexpected dynamic loader")
    syms, count, strings, string_size = struct.unpack_from("<IIII", data, commands[2] + 8)
    strings_end = strings + string_size
    imports = {}
    for i in range(count):
        sidx, ntype, _, desc, _ = struct.unpack_from("<IBBHQ", data, syms + 16 * i)
        if ntype != 1:  # external, undefined
            continue
        ordinal = desc >> 8
        if not 1 <= ordinal <= len(dylibs) or sidx >= string_size:
            raise ValueError("Unqualified external reference")
        name = data[strings+sidx:strings_end].split(b"\0", 1)[0].decode()
        imports[name] = dylibs[ordinal - 1]
    allowed = {sym: lib["install_name"] for lib in API.values() for sym in lib["symbols"]}
    if not imports or any(allowed.get(sym) != dylib for sym, dylib in imports.items()):
        raise ValueError("System import does not match the reviewed provider")
    print(f"arm64 iOS 15.0; {len(dylibs)} system libraries, {len(imports)} imports; entry 0x{entry:x}")
    print(f"SHA256 {hashlib.sha256(data).hexdigest()}  {path}")


def stub_text(lib):
    return ("--- !tapi-tbd\ntbd-version: 4\ntargets: [ arm64-ios ]\n"
            + "install-name: " + json.dumps(lib["install_name"]) + "\n"
            + "current-version: " + lib["current_version"] + "\n"
            + "compatibility-version: " + lib["compatibility_version"] + "\n"
            + "exports:\n  - targets: [ arm64-ios ]\n    symbols: "
            + json.dumps(lib["symbols"]) + "\n...\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Path for the native executable")
    parser.add_argument("--llvm-bin", type=Path, help="Directory containing clang and ld64.lld")
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    output = args.output.resolve()
    if args.verify_only:
        verify(output)
        return
    clang = str(args.llvm_bin / "clang") if args.llvm_bin else shutil.which("clang-19") or "clang"
    ld = str(args.llvm_bin / "ld64.lld") if args.llvm_bin else shutil.which("ld64.lld-19") or "ld64.lld"
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temporary:
        work = Path(temporary)
        obj = work / "Rebound.o"
        exe = work / "Rebound"
        subprocess.run([clang, "-target", "arm64-apple-ios15.0", "-std=gnu17", "-Os",
                        "-fobjc-arc", "-fblocks", "-Werror", "-I", HERE / "abi",
                        "-c", SOURCE, "-o", obj], check=True)
        stubs = []
        for name, lib in API.items():
            stub = work / (name + ".tbd")
            stub.write_text(stub_text(lib))
            stubs.append(stub)
        subprocess.run([ld, "-arch", "arm64", "-platform_version", "ios", "15.0", "16.1",
                        "-fixup_chains", "-e", "_main", "-dead_strip", "-no_adhoc_codesign",
                        "-twolevel_namespace", "-undefined", "error", "-o", exe, obj, *stubs], check=True)
        verify(exe)
        exe.replace(output)


if __name__ == "__main__":
    main()
