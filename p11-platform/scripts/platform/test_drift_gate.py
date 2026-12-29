#!/usr/bin/env python3
"""Hermetic unittest suite for drift_gate.py (stdlib only).

Pure in-memory tests run everywhere. Tests that need fixture files use
tempfile.TemporaryDirectory and are marked @needs_write: they are SKIPPED when
ONECLICK_DRAFT_NO_WRITE=1 so the suite can run in an OS-enforced read-only
sandbox. Run only this file there:

    ONECLICK_DRAFT_NO_WRITE=1 python3 -B -m unittest discover -s p11-platform/scripts/platform -p test_drift_gate.py -v

(the other suites in scripts/platform/ create temporary fixture files, so do
not use the unrestricted discover pattern in a read-only sandbox). The single live-repo smoke test is
READ-ONLY and only asserts structured output; it never pins moving values such
as the concurrent Wave 2B types/supabase.ts contents.
"""
import contextlib
import copy
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import drift_gate as dg  # noqa: E402

LIVE_REPO = Path(__file__).resolve().parents[3]
NO_WRITE = os.environ.get("ONECLICK_DRAFT_NO_WRITE") == "1"
needs_write = unittest.skipIf(NO_WRITE, "needs-write: skipped under --no-write")
REL = "a" * 40
REF = "lmjmutuggvzuadwreqxx"
NOW = datetime(2026, 12, 29, 12, 0, tzinfo=timezone.utc)
QHASH = "c" * 64


def sha(b):
    return hashlib.sha256(b).hexdigest()


def md5(t):
    return hashlib.md5(t.encode()).hexdigest()


def run_cli(argv):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(io.StringIO()):
        code = dg.main(argv)
    return code, buf.getvalue()


def snap(objects=None, migrations=None, source="production", ref=REF, **over):
    s = {"formatVersion": 2, "source": source, "projectRef": ref,
         "capturedAt": "2026-12-29T10:00:00+00:00", "catalogQueryHash": QHASH,
         "serverVersion": "17.6", "objects": objects if objects is not None else [],
         "migrations": migrations if migrations is not None else []}
    s.update(over)
    s["contentHash"] = dg.digest({k: v for k, v in s.items() if k != "contentHash"})
    return s


def mig(version, name, text="select 1;\n", count=1, strip=True):
    body = text[:-2] if strip and text.endswith(";\n") else text
    return {"version": version, "name": name, "sqlHash": md5(body), "statementCount": count}


OBJ_A = {"kind": "table", "identity": "public.a", "value": {"cols": ["id"]}}
OBJ_F = {"kind": "function", "identity": "public.f()", "value": {"body": "x"}}


def exc_for(diff, **over):
    e = {"environment": "production", "identity": diff["identity"], "allowed_change_type": diff["change"],
         "expected_before_hash": diff["beforeHash"], "expected_after_hash": diff["afterHash"],
         "release_sha": REL, "expires_at": "2026-12-30T00:00:00+00:00"}
    e.update(over)
    return e


GOOD_REQ = ("# comment\nfastapi==0.1 \\\n    --hash=sha256:%s \\\n    --hash=sha256:%s\n    # via x\n"
            "uvicorn[standard]==0.30 ; python_version >= \"3.11\" \\\n    --hash=sha256:%s\n"
            % ("a" * 64, "b" * 64, "d" * 64))


GIT_ENV = dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0")


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), "-c", "user.name=Drift Test", "-c", "user.email=drift@test.invalid",
                           "-c", "commit.gpgsign=false", "-c", "core.hooksPath=" + os.devnull] + list(args),
                          capture_output=True, text=True, check=True, env=GIT_ENV).stdout.strip()


def commit_repo(repo):
    """Turn a fixture tree into a one-commit git checkout and return its exact HEAD SHA."""
    git(repo, "init", "-q")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "fixture")
    return git(repo, "rev-parse", "HEAD")


def make_repo(root, *, nvmrc="24.21.0", pm="npm@11.12.1", runtime="python-3.11.16", req=GOOD_REQ,
              theme_edit=False, artifact_mismatch=False, drop_artifact=None, extra_source=None,
              zip_extra=None, zip_tamper=False, empty_checksums=False, zip_raw=None):
    r = Path(root)
    web = r / "p11-platform/apps/web"
    assets = web / "runtime-assets"
    assets.mkdir(parents=True)
    (web / "types").mkdir()
    (web / ".nvmrc").write_text(nvmrc + "\n")
    (web / "package.json").write_text(json.dumps({"packageManager": pm}))
    (web / "types/supabase.ts").write_text("export type Database = {}\n")
    de = r / "p11-platform/services/data-engine"
    de.mkdir(parents=True)
    (de / "runtime.txt").write_text(runtime + "\n")
    (de / "requirements.txt").write_text(req)
    (de / "requirements-brain.txt").write_text(GOOD_REQ)
    migd = r / "p11-platform/supabase/migrations"
    migd.mkdir(parents=True)
    for v in ("20260101000000_a", "20260102000000_b"):
        (migd / (v + ".sql")).write_text("select 1;\n")
    theme = r / "wordpress-theme/oneclick-siteforge"
    (theme / "assets/js").mkdir(parents=True)
    (theme / "acf-json").mkdir()
    (theme / "acf-json/.gitkeep").write_text("")  # excluded, as in build-siteforge-theme.mjs
    files = {"assets/js/analytics.js": b"console.log('a')\n", "style.css": b"/* theme */\n"}
    for rel, data in files.items():
        (theme / rel).write_bytes(data)
    manifest = {"gitSha": "0" * 40, "themeVersion": "9.9.9", "signature": "sig-placeholder",
                "fileChecksums": {} if empty_checksums else {k: sha(v) for k, v in files.items()}}
    zpath = assets / "oneclick-siteforge.zip"
    with zipfile.ZipFile(zpath, "w") as zf:
        zf.writestr("oneclick-siteforge/build-manifest.json", json.dumps(manifest))
        for rel, data in files.items():
            zf.writestr("oneclick-siteforge/" + rel, b"tampered\n" if zip_tamper and rel == "style.css" else data)
        if zip_extra:
            zf.writestr(zip_extra, b"x")
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")  # zipfile warns on deliberate duplicate names
            for entry, data in (zip_raw or []):
                zf.writestr(entry, data)
    if theme_edit:
        (theme / "assets/js/analytics.js").write_bytes(b"console.log('edited')\n")
    if extra_source:
        (theme / extra_source).write_bytes(b"unmanifested\n")

    def sidecar(target, data, wrong=False):
        if target != drop_artifact:
            (assets / target).write_bytes(data)
        (assets / (target + ".sha256" if not target.endswith(".manifest.json")
                   else target.replace(".manifest.json", ".manifest.sha256"))).write_text(
            "%s  %s\n" % ("f" * 64 if wrong else sha(data), target))
    sidecar("advanced-custom-fields-pro.zip", b"acf")
    sidecar("oneclick-siteforge-runtime.zip", b"runtime")
    sidecar("oneclick-siteforge-runtime.zip.manifest.json", b"{}")
    zbytes = zpath.read_bytes()
    (assets / "oneclick-siteforge.zip.sha256").write_text(
        "%s  oneclick-siteforge.zip\n" % ("f" * 64 if artifact_mismatch else sha(zbytes)))
    return r


# ------------------------------------------------------------ snapshots ----

class SnapshotValidationTests(unittest.TestCase):
    def test_valid(self):
        dg.validate_snapshot(snap([OBJ_A], [mig("20260101000000", "a")]))
        dg.validate_snapshot(snap(source="staging", ref="b" * 20))
        dg.validate_snapshot(snap(source="local", ref="local:p11-platform:postgres"))

    def test_rejections(self):
        good = snap([OBJ_A], [mig("20260101000000", "a")])
        bad = []
        for k, v in (("formatVersion", 1), ("source", "prod"), ("projectRef", "SHORT"),
                     ("catalogQueryHash", "x"), ("capturedAt", "2026-12-29T10:00:00"),
                     ("serverVersion", "")):
            s = copy.deepcopy(good)
            s[k] = v
            s["contentHash"] = dg.digest({a: b for a, b in s.items() if a != "contentHash"})
            bad.append(s)
        tampered = copy.deepcopy(good)
        tampered["serverVersion"] = "99"
        bad.append(tampered)  # contentHash stale
        for obj in ({"kind": "t", "identity": "x"}, {"kind": "t", "identity": "x", "value": {}},
                    {"kind": "t", "identity": "x", "value": {"a": 1}, "hash": "nothex"}):
            bad.append(snap([obj]))
        bad.append(snap([OBJ_A, OBJ_A]))
        for m in ({"version": "2026", "name": "a", "sqlHash": "0" * 32, "statementCount": 1},
                  {"version": "20260101000000", "name": "a", "statementCount": 1},
                  {"version": "20260101000000", "name": "a", "sqlHash": "z" * 32, "statementCount": 1},
                  {"version": "20260101000000", "name": "a", "sqlHash": "0" * 32, "statementCount": -1},
                  {"version": "20260101000000", "name": "a", "sqlHash": "0" * 32, "statementCount": True}):
            bad.append(snap([], [m]))
        bad.append(snap([], [mig("20260101000000", "a"), mig("20260101000000", "a")]))
        for s in bad:
            with self.assertRaises(dg.InvalidInput, msg=str(s)[:200]):
                dg.validate_snapshot(s)

    def test_digest_matches_drift_py_rule(self):
        self.assertEqual(dg.digest({"b": 1, "a": "é"}),
                         hashlib.sha256('{"a":"é","b":1}'.encode()).hexdigest())


# --------------------------------------------------------------- ledger ----

def repo_of(**entries):
    return {v: {"name": n, "text": t} for v, (n, t) in entries.items()}


class LedgerTests(unittest.TestCase):
    R = {"20260101000000": {"name": "a", "text": "select 1;\n"}}

    def test_clean_with_both_hash_forms(self):
        for strip in (True, False):
            r = dg.check_migration_ledger(self.R, snap(migrations=[mig("20260101000000", "a", strip=strip)]))
            self.assertEqual(r["status"], "clean")

    def test_hash_mismatch_blocks_even_if_name_matches(self):
        led = snap(migrations=[mig("20260101000000", "a", text="select 2;\n")])
        r = dg.check_migration_ledger(self.R, led)
        self.assertEqual(r["status"], "drift")
        self.assertEqual(r["sql_hash_mismatch"], ["20260101000000"])

    def test_statement_count_review_blocks(self):
        r = dg.check_migration_ledger(self.R, snap(migrations=[mig("20260101000000", "a", count=3)]))
        self.assertEqual(r["status"], "drift")
        self.assertEqual(r["statement_shape_review"], ["20260101000000"])

    def test_name_mismatch(self):
        r = dg.check_migration_ledger(self.R, snap(migrations=[mig("20260101000000", "renamed")]))
        self.assertEqual(r["name_mismatch"], ["20260101000000"])
        self.assertEqual(r["status"], "drift")

    def test_one_sided_and_allowlist(self):
        repo = dict(self.R, **{"20260103000000": {"name": "c", "text": "x;\n"}})
        led = snap(migrations=[mig("20260101000000", "a"), mig("20260104000000", "d")])
        self.assertEqual(dg.check_migration_ledger(repo, led)["status"], "drift")
        d_hash = mig("20260104000000", "d")["sqlHash"]
        r = dg.check_migration_ledger(repo, led, {"repo_only": ["20260103000000"],
                                                  "ledger_only": [{"version": "20260104000000", "sqlHash": d_hash}]})
        self.assertEqual(r["status"], "expected")
        r = dg.check_migration_ledger(repo, led, {"repo_only": ["20260103000000", "20260109000000"],
                                                  "ledger_only": [{"version": "20260104000000", "sqlHash": d_hash}]})
        self.assertEqual(r["status"], "drift")
        self.assertEqual(r["unused_allowlist_entries"], ["20260109000000"])

    def test_ledger_only_exception_requires_sqlhash_and_single_statement(self):
        good_row = mig("20260104000000", "d")
        allow = {"ledger_only": [{"version": "20260104000000", "sqlHash": good_row["sqlHash"]}]}
        r = dg.check_migration_ledger(self.R, snap(migrations=[mig("20260101000000", "a"), good_row]), allow)
        self.assertEqual(r["status"], "expected")
        self.assertEqual(r["ledger_only_exception_problems"], [])
        # statementCount != 1 on the target-only row blocks.
        r = dg.check_migration_ledger(self.R, snap(migrations=[mig("20260101000000", "a"),
                                                              mig("20260104000000", "d", count=2)]), allow)
        self.assertEqual(r["status"], "drift")
        self.assertIn("target statementCount != 1", [x["problem"] for x in r["ledger_only_exception_problems"]])
        # sqlHash mismatch blocks.
        bad = {"ledger_only": [{"version": "20260104000000", "sqlHash": "0" * 32}]}
        r = dg.check_migration_ledger(self.R, snap(migrations=[mig("20260101000000", "a"), good_row]), bad)
        self.assertEqual(r["status"], "drift")
        # Missing sqlHash (legacy bare string or dict without sqlHash) blocks.
        for legacy in (["20260104000000"], [{"version": "20260104000000"}]):
            r = dg.check_migration_ledger(self.R, snap(migrations=[mig("20260101000000", "a"), good_row]),
                                          {"ledger_only": legacy})
            self.assertEqual(r["status"], "drift", legacy)
        with self.assertRaises(dg.InvalidInput):
            dg.check_migration_ledger(self.R, snap(migrations=[mig("20260101000000", "a"), good_row]),
                                      {"ledger_only": [{"version": "20260104000000", "sqlHash": good_row["sqlHash"],
                                                        "extra": 1}]})

    @needs_write
    def test_ledger_only_exception_cli_exit_2(self):
        with tempfile.TemporaryDirectory() as t:
            migd = Path(t, "migrations")
            migd.mkdir()
            (migd / "20260101000000_a.sql").write_text("select 1;\n")
            led = Path(t, "ledger.json")
            allow = Path(t, "allow.json")
            row = mig("20260104000000", "d")
            led.write_text(json.dumps(snap(migrations=[mig("20260101000000", "a"), dict(row, statementCount=3)])))
            allow.write_text(json.dumps({"ledger_only": [{"version": "20260104000000", "sqlHash": row["sqlHash"]}]}))
            argv = ["check-ledger", "--migrations-dir", str(migd), "--ledger-json", str(led), "--allowlist", str(allow)]
            self.assertEqual(run_cli(argv)[0], 2)
            led.write_text(json.dumps(snap(migrations=[mig("20260101000000", "a"), row])))
            self.assertEqual(run_cli(argv)[0], 0)
            allow.write_text(json.dumps({"ledger_only": [{"version": "20260104000000", "sqlHash": "f" * 32}]}))
            self.assertEqual(run_cli(argv)[0], 2)

    def test_provenance_and_invalid(self):
        led = snap(migrations=[mig("20260101000000", "a")])
        with self.assertRaises(dg.InvalidInput):
            dg.check_migration_ledger(self.R, led, expected_source="staging")
        with self.assertRaises(dg.InvalidInput):
            dg.check_migration_ledger(self.R, led, expected_project_ref="b" * 20)
        with self.assertRaises(dg.InvalidInput):
            dg.check_migration_ledger(self.R, led, {"repo_only": ["x"]})
        with self.assertRaises(dg.InvalidInput):
            dg.check_migration_ledger(self.R, ["20260101000000"])  # legacy list form rejected

    @needs_write
    def test_bad_filename(self):
        with tempfile.TemporaryDirectory() as t:
            Path(t, "bad.sql").write_text("")
            with self.assertRaises(dg.InvalidInput):
                dg.repo_migrations(t)

    @needs_write
    def test_cli_exit_codes(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            migd = str(repo / "p11-platform/supabase/migrations")
            led = Path(t, "ledger.json")
            led.write_text(json.dumps(snap(migrations=[mig("20260101000000", "a"), mig("20260102000000", "b")])))
            self.assertEqual(run_cli(["check-ledger", "--migrations-dir", migd, "--ledger-json", str(led)])[0], 0)
            led.write_text(json.dumps(snap(migrations=[mig("20260101000000", "a")])))
            code, out = run_cli(["check-ledger", "--migrations-dir", migd, "--ledger-json", str(led)])
            self.assertEqual(code, 2)
            self.assertEqual(json.loads(out)["results"][0]["status"], "drift")
            allow = Path(t, "allow.json")
            allow.write_text(json.dumps({"repo_only": ["20260102000000"]}))
            self.assertEqual(run_cli(["check-ledger", "--migrations-dir", migd, "--ledger-json", str(led),
                                      "--allowlist", str(allow)])[0], 0)
            led.write_text("{not json")
            self.assertEqual(run_cli(["check-ledger", "--migrations-dir", migd, "--ledger-json", str(led)])[0], 1)
            self.assertEqual(run_cli(["check-ledger", "--migrations-dir", "/nonexistent-dir-x",
                                      "--ledger-json", str(led)])[0], 1)


# -------------------------------------------------------------- catalog ----

class CatalogTests(unittest.TestCase):
    BASE = snap([OBJ_A, OBJ_F])
    CHANGED_A = {"kind": "table", "identity": "public.a", "value": {"cols": ["id", "x"]}}

    def diff(self, cand):
        return dg.catalog_differences(self.BASE, cand)["schema"]

    def check(self, cand, exceptions=None, env="production", rel=REL):
        return dg.check_catalog_drift(self.BASE, cand, exceptions, env, rel, now=NOW)

    def test_clean(self):
        self.assertEqual(self.check(self.BASE)["status"], "clean")

    def test_unexpected_blocks(self):
        r = self.check(snap([self.CHANGED_A, OBJ_F]))
        self.assertEqual(r["status"], "drift")
        self.assertEqual(r["unexpected"][0]["change"], "changed")

    def test_bound_exception_expected(self):
        cand = snap([self.CHANGED_A, OBJ_F])
        r = self.check(cand, [exc_for(self.diff(cand)[0])])
        self.assertEqual(r["status"], "expected", r)

    def test_exception_rejections(self):
        cand = snap([self.CHANGED_A, OBJ_F])
        d = self.diff(cand)[0]
        cases = {
            "wrong env": exc_for(d, environment="staging"),
            "wrong direction": exc_for(d, allowed_change_type="removed", expected_after_hash=None),
            "wrong before": exc_for(d, expected_before_hash="0" * 64),
            "wrong after": exc_for(d, expected_after_hash="0" * 64),
            "wrong release": exc_for(d, release_sha="b" * 40),
            "expired": exc_for(d, expires_at="2026-12-29T11:00:00+00:00"),
        }
        for label, e in cases.items():
            self.assertEqual(self.check(cand, [e])["status"], "drift", label)

    def test_removal_not_covered_by_modification_exception(self):
        cand = snap([OBJ_A])  # function removed
        removed = self.diff(cand)[0]
        e = exc_for(removed, allowed_change_type="changed", expected_after_hash="0" * 64)
        self.assertEqual(self.check(cand, [e])["status"], "drift")
        self.assertEqual(self.check(cand, [exc_for(removed)])["status"], "expected")

    def test_unused_exception_blocks(self):
        cand = snap([self.CHANGED_A, OBJ_F])
        e = exc_for(self.diff(cand)[0])
        r = self.check(self.BASE, [e])
        self.assertEqual(r["status"], "drift")
        self.assertEqual(len(r["unused_exceptions"]), 1)

    def test_missing_release_sha_or_malformed_exception(self):
        cand = snap([self.CHANGED_A, OBJ_F])
        e = exc_for(self.diff(cand)[0])
        with self.assertRaises(dg.InvalidInput):
            dg.check_catalog_drift(self.BASE, cand, [e], "production", None, now=NOW)
        bad = dict(e)
        del bad["release_sha"]
        with self.assertRaises(dg.InvalidInput):
            self.check(cand, [bad])
        with self.assertRaises(dg.InvalidInput):
            self.check(cand, [exc_for(self.diff(cand)[0], release_sha="short")])

    def test_history_difference_blocks(self):
        cand = snap([OBJ_A, OBJ_F], [mig("20260101000000", "a")])
        self.assertEqual(self.check(cand)["status"], "drift")

    def test_invalid_pairs(self):
        with self.assertRaises(dg.InvalidInput):
            self.check(snap([OBJ_A, OBJ_F], catalogQueryHash="d" * 64))
        with self.assertRaises(dg.InvalidInput):
            self.check(snap([OBJ_A, OBJ_F], ref="b" * 20))
        with self.assertRaises(dg.InvalidInput):
            self.check(self.BASE, env="staging")
        with self.assertRaises(dg.InvalidInput):
            self.check({"objects": []})

    @needs_write
    def test_cli(self):
        with tempfile.TemporaryDirectory() as t:
            a, b, ex = Path(t, "a.json"), Path(t, "b.json"), Path(t, "ex.json")
            a.write_text(json.dumps(self.BASE))
            b.write_text(json.dumps(snap([OBJ_A])))
            self.assertEqual(run_cli(["check-catalog", "--baseline", str(a), "--candidate", str(a)])[0], 0)
            self.assertEqual(run_cli(["check-catalog", "--baseline", str(a), "--candidate", str(b)])[0], 2)
            ex.write_text(json.dumps({"not": "a list"}))
            self.assertEqual(run_cli(["check-catalog", "--baseline", str(a), "--candidate", str(b),
                                      "--exceptions", str(ex), "--environment", "production",
                                      "--release-sha", REL])[0], 1)


# --------------------------------------------------------- dependencies ----

class RequirementsParserTests(unittest.TestCase):
    def test_good(self):
        r = dg.validate_requirements(GOOD_REQ)
        self.assertEqual((r["entries"], r["problems"]), (2, []))

    def test_short_hash_fails(self):
        self.assertTrue(dg.validate_requirements("foo --hash=sha256:x\n")["problems"])

    def test_unpinned_with_valid_hash_fails(self):
        self.assertTrue(dg.validate_requirements("foo>=1 --hash=sha256:%s\n" % ("a" * 64))["problems"])

    def test_nested_requirement_fails(self):
        self.assertTrue(dg.validate_requirements("-r extra.txt\n")["problems"])

    def test_directives_fail(self):
        for d in ("-c c.txt", "-e .", "--index-url https://x", "--extra-index-url https://x",
                  "--find-links x", "-i https://x", "-f x"):
            self.assertTrue(dg.validate_requirements(GOOD_REQ + d + "\n")["problems"], d)

    def test_empty_file_fails(self):
        for txt in ("", "# only comments\n\n"):
            r = dg.validate_requirements(txt)
            self.assertEqual(r["entries"], 0)
            self.assertTrue(r["problems"])

    def test_unhashed_and_duplicate(self):
        self.assertTrue(dg.validate_requirements(GOOD_REQ + "requests==2.0\n")["problems"])
        self.assertTrue(dg.validate_requirements(GOOD_REQ + GOOD_REQ)["problems"])


class DependencyTests(unittest.TestCase):
    @needs_write
    def test_clean(self):
        with tempfile.TemporaryDirectory() as t:
            r = dg.check_dependency_drift(make_repo(t))
            self.assertEqual(r["status"], "clean", r["findings"])
            self.assertEqual(set(r["requirements"]), set(dg.DEFAULT_PINS["hashed_requirements"]))

    @needs_write
    def test_pin_and_requirement_drift(self):
        for kw in ({"nvmrc": "22.0.0"}, {"pm": "npm@10.0.0"}, {"runtime": "python-3.12.0"},
                   {"req": "foo --hash=sha256:x\n"}, {"req": "-r extra.txt\n"}, {"req": ""}):
            with tempfile.TemporaryDirectory() as t:
                self.assertEqual(dg.check_dependency_drift(make_repo(t, **kw))["status"], "drift", kw)

    @needs_write
    def test_missing_brain_requirements_is_drift(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            os.remove(repo / "p11-platform/services/data-engine/requirements-brain.txt")
            self.assertEqual(dg.check_dependency_drift(repo)["status"], "drift")

    def test_invalid_root_and_cli(self):
        with self.assertRaises(dg.InvalidInput):
            dg.check_dependency_drift("/nonexistent-root-x")
        self.assertEqual(run_cli(["check-deps", "--repo-root", "/nonexistent-root-x"])[0], 1)
        self.assertEqual(run_cli(["no-such-command"])[0], 1)
        self.assertEqual(run_cli(["check-all", "--repo-root", "/tmp"])[0], 1)  # removed subcommand


# ------------------------------------------------------------ artifacts ----

@unittest.skipIf(NO_WRITE, "needs-write: skipped under --no-write")
class ArtifactTests(unittest.TestCase):
    def art(self, strict=False, **kw):
        with tempfile.TemporaryDirectory() as t:
            return dg.check_artifact_and_types_drift(make_repo(t, **kw), strict=strict)

    def test_clean_fixture_zip_members_match(self):
        r = self.art()
        self.assertEqual(r["status"], "clean", r["findings"])
        self.assertEqual(r["theme"]["files_in_manifest"], 2)
        self.assertEqual(r["theme"]["signature"], "present_unverified_offline")

    def test_optional_absent_expected_offline_but_drift_in_release(self):
        self.assertEqual(self.art(drop_artifact="advanced-custom-fields-pro.zip")["status"], "expected")
        self.assertEqual(self.art(strict=True, drop_artifact="advanced-custom-fields-pro.zip")["status"], "drift")

    def test_deleting_zip_and_sidecar_together_fails(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            a = repo / "p11-platform/apps/web/runtime-assets"
            os.remove(a / "oneclick-siteforge-runtime.zip")
            os.remove(a / "oneclick-siteforge-runtime.zip.sha256")
            r = dg.check_artifact_and_types_drift(repo)
            self.assertEqual(r["status"], "drift")
            self.assertIn("sidecar_missing", [x["state"] for x in r["artifacts"]])

    def test_unknown_sidecar_fails(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            a = repo / "p11-platform/apps/web/runtime-assets"
            (a / "x.bin").write_bytes(b"x")
            (a / "x.bin.sha256").write_text("%s  x.bin\n" % sha(b"x"))
            self.assertEqual(dg.check_artifact_and_types_drift(repo)["status"], "drift")

    def test_mismatch_blocks(self):
        self.assertEqual(self.art(artifact_mismatch=True)["status"], "drift")

    def test_theme_source_edit_without_rebuild_blocks(self):
        r = self.art(theme_edit=True)
        self.assertEqual(r["status"], "drift")
        self.assertEqual(r["theme"]["source_mismatched"], ["assets/js/analytics.js"])

    def test_unmanifested_source_file_blocks(self):
        r = self.art(extra_source="new.php")
        self.assertEqual(r["theme"]["source_unmanifested"], ["new.php"])
        self.assertEqual(r["status"], "drift")

    def test_zip_member_bytes_and_membership(self):
        r = self.art(zip_tamper=True)
        self.assertEqual(r["theme"]["zip_mismatched"], ["style.css"])
        r = self.art(zip_extra="oneclick-siteforge/extra.php")
        self.assertEqual(r["theme"]["zip_unmanifested"], ["extra.php"])
        r = self.art(zip_extra="oneclick-siteforge/../evil.php")
        self.assertEqual(r["status"], "drift")

    def test_duplicate_zip_entries_block(self):
        r = self.art(zip_raw=[("oneclick-siteforge/style.css", b"/* theme */\n")])
        self.assertEqual(r["status"], "drift")
        self.assertTrue(any("duplicate zip entry" in p for p in r["theme"]["problems"]), r["theme"]["problems"])

    def test_unsafe_directory_and_symlink_entries_block(self):
        link = zipfile.ZipInfo("oneclick-siteforge/link.php")
        link.external_attr = (0o120777 << 16)
        for entry, needle in (("../evil/", "unsafe zip entry"), ("oneclick-siteforge/../evil/", "unsafe zip entry"),
                              ("/abs/", "unsafe zip entry"), ("oneclick-siteforge\\win/", "unsafe zip entry"),
                              ("outside/", "zip directory outside"), (link, "symlink zip entry")):
            r = self.art(zip_raw=[(entry, b"" if isinstance(entry, str) else b"/etc/hosts")])
            self.assertEqual(r["status"], "drift", entry)
            self.assertTrue(any(needle in p for p in r["theme"]["problems"]), (entry, r["theme"]["problems"]))

    def test_empty_checksums_invalid(self):
        with tempfile.TemporaryDirectory() as t:
            with self.assertRaises(dg.InvalidInput):
                dg.check_artifact_and_types_drift(make_repo(t, empty_checksums=True))

    def test_missing_theme_source_dir_fails(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            src = repo / "wordpress-theme/oneclick-siteforge"
            os.rename(src, repo / "wordpress-theme/moved")
            self.assertEqual(dg.check_artifact_and_types_drift(repo)["status"], "drift")

    def test_symlinked_source_and_unsafe_sidecar(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            os.symlink("/etc/hosts", repo / "wordpress-theme/oneclick-siteforge/link.php")
            self.assertEqual(dg.check_artifact_and_types_drift(repo)["status"], "drift")
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            (repo / "p11-platform/apps/web/runtime-assets/oneclick-siteforge.zip.sha256").write_text(
                "%s  ../oneclick-siteforge.zip\n" % ("a" * 64))
            self.assertEqual(run_cli(["check-artifacts", "--repo-root", str(repo)])[0], 1)

    def test_types_hash(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            good = sha((repo / "p11-platform/apps/web/types/supabase.ts").read_bytes())
            self.assertEqual(dg.check_artifact_and_types_drift(repo, types_expected_sha256=good)["types"], "match")
            self.assertEqual(dg.check_artifact_and_types_drift(repo, types_expected_sha256="0" * 64)["status"], "drift")
            with self.assertRaises(dg.InvalidInput):
                dg.check_artifact_and_types_drift(repo, types_expected_sha256="nothex")

    def test_bad_sidecar_invalid(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            (repo / "p11-platform/apps/web/runtime-assets/oneclick-siteforge.zip.sha256").write_text("garbage\n")
            self.assertEqual(run_cli(["check-artifacts", "--repo-root", str(repo)])[0], 1)


# ------------------------------------------------------- offline/release ----

@unittest.skipIf(NO_WRITE, "needs-write: skipped under --no-write")
class ModeTests(unittest.TestCase):
    def test_offline_is_partial(self):
        with tempfile.TemporaryDirectory() as t:
            code, out = run_cli(["check-offline", "--repo-root", str(make_repo(t))])
            self.assertEqual(code, 0)
            d = json.loads(out)
            self.assertTrue(d["partial"])
            self.assertFalse(d["release_evidence"])
            self.assertEqual(d["executed_checks"], ["dependencies", "artifacts_and_types"])
            self.assertTrue(any("migration_ledger" in o for o in d["omitted_checks"]))

    def _release_files(self, t, repo=None, ledger=None, **repo_options):
        # Evidence lives beside, never inside, the committed release checkout.
        repo = repo or make_repo(Path(t, "checkout"), **repo_options)
        head = commit_repo(repo)
        base = snap([OBJ_A], [mig("20260101000000", "a"), mig("20260102000000", "b")])
        for name, s in (("ledger", ledger or base), ("baseline", base), ("candidate", base)):
            Path(t, name + ".json").write_text(json.dumps(s))
        types = sha((repo / "p11-platform/apps/web/types/supabase.ts").read_bytes())
        return ["check-release", "--repo-root", str(repo), "--ledger-json", str(Path(t, "ledger.json")),
                "--baseline", str(Path(t, "baseline.json")), "--candidate", str(Path(t, "candidate.json")),
                "--environment", "production", "--release-sha", head, "--expected-project-ref", REF,
                "--types-expected-sha256", types]

    def _release_check(self, out, check):
        return next(r for r in json.loads(out)["results"] if r["check"] == check)

    def test_release_binds_meta_to_head_and_snapshot_hashes(self):
        with tempfile.TemporaryDirectory() as t:
            argv = self._release_files(t)
            code, out = run_cli(argv)
            self.assertEqual(code, 0, out)
            d = json.loads(out)
            head = argv[argv.index("--release-sha") + 1]
            self.assertEqual(d["verified_head_sha"], head)
            base = json.loads(Path(t, "candidate.json").read_text())["contentHash"]
            for key in ("ledger_snapshot_hash", "baseline_snapshot_hash", "candidate_snapshot_hash"):
                self.assertEqual(d[key], base)

    def test_release_blocks_head_sha_mismatch(self):
        with tempfile.TemporaryDirectory() as t:
            argv = self._release_files(t)
            i = argv.index("--release-sha")
            code, out = run_cli(argv[:i + 1] + [REL] + argv[i + 2:])
            self.assertEqual(code, 2, out)
            r = self._release_check(out, "checkout_identity")
            self.assertEqual(r["status"], "drift")
            self.assertTrue(any("does not match --release-sha" in p for p in r["problems"]))
            self.assertIsNone(json.loads(out)["verified_head_sha"])

    def test_release_blocks_dirty_worktree(self):
        with tempfile.TemporaryDirectory() as t:
            argv = self._release_files(t)
            Path(argv[argv.index("--repo-root") + 1], "untracked.txt").write_text("local edit\n")
            code, out = run_cli(argv)
            self.assertEqual(code, 2, out)
            self.assertTrue(any("not clean" in p for p in self._release_check(out, "checkout_identity")["problems"]))

    def test_release_blocks_non_git_directory(self):
        with tempfile.TemporaryDirectory() as t:
            argv = self._release_files(t)
            plain = make_repo(Path(t, "plain"))
            i = argv.index("--repo-root")
            code, out = run_cli(argv[:i + 1] + [str(plain)] + argv[i + 2:])
            self.assertEqual(code, 2, out)
            self.assertTrue(any("not a readable git checkout" in p
                                for p in self._release_check(out, "checkout_identity")["problems"]))

    def test_release_blocks_ledger_candidate_migration_mismatch(self):
        with tempfile.TemporaryDirectory() as t:
            # A valid ledger of the same target, but from a different capture than the candidate.
            ledger = snap([OBJ_A], [mig("20260101000000", "a"), mig("20260102000000", "b", text="select 2;\n")])
            code, out = run_cli(self._release_files(t, ledger=ledger))
            self.assertEqual(code, 2, out)
            r = self._release_check(out, "snapshot_consistency")
            self.assertEqual(r, {"check": "snapshot_consistency", "status": "drift", "mismatched_fields": ["migrations"]})

    def test_release_blocks_ledger_candidate_catalog_query_hash_mismatch(self):
        with tempfile.TemporaryDirectory() as t:
            # Matching provenance, different catalog query: snapshot_consistency drift (exit 2).
            ledger = snap([OBJ_A], [mig("20260101000000", "a"), mig("20260102000000", "b")], catalogQueryHash="e" * 64)
            code, out = run_cli(self._release_files(t, ledger=ledger))
            self.assertEqual(code, 2, out)
            r = self._release_check(out, "snapshot_consistency")
            self.assertEqual(r, {"check": "snapshot_consistency", "status": "drift", "mismatched_fields": ["catalogQueryHash"]})

    def test_release_rejects_ledger_provenance_mismatch_as_invalid_input(self):
        migrations = [mig("20260101000000", "a"), mig("20260102000000", "b")]
        for over in ({"ref": "b" * 20}, {"source": "staging"}):
            with tempfile.TemporaryDirectory() as t:
                # A ledger from another project or environment is invalid input (exit 1), not drift.
                code, out = run_cli(self._release_files(t, ledger=snap([OBJ_A], migrations, **over)))
                self.assertEqual(code, 1, (over, out))

    def test_ledger_reports_optional_release_sha(self):
        with tempfile.TemporaryDirectory() as t:
            repo = make_repo(t)
            Path(t, "ledger.json").write_text(json.dumps(snap([], [mig("20260101000000", "a"), mig("20260102000000", "b")])))
            argv = ["check-ledger", "--migrations-dir", str(repo / "p11-platform/supabase/migrations"),
                    "--ledger-json", str(Path(t, "ledger.json"))]
            code, out = run_cli(argv + ["--release-sha", REL])
            self.assertEqual(code, 0, out)
            self.assertEqual(json.loads(out)["release_sha"], REL)
            self.assertEqual(run_cli(argv + ["--release-sha", "short"])[0], 1)

    def test_release_full_evidence_passes(self):
        with tempfile.TemporaryDirectory() as t:
            argv = self._release_files(t)
            code, out = run_cli(argv)
            self.assertEqual(code, 0, out)
            d = json.loads(out)
            self.assertFalse(d["partial"])
            self.assertEqual(set(d["executed_checks"]),
                             {"checkout_identity", "snapshot_consistency", "dependencies", "artifacts_and_types",
                              "migration_ledger", "catalog"})

    def test_release_fails_closed_on_any_missing_evidence(self):
        with tempfile.TemporaryDirectory() as t:
            argv = self._release_files(t)
            for flag in ("--ledger-json", "--baseline", "--candidate", "--environment", "--release-sha",
                         "--expected-project-ref", "--types-expected-sha256"):
                i = argv.index(flag)
                self.assertEqual(run_cli(argv[:i] + argv[i + 2:])[0], 1, flag)
                self.assertEqual(run_cli(argv[:i + 1] + [""] + argv[i + 2:])[0], 1, flag + " empty")

    def test_release_wrong_target_or_optional_artifact_absent(self):
        with tempfile.TemporaryDirectory() as t:
            argv = self._release_files(t)
            i = argv.index("--expected-project-ref")
            self.assertEqual(run_cli(argv[:i + 1] + ["b" * 20] + argv[i + 2:])[0], 1)
            i = argv.index("--environment")
            self.assertEqual(run_cli(argv[:i + 1] + ["staging"] + argv[i + 2:])[0], 1)
        with tempfile.TemporaryDirectory() as t:
            argv = self._release_files(t, drop_artifact="advanced-custom-fields-pro.zip")
            self.assertEqual(run_cli(argv)[0], 2)


@unittest.skipUnless((LIVE_REPO / "p11-platform/apps/web/runtime-assets").is_dir(), "live repo not present")
class LiveRepoReadOnlySmoke(unittest.TestCase):
    """Read-only. Asserts structure only; outcome may legitimately be 0 or 2."""

    def test_check_offline_structured_output(self):
        code, out = run_cli(["check-offline", "--repo-root", str(LIVE_REPO)])
        self.assertIn(code, (0, 2))
        data = json.loads(out)
        self.assertTrue(data["inert_draft"])
        self.assertTrue(data["partial"])
        self.assertEqual({r["check"] for r in data["results"]}, {"dependencies", "artifacts_and_types"})
        for r in data["results"]:
            self.assertIn(r["status"], ("clean", "expected", "drift"))


if __name__ == "__main__":
    unittest.main()
