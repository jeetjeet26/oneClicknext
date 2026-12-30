#!/usr/bin/env python3
"""OneClick isolated local real-data sandbox harness (INERT DRAFT, fail-closed).

Pure Python 3.11+ standard library. Prepares, preflights and tears down a
workdir for the `p11-realdata-isolated` local Supabase project described in
docs/release-pipeline/real_data_extract_policy.json:

  build_isolated_config       derive an isolated supabase/config.toml from the
                              committed one (8 non-overlapping ports; seed,
                              pooler and edge runtime disabled; auth site/redirect
                              on http://127.0.0.1:3100; every env(...) reference
                              stripped)
  prepare_isolated_workdir    create a 0700 workdir as a DIRECT CHILD of a trusted
                              sandbox_root (outside the repo, never /, $HOME,
                              /tmp, /var) with the isolated config, committed
                              migrations (never seed.sql), a 0600
                              .env.local.realdata holding EXACTLY 6 keys
                              (loopback URLs + delivery holds) and a 0600
                              sandbox-manifest.json with a <= 7 day TTL
  run_preflight               FileVault (boot volume only; /Volumes refused),
                              descriptor-relative no-follow ownership + mode
                              checks, exact env allowlist, libpq env overrides,
                              recomputed config + migration digests, manifest
                              schema + TTL, optional approval
  teardown_isolated_workdir   identity-verified (strict env + full config check),
                              descriptor-relative no-follow removal: the verified
                              workdir fd stays open, the entry is re-verified by
                              (st_dev, st_ino), renamed to a private quarantine
                              name, re-verified, emptied through the open fd and
                              rmdir'ed. A durable receipt journal is reserved
                              (O_EXCL) BEFORE anything is stopped or deleted and
                              every later update is an atomic temp + os.replace;
                              the final receipt has exactly the 11 policy fields
  recover_partial_teardown    finish a teardown_failed_partial (or interrupted,
                              already-quarantined) journal with strict identity
                              checks (CLI: recover-teardown)

This module never starts Docker, never connects to a database, never copies
data and never prints env values. The only subprocesses it can run are
`fdesetup status` (preflight, injectable) and, only when explicitly requested,
`supabase stop --project-id p11-realdata-isolated --no-backup` (teardown,
injectable). Neither runs in the unit tests.

Exit codes: 0 ok, 1 invalid input / check failed.
"""
import argparse
import copy
from datetime import datetime, timedelta, timezone
import getpass
import hashlib
import json
import os
import re
import secrets
import stat
import subprocess
import sys
import tomllib
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import realdata_extract as rx  # noqa: E402
from realdata_extract import ValidationError  # noqa: E402

EXIT_OK = 0
EXIT_INVALID = 1

CANONICAL_REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_SANDBOX_ROOT = Path.home() / ".local" / "share" / "p11-realdata-sandboxes"
FORBIDDEN_EXACT_DIRS = ("/", "/tmp", "/private/tmp", "/var", "/private/var")
PROJECT_ID = rx.EXPECTED_TARGET_PROJECT_ID
ENV_FILE = ".env.local.realdata"
MANIFEST = "sandbox-manifest.json"
CONFIG_REL = Path("supabase") / "config.toml"
MIGRATIONS_REL = Path("supabase") / "migrations"
REPO_CONFIG_REL = Path("p11-platform") / "supabase" / "config.toml"
REPO_MIGRATIONS_REL = Path("p11-platform") / "supabase" / "migrations"
PAUSE_KEYS = ("OUTBOUND_DELIVERY_PAUSED", "WORKFLOW_DELIVERY_PAUSED")
ENV_ALLOWED_KEYS = ("SUPABASE_PROJECT_ID", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL", "DATABASE_URL",
                    "OUTBOUND_DELIVERY_PAUSED", "WORKFLOW_DELIVERY_PAUSED")
STOP_ARGV = ("supabase", "stop", "--project-id", PROJECT_ID, "--no-backup")
DOCKER_VOLUMES = ("db", "storage", "analytics", "config", "edge_runtime", "inbucket")
ISOLATED_SITE_URL = "http://127.0.0.1:3100"
SANDBOX_FORMAT_VERSION = 1
MANIFEST_KEYS = frozenset({
    "sandbox_format_version", "inert_draft", "project_id", "workdir_realpath", "approval_id", "created_at",
    "expires_at", "ttl_days", "migrations_count", "migrations_sha256", "policy_sha256", "policy_sha256_basis",
    "config_sha256", "env_file",
})
WORKDIR_NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._\-]{0,127}")
O_DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
O_READ = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK

FORBIDDEN_ENV_KEY_RE = re.compile(
    r"(?i)(OPENAI|ANTHROPIC|TELNYX|RESEND|TWILIO|SENDGRID|MAILGUN|POSTMARK|STRIPE|GOOGLE|GA4|GADS|META_|"
    r"FACEBOOK|FB_|INSTAGRAM|LINKEDIN|TIKTOK|SLACK|HUBSPOT|SALESFORCE|YARDI|ENTRATA|REALPAGE|WORDPRESS|WP_|"
    r"AWS|S3_|GCP|AZURE|VERCEL|RENDER|SERVICE_ROLE|ANON_KEY|SECRET|TOKEN|API_?KEY|PASSWORD|PASSWD|"
    r"PRIVATE_KEY|CREDENTIAL|WEBHOOK|ACCESS_KEY|SMTP|JWT|SIGNING|SALT|DSN)")
FORBIDDEN_ENV_VALUE_RES = rx.CREDENTIAL_RES + (
    re.compile(r"://[^/\s:@]+:[^/\s@]+@"),  # URL with embedded password
)
# Strict generated-file grammar: KEY=VALUE with no quotes, whitespace, inline #, $, backticks or backslashes.
ENV_LINE_RE = re.compile(r"([A-Z][A-Z0-9_]*)=([^\s'\"`$#\\]+)")
ENV_LOOSE_RE = re.compile(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)")


# --------------------------------------------------------------------------- config

def _port_paths(policy):
    tgt = (policy.get("isolated_local_target") or {})
    defaults, overrides = tgt.get("default_ports") or {}, tgt.get("port_overrides") or {}
    if set(defaults) != set(overrides) or len(overrides) != 8:
        raise ValidationError("policy must define the same 8 default_ports and port_overrides keys")
    for k in overrides:
        if not rx._is_int(defaults[k]) or not rx._is_int(overrides[k]):
            raise ValidationError(f"policy port {k} must be an int")
    return defaults, overrides


def _get(d, dotted):
    cur = d
    for part in dotted.split("."):
        if not isinstance(cur, dict) or part not in cur:
            raise KeyError(dotted)
        cur = cur[part]
    return cur


def _set(d, dotted, value):
    parts = dotted.split(".")
    cur = d
    for part in parts[:-1]:
        cur = cur.setdefault(part, {})
        if not isinstance(cur, dict):
            raise ValidationError(f"config path {dotted} is not a table")
    cur[parts[-1]] = value


def _all_ports(d, prefix=""):
    out = {}
    for k, v in d.items():
        path = f"{prefix}{k}"
        if isinstance(v, dict):
            out.update(_all_ports(v, path + "."))
        elif (k == "port" or k.endswith("_port")) and rx._is_int(v):
            out[path] = v
    return out


def _strip_env_refs(obj):
    """Recursively replace every string holding an env(...) reference with "" (never forwarded)."""
    if isinstance(obj, dict):
        return {k: _strip_env_refs(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_strip_env_refs(v) for v in obj]
    if isinstance(obj, str) and "env(" in obj:
        return ""
    return obj


def _env_ref_paths(obj, prefix=""):
    out = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            out.extend(_env_ref_paths(v, f"{prefix}{k}."))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            out.extend(_env_ref_paths(v, f"{prefix}{i}."))
    elif isinstance(obj, str) and "env(" in obj:
        out.append(prefix.rstrip("."))
    return out


_BARE_KEY = re.compile(r"[A-Za-z0-9_\-]+")


def _toml_key(k):
    return k if _BARE_KEY.fullmatch(k) else json.dumps(k)


def _toml_value(v):
    if isinstance(v, bool):
        return "true" if v else "false"
    if rx._is_int(v):
        return str(v)
    if isinstance(v, float):
        return repr(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=True)
    if isinstance(v, list):
        if any(isinstance(x, (dict, list)) for x in v):
            raise ValidationError("nested arrays / arrays of tables are not supported in the isolated config")
        return "[" + ", ".join(_toml_value(x) for x in v) + "]"
    raise ValidationError(f"unsupported TOML value type {type(v).__name__}")


def dumps_toml(d):
    lines = []

    def emit(table, path):
        scalars = [(k, v) for k, v in table.items() if not isinstance(v, dict)]
        subs = [(k, v) for k, v in table.items() if isinstance(v, dict)]
        if path and (scalars or not subs):
            lines.append("")
            lines.append("[" + ".".join(_toml_key(p) for p in path) + "]")
        for k, v in scalars:
            lines.append(f"{_toml_key(k)} = {_toml_value(v)}")
        for k, v in subs:
            emit(v, path + [k])

    emit(d, [])
    return "\n".join(lines).lstrip("\n") + "\n"


def build_isolated_config(base_config_text, policy):
    """Return isolated config.toml text. Raises ValidationError on any overlap/mismatch."""
    policy, _ = rx._policy_and_bytes(policy)
    try:
        base = tomllib.loads(base_config_text)
    except tomllib.TOMLDecodeError as exc:
        raise ValidationError(f"base config.toml is not valid TOML: {exc}") from None
    defaults, overrides = _port_paths(policy)
    errs = []
    for k, v in defaults.items():
        try:
            actual = _get(base, k)
        except KeyError:
            errs.append(f"base config is missing {k}")
            continue
        if actual != v:
            errs.append(f"base config {k} = {actual} differs from policy default_ports {v}")
    unmapped = sorted(set(_all_ports(base)) - set(overrides))
    if unmapped:
        errs.append(f"base config has ports not covered by policy port_overrides: {', '.join(unmapped)}")
    if errs:
        raise ValidationError(errs)
    cfg = _strip_env_refs(copy.deepcopy(base))
    cfg["project_id"] = PROJECT_ID
    for k, v in overrides.items():
        _set(cfg, k, v)
    required = (policy.get("isolated_local_target") or {}).get("required_config_overrides") or {}
    must = {"db.seed.enabled": False, "db.pooler.enabled": False, "edge_runtime.enabled": False}
    for k, v in {**required, **must}.items():
        _set(cfg, k, v)
    _set(cfg, "db.seed.sql_paths", [])
    _set(cfg, "auth.site_url", ISOLATED_SITE_URL)
    _set(cfg, "auth.additional_redirect_urls", [ISOLATED_SITE_URL])
    text = ("# GENERATED by realdata_sandbox.py for the isolated local project " + PROJECT_ID + ".\n"
            "# Derived read-only from p11-platform/supabase/config.toml; do not point at any remote.\n"
            "# Every env(...) reference is stripped; auth redirects stay on " + ISOLATED_SITE_URL + ".\n" +
            dumps_toml(cfg))
    check_isolated_config(text, policy, base_ports=set(defaults.values()))
    return text


def check_isolated_config(text, policy, base_ports=None):
    policy, _ = rx._policy_and_bytes(policy)
    defaults, overrides = _port_paths(policy)
    base_ports = set(defaults.values()) if base_ports is None else base_ports
    try:
        cfg = tomllib.loads(text)
    except tomllib.TOMLDecodeError as exc:
        raise ValidationError(f"isolated config.toml is not valid TOML: {exc}") from None
    errs = []
    if cfg.get("project_id") != PROJECT_ID:
        errs.append("isolated config project_id must be p11-realdata-isolated")
    ports = []
    for k, v in overrides.items():
        try:
            actual = _get(cfg, k)
        except KeyError:
            errs.append(f"isolated config missing {k}")
            continue
        if actual != v:
            errs.append(f"isolated config {k} must be {v}")
        ports.append(actual)
    all_ports = _all_ports(cfg)
    if set(all_ports) - set(overrides):
        errs.append("isolated config has unmapped ports")
    if len(set(ports)) != len(ports):
        errs.append("duplicate isolated ports")
    if set(all_ports.values()) & set(base_ports):
        errs.append("isolated ports overlap the default local stack ports")
    for k in ("db.seed.enabled", "db.pooler.enabled", "edge_runtime.enabled"):
        try:
            if _get(cfg, k) is not False:
                errs.append(f"isolated config {k} must be false")
        except KeyError:
            errs.append(f"isolated config missing {k}")
    try:
        if any("seed" in str(p) for p in _get(cfg, "db.seed.sql_paths")):
            errs.append("isolated config must not reference seed.sql")
    except KeyError:
        pass
    refs = _env_ref_paths(cfg)
    if refs:
        errs.append(f"isolated config must contain zero env(...) references (found at {', '.join(refs)})")
    auth = cfg.get("auth") if isinstance(cfg.get("auth"), dict) else {}
    site, redirects = auth.get("site_url"), auth.get("additional_redirect_urls")
    if site != ISOLATED_SITE_URL or redirects != [ISOLATED_SITE_URL]:
        errs.append(f"isolated config auth.site_url / additional_redirect_urls must be exactly {ISOLATED_SITE_URL}")
    if ":3000" in json.dumps([site, redirects]):
        errs.append("isolated config auth URLs must not use port 3000 (the default app port)")
    if errs:
        raise ValidationError(errs)
    return cfg


# --------------------------------------------------------------------------- path safety

def _abs(p):
    return Path(os.path.abspath(os.fspath(p)))


def _assert_no_symlink_components(path, what="workdir"):
    cur = Path(path.anchor)
    for part in path.parts[1:]:
        cur = cur / part
        if os.path.islink(cur):
            raise ValidationError(f"{what} path contains a symlink component; refusing")


def _forbidden_dirs():
    out = set(FORBIDDEN_EXACT_DIRS)
    for d in list(FORBIDDEN_EXACT_DIRS) + [str(Path.home())]:
        out.add(d)
        out.add(os.path.realpath(d))
    return out


def _repo_roots(repo_root):
    roots = {CANONICAL_REPO_ROOT, Path(os.path.realpath(CANONICAL_REPO_ROOT))}
    if repo_root is not None:
        roots |= {_abs(repo_root), Path(os.path.realpath(repo_root))}
    return roots


def _cf_parts(p):
    """Casefolded lexical path components (macOS APFS / HFS+ are case-insensitive by default)."""
    return tuple(part.casefold() for part in Path(p).parts)


def _ident_of(p):
    """(st_dev, st_ino) of an existing path (following symlinks), else None."""
    try:
        st = os.stat(p)
    except (OSError, ValueError):
        return None
    return (st.st_dev, st.st_ino)


def _existing_chain(p):
    """Identities of p and every existing ancestor of p (nearest first)."""
    out = []
    for q in (p, *p.parents):
        ident = _ident_of(q)
        if ident is not None:
            out.append(ident)
    return out


def _permitted_devices():
    """FileVault covers the boot volume only: the root and the home (APFS Data) volume devices."""
    devs = set()
    for p in ("/", str(Path.home())):
        try:
            devs.add(os.stat(p).st_dev)
        except OSError:
            pass
    return devs


def _nearest_existing(p):
    for q in (p, *p.parents):
        try:
            return q, os.stat(q)
        except (OSError, ValueError):
            continue
    return None, None


def _assert_safe_location(path, repo_root, what):
    p = _abs(path)
    forbidden = _forbidden_dirs()
    forbidden_cf = {_cf_parts(d) for d in forbidden}
    forbidden_ids = {i for i in (_ident_of(d) for d in forbidden) if i is not None}
    repos = _repo_roots(repo_root)
    repo_cf = {_cf_parts(r) for r in repos}
    repo_ids = {i for i in (_ident_of(r) for r in repos) if i is not None}
    repo_chain_ids = {i for r in repos for i in _existing_chain(Path(r))}
    volumes_id = _ident_of("/Volumes")
    outside_msg = f"{what} must be outside the repository (and not an ancestor of it)"
    for cand in {p, Path(os.path.realpath(p))}:
        cf = _cf_parts(cand)
        # Lexical (casefolded): catches aliases like /Users/x/ONECLICK/... even before the leaf exists.
        if str(cand) in forbidden or cf in forbidden_cf:
            raise ValidationError(f"{what} must not be /, $HOME, /tmp, /private/tmp, /var or /private/var")
        for rcf in repo_cf:
            if cf[:len(rcf)] == rcf or rcf[:len(cf)] == cf:
                raise ValidationError(outside_msg)
        if cf[:2] == ("/", "volumes"):
            raise ValidationError(f"{what} resolves under /Volumes/ (FileVault covers the boot volume only); refusing")
        # Filesystem identity: every existing ancestor of cand vs the repo roots / /Volumes, and cand itself vs
        # the forbidden exact roots and every ancestor of the repo roots (both directions).
        chain = _existing_chain(cand)
        cand_id = _ident_of(cand)
        if cand_id is not None and cand_id in forbidden_ids:
            raise ValidationError(f"{what} must not be /, $HOME, /tmp, /private/tmp, /var or /private/var")
        if set(chain) & repo_ids or (cand_id is not None and cand_id in repo_chain_ids):
            raise ValidationError(outside_msg)
        if volumes_id is not None and volumes_id in chain:
            raise ValidationError(f"{what} resolves under /Volumes/ (FileVault covers the boot volume only); refusing")
        _, st = _nearest_existing(cand)
        if st is None or st.st_dev not in _permitted_devices():
            raise ValidationError(f"{what} is not on the FileVault boot volume (root / home device); refusing")


def _assert_outside_repo(workdir, repo_root):
    _assert_safe_location(workdir, repo_root, "workdir")


def resolve_sandbox_paths(workdir, sandbox_root, repo_root):
    """Validate the trusted sandbox_root and its DIRECT child workdir. Returns (wd, sr)."""
    if sandbox_root is None:
        raise ValidationError("a trusted sandbox_root is required")
    sr, wd = _abs(sandbox_root), _abs(workdir)
    _assert_no_symlink_components(sr, "sandbox_root")
    _assert_no_symlink_components(wd, "workdir")
    _assert_safe_location(sr, repo_root, "sandbox_root")
    _assert_safe_location(wd, repo_root, "workdir")
    if wd.parent != sr:
        raise ValidationError("workdir must be a direct child of sandbox_root")
    if not WORKDIR_NAME_RE.fullmatch(wd.name):
        raise ValidationError("workdir name must match [A-Za-z0-9][A-Za-z0-9._-]{0,127}")
    if Path(os.path.realpath(wd)) != wd or Path(os.path.realpath(sr)) != sr:
        raise ValidationError("workdir / sandbox_root must already be fully resolved paths")
    return wd, sr


def _fd_check(fd, kind, mode, what):
    st = os.fstat(fd)
    if kind == "dir" and not stat.S_ISDIR(st.st_mode):
        raise ValidationError(f"{what} is not a directory")
    if kind == "file" and not stat.S_ISREG(st.st_mode):
        raise ValidationError(f"{what} is not a regular file")
    if st.st_uid != os.getuid():
        raise ValidationError(f"{what} is not owned by the current user")
    if mode is not None and stat.S_IMODE(st.st_mode) != mode:
        raise ValidationError(f"{what} must be mode {mode:04o}")
    return st


def _open_sandbox_root(sr):
    try:
        fd = os.open(sr, O_DIR)
    except FileNotFoundError:
        raise ValidationError("sandbox_root does not exist") from None
    except OSError:
        raise ValidationError("sandbox_root is not an openable no-follow directory") from None
    try:
        st = _fd_check(fd, "dir", None, "sandbox_root")
        if stat.S_IMODE(st.st_mode) & 0o022:
            raise ValidationError("sandbox_root must not be group/other writable")
        if st.st_dev not in _permitted_devices():
            raise ValidationError("sandbox_root is not on the FileVault boot volume (root / home device); refusing")
    except BaseException:
        os.close(fd)
        raise
    return fd


def _open_dir_at(dfd, name, mode, what):
    try:
        fd = os.open(name, O_DIR, dir_fd=dfd)
    except FileNotFoundError:
        raise ValidationError(f"{what} missing") from None
    except OSError:
        raise ValidationError(f"{what} is a symlink or not a directory; refusing") from None
    try:
        _fd_check(fd, "dir", mode, what)
    except BaseException:
        os.close(fd)
        raise
    return fd


def _read_at(dfd, name, mode, what):
    try:
        fd = os.open(name, O_READ, dir_fd=dfd)
    except FileNotFoundError:
        raise ValidationError(f"{what} missing") from None
    except OSError:
        raise ValidationError(f"{what} is a symlink or unreadable; refusing") from None
    try:
        _fd_check(fd, "file", mode, what)
        chunks = []
        while True:
            b = os.read(fd, 1 << 20)
            if not b:
                break
            chunks.append(b)
        return b"".join(chunks)
    finally:
        os.close(fd)


def _write_new_at(dfd, name, data, mode=0o600):
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, mode, dir_fd=dfd)
    try:
        os.fchmod(fd, mode)
        payload = data if isinstance(data, bytes) else data.encode("utf-8")
        view = memoryview(payload)
        while view:
            n = os.write(fd, view)
            view = view[n:]
        os.fsync(fd)
    finally:
        os.close(fd)


def _write_new(path, data, mode=0o600):
    parent = _abs(path).parent
    dfd = os.open(parent, O_DIR)
    try:
        _write_new_at(dfd, _abs(path).name, data, mode)
    finally:
        os.close(dfd)


def _list_migrations(src):
    if os.path.islink(src) or not src.is_dir():
        raise ValidationError("committed migrations directory missing or a symlink")
    out = []
    for entry in sorted(os.scandir(src), key=lambda e: e.name):
        if not entry.name.endswith(".sql") or entry.name == "seed.sql":
            continue
        if entry.is_symlink():
            raise ValidationError(f"migration {entry.name} is a symlink; refusing")
        if not entry.is_file(follow_symlinks=False):
            continue
        out.append(Path(entry.path))
    if not out:
        raise ValidationError("no committed migrations found")
    return out


def _digest_pairs(pairs):
    h = hashlib.sha256()
    for name, data in sorted(pairs):
        h.update(name.encode() + b"\0" + hashlib.sha256(data).hexdigest().encode() + b"\n")
    return h.hexdigest()


def migrations_digest(files):
    return _digest_pairs([(f.name, f.read_bytes()) for f in files])


def _trusted_repo_inputs(repo_root, policy):
    """Read the committed config + migrations from the trusted repo root (no symlinks)."""
    repo = _abs(repo_root if repo_root is not None else CANONICAL_REPO_ROOT)
    _assert_no_symlink_components(repo, "repo_root")
    cfg_path = repo / REPO_CONFIG_REL
    _assert_no_symlink_components(cfg_path, "committed config.toml")
    st = os.lstat(cfg_path) if os.path.lexists(cfg_path) else None
    if st is None or not stat.S_ISREG(st.st_mode):
        raise ValidationError("committed config.toml missing or not a regular file")
    config_text = build_isolated_config(cfg_path.read_text(encoding="utf-8"), policy)
    _assert_no_symlink_components(repo / REPO_MIGRATIONS_REL, "committed migrations")
    files = _list_migrations(repo / REPO_MIGRATIONS_REL)
    pairs = {f.name: f.read_bytes() for f in files}
    return config_text, pairs


def env_file_text(policy):
    _, overrides = _port_paths(policy)
    api, db = overrides["api.port"], overrides["db.port"]
    sinks = policy.get("sinks") or {}
    for k in PAUSE_KEYS:
        if sinks.get(k) != "true":
            raise ValidationError(f"policy sinks.{k} must be 'true'")
    return "\n".join([
        f"# Generated for {PROJECT_ID}: exactly 6 keys, loopback-only, delivery paused, zero provider credentials.",
        f"SUPABASE_PROJECT_ID={PROJECT_ID}",
        f"NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:{api}",
        f"SUPABASE_URL=http://127.0.0.1:{api}",
        f"DATABASE_URL=postgresql://postgres@127.0.0.1:{db}/postgres",
        "OUTBOUND_DELIVERY_PAUSED=true",
        "WORKFLOW_DELIVERY_PAUSED=true",
        "",
    ])


# --------------------------------------------------------------------------- env file

def parse_env_file(text):
    """Strict generated-file grammar: blank lines, full-line `#` comments, or KEY=VALUE only.

    Returns (entries, errors). Lines that violate the grammar are still loosely parsed into entries so
    every semantic problem (e.g. ' FALSE ') is reported too; values are never included in errors."""
    entries, errs = [], []
    if "\r" in text:
        errs.append("env file must use \\n line endings (CR refused)")
    for n, raw in enumerate(text.split("\n"), 1):
        if raw == "" or raw.startswith("#"):
            continue
        m = ENV_LINE_RE.fullmatch(raw)
        if m:
            entries.append((m.group(1), m.group(2)))
            continue
        if raw.lstrip().startswith("export "):
            errs.append(f"env line {n}: `export ` prefix refused")
        else:
            errs.append(f"env line {n} is not strict KEY=VALUE (whitespace, quotes, inline #, $, backticks and "
                        f"backslashes are refused)")
        lm = ENV_LOOSE_RE.fullmatch(raw)
        if lm:
            entries.append((lm.group(1), lm.group(2).strip().strip("\"'")))
    return entries, errs


def _check_loopback_http(value, api_port):
    if rx._has_control(value) or any(ch in value for ch in "%\\@?#"):
        return False
    parts = urlsplit(value)
    if parts.scheme != "http" or parts.query or parts.fragment or parts.path not in ("", "/"):
        return False
    host, sep, port = parts.netloc.rpartition(":")
    return bool(sep) and host in rx.ALLOWED_TARGET_HOSTS and port.isascii() and port.isdigit() and \
        int(port) == api_port


def validate_env_entries(entries, policy):
    policy, _ = rx._policy_and_bytes(policy)
    errs = []
    keys = [k for k, _ in entries]
    dups = sorted({k for k in keys if keys.count(k) > 1})
    if dups:
        errs.append(f"{ENV_FILE} has duplicate keys: {', '.join(dups)}")
    env = dict(entries)
    missing = [k for k in ENV_ALLOWED_KEYS if k not in env]
    extra = sorted(set(env) - set(ENV_ALLOWED_KEYS))
    for k in missing:
        if k in PAUSE_KEYS:
            errs.append(f"{k} must be set to true (unset is refused)")
        else:
            errs.append(f"{ENV_FILE} is missing required key {k}")
    for k in extra:
        if FORBIDDEN_ENV_KEY_RE.search(k):
            errs.append(f"{ENV_FILE} contains forbidden provider/credential key {k} (value not shown)")
        else:
            errs.append(f"{ENV_FILE} key {k} is outside the exact 6-key allowlist (value not shown)")
    for k, v in entries:
        if any(r.search(v) for r in FORBIDDEN_ENV_VALUE_RES):
            errs.append(f"{ENV_FILE} key {k} holds a credential-like value (value not shown)")
    for k in PAUSE_KEYS:
        if k in env:
            if env[k].strip().lower() == "false":
                errs.append(f"{k} normalizes to 'false' and would ENABLE delivery; refused")
            elif env[k] != "true":
                errs.append(f"{k} must be exactly 'true'")
    _, overrides = _port_paths(policy)
    if "SUPABASE_PROJECT_ID" in env and env["SUPABASE_PROJECT_ID"] != PROJECT_ID:
        errs.append(f"SUPABASE_PROJECT_ID must be {PROJECT_ID}")
    for k in ("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"):
        if k in env and not _check_loopback_http(env[k], overrides["api.port"]):
            errs.append(f"{k} must be http://127.0.0.1 or http://localhost on the isolated api.port "
                        f"{overrides['api.port']} with no userinfo, path, query or fragment (value not shown)")
    if "DATABASE_URL" in env:
        try:
            rx.assert_isolated_local_target_dsn(env["DATABASE_URL"], policy, check_env=False)
        except ValidationError as exc:
            errs.extend(f"DATABASE_URL: {e}" for e in exc.errors)
    try:
        rx.assert_no_libpq_env_overrides(env)
    except ValidationError as exc:
        errs.extend(f"{ENV_FILE}: {e}" for e in exc.errors)
    return errs


def check_env_file_text(text, policy):
    """Full env-file check of already strictly-decoded text: strict grammar, zero duplicate keys, the exact
    6-key allowlist, SUPABASE_PROJECT_ID == PROJECT_ID, loopback URLs, isolated DSN, both pause flags 'true'
    and zero libpq overrides. Returns the list of errors (values never included)."""
    if not isinstance(text, str):
        return [f"{ENV_FILE} must be decoded text"]
    entries, errs = parse_env_file(text)
    return errs + validate_env_entries(entries, policy)


def _env_errors_from_bytes(data, policy):
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        return [f"{ENV_FILE} is not valid UTF-8"], []
    entries, _ = parse_env_file(text)
    return check_env_file_text(text, policy), entries


def check_env_file(path, policy):
    p = _abs(path)
    _assert_no_symlink_components(p.parent, ENV_FILE)
    dfd = os.open(p.parent, O_DIR)
    try:
        data = _read_at(dfd, p.name, 0o600, ENV_FILE)
    finally:
        os.close(dfd)
    errs, _ = _env_errors_from_bytes(data, policy)
    return errs


def sanitized_sandbox_env(env_file_path, policy):
    """Return ONLY the validated 6-key environment for the sandbox (never inherits host secrets)."""
    p = _abs(env_file_path)
    _assert_no_symlink_components(p.parent, ENV_FILE)
    dfd = os.open(p.parent, O_DIR)
    try:
        data = _read_at(dfd, p.name, 0o600, ENV_FILE)
    finally:
        os.close(dfd)
    errs, entries = _env_errors_from_bytes(data, policy)
    if errs:
        raise ValidationError(errs)
    env = dict(entries)
    return {k: env[k] for k in ENV_ALLOWED_KEYS}


# --------------------------------------------------------------------------- manifest

def validate_manifest(m, wd, max_ttl, now=None, structural_only=False):
    """Full sandbox-manifest.json schema. structural_only skips the now-relative TTL checks (teardown)."""
    errs = []
    if not isinstance(m, dict):
        return [f"{MANIFEST} must be a JSON object"]
    if set(m) != MANIFEST_KEYS:
        errs.append(f"{MANIFEST} keys mismatch (missing {sorted(MANIFEST_KEYS - set(m))}, "
                    f"extra {sorted(set(m) - MANIFEST_KEYS)})")
    g = m.get
    if not (rx._is_int(g("sandbox_format_version")) and g("sandbox_format_version") == SANDBOX_FORMAT_VERSION):
        errs.append(f"{MANIFEST} sandbox_format_version must be {SANDBOX_FORMAT_VERSION}")
    if g("inert_draft") is not True:
        errs.append(f"{MANIFEST} inert_draft must be true")
    if g("project_id") != PROJECT_ID:
        errs.append(f"{MANIFEST} project_id must be {PROJECT_ID}")
    if g("workdir_realpath") != str(wd):
        errs.append(f"{MANIFEST} workdir_realpath does not match this workdir")
    if "approval_id" not in m or not (g("approval_id") is None or rx._strict_uuid(g("approval_id"))):
        errs.append(f"{MANIFEST} approval_id must be present and null or a canonical UUID")
    ttl = g("ttl_days")
    if not rx._is_int(ttl) or not 1 <= ttl <= max_ttl:
        errs.append(f"{MANIFEST} ttl_days must be an int in 1..{max_ttl}")
    if not rx._is_int(g("migrations_count")) or g("migrations_count") < 1:
        errs.append(f"{MANIFEST} migrations_count must be a positive int")
    for k in ("migrations_sha256", "policy_sha256", "config_sha256"):
        if not isinstance(g(k), str) or not rx.SHA256_RE.fullmatch(g(k)):
            errs.append(f"{MANIFEST} {k} must be 64 lowercase hex")
    if g("policy_sha256_basis") != "file_bytes":
        errs.append(f"{MANIFEST} policy_sha256_basis must be file_bytes")
    if g("env_file") != ENV_FILE:
        errs.append(f"{MANIFEST} env_file must be {ENV_FILE}")
    created, expires = rx._parse_aware(g("created_at")), rx._parse_aware(g("expires_at"))
    if created is None or expires is None:
        errs.append(f"{MANIFEST} created_at/expires_at must be timezone-aware")
        return errs
    if not expires > created:
        errs.append("sandbox expires_at must be after created_at")
    if expires > created + timedelta(days=max_ttl):
        errs.append(f"sandbox TTL must be within {max_ttl} days of created_at")
    if not structural_only:
        if created > now + timedelta(minutes=5):
            errs.append("sandbox created_at is in the future")
        if expires > now + timedelta(days=max_ttl):
            errs.append(f"sandbox expires_at is more than {max_ttl} days from now")
        if not now < expires:
            errs.append("sandbox TTL expired; tear down the workdir")
    return errs


def _max_ttl(policy):
    v = (policy.get("retention") or {}).get("max_ttl_days", rx.MAX_TTL_DAYS_HARD)
    return min(rx.MAX_TTL_DAYS_HARD, v if rx._is_int(v) else rx.MAX_TTL_DAYS_HARD)


# --------------------------------------------------------------------------- prepare

def prepare_isolated_workdir(workdir, repo_root, policy, approval_id=None, ttl_days=7, now=None, *,
                             sandbox_root=None):
    """Create the isolated workdir. Never overwrites, never copies seed.sql or data."""
    policy, policy_bytes = rx._policy_from_bytes(policy, None)
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValidationError("now must be timezone-aware")
    max_ttl = _max_ttl(policy)
    if not rx._is_int(ttl_days) or not 1 <= ttl_days <= max_ttl:
        raise ValidationError(f"ttl_days must be an int in 1..{max_ttl}")
    if approval_id is not None and not rx._strict_uuid(approval_id):
        raise ValidationError("approval_id must be a canonical UUID")
    wd, sr = resolve_sandbox_paths(workdir, sandbox_root, repo_root)
    config_text, migrations = _trusted_repo_inputs(repo_root, policy)
    env_text = env_file_text(policy)
    env_errs, _ = _env_errors_from_bytes(env_text.encode(), policy)
    if env_errs:
        raise ValidationError(env_errs)
    srfd = _open_sandbox_root(sr)
    try:
        try:
            os.stat(wd.name, dir_fd=srfd, follow_symlinks=False)
            raise ValidationError("workdir already exists; refusing to overwrite")
        except FileNotFoundError:
            pass
        os.mkdir(wd.name, 0o700, dir_fd=srfd)
        fds = []
        try:
            wdfd = _open_dir_at(srfd, wd.name, None, "workdir")
            fds.append(wdfd)
            os.fchmod(wdfd, 0o700)
            os.mkdir("supabase", 0o700, dir_fd=wdfd)
            supfd = _open_dir_at(wdfd, "supabase", None, "supabase/")
            fds.append(supfd)
            os.fchmod(supfd, 0o700)
            os.mkdir("migrations", 0o700, dir_fd=supfd)
            migfd = _open_dir_at(supfd, "migrations", None, "supabase/migrations")
            fds.append(migfd)
            os.fchmod(migfd, 0o700)
            _write_new_at(supfd, "config.toml", config_text)
            for name, data in sorted(migrations.items()):
                _write_new_at(migfd, name, data)
            _write_new_at(wdfd, ENV_FILE, env_text)
            manifest = {
                "sandbox_format_version": SANDBOX_FORMAT_VERSION,
                "inert_draft": True,
                "project_id": PROJECT_ID,
                "workdir_realpath": str(wd),
                "approval_id": approval_id,
                "created_at": now.astimezone(timezone.utc).isoformat(),
                "expires_at": (now + timedelta(days=ttl_days)).astimezone(timezone.utc).isoformat(),
                "ttl_days": ttl_days,
                "migrations_count": len(migrations),
                "migrations_sha256": _digest_pairs(migrations.items()),
                "policy_sha256": rx.policy_sha256(policy_bytes),
                "policy_sha256_basis": "file_bytes",
                "config_sha256": hashlib.sha256(config_text.encode()).hexdigest(),
                "env_file": ENV_FILE,
            }
            _write_new_at(wdfd, MANIFEST, json.dumps(manifest, indent=2, sort_keys=True) + "\n")
        except BaseException:
            for fd in reversed(fds):
                os.close(fd)
            fds = []
            _remove_tree_nofollow_fd(srfd, wd.name, [])
            raise
        finally:
            for fd in reversed(fds):
                os.close(fd)
    finally:
        os.close(srfd)
    return {"status": "prepared", "workdir": str(wd), "sandbox_root": str(sr), "manifest": manifest}


# --------------------------------------------------------------------------- preflight

def default_filevault_checker():
    try:
        proc = subprocess.run(["fdesetup", "status"], capture_output=True, text=True, timeout=10, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return proc.stdout if proc.returncode == 0 else None


def _read_manifest_fd(wdfd, wd):
    data = _read_at(wdfd, MANIFEST, 0o600, MANIFEST)
    return rx.loads_strict(data, MANIFEST)


def read_manifest(workdir):
    """Path-based structural read (used by tooling); preflight/teardown use descriptor-relative reads."""
    wd = _abs(workdir)
    _assert_no_symlink_components(wd)
    dfd = os.open(wd, O_DIR)
    try:
        data = _read_manifest_fd(dfd, wd)
    finally:
        os.close(dfd)
    if not isinstance(data, dict) or data.get("project_id") != PROJECT_ID:
        raise ValidationError(f"{MANIFEST} project_id must be {PROJECT_ID}")
    return data


def _authorization_status(summary):
    if summary is None:
        return "not_provided"
    return "authorized_verified" if summary.get("signature_verified") is True else "structurally_valid_unverified"


def run_preflight(workdir, repo_root, policy, approval_path=None, hmac_key=None, require_signature=False,
                  filevault_checker=None, now=None, *, sandbox_root=None, environ=None, allowed_approvers=None,
                  approver_keys=None):
    """Run every local preflight check. Returns a report or raises ValidationError (all failures)."""
    if approval_path is None and (require_signature or hmac_key is not None or approver_keys is not None):
        raise ValidationError("signature verification was requested but no approval_record was provided; "
                              "refusing (fail closed)")
    if not isinstance(policy, (bytes, bytearray)):
        raise ValidationError("run_preflight requires the raw policy bytes (dict-only calls are refused)")
    policy, policy_bytes = rx._policy_from_bytes(None, bytes(policy))
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        raise ValidationError("now must be timezone-aware")
    max_ttl = _max_ttl(policy)
    errs, checks = [], []
    try:
        rx.assert_no_libpq_env_overrides(os.environ if environ is None else environ)
    except ValidationError as exc:
        errs.extend(f"process environment: {e}" for e in exc.errors)
    checks.append("libpq_env")
    checker = filevault_checker or default_filevault_checker
    try:
        fv = checker()
    except Exception:  # noqa: BLE001 - fail closed on any checker failure
        fv = None
    if not isinstance(fv, str) or "FileVault is On" not in fv:
        errs.append("FileVault must be On (fdesetup status unavailable or not On)")
    checks.append("filevault")
    try:
        wd, sr = resolve_sandbox_paths(workdir, sandbox_root, repo_root)
        expected_config, trusted_migrations = _trusted_repo_inputs(repo_root, policy)
    except FileNotFoundError:
        raise ValidationError(errs + ["workdir missing"]) from None
    except ValidationError as exc:
        raise ValidationError(errs + exc.errors) from None
    fds = []
    manifest = None
    try:
        srfd = _open_sandbox_root(sr)
        fds.append(srfd)
        wdfd = _open_dir_at(srfd, wd.name, None, "workdir")
        fds.append(wdfd)
        try:
            _fd_check(wdfd, "dir", 0o700, "workdir")
        except ValidationError as exc:
            errs.extend(exc.errors)
        checks.append("workdir")
        try:
            env_data = _read_at(wdfd, ENV_FILE, 0o600, ENV_FILE)
            env_errs, _ = _env_errors_from_bytes(env_data, policy)
            errs.extend(env_errs)
        except ValidationError as exc:
            errs.extend(exc.errors)
        checks.append("env_file")
        try:
            supfd = _open_dir_at(wdfd, "supabase", 0o700, "supabase/")
            fds.append(supfd)
            try:
                os.stat("seed.sql", dir_fd=supfd, follow_symlinks=False)
                errs.append("seed.sql must not be present in the isolated workdir")
            except FileNotFoundError:
                pass
            cfg_bytes = _read_at(supfd, "config.toml", 0o600, "supabase/config.toml")
            try:
                check_isolated_config(cfg_bytes.decode("utf-8", errors="replace"), policy)
            except ValidationError as exc:
                errs.extend(exc.errors)
            if cfg_bytes != expected_config.encode():
                errs.append("supabase/config.toml does not match the config recomputed from the trusted repo + policy")
            checks.append("config")
            migfd = _open_dir_at(supfd, "migrations", 0o700, "supabase/migrations")
            fds.append(migfd)
            names = sorted(os.listdir(migfd))
            if "seed.sql" in names:
                errs.append("seed.sql must not be present in the isolated workdir")
            if set(names) != set(trusted_migrations):
                errs.append("workdir migrations filename set differs from the trusted repo migrations")
            wd_pairs = []
            for name in names:
                try:
                    data = _read_at(migfd, name, 0o600, f"migration {name}")
                except ValidationError as exc:
                    errs.extend(exc.errors)
                    continue
                wd_pairs.append((name, data))
                if name in trusted_migrations and data != trusted_migrations[name]:
                    errs.append(f"migration {name} bytes differ from the trusted repo migration")
            checks.append("migrations")
        except ValidationError as exc:
            errs.extend(exc.errors)
            cfg_bytes, wd_pairs = None, []
        try:
            manifest = _read_manifest_fd(wdfd, wd)
            errs.extend(validate_manifest(manifest, wd, max_ttl, now=now))
            if isinstance(manifest, dict):
                if manifest.get("policy_sha256") != rx.policy_sha256(policy_bytes):
                    errs.append(f"{MANIFEST} policy_sha256 does not match the exact policy bytes")
                if manifest.get("config_sha256") != hashlib.sha256(expected_config.encode()).hexdigest():
                    errs.append(f"{MANIFEST} config_sha256 does not match the recomputed isolated config")
                trusted_digest = _digest_pairs(trusted_migrations.items())
                if manifest.get("migrations_sha256") != trusted_digest or \
                        manifest.get("migrations_count") != len(trusted_migrations):
                    errs.append(f"{MANIFEST} migrations digest/count does not match the trusted repo migrations")
                if wd_pairs and _digest_pairs(wd_pairs) != trusted_digest:
                    errs.append("workdir migrations do not match the manifest digest")
        except ValidationError as exc:
            errs.extend(exc.errors)
            manifest = None
        checks.append("manifest")
    except ValidationError as exc:
        errs.extend(exc.errors)
    finally:
        for fd in reversed(fds):
            os.close(fd)
    approval_summary = None
    if approval_path is not None:
        try:
            record = rx.loads_strict(_read_regular_nofollow(approval_path, "approval_record"), "approval_record")
            approval_summary = rx.validate_approval_record(
                record, None, policy_bytes, now=now, hmac_key=hmac_key,
                require_signature_verification=require_signature, allowed_approvers=allowed_approvers,
                approver_keys=approver_keys)
            if manifest is None or not isinstance(manifest, dict) or \
                    manifest.get("approval_id") != record.get("approval_id"):
                errs.append("manifest approval_id does not match the approval_record")
            exp = rx._parse_aware(manifest.get("expires_at")) if isinstance(manifest, dict) else None
            if exp is None or exp > rx._parse_aware(record["expires_at"]):
                errs.append("sandbox TTL outlives the approval_record expires_at")
        except ValidationError as exc:
            errs.extend(exc.errors)
            approval_summary = None
        except OSError as exc:
            errs.append(f"approval unreadable: {type(exc).__name__}")
        checks.append("approval")
    if errs:
        raise ValidationError(errs)
    return {"status": "preflight_passed", "checks": checks, "approval": approval_summary,
            "authorization_status": _authorization_status(approval_summary),
            "filevault_covers_boot_volume_only": True,
            "sandbox_env_keys": list(ENV_ALLOWED_KEYS)}


def _read_regular_nofollow(path, what):
    p = _abs(path)
    _assert_no_symlink_components(p.parent, what)
    dfd = os.open(p.parent, O_DIR)
    try:
        fd = os.open(p.name, O_READ, dir_fd=dfd)
    except FileNotFoundError:
        raise ValidationError(f"{what} missing") from None
    except OSError:
        raise ValidationError(f"{what} is a symlink or unreadable; refusing") from None
    finally:
        os.close(dfd)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValidationError(f"{what} is not a regular file")
        with os.fdopen(fd, "rb") as fh:
            fd = None
            return fh.read()
    finally:
        if fd is not None:
            os.close(fd)


# --------------------------------------------------------------------------- teardown

class _IdentityMismatch(OSError):
    """A directory entry no longer refers to the verified inode (replacement race). Nothing is deleted."""


def _ident_st(st):
    return (st.st_dev, st.st_ino)


def _clear_dir_contents_fd(dfd, removed):
    """Descriptor-relative, no-follow removal of every entry INSIDE the already-open directory `dfd`.

    Each child directory is opened no-follow and its os.fstat (st_dev, st_ino) is bound to the no-follow
    os.stat of its name BEFORE recursing and again BEFORE os.rmdir; mount points are never crossed."""
    parent_dev = os.fstat(dfd).st_dev
    for name in sorted(os.listdir(dfd)):
        st = os.stat(name, dir_fd=dfd, follow_symlinks=False)
        if stat.S_ISDIR(st.st_mode):
            if st.st_dev != parent_dev:
                raise _IdentityMismatch("refusing to cross a mount point during teardown")
            cfd = os.open(name, O_DIR, dir_fd=dfd)
            try:
                cid = _ident_st(os.fstat(cfd))
                if cid != _ident_st(st):
                    raise _IdentityMismatch("child directory was replaced between stat and open")
                _clear_dir_contents_fd(cfd, removed)
            finally:
                os.close(cfd)
            if _ident_st(os.stat(name, dir_fd=dfd, follow_symlinks=False)) != cid:
                raise _IdentityMismatch("child directory was replaced before rmdir")
            os.rmdir(name, dir_fd=dfd)
        else:
            os.unlink(name, dir_fd=dfd)
        removed.append(name)
    return removed


def _remove_tree_nofollow_fd(parent_fd, name, removed):
    """Identity-bound, descriptor-relative, no-follow removal of parent_fd/name (prepare rollback)."""
    st = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    if stat.S_ISDIR(st.st_mode):
        fd = os.open(name, O_DIR, dir_fd=parent_fd)
        try:
            ident = _ident_st(os.fstat(fd))
            if ident != _ident_st(st):
                raise _IdentityMismatch("directory was replaced between stat and open")
            _clear_dir_contents_fd(fd, removed)
        finally:
            os.close(fd)
        if _ident_st(os.stat(name, dir_fd=parent_fd, follow_symlinks=False)) != ident:
            raise _IdentityMismatch("directory was replaced before rmdir")
        os.rmdir(name, dir_fd=parent_fd)
    else:
        os.unlink(name, dir_fd=parent_fd)
    removed.append(name)
    return removed


def _default_runner(workdir):
    def run(argv):
        return subprocess.run(list(argv), cwd=str(workdir), shell=False, check=False, timeout=300)
    return run


def _write_all(fd, payload):
    view = memoryview(payload)
    while view:
        n = os.write(fd, view)
        view = view[n:]


def _journal_bytes(obj):
    return (json.dumps(obj, indent=2, sort_keys=True, default=str) + "\n").encode()


def _journal_reserve(dfd, name, obj):
    """Reserve the receipt path (O_EXCL|O_NOFOLLOW, 0600) with an initial durable journal."""
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dfd)
    try:
        try:
            os.fchmod(fd, 0o600)
            _write_all(fd, _journal_bytes(obj))
            os.fsync(fd)
        finally:
            os.close(fd)
    except BaseException:
        # Nothing has been stopped or deleted yet: release a torn reservation.
        try:
            os.unlink(name, dir_fd=dfd)
        except OSError:
            pass
        raise
    os.fsync(dfd)


def _journal_replace(dfd, name, obj):
    """Atomically replace the durable journal / receipt. Never truncates in place: the new content goes to a
    unique 0600 sibling temp file (O_EXCL|O_NOFOLLOW), is fsynced, then os.replace()d over `name` and the
    directory is fsynced. On any failure only the temp file is removed, so the last durable journal stays
    byte-for-byte intact."""
    tmp = f".{name}.{secrets.token_hex(8)}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dfd)
    try:
        try:
            os.fchmod(fd, 0o600)
            _write_all(fd, _journal_bytes(obj))
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, name, src_dir_fd=dfd, dst_dir_fd=dfd)
    except BaseException:
        try:
            os.unlink(tmp, dir_fd=dfd)
        except OSError:
            pass
        raise
    os.fsync(dfd)


def _verify_entry(srfd, name, expected_id, what):
    """The no-follow entry `name` in srfd must still be the verified 0700, user-owned directory inode."""
    try:
        st = os.stat(name, dir_fd=srfd, follow_symlinks=False)
    except FileNotFoundError:
        raise _IdentityMismatch(f"{what} entry vanished") from None
    if _ident_st(st) != expected_id or not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or \
            stat.S_IMODE(st.st_mode) != 0o700:
        raise _IdentityMismatch(f"{what} entry no longer refers to the verified workdir inode")
    return st


def _prove_sandbox_identity(wdfd, wd, policy):
    """Full manifest schema + strict env file + full isolated-config check + manifest config digest."""
    manifest = _read_manifest_fd(wdfd, wd)
    merrs = validate_manifest(manifest, wd, _max_ttl(policy), structural_only=True)
    if merrs:
        raise ValidationError(merrs + ["teardown refused: workdir identity not proven"])
    env_data = _read_at(wdfd, ENV_FILE, 0o600, ENV_FILE)
    try:
        env_text = env_data.decode("utf-8")  # strict: no errors="replace"
    except UnicodeDecodeError:
        raise ValidationError(f"{ENV_FILE} is not valid UTF-8; teardown refused") from None
    env_errs = check_env_file_text(env_text, policy)
    if env_errs:
        raise ValidationError(env_errs + [f"{ENV_FILE} does not identify a valid {PROJECT_ID} sandbox env "
                                          f"(full strict check failed); teardown refused"])
    supfd = _open_dir_at(wdfd, "supabase", 0o700, "supabase/")
    try:
        cfg = _read_at(supfd, "config.toml", 0o600, "supabase/config.toml")
    finally:
        os.close(supfd)
    if hashlib.sha256(cfg).hexdigest() != manifest["config_sha256"]:
        raise ValidationError("supabase/config.toml does not match the manifest config_sha256; teardown refused")
    try:
        cfg_text = cfg.decode("utf-8")
    except UnicodeDecodeError:
        raise ValidationError("supabase/config.toml is not valid UTF-8; teardown refused") from None
    try:
        check_isolated_config(cfg_text, policy)
    except ValidationError as exc:
        raise ValidationError(exc.errors + ["supabase/config.toml fails check_isolated_config; teardown refused"]) \
            from None
    return manifest


def _final_receipt(fields, *, approval_id, now, deleted_by, wd, exports, stop_docker, stop_rc, absent,
                   files_removed, method, extra_verification=None):
    volumes = [f"supabase_{n}_{PROJECT_ID}" for n in DOCKER_VOLUMES]
    verification = {"project_id": PROJECT_ID, "workdir_absent": absent, "files_removed": files_removed,
                    "docker_stop_returncode": stop_rc}
    verification.update(extra_verification or {})
    record = {
        "approval_id": approval_id,
        "deleted_at": now.astimezone(timezone.utc).isoformat(),
        "deleted_by": deleted_by or getpass.getuser(),
        "paths": [str(wd)],
        "docker_volumes": {"names": volumes,
                           "status": "supabase_stop_no_backup_exited_0_operator_must_verify_volumes_absent"
                           if stop_docker else "not_stopped_by_this_tool_operator_must_verify"},
        "container_logs": {"status": "supabase_stop_exited_0_operator_must_verify_logs_absent"
                           if stop_docker else "not_stopped_by_this_tool_operator_must_verify"},
        "caches": {"status": "operator_must_clear_build_caches_created_while_connected", "paths": []},
        "exports": list(exports),
        "backups": {"status": "none_created_by_tool", "supabase_stop_flag": "--no-backup" if stop_docker else None},
        "method": method + (" + supabase stop --no-backup" if stop_docker else ""),
        "verification": verification,
    }
    return {f: record[f] for f in fields}


def _receipt_fields(policy):
    fields = list((policy.get("retention") or {}).get("deletion_receipt_fields") or [])
    if fields != list(rx.EXPECTED_DELETION_RECEIPT_FIELDS):
        raise ValidationError("policy retention.deletion_receipt_fields must list exactly the 11 receipt fields")
    return fields


def _entry_lstat(srfd, name):
    """No-follow stat of srfd/name, or None when the entry does not exist."""
    try:
        return os.stat(name, dir_fd=srfd, follow_symlinks=False)
    except FileNotFoundError:
        return None


def _safe_dir_st(st):
    """A real directory owned by the current user with mode exactly 0700."""
    return stat.S_ISDIR(st.st_mode) and st.st_uid == os.getuid() and stat.S_IMODE(st.st_mode) == 0o700


def _entry_absent(srfd, name):
    try:
        os.stat(name, dir_fd=srfd, follow_symlinks=False)
        return False
    except FileNotFoundError:
        return True


def _fd_ancestor_ids(fd, limit=512):
    """(st_dev, st_ino) of the open directory `fd` and of every ancestor reached through "..", nearest first.
    Descriptor-based, so a rename after any lexical check cannot hide an alias."""
    ids = [_ident_st(os.fstat(fd))]
    try:
        cur = os.open("..", O_DIR, dir_fd=fd)
    except OSError:
        raise ValidationError("cannot prove the deletion receipt directory's ancestry; refusing") from None
    try:
        for _ in range(limit):
            ident = _ident_st(os.fstat(cur))
            if ident == ids[-1]:
                return ids  # "/" is its own parent
            ids.append(ident)
            try:
                nxt = os.open("..", O_DIR, dir_fd=cur)
            except OSError:
                raise ValidationError("cannot prove the deletion receipt directory's ancestry; refusing") from None
            os.close(cur)
            cur = nxt
    finally:
        os.close(cur)
    raise ValidationError("deletion receipt directory ancestry is too deep; refusing")


class _ReceiptLocationError(ValidationError):
    """The deletion receipt / its opened directory descriptor aliases a forbidden location. Never caught by
    a partial-failure handler: NOTHING is ever written through a rejected receipt descriptor."""


RECEIPT_ALIAS_MSG = ("deletion receipt must be written outside the workdir and its quarantine (an alias of the "
                     "workdir, by case or by (st_dev, st_ino), is refused)")


def _assert_receipt_location(receipt, rdfd, targets, target_ids, repo_root):
    """Fail closed when the deletion receipt or its directory aliases the workdir / its quarantine / an opened
    target descriptor, any repository root, or /Volumes:
      (a) casefolded lexical ancestry of receipt, receipt.parent and realpath(receipt.parent);
      (b) (st_dev, st_ino) of every existing ancestor of receipt.parent (and its realpath);
      (c) (st_dev, st_ino) of the opened receipt directory descriptor and of every ".." ancestor of it."""
    targets = [Path(x) for x in targets]
    targets_cf = [_cf_parts(x) for x in targets]
    ids = set(target_ids) | {i for i in (_ident_of(x) for x in targets) if i is not None}
    repos = _repo_roots(repo_root)
    repo_cf = [_cf_parts(r) for r in repos]
    repo_ids = {i for i in (_ident_of(r) for r in repos) if i is not None}
    volumes_id = _ident_of("/Volumes")
    repo_msg = "deletion receipt must be written outside the repository"
    vol_msg = "deletion receipt resolves under /Volumes/ (FileVault covers the boot volume only); refusing"
    parents = {receipt.parent, Path(os.path.realpath(receipt.parent))}
    for cand in {receipt} | parents:
        cf = _cf_parts(cand)
        if any(cf[:len(x)] == x for x in targets_cf):
            raise _ReceiptLocationError(RECEIPT_ALIAS_MSG)
        if any(cf[:len(x)] == x for x in repo_cf):
            raise _ReceiptLocationError(repo_msg)
        if cf[:2] == ("/", "volumes"):
            raise _ReceiptLocationError(vol_msg)
    for cand in parents:
        chain = set(_existing_chain(cand))
        if chain & ids:
            raise _ReceiptLocationError(RECEIPT_ALIAS_MSG)
        if chain & repo_ids:
            raise _ReceiptLocationError(repo_msg)
        if volumes_id is not None and volumes_id in chain:
            raise _ReceiptLocationError(vol_msg)
    if rdfd is not None:
        fchain = set(_fd_ancestor_ids(rdfd))
        if fchain & ids:
            raise _ReceiptLocationError(RECEIPT_ALIAS_MSG)
        if fchain & repo_ids:
            raise _ReceiptLocationError(repo_msg)
        if volumes_id is not None and volumes_id in fchain:
            raise _ReceiptLocationError(vol_msg)
        if receipt.parent.exists() and _ident_st(os.fstat(rdfd)) != _ident_of(receipt.parent):
            raise _ReceiptLocationError("deletion receipt directory changed after it was opened; refusing")


def _guarded_journal_replace(receipt, rdfd, targets, target_ids, repo_root, obj):
    """Re-run the full receipt-location check on the OPEN receipt directory descriptor immediately before
    every journal / receipt replacement. A rejection raises _ReceiptLocationError BEFORE anything is written
    through that descriptor."""
    _assert_receipt_location(receipt, rdfd, targets, target_ids, repo_root)
    _journal_replace(rdfd, receipt.name, obj)


RECOVER_HINT = "finish with `realdata_sandbox.py recover-teardown --receipt <receipt> --policy <policy>`"


def teardown_isolated_workdir(workdir, repo_root, policy, stop_docker=False, runner=None, receipt_path=None,
                              now=None, deleted_by=None, *, sandbox_root=None):
    """Remove an identity-verified isolated workdir and write an 11-field deletion receipt.

    The verified workdir descriptor stays OPEN for the whole teardown. The receipt path is reserved atomically
    (O_EXCL|O_NOFOLLOW, 0600) with a durable `teardown_in_progress` journal BEFORE supabase stop or any
    deletion; every later journal update is an atomic sibling-temp + os.replace. The workdir entry is
    re-verified by (st_dev, st_ino), renamed to a private quarantine name inside sandbox_root, re-verified,
    emptied through the already-open descriptor, re-verified and only then rmdir'ed."""
    policy, _ = rx._policy_and_bytes(policy)
    now = now or datetime.now(timezone.utc)
    fields = _receipt_fields(policy)
    wd, sr = resolve_sandbox_paths(workdir, sandbox_root, repo_root)
    receipt = _abs(receipt_path) if receipt_path else sr / f"{wd.name}.deletion-receipt.json"
    qname = f".teardown-{wd.name}-{secrets.token_hex(8)}"
    targets = (wd, sr / qname)
    _assert_receipt_location(receipt, None, targets, (), repo_root)
    _assert_no_symlink_components(receipt.parent, "deletion receipt parent")
    if os.path.lexists(receipt):
        raise ValidationError("deletion receipt already exists; refusing to overwrite")
    if not receipt.parent.is_dir():
        raise ValidationError("deletion receipt parent directory does not exist")
    rdfd = os.open(receipt.parent, O_DIR)
    srfd = wdfd = None
    try:
        srfd = _open_sandbox_root(sr)
        wdfd = _open_dir_at(srfd, wd.name, 0o700, "workdir")
        expected_id = _ident_st(os.fstat(wdfd))
        try:
            _verify_entry(srfd, wd.name, expected_id, "workdir")
        except _IdentityMismatch:
            raise ValidationError("workdir entry changed while it was being opened; teardown refused") from None
        _assert_receipt_location(receipt, rdfd, targets, {expected_id}, repo_root)
        manifest = _prove_sandbox_identity(wdfd, wd, policy)
        exports = sorted(str(wd / n) for n in os.listdir(wdfd) if n not in {"supabase", ENV_FILE, MANIFEST})

        # Reserve the receipt path with a durable journal BEFORE stopping or deleting anything.
        journal = {"status": "teardown_in_progress", "approval_id": manifest.get("approval_id"),
                   "started_at": now.astimezone(timezone.utc).isoformat(), "paths": [str(wd)],
                   "project_id": PROJECT_ID, "files_removed": 0, "workdir_realpath": str(wd),
                   "sandbox_root": str(sr), "workdir_dev": expected_id[0], "workdir_ino": expected_id[1],
                   "uid": os.getuid(), "quarantine_name": None, "stop_docker": bool(stop_docker),
                   "docker_stop_returncode": None, "exports": exports}
        # Re-verify the opened receipt directory immediately before reserving (rename races).
        _assert_receipt_location(receipt, rdfd, targets, {expected_id, _ident_st(os.fstat(wdfd))}, repo_root)
        _journal_reserve(rdfd, receipt.name, journal)
        stop_rc = None
        if stop_docker:
            run = runner or _default_runner(wd)
            try:
                result = run(list(STOP_ARGV))
                stop_rc = getattr(result, "returncode", result)
            except Exception:  # noqa: BLE001 - any runner failure is a stop failure
                stop_rc = "runner_error"
            if stop_rc != 0:
                os.unlink(receipt.name, dir_fd=rdfd)
                os.fsync(rdfd)
                raise ValidationError("supabase stop failed; workdir NOT removed and receipt reservation "
                                      "released (retry teardown)")
        journal["docker_stop_returncode"] = stop_rc
        try:
            _verify_entry(srfd, wd.name, expected_id, "workdir")
        except _IdentityMismatch:
            journal["status"] = "teardown_refused_identity_mismatch"
            _guarded_journal_replace(receipt, rdfd, targets, {expected_id}, repo_root, journal)
            raise ValidationError("workdir entry no longer refers to the verified inode (replacement race); "
                                  "NOTHING was removed; teardown refused (fail closed)") from None
        removed = []
        try:
            if not _entry_absent(srfd, qname):
                raise _IdentityMismatch("quarantine name already exists")
            journal["quarantine_name"] = qname
            # durable intent BEFORE the rename
            _guarded_journal_replace(receipt, rdfd, targets, {expected_id}, repo_root, journal)
            os.rename(wd.name, qname, src_dir_fd=srfd, dst_dir_fd=srfd)
            os.fsync(srfd)
            _verify_entry(srfd, qname, expected_id, "quarantined workdir")
            _clear_dir_contents_fd(wdfd, removed)
            os.close(wdfd)
            wdfd = None
            _verify_entry(srfd, qname, expected_id, "quarantined workdir")
            os.rmdir(qname, dir_fd=srfd)
            os.fsync(srfd)
        except OSError as exc:
            journal.update({"status": "teardown_failed_partial", "files_removed": len(removed),
                            "error": type(exc).__name__})
            _guarded_journal_replace(receipt, rdfd, targets, {expected_id}, repo_root, journal)
            raise ValidationError(f"workdir removal failed after {len(removed)} entries ({type(exc).__name__}); "
                                  f"durable journal left at the receipt path; {RECOVER_HINT}") from None
        absent = _entry_absent(srfd, wd.name) and _entry_absent(srfd, qname)
        record = _final_receipt(
            fields, approval_id=manifest.get("approval_id"), now=now, deleted_by=deleted_by, wd=wd,
            exports=exports, stop_docker=stop_docker, stop_rc=stop_rc, absent=absent, files_removed=len(removed),
            method="realdata_sandbox.teardown identity-verified quarantine rename + descriptor-relative "
                   "no-follow unlink")
        _guarded_journal_replace(receipt, rdfd, targets, {expected_id}, repo_root, record)
    finally:
        for fd in (wdfd, srfd, rdfd):
            if fd is not None:
                os.close(fd)
    return {"status": "torn_down", "receipt": str(receipt), "record": record}


_JOURNAL_STATUSES = ("teardown_failed_partial", "teardown_in_progress")
# Every key teardown_isolated_workdir writes into its reservation journal. A recovery journal missing ANY of
# them is refused before a single value is interpreted.
REQUIRED_JOURNAL_KEYS = frozenset({
    "status", "approval_id", "started_at", "paths", "workdir_realpath", "sandbox_root", "workdir_dev",
    "workdir_ino", "uid", "project_id", "quarantine_name", "files_removed", "stop_docker",
    "docker_stop_returncode", "exports"})


def _canonical_export_inside(e, wdp):
    """e is a canonical absolute path (no Unicode control/format/surrogate/private/unassigned char, i.e. no
    category C*: C0, DEL, C1, bidi/format controls, surrogates; no '//', no '.'/'..' parts, normpath-stable)
    that is strictly inside the workdir wdp."""
    if not isinstance(e, str) or not e or any(unicodedata.category(ch).startswith("C") for ch in e):
        return False
    if not os.path.isabs(e) or "//" in e or os.path.normpath(e) != e:
        return False
    parts = Path(e).parts
    if ".." in parts or "." in parts:
        return False
    return e != wdp and Path(wdp) in Path(e).parents
UNRESOLVED_STATUS = "teardown_unresolved_original_inode_not_found"


def _nonneg_int(v):
    return rx._is_int(v) and v >= 0


def _journal_errors(j, sr):
    """Strict type + cross-field validation of a recovery journal (no disk access). Every key in
    REQUIRED_JOURNAL_KEYS must be PRESENT (an explicit JSON null is a value, a missing key is refused before
    any value is checked)."""
    if not isinstance(j, dict):
        return ["deletion receipt journal must be a JSON object"]
    missing = sorted(REQUIRED_JOURNAL_KEYS - set(j))
    if missing:
        # Fail closed IMMEDIATELY: no other field (not even status) is interpreted on an incomplete journal.
        return [f"journal is missing required key(s): {', '.join(missing)} (fail closed: nothing is removed)"]
    status_msg = ("journal status must be teardown_failed_partial or teardown_in_progress (a completed "
                  "receipt or a refused teardown is never recovered)")
    errs = []
    status, qname, wdp = j["status"], j["quarantine_name"], j["workdir_realpath"]
    if status not in _JOURNAL_STATUSES:
        errs.append(status_msg)
    if status == "teardown_in_progress" and qname is None:
        errs.append("teardown_in_progress journal has no quarantine_name: nothing was quarantined; refusing")
    if qname is not None and not isinstance(qname, str):
        errs.append("journal quarantine_name is malformed (must be null or a string)")
    if j.get("project_id") != PROJECT_ID:
        errs.append(f"journal project_id must be {PROJECT_ID}")
    if j.get("sandbox_root") != str(sr):
        errs.append("journal sandbox_root does not match the trusted sandbox_root")
    if not isinstance(wdp, str):
        errs.append("journal workdir_realpath missing")
    elif j.get("paths") != [wdp]:
        errs.append("journal paths must be a single-element list equal to workdir_realpath")
    for k in ("workdir_dev", "workdir_ino", "files_removed"):
        if not _nonneg_int(j.get(k)):
            errs.append(f"journal {k} must be a non-negative int (not bool)")
    if not rx._is_int(j.get("uid")) or j.get("uid") != os.getuid():
        errs.append("journal uid does not match the current user")
    exports = j.get("exports")
    if not isinstance(exports, list) or not all(isinstance(e, str) for e in exports):
        errs.append("journal exports must be a string list")
    elif isinstance(wdp, str) and not all(_canonical_export_inside(e, wdp) for e in exports):
        errs.append("journal exports must all be canonical absolute paths strictly inside workdir_realpath")
    aid = j.get("approval_id")
    if aid is not None and not rx._strict_uuid(aid):
        errs.append("journal approval_id must be null or a canonical UUID")
    if rx._parse_aware(j.get("started_at")) is None:
        errs.append("journal started_at must be a timezone-aware ISO-8601 timestamp")
    stop_docker, rc = j.get("stop_docker"), j.get("docker_stop_returncode")
    if not isinstance(stop_docker, bool):
        errs.append("journal stop_docker must be a strict boolean")
    elif stop_docker:
        if not (rx._is_int(rc) and rc == 0):
            errs.append("journal stop_docker=true requires docker_stop_returncode to be the int 0 "
                        "(contradictory journal)")
    elif rc is not None:
        errs.append("journal stop_docker=false requires docker_stop_returncode null (contradictory journal)")
    return errs


def recover_partial_teardown(receipt_path, repo_root, policy, *, sandbox_root=None, now=None, deleted_by=None):
    """Finish an interrupted / partially failed teardown from its durable journal.

    Accepts a `teardown_failed_partial` journal, or an interrupted `teardown_in_progress` journal that already
    recorded its quarantine_name. The journal must be a 0600 regular file owned by the current user for
    PROJECT_ID, inside the trusted sandbox_root, with matching UID, a recorded (workdir_dev, workdir_ino) and
    strictly typed, mutually consistent fields; anything else is refused BEFORE touching disk. Only the
    quarantined directory (or the original workdir name when its (st_dev, st_ino) matches) is removed, and
    the journal is then atomically replaced by the exact 11-field receipt
    (verification.original_inode_deleted = true). When NEITHER name holds the original inode, deletion cannot
    be proven: the journal is atomically updated to teardown_unresolved_original_inode_not_found and the
    call raises ValidationError (no receipt is finalized)."""
    policy, _ = rx._policy_and_bytes(policy)
    now = now or datetime.now(timezone.utc)
    fields = _receipt_fields(policy)
    sr = _abs(sandbox_root if sandbox_root is not None else DEFAULT_SANDBOX_ROOT)
    _assert_no_symlink_components(sr, "sandbox_root")
    _assert_safe_location(sr, repo_root, "sandbox_root")
    if Path(os.path.realpath(sr)) != sr:
        raise ValidationError("sandbox_root must already be a fully resolved path")
    receipt = _abs(receipt_path)
    _assert_no_symlink_components(receipt.parent, "deletion receipt parent")
    rdfd = os.open(receipt.parent, O_DIR)
    srfd = None
    try:
        j = rx.loads_strict(_read_at(rdfd, receipt.name, 0o600, "deletion receipt journal"),
                            "deletion receipt journal")
        if not isinstance(j, dict):
            raise ValidationError("deletion receipt journal must be a JSON object")
        errs = _journal_errors(j, sr)
        if errs:
            raise ValidationError(errs + ["recover-teardown refused"])
        status, qname, wdp = j["status"], j["quarantine_name"], j["workdir_realpath"]
        wd, _ = resolve_sandbox_paths(wdp, sr, repo_root)
        if str(wd) != wdp:
            raise ValidationError("journal workdir_realpath is not canonical; recover-teardown refused")
        if qname is not None and not re.fullmatch(r"\.teardown-" + re.escape(wd.name) + r"-[0-9a-f]{16}", qname):
            raise ValidationError("journal quarantine_name is malformed; recover-teardown refused")
        expected = (j["workdir_dev"], j["workdir_ino"])
        targets = (wd,) + ((sr / qname,) if qname is not None else ())
        _assert_receipt_location(receipt, rdfd, targets, {expected}, repo_root)
        srfd = _open_sandbox_root(sr)
        target, reused = None, False
        qst = _entry_lstat(srfd, qname) if qname is not None else None
        if qst is not None:
            if _ident_st(qst) != expected:
                raise ValidationError("quarantined workdir does not match the journal (st_dev, st_ino); NOTHING "
                                      "removed; recover-teardown refused")
            if not _safe_dir_st(qst):
                raise ValidationError(f"original workdir inode is still present at quarantine name {qname} with "
                                      f"unsafe type/owner/mode; NOTHING removed; recover-teardown refused")
            target = qname
        else:
            wst = _entry_lstat(srfd, wd.name)
            if wst is not None:
                if _ident_st(wst) == expected:
                    if not _safe_dir_st(wst):
                        raise ValidationError(f"original workdir inode is still present at {wd} with unsafe "
                                              f"type/owner/mode; NOTHING removed; recover-teardown refused")
                    target = wd.name
                else:
                    reused = True
        if target is None:
            j.update({"status": UNRESOLVED_STATUS, "workdir_name_reused_by_other_inode": reused,
                      "note": "neither quarantine_name nor the workdir name holds the original (st_dev, st_ino); "
                              "deletion of the original directory cannot be proven; no receipt finalized"})
            _guarded_journal_replace(receipt, rdfd, targets, {expected}, repo_root, j)
            raise ValidationError(f"original workdir inode not found under quarantine_name or the workdir name; "
                                  f"deletion cannot be proven; journal marked {UNRESOLVED_STATUS} "
                                  f"(operator must investigate); recover-teardown refused")
        removed = []
        try:
            dfd = os.open(target, O_DIR, dir_fd=srfd)
            try:
                _fd_check(dfd, "dir", 0o700, "quarantined workdir")
                if _ident_st(os.fstat(dfd)) != expected:
                    raise _IdentityMismatch("opened directory does not match the journal identity")
                _assert_receipt_location(receipt, rdfd, targets, {expected, _ident_st(os.fstat(dfd))}, repo_root)
                _clear_dir_contents_fd(dfd, removed)
            finally:
                os.close(dfd)
            _verify_entry(srfd, target, expected, "quarantined workdir")
            os.rmdir(target, dir_fd=srfd)
            os.fsync(srfd)
        except _ReceiptLocationError:
            raise  # never write through a rejected receipt descriptor
        except (OSError, ValidationError) as exc:
            j.update({"status": "teardown_failed_partial", "files_removed": j["files_removed"] + len(removed),
                      "error": type(exc).__name__})
            _guarded_journal_replace(receipt, rdfd, targets, {expected}, repo_root, j)
            raise ValidationError(f"recover-teardown removal failed after {len(removed)} entries "
                                  f"({type(exc).__name__}); journal kept") from None
        q_absent = qname is None or _entry_absent(srfd, qname)
        name_absent = _entry_absent(srfd, wd.name)
        notes = {"original_inode_deleted": True, "workdir_name_reused_by_other_inode": not name_absent,
                 "recovered_from_status": status, "recovered_quarantine_name": qname}
        record = _final_receipt(
            fields, approval_id=j["approval_id"], now=now, deleted_by=deleted_by, wd=wd,
            exports=j["exports"], stop_docker=j["stop_docker"], stop_rc=j["docker_stop_returncode"],
            absent=q_absent and name_absent, files_removed=j["files_removed"] + len(removed),
            method="realdata_sandbox.recover-teardown identity-verified descriptor-relative no-follow unlink",
            extra_verification=notes)
        _guarded_journal_replace(receipt, rdfd, targets, {expected}, repo_root, record)
    finally:
        for fd in (srfd, rdfd):
            if fd is not None:
                os.close(fd)
    return {"status": "recovered", "receipt": str(receipt), "record": record}


# --------------------------------------------------------------------------- CLI

def _load_policy(path):
    return Path(path).read_bytes()


def _cmd_prepare(a):
    return prepare_isolated_workdir(a.workdir, a.repo_root, _load_policy(a.policy), approval_id=a.approval_id,
                                    ttl_days=a.ttl_days, sandbox_root=a.sandbox_root)


def _cmd_preflight(a):
    if a.approval is None and (a.require_signature or a.hmac_key_env):
        raise ValidationError("--require-signature / --hmac-key-env need --approval; refusing (fail closed)")
    key = rx._hmac_key_from_env(a.hmac_key_env)
    return run_preflight(a.workdir, a.repo_root, _load_policy(a.policy), approval_path=a.approval, hmac_key=key,
                         require_signature=a.require_signature, sandbox_root=a.sandbox_root,
                         allowed_approvers=rx._allowed_approvers_arg(a.allowed_approvers))


def _cmd_teardown(a):
    return teardown_isolated_workdir(a.workdir, a.repo_root, _load_policy(a.policy), stop_docker=a.stop_docker,
                                     receipt_path=a.receipt, sandbox_root=a.sandbox_root)


def _cmd_recover_teardown(a):
    return recover_partial_teardown(a.receipt, a.repo_root, _load_policy(a.policy), sandbox_root=a.sandbox_root)


def build_parser():
    p = argparse.ArgumentParser(description="OneClick isolated real-data sandbox harness (inert draft)")
    sub = p.add_subparsers(dest="cmd", required=True)
    parsers = {}
    for name, fn in (("prepare", _cmd_prepare), ("preflight", _cmd_preflight), ("teardown", _cmd_teardown)):
        s = sub.add_parser(name)
        s.add_argument("--workdir", required=True, help="direct child of --sandbox-root")
        s.add_argument("--sandbox-root", default=str(DEFAULT_SANDBOX_ROOT),
                       help="trusted, user-owned sandbox root (default ~/.local/share/p11-realdata-sandboxes)")
        s.add_argument("--repo-root", default=str(CANONICAL_REPO_ROOT))
        s.add_argument("--policy", required=True)
        s.set_defaults(fn=fn)
        parsers[name] = s
    parsers["prepare"].add_argument("--approval-id")
    parsers["prepare"].add_argument("--ttl-days", type=int, default=7)
    parsers["preflight"].add_argument("--approval")
    parsers["preflight"].add_argument("--require-signature", action="store_true")
    parsers["preflight"].add_argument("--hmac-key-env")
    parsers["preflight"].add_argument("--allowed-approvers", action="append")
    parsers["teardown"].add_argument("--stop-docker", action="store_true")
    parsers["teardown"].add_argument("--receipt")
    r = sub.add_parser("recover-teardown", help="finish a teardown_failed_partial / interrupted teardown journal")
    r.add_argument("--receipt", required=True, help="the durable journal left at the deletion receipt path")
    r.add_argument("--sandbox-root", default=str(DEFAULT_SANDBOX_ROOT))
    r.add_argument("--repo-root", default=str(CANONICAL_REPO_ROOT))
    r.add_argument("--policy", required=True)
    r.set_defaults(fn=_cmd_recover_teardown)
    return p


def main(argv=None):
    try:
        args = build_parser().parse_args(argv)
    except SystemExit as exc:
        return EXIT_INVALID if exc.code else EXIT_OK
    try:
        out = args.fn(args)
    except ValidationError as exc:
        print(json.dumps({"inert_draft": True, "command": args.cmd, "status": "invalid", "exit_code": EXIT_INVALID,
                          "errors": exc.errors}, indent=2, sort_keys=True))
        return EXIT_INVALID
    except (OSError, ValueError) as exc:
        print(json.dumps({"inert_draft": True, "command": args.cmd, "status": "invalid_input",
                          "exit_code": EXIT_INVALID, "error": type(exc).__name__}, indent=2, sort_keys=True))
        return EXIT_INVALID
    out = dict(out)
    out.update({"inert_draft": True, "command": args.cmd, "exit_code": EXIT_OK})
    print(json.dumps(out, indent=2, sort_keys=True, default=str))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
