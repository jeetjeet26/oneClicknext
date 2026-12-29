#!/usr/bin/env python3
"""OneClick drift gate (INERT DRAFT, read-only).

Pure Python 3 standard library. This tool only READS local files and JSON
snapshots that an operator captured separately (with
p11-platform/scripts/platform/drift.py capture). It never connects to a
database, never calls a provider API, never writes, and never deploys. The
only subprocess it runs is read-only `git -C <repo> --no-optional-locks
rev-parse HEAD` / `status --porcelain` (argument lists, never a shell) to bind
check-release to the exact checked-out release commit.

Exit codes:
  0  every executed check is clean, or every difference is explicitly expected
     (allowlisted / bound exception). The JSON report always lists
     executed_checks, expected differences and omitted_checks.
  2  unexpected drift detected (gate BLOCKS)
  1  invalid or missing input (missing file, malformed JSON/snapshot, missing
     required release evidence, bad arguments). Treated as a block by CI.

Subcommands:
  check-ledger    repo migration files vs a target's recorded migration ledger
  check-catalog   expected baseline snapshot vs live target snapshot
  check-deps      runtime pins + strict hashed requirements
  check-artifacts runtime-asset inventory, theme manifest/zip/source, types stamp
  check-offline   deps + artifacts (+ types if given). Output is marked
                  partial: true and lists the omitted live-DB checks. It is
                  NEVER release evidence.
  check-release   fails closed (exit 1) unless ALL evidence is supplied:
                  ledger snapshot, expected baseline snapshot, live target
                  snapshot, environment, release SHA, expected project ref and
                  types hash. Zero silent skips. It also blocks (exit 2) unless
                  --repo-root is a clean git checkout whose HEAD equals
                  --release-sha, and unless the ledger and candidate snapshots
                  describe the same capture (source, projectRef,
                  catalogQueryHash and migrations).

Snapshot format alignment with p11-platform/scripts/platform/drift.py
(formatVersion 2): same provenance fields, same canonical contentHash, same
object/migration shape, same sqlHash comparison rule, and the same accepted
sources: both drift.py and drift_gate.py accept ('local', 'staging',
'production'), and both require an exact [a-z]{20} projectRef for 'staging' and
'production'. drift.py can therefore capture staging snapshots with the same
read-only `supabase db query --linked --project-ref <ref>` path it uses for
production (drift.py bundle still requires a production snapshot). This gate
is stricter than drift.py: sqlHash and statementCount are REQUIRED on every
migration row.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import zipfile
from pathlib import Path, PurePosixPath

EXIT_OK = 0
EXIT_INVALID = 1
EXIT_DRIFT = 2

FORMAT = 2
SNAPSHOT_SOURCES = ("local", "staging", "production")  # same as drift.py SOURCES
HOSTED_SOURCES = ("staging", "production")
MIGRATION_RE = re.compile(r"^(\d{14})_([A-Za-z0-9_\-]+)\.sql$")
VERSION_RE = re.compile(r"^[0-9]{14}$")
SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
SHA256_RE = re.compile(r"^[a-f0-9]{64}$")
MD5_RE = re.compile(r"^[a-f0-9]{32}$")
PROJECT_REF_RE = re.compile(r"^[a-z]{20}$")
CHANGE_TYPES = ("added", "removed", "changed")

# Verified repo pins (snapshot 2026-12-28). Override with --expected-pins.
DEFAULT_PINS = {
    "node_nvmrc": "24.21.0",
    "npm_package_manager": "npm@11.12.1",
    "python_runtime": "python-3.11.16",
    "hashed_requirements": [
        "p11-platform/services/data-engine/requirements.txt",
        "p11-platform/services/data-engine/requirements-brain.txt",
    ],
}

DEFAULT_PATHS = {
    "nvmrc": "p11-platform/apps/web/.nvmrc",
    "package_json": "p11-platform/apps/web/package.json",
    "runtime_txt": "p11-platform/services/data-engine/runtime.txt",
    "migrations_dir": "p11-platform/supabase/migrations",
    "runtime_assets": "p11-platform/apps/web/runtime-assets",
    "theme_source": "wordpress-theme/oneclick-siteforge",
    "types_file": "p11-platform/apps/web/types/supabase.ts",
}

# Explicit required runtime-asset inventory. Deleting a target AND its sidecar
# together is a finding (not a silent disappearance). optional_offline=True
# means the target (never the sidecar) may be absent in check-offline only
# because it is gitignored and downloaded at build; check-release requires it.
ARTIFACT_INVENTORY = [
    {"sidecar": "advanced-custom-fields-pro.zip.sha256", "target": "advanced-custom-fields-pro.zip", "optional_offline": True},
    {"sidecar": "oneclick-siteforge-runtime.zip.sha256", "target": "oneclick-siteforge-runtime.zip", "optional_offline": False},
    {"sidecar": "oneclick-siteforge-runtime.zip.manifest.sha256", "target": "oneclick-siteforge-runtime.zip.manifest.json", "optional_offline": False},
    {"sidecar": "oneclick-siteforge.zip.sha256", "target": "oneclick-siteforge.zip", "optional_offline": False},
]
THEME_ZIP = "oneclick-siteforge.zip"
THEME_PREFIX = "oneclick-siteforge/"
THEME_MANIFEST = "build-manifest.json"
# Mirrors walkFiles() exclusions in p11-platform/apps/web/scripts/build-siteforge-theme.mjs.
THEME_EXCLUDED_NAMES = {".DS_Store", ".gitkeep", THEME_MANIFEST}

# Requirements: exact pin, optional extras and environment marker.
REQ_HEAD_RE = re.compile(
    r"^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9._-]+(,[A-Za-z0-9._-]+)*\])?"
    r"==[A-Za-z0-9][A-Za-z0-9.+!_-]*"
    r"(\s*;\s*[A-Za-z0-9_ .<>=!~'\"(),]+)?$")
REQ_HASH_RE = re.compile(r"^--hash=sha256:[0-9a-f]{64}$")


class InvalidInput(Exception):
    """Raised for malformed or missing inputs (exit 1)."""


def _result(check, status, **details):
    if status not in ("clean", "expected", "drift"):
        raise ValueError("bad status")
    out = {"check": check, "status": status}
    out.update(details)
    return out


def _reject_symlink(path, label):
    if os.path.islink(path):
        raise InvalidInput("%s must not be a symlink: %s" % (label, path))


def _load_json(path):
    p = Path(path)
    _reject_symlink(p, "input file")
    if not p.is_file():
        raise InvalidInput("file not found: %s" % path)
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise InvalidInput("malformed JSON in %s: %s" % (path, exc))


def _sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def _sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def digest(value):
    """Canonical JSON SHA-256, identical to drift.py digest()."""
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     ensure_ascii=False).encode()).hexdigest()


def sql_digest(text):
    """MD5 of SQL text, identical to drift.py sql_digest()."""
    return hashlib.md5(text.encode()).hexdigest()


def _parse_ts(value, label):
    if not isinstance(value, str) or not value:
        raise InvalidInput("%s must be an ISO-8601 timestamp" % label)
    try:
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise InvalidInput("%s is not ISO-8601: %r" % (label, value))
    if stamp.tzinfo is None:
        raise InvalidInput("%s requires an explicit timezone" % label)
    return stamp


def _safe_relpath(rel, label):
    """Reject absolute, parent-traversal, backslash and empty relative paths."""
    if not isinstance(rel, str) or not rel or "\\" in rel or "\x00" in rel:
        raise InvalidInput("unsafe %s path: %r" % (label, rel))
    p = PurePosixPath(rel)
    if p.is_absolute() or any(part in ("..", "", ".") for part in rel.split("/")):
        raise InvalidInput("unsafe %s path: %r" % (label, rel))
    return rel


# -------------------------------------------------------------- snapshot ----

def validate_snapshot(snapshot, label="snapshot"):
    """Validate a drift.py formatVersion-2 catalog snapshot (see module doc)."""
    if not isinstance(snapshot, dict) or snapshot.get("formatVersion") != FORMAT:
        raise InvalidInput("%s: formatVersion must be %d" % (label, FORMAT))
    for field in ("source", "projectRef", "capturedAt", "catalogQueryHash", "serverVersion"):
        if not isinstance(snapshot.get(field), str) or not snapshot[field]:
            raise InvalidInput("%s: missing provenance %s" % (label, field))
    if snapshot["source"] not in SNAPSHOT_SOURCES:
        raise InvalidInput("%s: unknown source %r" % (label, snapshot["source"]))
    if snapshot["source"] in HOSTED_SOURCES and not PROJECT_REF_RE.match(snapshot["projectRef"]):
        raise InvalidInput("%s: invalid hosted project ref" % label)
    if not SHA256_RE.match(snapshot["catalogQueryHash"]):
        raise InvalidInput("%s: invalid catalogQueryHash" % label)
    _parse_ts(snapshot["capturedAt"], "%s capturedAt" % label)
    for field in ("objects", "migrations"):
        if not isinstance(snapshot.get(field), list):
            raise InvalidInput("%s: missing collection %s" % (label, field))
    keys = set()
    for row in snapshot["objects"]:
        if not isinstance(row, dict):
            raise InvalidInput("%s: malformed catalog object" % label)
        kind, ident = row.get("kind"), row.get("identity")
        if not isinstance(kind, str) or not kind or not isinstance(ident, str) or not ident:
            raise InvalidInput("%s: catalog object missing kind/identity" % label)
        value, ohash = row.get("value"), row.get("hash")
        if ohash is not None and (not isinstance(ohash, str) or not SHA256_RE.match(ohash)):
            raise InvalidInput("%s: catalog object %s:%s has malformed hash" % (label, kind, ident))
        if not isinstance(value, dict) or not value:
            # drift.py requires a value dict; a bare hash is never accepted alone.
            raise InvalidInput("%s: catalog object %s:%s needs a non-empty value" % (label, kind, ident))
        if (kind, ident) in keys:
            raise InvalidInput("%s: duplicate catalog identity %s:%s" % (label, kind, ident))
        keys.add((kind, ident))
    versions = set()
    for row in snapshot["migrations"]:
        if not isinstance(row, dict) or not isinstance(row.get("version"), str) \
                or not VERSION_RE.match(row["version"]) or not isinstance(row.get("name"), str):
            raise InvalidInput("%s: malformed migration identity" % label)
        if not isinstance(row.get("sqlHash"), str) or not MD5_RE.match(row["sqlHash"]):
            raise InvalidInput("%s: migration %s sqlHash must be 32-hex MD5" % (label, row["version"]))
        sc = row.get("statementCount")
        if type(sc) is not int or sc < 0:
            raise InvalidInput("%s: migration %s statementCount must be int >= 0" % (label, row["version"]))
        if row["version"] in versions:
            raise InvalidInput("%s: duplicate migration version %s" % (label, row["version"]))
        versions.add(row["version"])
    expected = digest({k: v for k, v in snapshot.items() if k != "contentHash"})
    if snapshot.get("contentHash") != expected:
        raise InvalidInput("%s: contentHash does not match canonical content" % label)
    return snapshot


def _check_provenance(snapshot, label, expected_source=None, expected_project_ref=None):
    if expected_source is not None and snapshot["source"] != expected_source:
        raise InvalidInput("%s: source %r != expected %r" % (label, snapshot["source"], expected_source))
    if expected_project_ref is not None and snapshot["projectRef"] != expected_project_ref:
        raise InvalidInput("%s: projectRef does not match expected target" % label)


# ---------------------------------------------------------------- ledger ----

def repo_migrations(migrations_dir):
    """{version: {"name": str, "text": str}} read-only from committed SQL."""
    d = Path(migrations_dir)
    _reject_symlink(d, "migrations dir")
    if not d.is_dir():
        raise InvalidInput("migrations dir not found: %s" % migrations_dir)
    out = {}
    for f in sorted(d.iterdir()):
        if f.suffix != ".sql":
            continue
        if f.is_symlink() or not f.is_file():
            raise InvalidInput("migration must be a regular file: %s" % f.name)
        m = MIGRATION_RE.match(f.name)
        if not m:
            raise InvalidInput("unparseable migration filename: %s" % f.name)
        if m.group(1) in out:
            raise InvalidInput("duplicate repo migration version: %s" % m.group(1))
        # read_text() mirrors drift.py (universal newlines) for the MD5 rule.
        out[m.group(1)] = {"name": m.group(2), "text": f.read_text(encoding="utf-8")}
    return out


def sql_matches(text, recorded_hash):
    """drift.py bundle rule: exact text, or text minus one trailing ';\\n'."""
    candidates = [text]
    if text.endswith(";\n"):
        candidates.append(text[:-2])
    return any(sql_digest(c) == recorded_hash for c in candidates)


def _validate_ledger_allowlist(allowlist):
    """Return (repo_only_versions, {ledger_only_version: sqlHash-or-None}).

    repo_only entries are version strings. ledger_only entries MUST be
    {"version": <14 digits>, "sqlHash": <32-hex MD5>} so a target-only row is
    bound to the exact SQL recorded in the ledger. A legacy bare-string
    ledger_only entry (or a malformed/missing sqlHash) is accepted for parsing
    but is reported as a BLOCKING exception problem, never as expected.
    """
    allowlist = allowlist or {}
    if not isinstance(allowlist, dict) or set(allowlist) - {"repo_only", "ledger_only"}:
        raise InvalidInput("ledger allowlist must be {\"repo_only\": [...], \"ledger_only\": [...]}")
    repo_vals = allowlist.get("repo_only", [])
    if not isinstance(repo_vals, list) or any(not isinstance(v, str) or not VERSION_RE.match(v) for v in repo_vals):
        raise InvalidInput("malformed ledger allowlist repo_only")
    led_vals = allowlist.get("ledger_only", [])
    if not isinstance(led_vals, list):
        raise InvalidInput("malformed ledger allowlist ledger_only")
    ledger_only = {}
    for v in led_vals:
        if isinstance(v, str):
            version, sql_hash = v, None
        elif isinstance(v, dict) and set(v) <= {"version", "sqlHash"} and isinstance(v.get("version"), str):
            version, sql_hash = v["version"], v.get("sqlHash")
            if not isinstance(sql_hash, str) or not MD5_RE.match(sql_hash):
                sql_hash = None
        else:
            raise InvalidInput("malformed ledger allowlist ledger_only entry")
        if not VERSION_RE.match(version) or version in ledger_only:
            raise InvalidInput("malformed or duplicate ledger allowlist ledger_only version")
        ledger_only[version] = sql_hash
    return set(repo_vals), ledger_only


def check_migration_ledger(repo, ledger_snapshot, allowlist=None, expected_source=None,
                           expected_project_ref=None):
    """Compare committed migrations with a target's recorded ledger.

    repo: output of repo_migrations(). ledger_snapshot: validated format-2
    snapshot whose 'migrations' are the target's applied ledger.
    Blocks on: unallowlisted one-sided versions, name mismatch, SQL hash
    mismatch (even if version and name match), statementCount != 1, and any
    ledger-only (expected_target_only) exception whose sqlHash is missing or
    differs from the target row's sqlHash, or whose target row has
    statementCount != 1 (drift.py historical verification rule).
    """
    validate_snapshot(ledger_snapshot, "ledger")
    _check_provenance(ledger_snapshot, "ledger", expected_source, expected_project_ref)
    allowed_repo, allowed_ledger_hashes = _validate_ledger_allowlist(allowlist)
    allowed_ledger = set(allowed_ledger_hashes)
    ledger = {r["version"]: r for r in ledger_snapshot["migrations"]}
    repo_only = sorted(set(repo) - set(ledger))
    ledger_only = sorted(set(ledger) - set(repo))
    unexpected_repo = [v for v in repo_only if v not in allowed_repo]
    unexpected_ledger = [v for v in ledger_only if v not in allowed_ledger]
    stale_allow = sorted((allowed_repo - set(repo_only)) | (allowed_ledger - set(ledger_only)))
    name_mismatch, hash_mismatch, shape_review = [], [], []
    for v in sorted(set(repo) & set(ledger)):
        row = ledger[v]
        if repo[v]["name"] != row["name"]:
            name_mismatch.append(v)
        if row["statementCount"] != 1:
            shape_review.append(v)
        if not sql_matches(repo[v]["text"], row["sqlHash"]):
            hash_mismatch.append(v)
    ledger_only_exception_problems = []
    for v in ledger_only:
        if v not in allowed_ledger:
            continue
        row, want = ledger[v], allowed_ledger_hashes[v]
        if want is None:
            ledger_only_exception_problems.append({"version": v, "problem": "exception sqlHash missing/malformed"})
        elif want != row.get("sqlHash"):
            ledger_only_exception_problems.append({"version": v, "problem": "exception sqlHash != target ledger sqlHash"})
        if row.get("statementCount") != 1:
            ledger_only_exception_problems.append({"version": v, "problem": "target statementCount != 1"})
    blocking = (unexpected_repo or unexpected_ledger or name_mismatch or hash_mismatch or shape_review
                or stale_allow or ledger_only_exception_problems)
    status = "drift" if blocking else ("expected" if repo_only or ledger_only else "clean")
    return _result(
        "migration_ledger", status,
        ledger_source=ledger_snapshot["source"], ledger_content_hash=ledger_snapshot["contentHash"],
        repo_count=len(repo), ledger_count=len(ledger),
        repo_only_count=len(repo_only), ledger_only_count=len(ledger_only),
        unexpected_repo_only=unexpected_repo, unexpected_ledger_only=unexpected_ledger,
        unused_allowlist_entries=stale_allow,
        name_mismatch=name_mismatch, sql_hash_mismatch=hash_mismatch,
        statement_shape_review=shape_review,
        ledger_only_exception_problems=ledger_only_exception_problems,
        latest_repo=max(repo) if repo else None,
        latest_ledger=max(ledger) if ledger else None,
    )


# --------------------------------------------------------------- catalog ----

def _validate_exception(exc, idx):
    req = ("environment", "identity", "allowed_change_type", "expected_before_hash",
           "expected_after_hash", "release_sha", "expires_at")
    if not isinstance(exc, dict) or set(exc) != set(req):
        raise InvalidInput("catalog exception %d must have exactly fields %s" % (idx, ", ".join(req)))
    if exc["environment"] not in SNAPSHOT_SOURCES:
        raise InvalidInput("catalog exception %d: bad environment" % idx)
    ident = exc["identity"]
    if not (isinstance(ident, list) and len(ident) == 2 and all(isinstance(x, str) and x for x in ident)):
        raise InvalidInput("catalog exception %d: identity must be [kind, identity]" % idx)
    ct = exc["allowed_change_type"]
    if ct not in CHANGE_TYPES:
        raise InvalidInput("catalog exception %d: bad allowed_change_type" % idx)
    before, after = exc["expected_before_hash"], exc["expected_after_hash"]
    if ct == "added" and (before is not None or not (isinstance(after, str) and SHA256_RE.match(after))):
        raise InvalidInput("catalog exception %d: 'added' needs before=null and 64-hex after" % idx)
    if ct == "removed" and (after is not None or not (isinstance(before, str) and SHA256_RE.match(before))):
        raise InvalidInput("catalog exception %d: 'removed' needs 64-hex before and after=null" % idx)
    if ct == "changed" and not all(isinstance(h, str) and SHA256_RE.match(h) for h in (before, after)):
        raise InvalidInput("catalog exception %d: 'changed' needs 64-hex before and after" % idx)
    if not isinstance(exc["release_sha"], str) or not SHA40_RE.match(exc["release_sha"]):
        raise InvalidInput("catalog exception %d: release_sha must be a full 40-hex SHA" % idx)
    _parse_ts(exc["expires_at"], "catalog exception %d expires_at" % idx)


def catalog_differences(baseline, candidate):
    """drift.py compare() semantics: schema + history diffs with before/after hashes."""
    out = {"schema": [], "history": []}
    for collection, target, identity in (
        ("objects", "schema", lambda x: (x["kind"], x["identity"])),
        ("migrations", "history", lambda x: (x["version"],)),
    ):
        before = {identity(x): x for x in baseline[collection]}
        after = {identity(x): x for x in candidate[collection]}
        for key in sorted(before.keys() | after.keys()):
            a, b = before.get(key), after.get(key)
            if a == b:
                continue
            out[target].append({
                "identity": list(key),
                "change": "added" if a is None else "removed" if b is None else "changed",
                "beforeHash": digest(a) if a is not None else None,
                "afterHash": digest(b) if b is not None else None,
            })
    return out


def check_catalog_drift(baseline, candidate, exceptions=None, environment=None,
                        release_sha=None, now=None):
    """Compare an expected baseline snapshot with a live target snapshot.

    exceptions: list of bound approvals. Each must match environment,
    identity, change direction, before/after hash, release SHA and be
    unexpired. Any unmatched difference OR any rejected/unused exception
    blocks. History (migration ledger) differences always block.
    """
    validate_snapshot(baseline, "baseline")
    validate_snapshot(candidate, "candidate")
    if baseline["catalogQueryHash"] != candidate["catalogQueryHash"]:
        raise InvalidInput("catalog query differs; recapture both with one query version")
    if baseline["source"] in HOSTED_SOURCES and candidate["source"] in HOSTED_SOURCES \
            and baseline["projectRef"] != candidate["projectRef"]:
        raise InvalidInput("hosted baseline/candidate project mismatch")
    if environment is not None and candidate["source"] != environment:
        raise InvalidInput("candidate source %r != environment %r" % (candidate["source"], environment))
    exceptions = exceptions or []
    if not isinstance(exceptions, list):
        raise InvalidInput("catalog exceptions must be a JSON list")
    for i, e in enumerate(exceptions):
        _validate_exception(e, i)
    if exceptions and (environment is None or release_sha is None):
        raise InvalidInput("catalog exceptions require --environment and --release-sha")
    if release_sha is not None and not SHA40_RE.match(release_sha):
        raise InvalidInput("release_sha must be a full 40-hex SHA")
    now = now or datetime.now(timezone.utc)
    diffs = catalog_differences(baseline, candidate)
    rejected, usable = [], []
    for i, e in enumerate(exceptions):
        reasons = []
        if e["environment"] != environment:
            reasons.append("wrong environment")
        if e["release_sha"] != release_sha:
            reasons.append("wrong release_sha")
        if _parse_ts(e["expires_at"], "expires_at") <= now:
            reasons.append("expired")
        if reasons:
            rejected.append({"index": i, "identity": e["identity"], "reasons": reasons})
        else:
            usable.append(i)
    used, unexpected, approved = set(), [], []
    for d in diffs["schema"]:
        match = None
        for i in usable:
            e = exceptions[i]
            if i in used or e["identity"] != d["identity"]:
                continue
            if e["allowed_change_type"] == d["change"] and e["expected_before_hash"] == d["beforeHash"] \
                    and e["expected_after_hash"] == d["afterHash"]:
                match = i
                break
        if match is None:
            unexpected.append(dict(d, reason="no matching bound exception (identity/direction/hash)"))
        else:
            used.add(match)
            approved.append(dict(d, exception_index=match))
    unused = [{"index": i, "identity": exceptions[i]["identity"]} for i in usable if i not in used]
    history_unexpected = list(diffs["history"])
    blocking = unexpected or history_unexpected or rejected or unused
    status = "drift" if blocking else ("expected" if approved else "clean")
    return _result(
        "catalog", status,
        baseline_hash=baseline["contentHash"], candidate_hash=candidate["contentHash"],
        baseline_source=baseline["source"], candidate_source=candidate["source"],
        baseline_objects=len(baseline["objects"]), candidate_objects=len(candidate["objects"]),
        approved_differences=approved, unexpected=unexpected, history_differences=history_unexpected,
        rejected_exceptions=rejected, unused_exceptions=unused,
    )


# ---------------------------------------------------------- dependencies ----

def _logical_requirement_lines(text):
    logical, buf = [], ""
    for raw in text.splitlines():
        stripped = raw.strip()
        if stripped.startswith("#"):
            line = ""
        else:
            line = re.split(r"\s#", raw, maxsplit=1)[0].rstrip()
        if line.endswith("\\"):
            buf += line[:-1] + " "
            continue
        buf += line
        if buf.strip():
            logical.append(" ".join(buf.split()))
        buf = ""
    if buf.strip():
        logical.append(" ".join(buf.split()))
    return logical


def validate_requirements(text):
    """Strict hashed-requirements validation.

    Every logical requirement needs an exact name==version pin (optional
    extras / environment marker) and >= 1 full --hash=sha256:<64 hex>.
    Any directive line (-r, -c, -e, -i, -f, --index-url, --extra-index-url,
    --find-links, or any other option) is rejected: nested/indirect inputs
    are not supported by this gate. An empty file is rejected.
    Returns {"entries": n, "problems": [...]}.
    """
    problems, names = [], set()
    logical = _logical_requirement_lines(text)
    if not logical:
        return {"entries": 0, "problems": ["empty requirements file (no pinned entries)"]}
    for item in logical:
        if item.startswith("-"):
            problems.append("unsupported directive: %s" % item.split()[0])
            continue
        head, sep, tail = item.partition(" --hash=")
        tokens = ("--hash=" + tail).split() if sep else []
        name = re.split(r"[\[=<>!~; ]", head, maxsplit=1)[0]
        if not REQ_HEAD_RE.match(head.strip()):
            problems.append("not an exact name==version pin: %s" % head.strip()[:80])
        if not tokens:
            problems.append("missing --hash=sha256 for %s" % name)
        elif any(not REQ_HASH_RE.match(t) for t in tokens):
            problems.append("malformed hash for %s" % name)
        key = name.lower().replace("_", "-").replace(".", "-")
        if key in names:
            problems.append("duplicate requirement %s" % name)
        names.add(key)
    return {"entries": len(logical), "problems": problems}


def check_dependency_drift(repo_root, pins=None, paths=None):
    pins = dict(DEFAULT_PINS, **(pins or {}))
    paths = dict(DEFAULT_PATHS, **(paths or {}))
    root = Path(repo_root)
    if not root.is_dir():
        raise InvalidInput("repo root not found: %s" % repo_root)
    findings, observed = [], {}

    def read(rel):
        p = root / rel
        if p.is_symlink():
            findings.append({"item": rel, "problem": "symlink not allowed"})
            return None
        if not p.is_file():
            findings.append({"item": rel, "problem": "missing"})
            return None
        return p.read_text(encoding="utf-8")

    nv = read(paths["nvmrc"])
    if nv is not None:
        observed["node_nvmrc"] = nv.strip()
        if nv.strip().lstrip("v") != pins["node_nvmrc"]:
            findings.append({"item": "node_nvmrc", "expected": pins["node_nvmrc"], "actual": nv.strip()})
    pj = read(paths["package_json"])
    if pj is not None:
        try:
            pm = json.loads(pj).get("packageManager")
        except json.JSONDecodeError as exc:
            raise InvalidInput("package.json malformed: %s" % exc)
        observed["npm_package_manager"] = pm
        if pm != pins["npm_package_manager"]:
            findings.append({"item": "npm_package_manager", "expected": pins["npm_package_manager"], "actual": pm})
    rt = read(paths["runtime_txt"])
    if rt is not None:
        observed["python_runtime"] = rt.strip()
        if rt.strip() != pins["python_runtime"]:
            findings.append({"item": "python_runtime", "expected": pins["python_runtime"], "actual": rt.strip()})
    coverage = {}
    if not pins["hashed_requirements"]:
        findings.append({"item": "hashed_requirements", "problem": "no requirements files configured"})
    for rel in pins["hashed_requirements"]:
        txt = read(rel)
        if txt is None:
            continue
        res = validate_requirements(txt)
        coverage[rel] = {"entries": res["entries"], "problems": res["problems"][:20]}
        if res["problems"]:
            findings.append({"item": rel, "problem": "requirements not strictly pinned+hashed",
                             "count": len(res["problems"])})
    return _result("dependencies", "drift" if findings else "clean",
                   findings=findings, observed=observed, requirements=coverage)


# ------------------------------------------------------ artifacts/types ----

def _parse_sidecar(text, sidecar_name):
    parts = text.strip().split()
    if len(parts) != 2 or not SHA256_RE.match(parts[0]):
        raise InvalidInput("invalid sha256 sidecar %s (expected '<sha256>  <file>')" % sidecar_name)
    target = parts[1].lstrip("*")
    if "/" in target:
        raise InvalidInput("sidecar %s target must be a bare filename" % sidecar_name)
    _safe_relpath(target, "sidecar target")
    return parts[0], target


def _walk_theme_source(src):
    files, problems = {}, []
    for dirpath, dirnames, filenames in os.walk(src, followlinks=False):
        for d in list(dirnames):
            if os.path.islink(os.path.join(dirpath, d)):
                problems.append("symlinked directory in theme source: %s" % d)
                dirnames.remove(d)
        for name in filenames:
            if name in THEME_EXCLUDED_NAMES:
                continue
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, src).replace(os.sep, "/")
            if os.path.islink(full):
                problems.append("symlink in theme source: %s" % rel)
                continue
            files[rel] = full
    return files, problems


def check_theme(theme_zip, theme_source_dir):
    """Offline UNSIGNED integrity check of the theme archive.

    Verifies: manifest fileChecksums non-empty with safe paths; bidirectional
    membership between source files and fileChecksums; bidirectional
    membership between zip members and fileChecksums; zip member bytes and
    source bytes match fileChecksums. It does NOT verify the manifest
    'signature' (that requires SITEFORGE_THEME_SIGNING_KEY and runs in CI via
    `npm run siteforge:artifacts:drift-check`).
    """
    findings = []
    src = Path(theme_source_dir)
    try:
        zf = zipfile.ZipFile(theme_zip)
    except (zipfile.BadZipFile, OSError) as exc:
        raise InvalidInput("theme archive unreadable: %s" % exc)
    with zf:
        try:
            manifest = json.loads(zf.read(THEME_PREFIX + THEME_MANIFEST))
        except (KeyError, json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise InvalidInput("theme archive manifest unreadable: %s" % exc)
        sums = manifest.get("fileChecksums") if isinstance(manifest, dict) else None
        if not isinstance(sums, dict) or not sums:
            raise InvalidInput("theme manifest fileChecksums missing or empty")
        for rel, dg in sums.items():
            _safe_relpath(rel, "manifest")
            if not isinstance(dg, str) or not SHA256_RE.match(dg):
                raise InvalidInput("theme manifest checksum malformed for %s" % rel)
        members = {}
        seen_names = set()
        for info in zf.infolist():
            name = info.filename
            # Inspect EVERY entry (directories included) BEFORE any filtering.
            if "\x00" in name or "\\" in name or name.startswith("/"):
                findings.append("unsafe zip entry name: %r" % name)
                continue
            is_dir = name.endswith("/")
            mode = (info.external_attr >> 16) & 0o170000
            if mode == 0o120000:
                findings.append("symlink zip entry: %s" % name)
                continue
            stripped = name.rstrip("/")
            if not stripped or any(part in ("..", "", ".") for part in stripped.split("/")):
                findings.append("unsafe zip entry path: %r" % name)
                continue
            if stripped in seen_names:
                findings.append("duplicate zip entry: %s" % stripped)
                continue
            seen_names.add(stripped)
            if is_dir:
                if not (name.startswith(THEME_PREFIX) or name == THEME_PREFIX):
                    findings.append("zip directory outside %s: %s" % (THEME_PREFIX, name))
                continue
            if not name.startswith(THEME_PREFIX):
                findings.append("zip member outside %s: %s" % (THEME_PREFIX, name))
                continue
            rel = name[len(THEME_PREFIX):]
            try:
                _safe_relpath(rel, "zip member")
            except InvalidInput as exc:
                findings.append(str(exc))
                continue
            if stat.S_ISLNK(info.external_attr >> 16):
                findings.append("symlink zip member: %s" % rel)
                continue
            if rel == THEME_MANIFEST:
                continue
            members[rel] = _sha256_bytes(zf.read(info))
    zip_unmanifested = sorted(set(members) - set(sums))
    zip_missing = sorted(set(sums) - set(members))
    zip_mismatched = sorted(r for r in set(sums) & set(members) if members[r] != sums[r])
    if src.is_dir() and not src.is_symlink():
        src_files, src_problems = _walk_theme_source(src)
    else:
        src_files, src_problems = {}, ["theme source dir missing"]
    findings += src_problems
    src_unmanifested = sorted(set(src_files) - set(sums))
    src_missing = sorted(set(sums) - set(src_files))
    src_mismatched = sorted(r for r in set(sums) & set(src_files) if _sha256_file(src_files[r]) != sums[r])
    return {
        "manifest_git_sha": manifest.get("gitSha"),
        "manifest_theme_version": manifest.get("themeVersion"),
        "files_in_manifest": len(sums),
        "signature": "present_unverified_offline" if manifest.get("signature") else "absent",
        "signature_verification": "CI only: SITEFORGE_THEME_SIGNING_KEY via npm run siteforge:artifacts:drift-check",
        "zip_unmanifested": zip_unmanifested, "zip_missing": zip_missing, "zip_mismatched": zip_mismatched,
        "source_unmanifested": src_unmanifested, "source_missing": src_missing,
        "source_mismatched": src_mismatched, "problems": findings,
    }


def check_artifact_and_types_drift(repo_root, paths=None, types_expected_sha256=None,
                                   inventory=None, strict=False):
    """strict=True (check-release): optional_offline targets must be present."""
    paths = dict(DEFAULT_PATHS, **(paths or {}))
    inventory = ARTIFACT_INVENTORY if inventory is None else inventory
    root = Path(repo_root)
    assets = root / paths["runtime_assets"]
    if assets.is_symlink() or not assets.is_dir():
        raise InvalidInput("runtime-assets dir not found (or symlink): %s" % assets)
    artifacts, findings, notes = [], [], []
    known_sidecars = {e["sidecar"] for e in inventory}
    for sidecar in sorted(assets.glob("*.sha256")):
        if sidecar.name not in known_sidecars:
            findings.append({"item": sidecar.name, "problem": "sidecar not in required inventory"})
    for entry in inventory:
        sc = assets / entry["sidecar"]
        row = {"sidecar": entry["sidecar"], "target": entry["target"]}
        if sc.is_symlink() or not sc.is_file():
            row["state"] = "sidecar_missing"
            findings.append({"item": entry["sidecar"], "problem": "required sidecar missing or symlink"})
            artifacts.append(row)
            continue
        expected, target = _parse_sidecar(sc.read_text(encoding="utf-8"), sc.name)
        row["expected"] = expected
        if target != entry["target"]:
            findings.append({"item": entry["sidecar"], "problem": "sidecar names %s, inventory expects %s"
                             % (target, entry["target"])})
        tpath = assets / entry["target"]
        if tpath.is_symlink():
            row["state"] = "symlink"
            findings.append({"item": entry["target"], "problem": "artifact is a symlink"})
        elif not tpath.is_file():
            row["state"] = "absent"
            if entry.get("optional_offline") and not strict:
                notes.append("%s absent locally (gitignored/downloaded at build); required in check-release"
                             % entry["target"])
            else:
                findings.append({"item": entry["target"], "problem": "artifact missing"})
        else:
            actual = _sha256_file(tpath)
            row["state"] = "match" if actual == expected else "mismatch"
            if actual != expected:
                findings.append({"item": entry["target"], "problem": "sha256 mismatch"})
        artifacts.append(row)
    theme = None
    theme_zip = assets / THEME_ZIP
    theme_src = root / paths["theme_source"]
    if not (theme_src.is_dir() and not theme_src.is_symlink()):
        findings.append({"item": paths["theme_source"], "problem": "theme source dir missing"})
    if theme_zip.is_file() and not theme_zip.is_symlink():
        theme = check_theme(theme_zip, theme_src)
        bad = (theme["zip_unmanifested"] + theme["zip_missing"] + theme["zip_mismatched"]
               + theme["source_unmanifested"] + theme["source_missing"] + theme["source_mismatched"]
               + theme["problems"])
        if bad:
            findings.append({"item": THEME_ZIP, "problem": "theme zip/source differs from archive manifest",
                             "files": bad[:50]})
    types_state = "not_checked"
    tfile = root / paths["types_file"]
    if types_expected_sha256 is not None:
        if not SHA256_RE.match(types_expected_sha256):
            raise InvalidInput("types expected sha256 malformed")
        if tfile.is_symlink() or not tfile.is_file():
            findings.append({"item": paths["types_file"], "problem": "missing"})
            types_state = "missing"
        elif _sha256_file(tfile) != types_expected_sha256:
            findings.append({"item": paths["types_file"], "problem": "generated types differ from expected"})
            types_state = "mismatch"
        else:
            types_state = "match"
    return _result("artifacts_and_types", "drift" if findings else ("expected" if notes else "clean"),
                   artifacts=artifacts, findings=findings, notes=notes, theme=theme, types=types_state,
                   strict=strict)


# ------------------------------------------------------------------- CLI ----

def _exit_for(results):
    return EXIT_DRIFT if any(r["status"] == "drift" for r in results) else EXIT_OK


def _opt_json(path):
    return _load_json(path) if path else None


def _cmd_ledger(a):
    if a.release_sha is not None and not SHA40_RE.match(a.release_sha):
        raise InvalidInput("--release-sha must be a full 40-hex SHA")
    results = [check_migration_ledger(repo_migrations(a.migrations_dir), _load_json(a.ledger_json),
                                      _opt_json(a.allowlist), a.expected_source, a.expected_project_ref)]
    return results, {"partial": True, "release_evidence": False,
                     "omitted_checks": ["all checks not named in this subcommand"],
                     "release_sha": a.release_sha}


def _git(repo_root, *args):
    """Run one read-only git query. Never uses a shell or user-supplied command strings."""
    try:
        proc = subprocess.run(["git", "-C", str(repo_root), "--no-optional-locks"] + list(args),
                              capture_output=True, text=True, timeout=30, check=False,
                              env=dict(os.environ, GIT_TERMINAL_PROMPT="0"))
    except (OSError, subprocess.SubprocessError) as exc:
        return None, "git unavailable: %s" % type(exc).__name__
    if proc.returncode != 0:
        return None, "git %s failed (exit %d)" % (args[0], proc.returncode)
    return proc.stdout, None


def check_checkout_identity(repo_root, release_sha):
    """Require a clean git checkout whose HEAD is exactly release_sha."""
    problems = []
    head, err = _git(repo_root, "rev-parse", "--verify", "HEAD")
    head = head.strip() if head is not None else None
    if err:
        problems.append("not a readable git checkout: " + err)
    elif not SHA40_RE.match(head or ""):
        problems.append("HEAD is not a full 40-hex SHA")
    elif head != release_sha:
        problems.append("HEAD %s does not match --release-sha %s" % (head, release_sha))
    if not err:
        status, serr = _git(repo_root, "status", "--porcelain", "--untracked-files=all")
        if serr:
            problems.append("git status unavailable: " + serr)
        elif status.strip():
            problems.append("working tree is not clean (%d changed or untracked paths)"
                            % len(status.strip().splitlines()))
    if problems:
        return _result("checkout_identity", "drift", problems=problems, verified_head_sha=None)
    return _result("checkout_identity", "clean", problems=[], verified_head_sha=head)


def check_snapshot_consistency(ledger, candidate):
    """The ledger and live candidate must come from the same capture of the same target."""
    mismatched = [field for field in ("source", "projectRef", "catalogQueryHash", "migrations")
                  if ledger.get(field) != candidate.get(field)]
    if mismatched:
        return _result("snapshot_consistency", "drift", mismatched_fields=mismatched)
    return _result("snapshot_consistency", "clean", mismatched_fields=[])


def _cmd_catalog(a):
    return [check_catalog_drift(_load_json(a.baseline), _load_json(a.candidate), _opt_json(a.exceptions),
                                a.environment, a.release_sha)]


def _cmd_deps(a):
    return [check_dependency_drift(a.repo_root, _opt_json(a.expected_pins))]


def _cmd_artifacts(a):
    return [check_artifact_and_types_drift(a.repo_root, types_expected_sha256=a.types_expected_sha256)]


OFFLINE_OMITTED = ["migration_ledger (needs live target ledger snapshot)",
                   "catalog (needs expected baseline + live target snapshots)",
                   "signed theme verification (CI only, SITEFORGE_THEME_SIGNING_KEY)"]


def _cmd_offline(a):
    results = _cmd_deps(a) + _cmd_artifacts(a)
    omitted = list(OFFLINE_OMITTED)
    if a.types_expected_sha256 is None:
        omitted.append("types stamp (no --types-expected-sha256)")
    return results, {"partial": True, "release_evidence": False, "omitted_checks": omitted}


def _cmd_release(a):
    for name in ("repo_root", "ledger_json", "baseline", "candidate", "environment", "release_sha",
                 "expected_project_ref", "types_expected_sha256"):
        if not getattr(a, name, None):
            raise InvalidInput("check-release requires --%s" % name.replace("_", "-"))
    if a.environment not in HOSTED_SOURCES:
        raise InvalidInput("check-release --environment must be staging or production")
    if not SHA40_RE.match(a.release_sha):
        raise InvalidInput("--release-sha must be a full 40-hex SHA")
    if not PROJECT_REF_RE.match(a.expected_project_ref):
        raise InvalidInput("--expected-project-ref must be a 20-char Supabase ref")
    root = Path(a.repo_root)
    candidate = _load_json(a.candidate)
    validate_snapshot(candidate, "candidate")
    _check_provenance(candidate, "candidate", a.environment, a.expected_project_ref)
    # Load each snapshot once so every check and the report hashes describe the same bytes.
    ledger = _load_json(a.ledger_json)
    validate_snapshot(ledger, "ledger")
    _check_provenance(ledger, "ledger", a.environment, a.expected_project_ref)
    baseline = _load_json(a.baseline)
    validate_snapshot(baseline, "baseline")
    identity = check_checkout_identity(root, a.release_sha)
    results = [identity,
               check_snapshot_consistency(ledger, candidate),
               check_dependency_drift(root, _opt_json(a.expected_pins)),
               check_artifact_and_types_drift(root, types_expected_sha256=a.types_expected_sha256, strict=True),
               check_migration_ledger(repo_migrations(root / DEFAULT_PATHS["migrations_dir"]),
                                      ledger, _opt_json(a.ledger_allowlist),
                                      a.environment, a.expected_project_ref),
               check_catalog_drift(baseline, candidate, _opt_json(a.catalog_exceptions),
                                   a.environment, a.release_sha)]
    return results, {"partial": False, "release_evidence": True, "omitted_checks": [
        "signed theme verification (CI only, SITEFORGE_THEME_SIGNING_KEY)"],
        "environment": a.environment, "release_sha": a.release_sha,
        "verified_head_sha": identity["verified_head_sha"],
        "ledger_snapshot_hash": ledger["contentHash"], "baseline_snapshot_hash": baseline["contentHash"],
        "candidate_snapshot_hash": candidate["contentHash"]}


def build_parser():
    p = argparse.ArgumentParser(description="OneClick read-only drift gate (inert draft)")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("check-ledger")
    s.add_argument("--migrations-dir", required=True)
    s.add_argument("--ledger-json", required=True, help="format-2 snapshot of the target")
    s.add_argument("--allowlist")
    s.add_argument("--expected-source", choices=SNAPSHOT_SOURCES)
    s.add_argument("--expected-project-ref")
    s.add_argument("--release-sha", help="optional 40-hex release SHA recorded in the report")
    s.set_defaults(fn=_cmd_ledger)
    s = sub.add_parser("check-catalog")
    s.add_argument("--baseline", required=True)
    s.add_argument("--candidate", required=True)
    s.add_argument("--exceptions")
    s.add_argument("--environment", choices=SNAPSHOT_SOURCES)
    s.add_argument("--release-sha")
    s.set_defaults(fn=_cmd_catalog)
    s = sub.add_parser("check-deps")
    s.add_argument("--repo-root", required=True)
    s.add_argument("--expected-pins")
    s.set_defaults(fn=_cmd_deps)
    s = sub.add_parser("check-artifacts")
    s.add_argument("--repo-root", required=True)
    s.add_argument("--types-expected-sha256")
    s.set_defaults(fn=_cmd_artifacts)
    s = sub.add_parser("check-offline")
    s.add_argument("--repo-root", required=True)
    s.add_argument("--expected-pins")
    s.add_argument("--types-expected-sha256")
    s.set_defaults(fn=_cmd_offline)
    s = sub.add_parser("check-release")
    s.add_argument("--repo-root", required=True)
    s.add_argument("--expected-pins")
    s.add_argument("--types-expected-sha256", required=True)
    s.add_argument("--ledger-json", required=True)
    s.add_argument("--ledger-allowlist")
    s.add_argument("--baseline", required=True)
    s.add_argument("--candidate", required=True)
    s.add_argument("--catalog-exceptions")
    s.add_argument("--environment", required=True, choices=HOSTED_SOURCES)
    s.add_argument("--release-sha", required=True)
    s.add_argument("--expected-project-ref", required=True)
    s.set_defaults(fn=_cmd_release)
    return p


def main(argv=None):
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return EXIT_INVALID if exc.code else EXIT_OK
    try:
        out = args.fn(args)
    except (InvalidInput, OSError, UnicodeDecodeError) as exc:
        print(json.dumps({"inert_draft": True, "status": "invalid_input", "exit_code": EXIT_INVALID,
                          "error": str(exc)}, indent=2))
        return EXIT_INVALID
    results, meta = out if isinstance(out, tuple) else (out, {"partial": True, "release_evidence": False,
                                                              "omitted_checks": ["all checks not named in this subcommand"]})
    code = _exit_for(results)
    report = {"inert_draft": True, "exit_code": code, "command": args.cmd,
              "executed_checks": [r["check"] for r in results],
              "expected_differences": [r["check"] for r in results if r["status"] == "expected"],
              "results": results}
    report.update(meta)
    print(json.dumps(report, indent=2, sort_keys=True))
    return code


if __name__ == "__main__":
    sys.exit(main())
