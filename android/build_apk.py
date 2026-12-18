#!/usr/bin/env python3
"""Build PFC Android APK with aapt2 + javac + d8 + apksigner (no Gradle required)."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent
DEFAULT_HUB = "https://siliconnomad.cn/pfc"
KEY_ALIAS = "pfc"
KEY_PASS_ENV = "PFC_KEYSTORE_PASS"


def log(msg: str) -> None:
    print(f"[apk] {msg}", flush=True)


def keystore_pass() -> str:
    value = os.environ.get(KEY_PASS_ENV, "")
    if not value:
        raise SystemExit(f"Set {KEY_PASS_ENV} to the local signing keystore password before building.")
    return value


def run(args: list[str], cwd: Path | None = None, check: bool = True, capture: bool = False) -> subprocess.CompletedProcess:
    args = [str(a) for a in args]
    exe = args[0].lower()
    if exe.endswith((".bat", ".cmd")):
        args = ["cmd", "/c"] + args
    env = os.environ.copy()
    log(" ".join(args[:4]) + (" ..." if len(args) > 4 else ""))
    return subprocess.run(args, cwd=str(cwd) if cwd else None, env=env, check=check,
                          text=True, capture_output=capture)


def find_java_home() -> Path:
    candidates = []
    if os.environ.get("JAVA_HOME"):
        candidates.append(Path(os.environ["JAVA_HOME"]))
    temp = Path(os.environ.get("TEMP") or os.environ.get("TMP") or "/tmp")
    candidates.extend(sorted((temp / "pfc-toolchain" / "jdk17").glob("jdk-*"), reverse=True))
    candidates.append(Path(r"C:\Program Files\Java"))
    for c in candidates:
        if c and (c / "bin" / ("javac.exe" if os.name == "nt" else "javac")).exists():
            return c
    raise SystemExit("JDK 17 not found. Set JAVA_HOME.")


def find_sdk() -> Path:
    candidates = []
    if os.environ.get("ANDROID_HOME"):
        candidates.append(Path(os.environ["ANDROID_HOME"]))
    if os.environ.get("ANDROID_SDK_ROOT"):
        candidates.append(Path(os.environ["ANDROID_SDK_ROOT"]))
    temp = Path(os.environ.get("TEMP") or os.environ.get("TMP") or "/tmp")
    candidates.append(temp / "pfc-toolchain" / "android-sdk")
    candidates.append(Path.home() / "AppData" / "Local" / "Android" / "Sdk")
    for c in candidates:
        if (c / "platforms" / "android-34" / "android.jar").exists() and (c / "build-tools").exists():
            return c
    raise SystemExit("Android SDK (platform 34 + build-tools) not found. Set ANDROID_HOME.")


def pick_build_tools(sdk: Path) -> Path:
    dirs = sorted([p for p in (sdk / "build-tools").iterdir() if p.is_dir()], reverse=True)
    for d in dirs:
        if (d / "aapt2.exe").exists() or (d / "aapt2").exists():
            return d
    raise SystemExit("No build-tools with aapt2 found")


def java_escape(value: str) -> str:
    return json.dumps(value or "")


def read_tokens(args: argparse.Namespace) -> tuple[str, str, str, str]:
    hub = args.hub_url or DEFAULT_HUB
    token = args.token or os.environ.get("PFC_ANDROID_TOKEN", "")
    device_id = args.device_id or os.environ.get("PFC_ANDROID_DEVICE_ID", "")
    token_file = args.token_file or os.environ.get("PFC_TOKEN_FILE", "")
    if token_file and Path(token_file).exists():
        data = json.loads(Path(token_file).read_text(encoding="utf-8"))
        android = data.get("android") or {}
        token = token or android.get("device_token", "")
        device_id = device_id or android.get("device_id", "")
    return hub, token, device_id, token_file


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--token-file", default="")
    ap.add_argument("--token", default="")
    ap.add_argument("--device-id", default="")
    ap.add_argument("--hub-url", default=DEFAULT_HUB)
    ap.add_argument("--version-name", default="0.2.0-demo")
    ap.add_argument("--version-code", type=int, default=2)
    ap.add_argument("--output", default=str(REPO / "release" / "PFC-Android-0.2.0-demo.apk"))
    ap.add_argument("--keystore", default="")
    args = ap.parse_args()

    hub, token, device_id, _ = read_tokens(args)
    java_home = find_java_home()
    sdk = find_sdk()
    build_tools = pick_build_tools(sdk)
    android_jar = sdk / "platforms" / "android-34" / "android.jar"
    android_bin = sdk / "platform-tools"
    env = os.environ.copy()
    env["JAVA_HOME"] = str(java_home)
    env["ANDROID_HOME"] = str(sdk)
    path_parts = [str(java_home / "bin"), str(build_tools), str(android_bin)]
    env["PATH"] = os.pathsep.join(path_parts + [env.get("PATH", "")])
    os.environ.update(env)

    log(f"JDK: {java_home}")
    log(f"SDK: {sdk}")
    log(f"build-tools: {build_tools}")
    log(f"pre-provisioned token: {'yes' if token else 'no'}; device_id: {device_id or '-'}")

    # aapt2 on Windows cannot reliably open non-ASCII paths, so stage sources in an ASCII temp dir.
    stage = Path(tempfile.gettempdir()) / "pfc-android-build"
    if stage.exists():
        shutil.rmtree(stage)
    shutil.copytree(ROOT / "res", stage / "res")
    shutil.copytree(ROOT / "src", stage / "src")
    shutil.copy2(ROOT / "AndroidManifest.xml", stage / "AndroidManifest.xml")

    bdir = stage / "build"
    (bdir / "gen_src" / "cn" / "siliconnomad" / "pfc").mkdir(parents=True)
    (bdir / "gen_r").mkdir(parents=True)
    (bdir / "classes").mkdir(parents=True)
    (bdir / "dex").mkdir(parents=True)

    # Build-time defaults (token is never committed; generated only into build/).
    defaults = (
        "package cn.siliconnomad.pfc;\n"
        "final class BuildDefaults {\n"
        f"    static final String HUB_URL = {java_escape(hub)};\n"
        f"    static final String TOKEN = {java_escape(token)};\n"
        f"    static final String DEVICE_ID = {java_escape(device_id)};\n"
        "}\n"
    )
    (bdir / "gen_src" / "cn" / "siliconnomad" / "pfc" / "BuildDefaults.java").write_text(defaults, encoding="utf-8")

    aapt2 = build_tools / ("aapt2.exe" if os.name == "nt" else "aapt2")
    d8 = build_tools / "d8.bat"
    zipalign = build_tools / ("zipalign.exe" if os.name == "nt" else "zipalign")
    apksigner = build_tools / "apksigner.bat"
    keytool = java_home / "bin" / ("keytool.exe" if os.name == "nt" else "keytool")
    javac = java_home / "bin" / ("javac.exe" if os.name == "nt" else "javac")

    # 1) Resources
    run([aapt2, "compile", "--dir", "res", "-o", "build/res.zip"], cwd=stage, check=True)
    run([
        aapt2, "link",
        "-o", "build/base-unsigned.apk",
        "-I", android_jar,
        "--manifest", "AndroidManifest.xml",
        "--java", "build/gen_r",
        "--min-sdk-version", "26",
        "--target-sdk-version", "34",
        "--version-code", str(args.version_code),
        "--version-name", args.version_name,
        "--auto-add-overlay",
        "build/res.zip",
    ], cwd=stage, check=True)

    # 2) Java
    sources = sorted((stage / "src").rglob("*.java")) + sorted((bdir / "gen_src").rglob("*.java")) + sorted((bdir / "gen_r").rglob("*.java"))
    argfile = bdir / "sources.txt"
    argfile.write_text("\n".join(f'"{p.as_posix()}"' for p in sources), encoding="utf-8")
    run([
        javac, "-encoding", "UTF-8", "-source", "8", "-target", "8", "-Xlint:-options",
        "-classpath", android_jar, "-d", bdir / "classes", f"@{argfile}",
    ], check=True)

    # 3) Dex
    class_files = sorted((bdir / "classes").rglob("*.class"))
    run([
        d8, "--release", "--min-api", "26", "--lib", android_jar,
        "--output", bdir / "dex",
    ] + [str(p) for p in class_files], check=True)

    # 4) Package classes.dex into APK
    with zipfile.ZipFile(bdir / "base-unsigned.apk", "a", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.write(bdir / "dex" / "classes.dex", "classes.dex")
    shutil.copy2(bdir / "base-unsigned.apk", bdir / "unsigned-with-dex.apk")

    # 5) Align + sign
    run([zipalign, "-f", "4", "build/unsigned-with-dex.apk", "build/aligned.apk"], cwd=stage, check=True)
    keystore = Path(args.keystore) if args.keystore else Path.home() / ".android" / "pfc-release.jks"
    keystore.parent.mkdir(parents=True, exist_ok=True)
    key_pass = keystore_pass()
    if not keystore.exists():
        log("generating local signing keystore")
        run([
            keytool, "-genkeypair", "-keystore", keystore, "-alias", KEY_ALIAS,
            "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000",
            "-storepass", key_pass, "-keypass", key_pass,
            "-dname", "CN=PFC, OU=Personal, O=SiliconNomad, L=Shenzhen, C=CN",
        ], check=True)
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    signed_tmp = stage / "signed.apk"
    run([
        apksigner, "sign", "--ks", keystore, "--ks-key-alias", KEY_ALIAS,
        "--ks-pass", f"pass:{key_pass}", "--key-pass", f"pass:{key_pass}",
        "--out", signed_tmp, bdir / "aligned.apk",
    ], check=True)
    shutil.copy2(signed_tmp, output)
    verify = run([apksigner, "verify", "--verbose", "--print-certs", output], check=True, capture=True)
    log(verify.stdout.strip().splitlines()[-1] if verify.stdout.strip() else "verified")
    log(f"APK: {output} ({output.stat().st_size:,} bytes)")
    badging = run([aapt2, "dump", "badging", output], check=False, capture=True)
    for line in badging.stdout.splitlines()[:3]:
        log(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())