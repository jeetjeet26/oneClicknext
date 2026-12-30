#!/usr/bin/env python3
"""Hermetic unittest suite for realdata_sandbox.py (stdlib only).

Config derivation, env-file grammar, path-safety and fail-closed gates run in
memory against the committed p11-platform/supabase/config.toml (read-only).
Workdir tests use tempfile.TemporaryDirectory (a synthetic mini repo plus a
trusted sandbox_root) and are SKIPPED when ONECLICK_DRAFT_NO_WRITE=1:

    ONECLICK_DRAFT_NO_WRITE=1 python3 -B -m unittest discover -s p11-platform/scripts/platform -p 'test_realdata_*.py' -v

No test starts Docker, runs `supabase`, runs `fdesetup`, or touches the network:
the FileVault checker and the teardown runner are always injected fakes.
"""
import contextlib
import copy
from datetime import datetime, timedelta, timezone
import io
import json
import os
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import realdata_extract as rx  # noqa: E402
import realdata_sandbox as sb  # noqa: E402

REPO = Path(__file__).resolve().parents[3]
POLICY_BYTES = (REPO / "docs/release-pipeline/real_data_extract_policy.json").read_bytes()
POLICY = json.loads(POLICY_BYTES)
LIVE_CONFIG = (REPO / "p11-platform/supabase/config.toml").read_text(encoding="utf-8")
NO_WRITE = os.environ.get("ONECLICK_DRAFT_NO_WRITE") == "1"
NOW = datetime(2026, 12, 29, 12, 0, tzinfo=timezone.utc)
FV_ON = lambda: "FileVault is On.\n"  # noqa: E731
FV_OFF = lambda: "FileVault is Off.\n"  # noqa: E731
APPROVAL_ID = "33333333-3333-4333-8333-333333333333"
KEY = b"unit-test-hmac-key-not-a-secret"
NEEDS_WRITE_TESTS = []


def needs_write(cls):
    NEEDS_WRITE_TESTS.extend(f"{cls.__name__}.{n}" for n in dir(cls) if n.startswith("test_"))
    return unittest.skipIf(NO_WRITE, "needs-write: skipped under ONECLICK_DRAFT_NO_WRITE=1")(cls)


def tearDownModule():
    if NO_WRITE:
        print(f"\n[test_realdata_sandbox] ONECLICK_DRAFT_NO_WRITE=1: skipped {len(NEEDS_WRITE_TESTS)} "
              f"needs-write tests", file=sys.stderr)


def env_errors(text):
    entries, errs = sb.parse_env_file(text)
    return errs + sb.validate_env_entries(entries, POLICY)


class ConfigTests(unittest.TestCase):
    def test_live_config_zero_overlap(self):
        text = sb.build_isolated_config(LIVE_CONFIG, POLICY_BYTES)
        cfg, base = tomllib.loads(text), tomllib.loads(LIVE_CONFIG)
        iso, orig = sb._all_ports(cfg), sb._all_ports(base)
        self.assertEqual(iso, POLICY["isolated_local_target"]["port_overrides"])
        self.assertEqual(orig, POLICY["isolated_local_target"]["default_ports"])
        self.assertFalse(set(iso.values()) & set(orig.values()))
        self.assertEqual(len(set(iso.values())), 8)
        self.assertEqual(cfg["project_id"], "p11-realdata-isolated")
        self.assertIs(cfg["db"]["seed"]["enabled"], False)
        self.assertEqual(cfg["db"]["seed"]["sql_paths"], [])
        self.assertIs(cfg["db"]["pooler"]["enabled"], False)
        self.assertIs(cfg["edge_runtime"]["enabled"], False)
        # Everything else is preserved.
        self.assertEqual(cfg["auth"]["jwt_expiry"], base["auth"]["jwt_expiry"])
        self.assertEqual(cfg["api"]["schemas"], base["api"]["schemas"])

    def test_env_refs_stripped_and_auth_on_3100_i10(self):
        self.assertIn("env(", LIVE_CONFIG)
        text = sb.build_isolated_config(LIVE_CONFIG, POLICY_BYTES)
        cfg = tomllib.loads(text)
        self.assertNotIn("env(", json.dumps(cfg))
        self.assertEqual(sb._env_ref_paths(cfg), [])
        self.assertEqual(cfg["studio"]["openai_api_key"], "")
        self.assertEqual(cfg["auth"]["sms"]["twilio"]["auth_token"], "")
        self.assertEqual(cfg["auth"]["external"]["apple"]["secret"], "")
        self.assertEqual(cfg["auth"]["site_url"], "http://127.0.0.1:3100")
        self.assertEqual(cfg["auth"]["additional_redirect_urls"], ["http://127.0.0.1:3100"])
        self.assertNotIn(":3000", json.dumps(cfg["auth"]))

    def test_check_rejects_env_refs_and_port_3000_i10(self):
        cfg = tomllib.loads(sb.build_isolated_config(LIVE_CONFIG, POLICY))
        bad = copy.deepcopy(cfg)
        bad["studio"]["openai_api_key"] = "env(OPENAI_API_KEY)"
        with self.assertRaisesRegex(rx.ValidationError, "zero env"):
            sb.check_isolated_config(sb.dumps_toml(bad), POLICY)
        bad = copy.deepcopy(cfg)
        bad["auth"]["site_url"] = "http://localhost:3000"
        with self.assertRaisesRegex(rx.ValidationError, "port 3000"):
            sb.check_isolated_config(sb.dumps_toml(bad), POLICY)
        bad = copy.deepcopy(cfg)
        bad["auth"]["additional_redirect_urls"] = ["http://127.0.0.1:3100", "http://127.0.0.1:3000"]
        with self.assertRaisesRegex(rx.ValidationError, "3000"):
            sb.check_isolated_config(sb.dumps_toml(bad), POLICY)

    def test_ports_read_from_policy(self):
        p = copy.deepcopy(POLICY)
        p["isolated_local_target"]["port_overrides"]["studio.port"] = 57323
        cfg = tomllib.loads(sb.build_isolated_config(LIVE_CONFIG, p))
        self.assertEqual(cfg["studio"]["port"], 57323)

    def test_overlapping_override_rejected(self):
        p = copy.deepcopy(POLICY)
        p["isolated_local_target"]["port_overrides"]["studio.port"] = 54321
        with self.assertRaises(rx.ValidationError):
            sb.build_isolated_config(LIVE_CONFIG, p)
        p = copy.deepcopy(POLICY)
        p["isolated_local_target"]["port_overrides"]["studio.port"] = 56321
        with self.assertRaises(rx.ValidationError):
            sb.build_isolated_config(LIVE_CONFIG, p)

    def test_base_drift_detected(self):
        with self.assertRaises(rx.ValidationError):
            sb.build_isolated_config(LIVE_CONFIG.replace("port = 54323", "port = 54399"), POLICY)
        with self.assertRaises(rx.ValidationError) as cm:
            sb.build_isolated_config(LIVE_CONFIG + "\n[newsvc]\nport = 54400\n", POLICY)
        self.assertIn("newsvc.port", str(cm.exception))

    def test_check_isolated_config_flags(self):
        text = sb.build_isolated_config(LIVE_CONFIG, POLICY)
        bad = text.replace('project_id = "p11-realdata-isolated"', 'project_id = "p11-platform"')
        with self.assertRaises(rx.ValidationError):
            sb.check_isolated_config(bad, POLICY)
        cfg = tomllib.loads(text)
        cfg["db"]["seed"]["enabled"] = True
        with self.assertRaises(rx.ValidationError):
            sb.check_isolated_config(sb.dumps_toml(cfg), POLICY)


class EnvGrammarAndAllowlistTests(unittest.TestCase):
    """B3 exact 6-key allowlist + strict values; M5 strict generated-file grammar."""

    def bad(self, text, needle):
        errs = env_errors(text)
        self.assertTrue(any(needle in e for e in errs), errs)
        return errs

    def test_generated_env_text_is_clean(self):
        text = sb.env_file_text(POLICY)
        entries, errs = sb.parse_env_file(text)
        self.assertEqual(errs, [])
        self.assertEqual(sb.validate_env_entries(entries, POLICY), [])
        env = dict(entries)
        self.assertEqual(sorted(env), sorted(sb.ENV_ALLOWED_KEYS))
        self.assertEqual(env["OUTBOUND_DELIVERY_PAUSED"], "true")
        self.assertEqual(env["WORKFLOW_DELIVERY_PAUSED"], "true")
        self.assertEqual(env["SUPABASE_PROJECT_ID"], "p11-realdata-isolated")
        for k in env:
            if k not in sb.PAUSE_KEYS:
                self.assertIsNone(sb.FORBIDDEN_ENV_KEY_RE.search(k), k)

    def test_strict_grammar_m5(self):
        base = sb.env_file_text(POLICY)
        cases = (
            (base.replace("SUPABASE_URL=", "export SUPABASE_URL="), "`export ` prefix refused"),
            (base.replace("OUTBOUND_DELIVERY_PAUSED=true", 'OUTBOUND_DELIVERY_PAUSED="true"'), "not strict KEY=VALUE"),
            (base.replace("OUTBOUND_DELIVERY_PAUSED=true", "OUTBOUND_DELIVERY_PAUSED='true'"), "not strict KEY=VALUE"),
            (base.replace("OUTBOUND_DELIVERY_PAUSED=true", "OUTBOUND_DELIVERY_PAUSED=true # on"), "not strict"),
            (base.replace("OUTBOUND_DELIVERY_PAUSED=true", "OUTBOUND_DELIVERY_PAUSED=true#x"), "not strict"),
            (base.replace("OUTBOUND_DELIVERY_PAUSED=true", "OUTBOUND_DELIVERY_PAUSED=$(echo true)"), "not strict"),
            (base.replace("OUTBOUND_DELIVERY_PAUSED=true", "OUTBOUND_DELIVERY_PAUSED=`true`"), "not strict"),
            (base.replace("OUTBOUND_DELIVERY_PAUSED=true", "OUTBOUND_DELIVERY_PAUSED = true"), "not strict"),
            (base.replace("OUTBOUND_DELIVERY_PAUSED=true", "OUTBOUND_DELIVERY_PAUSED=tr\\ue"), "not strict"),
            (base.replace("\n", "\r\n"), "CR refused"),
        )
        for text, needle in cases:
            self.bad(text, needle)

    def test_exact_six_keys_b3(self):
        base = sb.env_file_text(POLICY)
        self.bad(base + "EXTRA_SETTING=1\n", "outside the exact 6-key allowlist")
        self.bad(base + "NEXT_PUBLIC_SUPABASE_ANON_KEY=abc\n", "forbidden provider/credential key")
        self.bad(base + "SUPABASE_SERVICE_ROLE_KEY=abc\n", "forbidden provider/credential key")
        self.bad(base.replace("SUPABASE_URL=http://127.0.0.1:56321\n", "", 1)
                 .replace("NEXT_PUBLIC_SUPABASE_URL=http", "NEXT_PUBLIC_SUPABASE_URL=http"), "SUPABASE_URL")
        self.bad(base.replace("DATABASE_URL=postgresql://postgres@127.0.0.1:56322/postgres\n", ""),
                 "missing required key DATABASE_URL")
        self.bad(base.replace("SUPABASE_PROJECT_ID=p11-realdata-isolated", "SUPABASE_PROJECT_ID=p11-platform"),
                 "SUPABASE_PROJECT_ID must be p11-realdata-isolated")

    def test_strict_urls_b3(self):
        base = sb.env_file_text(POLICY)
        good = "http://127.0.0.1:56321"
        for key in ("SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"):
            for bad_url in ("https://127.0.0.1:56321", "http://lmjmutuggvzuadwreqxx.supabase.co:56321",
                            "http://127.0.0.1:54321", "http://127.0.0.1", "http://u:p@127.0.0.1:56321",
                            "http://127.0.0.1:56321/rest/v1", "http://127.0.0.1:56321/?x=1", "http://[::1]:56321",
                            "http://127.0.0.1:56321/%2e", "http://127.0.0.1:56321#frag"):
                text = base.replace(f"\n{key}={good}\n", f"\n{key}={bad_url}\n")
                self.assertNotEqual(text, base)
                errs = self.bad(text, f"{key} must be http://127.0.0.1")
                tmpl = "http://127.0.0.1 or http://localhost"
                self.assertFalse(any(bad_url in e.replace(tmpl, "") for e in errs), bad_url)
        self.assertEqual(env_errors(base.replace(good, "http://localhost:56321/")), [])

    def test_database_url_strict_b3(self):
        base = sb.env_file_text(POLICY)
        db = "postgresql://postgres@127.0.0.1:56322/postgres"
        self.bad(base.replace(db, db + "?hostaddr=192.0.2.1"), "DATABASE_URL: target DSN query overrides refused")
        self.bad(base.replace(db, "postgresql://postgres@127.0.0.1:54322/postgres"), "DATABASE_URL: target port")
        self.bad(base.replace(db, "postgresql://postgres@db.example.com:56322/postgres"), "DATABASE_URL")
        self.bad(base.replace(db, "postgresql://postgres:pw@127.0.0.1:56322/postgres"), "credential-like value")

    def test_libpq_keys_in_env_file_b3(self):
        errs = self.bad(sb.env_file_text(POLICY) + "PGHOSTADDR=192.0.2.1\n", "libpq environment overrides present")
        self.assertTrue(any("PGHOSTADDR" in e and "6-key" in e for e in errs))

    def test_pause_values(self):
        base = sb.env_file_text(POLICY)
        for val, needle in ((" FALSE ", "would ENABLE"), ("false", "would ENABLE"), ("TRUE", "exactly 'true'"),
                            ("1", "exactly 'true'")):
            self.bad(base.replace("OUTBOUND_DELIVERY_PAUSED=true", f"OUTBOUND_DELIVERY_PAUSED={val}"), needle)
        self.bad(base.replace("WORKFLOW_DELIVERY_PAUSED=true\n", ""), "unset is refused")
        self.bad(base + "OUTBOUND_DELIVERY_PAUSED=true\n", "duplicate keys")

    def test_forbidden_value_without_echo(self):
        secret = "re_live_SuperSecretValue123"
        errs = self.bad(sb.env_file_text(POLICY) + f"RESEND_API_KEY={secret}\n", "RESEND_API_KEY")
        self.assertFalse(any(secret in e for e in errs))


class PathSafetyTests(unittest.TestCase):
    """B1: trusted sandbox_root, direct child, never repo/system dirs; I10 /Volumes refused."""

    def bad(self, workdir, root, needle, repo=None):
        with self.assertRaises(rx.ValidationError) as cm:
            sb.resolve_sandbox_paths(workdir, root, repo)
        self.assertIn(needle, str(cm.exception))

    def test_sandbox_root_required(self):
        self.bad("/Users/nobody/x/sb", None, "trusted sandbox_root is required")

    def test_system_dirs_refused(self):
        # /tmp and /var are symlinks on macOS: refused either as a system dir or as a symlinked component.
        for root in ("/", "/tmp", "/private/tmp", "/var", "/private/var", str(Path.home())):
            self.bad(Path(root) / "sb", root, "")
            with self.assertRaisesRegex(rx.ValidationError, r"must not be /|symlink"):
                sb.resolve_sandbox_paths(Path(root) / "sb", root, None)

    def test_repo_inside_equal_or_ancestor_refused(self):
        canon = sb.CANONICAL_REPO_ROOT
        self.bad(canon / "sb", canon, "outside the repository")
        self.bad(canon / "p11-platform" / "sb", canon / "p11-platform", "outside the repository")
        # an ancestor of the repo is refused (here it is also $HOME, which is caught first)
        with self.assertRaisesRegex(rx.ValidationError, r"outside the repository|must not be /"):
            sb.resolve_sandbox_paths(canon.parent / "sb", canon.parent, None)
        self.bad("/Users/nobody/other/sb", "/Users/nobody/other", "outside the repository",
                 repo="/Users/nobody/other/repo")

    def test_direct_child_required(self):
        self.bad("/Users/nobody/sandboxes/a/b", "/Users/nobody/sandboxes", "direct child")
        self.bad("/Users/nobody/elsewhere/sb", "/Users/nobody/sandboxes", "direct child")
        self.bad("/Users/nobody/sandboxes/.hidden", "/Users/nobody/sandboxes", "workdir name")

    def test_volumes_refused_i10(self):
        self.bad("/Volumes/External/sb/w", "/Volumes/External/sb", "/Volumes/")

    def test_default_sandbox_root(self):
        self.assertEqual(sb.DEFAULT_SANDBOX_ROOT, Path.home() / ".local" / "share" / "p11-realdata-sandboxes")
        args = sb.build_parser().parse_args(["preflight", "--workdir", "x", "--policy", "p"])
        self.assertEqual(args.sandbox_root, str(sb.DEFAULT_SANDBOX_ROOT))
        self.assertEqual(args.repo_root, str(sb.CANONICAL_REPO_ROOT))


class PreflightGateTests(unittest.TestCase):
    """B5 / B6 gates that fire before any filesystem access."""

    def test_signature_without_approval_fails_closed_b5(self):
        for kw in ({"require_signature": True}, {"hmac_key": KEY}, {"approver_keys": {"Jordan Owner": KEY}}):
            with self.assertRaisesRegex(rx.ValidationError, "no approval_record"):
                sb.run_preflight("/nonexistent/sb/w", REPO, POLICY_BYTES, sandbox_root="/nonexistent/sb",
                                 filevault_checker=FV_ON, **kw)

    def test_cli_require_signature_without_approval_b5(self):
        code = sb.main(["preflight", "--workdir", "/nonexistent/sb/w", "--sandbox-root", "/nonexistent/sb",
                        "--policy", str(REPO / "docs/release-pipeline/real_data_extract_policy.json"),
                        "--require-signature"])
        self.assertEqual(code, 1)
        code = sb.main(["preflight", "--workdir", "/nonexistent/sb/w", "--sandbox-root", "/nonexistent/sb",
                        "--policy", str(REPO / "docs/release-pipeline/real_data_extract_policy.json"),
                        "--hmac-key-env", "SOME_NAME"])
        self.assertEqual(code, 1)

    def test_dict_policy_refused_b6(self):
        with self.assertRaisesRegex(rx.ValidationError, "raw policy bytes"):
            sb.run_preflight("/nonexistent/sb/w", REPO, POLICY, sandbox_root="/nonexistent/sb",
                             filevault_checker=FV_ON)


class Fixture:
    """Synthetic mini repo + trusted sandbox_root under a resolved temp dir (no symlinked components)."""

    def __init__(self, t):
        self.base = Path(t).resolve()
        self.repo = self.base / "repo"
        (self.repo / "p11-platform/supabase/migrations").mkdir(parents=True)
        (self.repo / "p11-platform/supabase/config.toml").write_text(LIVE_CONFIG)
        for name in ("20260101000000_a.sql", "20260102000000_b.sql"):
            (self.repo / "p11-platform/supabase/migrations" / name).write_text(f"-- {name}\nselect 1;\n")
        (self.repo / "p11-platform/supabase/migrations/seed.sql").write_text("insert into x values (1);\n")
        (self.repo / "p11-platform/supabase/seed.sql").write_text("insert into x values (1);\n")
        self.root = self.base / "sandboxes"
        self.root.mkdir(mode=0o700)
        self.wd = self.root / "sandbox"

    def prepare(self, **kw):
        kw.setdefault("now", NOW)
        kw.setdefault("sandbox_root", self.root)
        return sb.prepare_isolated_workdir(self.wd, self.repo, POLICY_BYTES, **kw)

    def preflight(self, **kw):
        kw.setdefault("now", NOW + timedelta(hours=1))
        kw.setdefault("filevault_checker", FV_ON)
        kw.setdefault("sandbox_root", self.root)
        kw.setdefault("environ", {})
        return sb.run_preflight(self.wd, self.repo, POLICY_BYTES, **kw)

    def teardown(self, **kw):
        kw.setdefault("sandbox_root", self.root)
        kw.setdefault("now", NOW)
        return sb.teardown_isolated_workdir(self.wd, self.repo, POLICY_BYTES, **kw)

    def env(self, text):
        p = self.wd / sb.ENV_FILE
        os.chmod(p, 0o600)
        p.write_text(text)

    def manifest(self):
        return json.loads((self.wd / sb.MANIFEST).read_text())

    def write_manifest(self, m):
        p = self.wd / sb.MANIFEST
        p.write_text(json.dumps(m))
        os.chmod(p, 0o600)

    def approval(self, path_name="approval.json", key=KEY, **over):
        tables = ["public.organizations", "public.properties"]
        rec = {"approval_id": APPROVAL_ID, "approver_id": "Jordan Owner",
               "approved_at": (NOW - timedelta(hours=1)).isoformat(),
               "expires_at": (NOW + timedelta(days=3)).isoformat(),
               "purpose": "Local rehearsal of the leasing funnel for one approved community.",
               "policy_sha256": rx.policy_sha256(POLICY_BYTES),
               "org_ids": ["11111111-1111-4111-8111-111111111111"],
               "property_ids": ["22222222-2222-4222-8222-222222222222"], "tables": tables, "tiers": [1],
               "row_bounds": {t: 5 for t in tables}, "target_db_name": "postgres",
               "source_project_ref": "lmjmutuggvzuadwreqxx", "target_project_id": "p11-realdata-isolated",
               "max_ttl_days": 7, "salt_reference": "", "signature": {"method": "hmac-sha256", "value": "a" * 64}}
        rec.update(over)
        rec["signature"] = {"method": "hmac-sha256", "value": rx.sign_approval(rec, key)}
        p = self.base / path_name
        p.write_text(json.dumps(rec))
        return p


@needs_write
class PrepareTests(unittest.TestCase):
    def test_prepare_layout_modes_and_manifest_schema(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            out = f.prepare(approval_id=APPROVAL_ID)
            self.assertEqual(os.stat(f.wd).st_mode & 0o777, 0o700)
            for rel in ("supabase", "supabase/migrations"):
                self.assertEqual(os.stat(f.wd / rel).st_mode & 0o777, 0o700, rel)
            for rel in ("supabase/config.toml", sb.ENV_FILE, sb.MANIFEST, "supabase/migrations/20260101000000_a.sql"):
                self.assertEqual(os.stat(f.wd / rel).st_mode & 0o777, 0o600, rel)
                self.assertEqual(os.stat(f.wd / rel).st_uid, os.getuid())
            names = sorted(os.listdir(f.wd / "supabase/migrations"))
            self.assertEqual(names, ["20260101000000_a.sql", "20260102000000_b.sql"])
            self.assertFalse((f.wd / "supabase/seed.sql").exists())
            m = out["manifest"]
            self.assertEqual(set(m), sb.MANIFEST_KEYS)
            self.assertEqual(m["sandbox_format_version"], 1)
            self.assertEqual(m["workdir_realpath"], str(f.wd))
            self.assertEqual(m["project_id"], "p11-realdata-isolated")
            self.assertEqual(m["approval_id"], APPROVAL_ID)
            self.assertEqual(m["migrations_count"], 2)
            self.assertEqual(m["policy_sha256"], rx.policy_sha256(POLICY_BYTES))
            self.assertEqual(sb.validate_manifest(m, f.wd, 7, now=NOW), [])
            env = sb.sanitized_sandbox_env(f.wd / sb.ENV_FILE, POLICY)
            self.assertEqual(sorted(env), sorted(sb.ENV_ALLOWED_KEYS))
            rep = f.preflight()
            self.assertEqual(rep["status"], "preflight_passed")
            self.assertEqual(rep["authorization_status"], "not_provided")
            self.assertIs(rep["filevault_covers_boot_volume_only"], True)

    def test_refuse_inside_repo(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            with self.assertRaisesRegex(rx.ValidationError, "outside the repository"):
                sb.prepare_isolated_workdir(f.repo / "sandbox", f.repo, POLICY_BYTES, now=NOW, sandbox_root=f.repo)
            self.assertFalse((f.repo / "sandbox").exists())

    def test_refuse_without_sandbox_root_or_not_direct_child(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            with self.assertRaisesRegex(rx.ValidationError, "sandbox_root is required"):
                sb.prepare_isolated_workdir(f.wd, f.repo, POLICY_BYTES, now=NOW)
            with self.assertRaisesRegex(rx.ValidationError, "outside the repository"):
                f.prepare(sandbox_root=f.base)  # f.base is an ancestor of the synthetic repo
            other = f.base / "other"
            other.mkdir(mode=0o700)
            with self.assertRaisesRegex(rx.ValidationError, "direct child"):
                f.prepare(sandbox_root=other)
            with self.assertRaisesRegex(rx.ValidationError, "does not exist"):
                sb.prepare_isolated_workdir(f.base / "missing" / "w", f.repo, POLICY_BYTES, now=NOW,
                                            sandbox_root=f.base / "missing")
            os.chmod(f.root, 0o777)
            with self.assertRaisesRegex(rx.ValidationError, "group/other writable"):
                f.prepare()
            self.assertFalse(f.wd.exists())

    def test_dict_policy_refused(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            with self.assertRaisesRegex(rx.ValidationError, "policy_bytes are required"):
                sb.prepare_isolated_workdir(f.wd, f.repo, POLICY, now=NOW, sandbox_root=f.root)

    def test_refuse_symlink_path_and_component(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            (f.base / "real").mkdir(mode=0o700)
            os.symlink(f.base / "real", f.base / "link")
            with self.assertRaisesRegex(rx.ValidationError, "symlink"):
                sb.prepare_isolated_workdir(f.base / "link" / "sandbox", f.repo, POLICY_BYTES, now=NOW,
                                            sandbox_root=f.base / "link")
            os.symlink(f.base / "real", f.wd)
            with self.assertRaisesRegex(rx.ValidationError, "symlink"):
                f.prepare()

    def test_refuse_existing(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.wd.mkdir()
            (f.wd / "keep.txt").write_text("x")
            with self.assertRaisesRegex(rx.ValidationError, "already exists"):
                f.prepare()
            self.assertEqual((f.wd / "keep.txt").read_text(), "x")

    def test_refuse_bad_ttl_and_approval_id(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            for ttl in (0, 8, True):
                with self.assertRaises(rx.ValidationError):
                    f.prepare(ttl_days=ttl)
            with self.assertRaises(rx.ValidationError):
                f.prepare(approval_id="nope")
            self.assertFalse(f.wd.exists())

    def test_refuse_symlinked_migration(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            (f.base / "evil.sql").write_text("select 1;")
            os.symlink(f.base / "evil.sql", f.repo / "p11-platform/supabase/migrations/20260103000000_c.sql")
            with self.assertRaisesRegex(rx.ValidationError, "symlink"):
                f.prepare()
            self.assertFalse(f.wd.exists())


@needs_write
class PreflightTests(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.f = Fixture(self._t.name)
        self.f.prepare(approval_id=APPROVAL_ID, ttl_days=2)

    def tearDown(self):
        self._t.cleanup()

    def bad(self, needle, **kw):
        with self.assertRaises(rx.ValidationError) as cm:
            self.f.preflight(**kw)
        self.assertIn(needle, str(cm.exception))
        return str(cm.exception)

    def test_passes(self):
        self.assertEqual(self.f.preflight()["status"], "preflight_passed")

    def test_filevault(self):
        self.bad("FileVault", filevault_checker=FV_OFF)
        self.bad("FileVault", filevault_checker=lambda: None)

        def boom():
            raise OSError("fdesetup missing")
        self.bad("FileVault", filevault_checker=boom)

    def test_process_libpq_env_b3(self):
        self.bad("process environment: libpq environment overrides present: PGHOSTADDR",
                 environ={"PGHOSTADDR": "192.0.2.1"})
        self.bad("PGPASSFILE", environ={"PGPASSFILE": ""})

    def test_bad_modes_i8(self):
        os.chmod(self.f.wd, 0o755)
        self.bad("workdir must be mode 0700")
        os.chmod(self.f.wd, 0o700)
        os.chmod(self.f.wd / sb.ENV_FILE, 0o644)
        self.bad(".env.local.realdata must be mode 0600")
        os.chmod(self.f.wd / sb.ENV_FILE, 0o600)
        os.chmod(self.f.wd / sb.MANIFEST, 0o644)
        self.bad("sandbox-manifest.json must be mode 0600")
        os.chmod(self.f.wd / sb.MANIFEST, 0o600)
        os.chmod(self.f.wd / "supabase", 0o755)
        self.bad("supabase/ must be mode 0700")
        os.chmod(self.f.wd / "supabase", 0o700)
        os.chmod(self.f.wd / "supabase/migrations/20260101000000_a.sql", 0o644)
        self.bad("migration 20260101000000_a.sql must be mode 0600")

    def test_env_allowlist_and_values_b3(self):
        base = sb.env_file_text(POLICY)
        self.f.env(base + "SUPABASE_ANON_KEY=abc\n")
        self.bad("forbidden provider/credential key SUPABASE_ANON_KEY")
        self.f.env(base.replace("postgres@127.0.0.1:56322/postgres", "postgres@127.0.0.1:56322/postgres?hostaddr=192.0.2.1"))
        self.bad("DATABASE_URL: target DSN query overrides refused: hostaddr")
        self.f.env(base.replace("SUPABASE_URL=http://127.0.0.1:56321\n", "SUPABASE_URL=http://127.0.0.1:56321/x\n", 1))
        self.bad("SUPABASE_URL must be http://127.0.0.1")
        self.f.env(base.replace("OUTBOUND_DELIVERY_PAUSED=true", "export OUTBOUND_DELIVERY_PAUSED=true"))
        self.bad("`export ` prefix refused")

    def test_config_tampering_b6(self):
        cfg = self.f.wd / "supabase/config.toml"
        cfg.write_text(cfg.read_text().replace("port = 56322", "port = 54322"))
        self.bad("db.port")
        # a still-"valid" isolated config that differs from the recomputed one is refused too
        good = sb.build_isolated_config(LIVE_CONFIG, POLICY)
        cfg.write_text(good.replace("jwt_expiry = 3600", "jwt_expiry = 99999"))
        msg = self.bad("does not match the config recomputed from the trusted repo")
        self.assertNotIn("db.port", msg)

    def test_manifest_digest_tampering_b6(self):
        for key, val, needle in (("policy_sha256", "b" * 64, "policy_sha256 does not match"),
                                 ("config_sha256", "c" * 64, "config_sha256 does not match"),
                                 ("migrations_sha256", "d" * 64, "migrations digest/count"),
                                 ("migrations_count", 3, "migrations digest/count"),
                                 ("workdir_realpath", "/elsewhere/sandbox", "workdir_realpath")):
            m = self.f.manifest()
            orig = m[key]
            m[key] = val
            self.f.write_manifest(m)
            self.bad(needle)
            m[key] = orig
            self.f.write_manifest(m)
        self.f.preflight()

    def test_manifest_schema_b1(self):
        m = self.f.manifest()
        self.f.write_manifest(dict(m, extra_key=1))
        self.bad("keys mismatch")
        self.f.write_manifest({k: v for k, v in m.items() if k != "approval_id"})
        self.bad("approval_id must be present")
        self.f.write_manifest(dict(m, sandbox_format_version=True))
        self.bad("sandbox_format_version")
        self.f.write_manifest(dict(m, inert_draft=1))
        self.bad("inert_draft")
        self.f.write_manifest(dict(m, env_file=".env"))
        self.bad("env_file")
        dup = json.dumps(m)[:-1] + ', "project_id": "p11-realdata-isolated"}'
        (self.f.wd / sb.MANIFEST).write_text(dup)
        self.bad("duplicate JSON object key")

    def test_migration_tampering_b6(self):
        mig = self.f.wd / "supabase/migrations/20260101000000_a.sql"
        mig.write_text("drop table everything;\n")
        os.chmod(mig, 0o600)
        self.bad("bytes differ from the trusted repo migration")
        mig.write_text("-- 20260101000000_a.sql\nselect 1;\n")
        extra = self.f.wd / "supabase/migrations/20260109000000_z.sql"
        extra.write_text("select 2;\n")
        os.chmod(extra, 0o600)
        self.bad("filename set differs")
        extra.unlink()
        (self.f.repo / "p11-platform/supabase/migrations/20260105000000_new.sql").write_text("select 3;\n")
        self.bad("migrations")  # trusted repo moved on: sandbox no longer matches

    def test_ttl_windows_b6(self):
        self.bad("TTL expired", now=NOW + timedelta(days=3))
        m = self.f.manifest()
        self.f.write_manifest(dict(m, created_at=(NOW + timedelta(days=1)).isoformat(),
                                   expires_at=(NOW + timedelta(days=2)).isoformat()))
        self.bad("created_at is in the future")
        self.f.write_manifest(dict(m, expires_at=(NOW + timedelta(days=9)).isoformat()))
        self.bad("within 7 days of created_at")
        self.f.write_manifest(dict(m, created_at=(NOW + timedelta(minutes=2)).isoformat(),
                                   expires_at=(NOW + timedelta(days=7, hours=2)).isoformat()))
        self.bad("more than 7 days from now")
        self.f.write_manifest(dict(m, expires_at=m["created_at"]))
        self.bad("expires_at must be after created_at")

    def test_manifest_symlink_or_missing(self):
        (self.f.wd / sb.MANIFEST).unlink()
        self.bad("missing")
        os.symlink(self.f.base / "elsewhere.json", self.f.wd / sb.MANIFEST)
        self.bad("symlink")

    def test_seed_sql_smuggled(self):
        p = self.f.wd / "supabase/migrations/seed.sql"
        p.write_text("insert 1;")
        os.chmod(p, 0o600)
        self.bad("seed.sql")

    def test_volumes_and_filevault_scope_i10(self):
        with self.assertRaisesRegex(rx.ValidationError, "/Volumes/"):
            sb.run_preflight("/Volumes/Ext/sb/w", self.f.repo, POLICY_BYTES, sandbox_root="/Volumes/Ext/sb",
                             filevault_checker=FV_ON, environ={}, now=NOW)

    def test_approval_validated(self):
        p = self.f.base / "approval.json"
        p.write_text(json.dumps({"approval_id": APPROVAL_ID}))
        self.bad("missing fields", approval_path=p)

    def test_approval_authorization_status_b5(self):
        path = self.f.approval()
        rep = self.f.preflight(approval_path=path, hmac_key=KEY)
        self.assertEqual(rep["authorization_status"], "authorized_verified")
        rep = self.f.preflight(approval_path=path)
        self.assertEqual(rep["authorization_status"], "structurally_valid_unverified")
        self.bad("verification failed", approval_path=self.f.approval("bad.json", key=b"other"), hmac_key=KEY)
        self.bad("not in allowed_approvers", approval_path=path, allowed_approvers=["Someone Else"])

    def test_approval_binds_ttl_and_id_b6(self):
        short = self.f.approval("short.json", expires_at=(NOW + timedelta(days=1)).isoformat())
        self.bad("sandbox TTL outlives the approval_record expires_at", approval_path=short)
        other = self.f.approval("other.json", approval_id="44444444-4444-4444-8444-444444444444")
        self.bad("manifest approval_id does not match", approval_path=other)


class _Runner:
    def __init__(self, rc=0, probe=None):
        self.calls, self.rc, self.probe = [], rc, probe

    def __call__(self, argv):
        self.calls.append(list(argv))
        if self.probe:
            self.probe()
        return self.rc


@needs_write
class TeardownTests(unittest.TestCase):
    def test_missing_or_partial_manifest_refused_b1(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.wd.mkdir(mode=0o700)
            (f.wd / "data.csv").write_text("x")
            with self.assertRaisesRegex(rx.ValidationError, "missing"):
                f.teardown()
            self.assertTrue((f.wd / "data.csv").exists())
            # a directory holding ONLY {"project_id": "p11-realdata-isolated"} is NOT a sandbox
            f.write_manifest({"project_id": "p11-realdata-isolated"})
            with self.assertRaisesRegex(rx.ValidationError, "identity not proven"):
                f.teardown()
            self.assertTrue((f.wd / "data.csv").exists())
            f.write_manifest({"project_id": "p11-platform"})
            with self.assertRaisesRegex(rx.ValidationError, "project_id"):
                f.teardown()
            self.assertFalse(list(f.root.glob("*.deletion-receipt.json")))

    def test_identity_files_verified_b1(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.prepare()
            cfg = f.wd / "supabase/config.toml"
            cfg.write_text(cfg.read_text() + "\n# edited\n")
            with self.assertRaisesRegex(rx.ValidationError, "config_sha256"):
                f.teardown()
            self.assertTrue(f.wd.exists())
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.prepare()
            f.env(sb.env_file_text(POLICY).replace("SUPABASE_PROJECT_ID=p11-realdata-isolated",
                                                   "SUPABASE_PROJECT_ID=p11-platform"))
            with self.assertRaisesRegex(rx.ValidationError, "does not identify"):
                f.teardown()
            os.chmod(f.wd / sb.ENV_FILE, 0o644)
            with self.assertRaisesRegex(rx.ValidationError, "mode 0600"):
                f.teardown()
            os.chmod(f.wd / sb.ENV_FILE, 0o600)
            os.chmod(f.wd, 0o755)
            with self.assertRaisesRegex(rx.ValidationError, "workdir must be mode 0700"):
                f.teardown()
            self.assertTrue(f.wd.exists())

    def test_inside_repo_and_symlink_refused(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            with self.assertRaisesRegex(rx.ValidationError, "outside the repository"):
                sb.teardown_isolated_workdir(f.repo / "p11-platform", f.repo, POLICY_BYTES, sandbox_root=f.repo)
            with self.assertRaisesRegex(rx.ValidationError, "sandbox_root is required"):
                sb.teardown_isolated_workdir(f.wd, f.repo, POLICY_BYTES)
            f.prepare()
            os.symlink(f.wd, f.root / "alias")
            with self.assertRaisesRegex(rx.ValidationError, "symlink"):
                sb.teardown_isolated_workdir(f.root / "alias", f.repo, POLICY_BYTES, sandbox_root=f.root)
            self.assertTrue(f.wd.exists())

    def test_stop_docker_journal_and_exact_receipt_i9_m4(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.prepare(approval_id=APPROVAL_ID)
            outside = f.base / "outside.txt"
            outside.write_text("keep")
            os.symlink(outside, f.wd / "link-to-outside")
            receipt = f.base / "receipt.json"
            seen = {}

            def probe():
                seen["journal"] = json.loads(receipt.read_text())
                seen["mode"] = os.stat(receipt).st_mode & 0o777
                seen["workdir_present"] = f.wd.exists()
            runner = _Runner(probe=probe)
            out = f.teardown(stop_docker=True, runner=runner, receipt_path=receipt, deleted_by="Jordan Owner")
            self.assertEqual(runner.calls, [["supabase", "stop", "--project-id", "p11-realdata-isolated",
                                             "--no-backup"]])
            self.assertEqual(seen["journal"]["status"], "teardown_in_progress")
            self.assertEqual(seen["mode"], 0o600)
            self.assertTrue(seen["workdir_present"])
            self.assertFalse(os.path.lexists(f.wd))
            self.assertEqual(outside.read_text(), "keep")  # symlink target untouched
            rec = json.loads(receipt.read_text())
            self.assertEqual(list(rec), sorted(POLICY["retention"]["deletion_receipt_fields"]))
            self.assertEqual(set(rec), set(POLICY["retention"]["deletion_receipt_fields"]))
            self.assertEqual(len(rec), 11)
            self.assertNotIn("project_id", rec)
            self.assertEqual(rec["verification"]["project_id"], "p11-realdata-isolated")
            self.assertEqual(rec["approval_id"], APPROVAL_ID)
            self.assertTrue(rec["verification"]["workdir_absent"])
            self.assertIn("supabase_analytics_p11-realdata-isolated", rec["docker_volumes"]["names"])
            self.assertEqual(rec["docker_volumes"]["status"],
                             "supabase_stop_no_backup_exited_0_operator_must_verify_volumes_absent")
            self.assertEqual(rec["container_logs"]["status"], "supabase_stop_exited_0_operator_must_verify_logs_absent")
            self.assertIn(str(f.wd / "link-to-outside"), rec["exports"])
            self.assertEqual(os.stat(receipt).st_mode & 0o777, 0o600)
            self.assertEqual(out["status"], "torn_down")

    def test_no_docker_by_default_and_receipt_never_overwritten(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.prepare()
            runner = _Runner()
            receipt = f.base / "receipt.json"
            receipt.write_text("existing")
            with self.assertRaisesRegex(rx.ValidationError, "already exists"):
                f.teardown(runner=runner, receipt_path=receipt)
            self.assertTrue(f.wd.exists())
            self.assertEqual(receipt.read_text(), "existing")
            receipt.unlink()
            out = f.teardown(runner=runner, receipt_path=receipt)
            self.assertEqual(runner.calls, [])
            self.assertFalse(f.wd.exists())
            self.assertEqual(out["record"]["docker_volumes"]["status"], "not_stopped_by_this_tool_operator_must_verify")

    def test_default_receipt_location_and_inside_workdir_refused(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.prepare()
            with self.assertRaisesRegex(rx.ValidationError, "outside the workdir"):
                f.teardown(receipt_path=f.wd / "r.json")
            (f.base / "real").mkdir()
            os.symlink(f.base / "real", f.base / "lnk")
            with self.assertRaisesRegex(rx.ValidationError, "symlink"):
                f.teardown(receipt_path=f.base / "lnk" / "r.json")
            out = f.teardown()
            self.assertEqual(out["receipt"], str(f.root / "sandbox.deletion-receipt.json"))

    def test_docker_stop_failure_releases_reservation_i9(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.prepare()
            for runner in (_Runner(1), _Runner(probe=lambda: (_ for _ in ()).throw(OSError("docker gone")))):
                with self.assertRaisesRegex(rx.ValidationError, "supabase stop failed"):
                    f.teardown(stop_docker=True, runner=runner, receipt_path=f.base / "r.json")
                self.assertTrue(f.wd.exists())
                self.assertTrue((f.wd / sb.MANIFEST).exists())
                self.assertFalse(os.path.lexists(f.base / "r.json"))

    def test_partial_deletion_leaves_durable_journal_i9(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.prepare()
            real = sb._clear_dir_contents_fd

            def flaky(dfd, removed):
                os.unlink(sb.ENV_FILE, dir_fd=dfd)
                removed.append(sb.ENV_FILE)
                raise PermissionError("simulated")
            receipt = f.base / "r.json"
            with mock.patch.object(sb, "_clear_dir_contents_fd", flaky):
                with self.assertRaisesRegex(rx.ValidationError, "durable journal") as cm:
                    f.teardown(receipt_path=receipt)
            self.assertIn("recover-teardown", str(cm.exception))
            self.assertNotIn("(retry teardown)", str(cm.exception))
            journal = json.loads(receipt.read_text())
            self.assertEqual(journal["status"], "teardown_failed_partial")
            self.assertEqual(journal["files_removed"], 1)
            self.assertFalse(os.path.lexists(f.wd))  # quarantined, not deleted blindly
            self.assertTrue((f.root / journal["quarantine_name"] / sb.MANIFEST).exists())
            self.assertIs(sb._clear_dir_contents_fd, real)

    def test_receipt_fields_validated_i9(self):
        with tempfile.TemporaryDirectory() as t:
            f = Fixture(t)
            f.prepare()
            p = copy.deepcopy(POLICY)
            p["retention"]["deletion_receipt_fields"] = p["retention"]["deletion_receipt_fields"][:10] + ["x"]
            with self.assertRaisesRegex(rx.ValidationError, "exactly the 11"):
                sb.teardown_isolated_workdir(f.wd, f.repo, p, sandbox_root=f.root)
            self.assertTrue(f.wd.exists())



# --------------------------------------------------------------------------- GPT-6.3-Astra re-check fixes

POLICY_PATH = REPO / "docs/release-pipeline/real_data_extract_policy.json"


class _Crash(BaseException):
    """Simulated process death (not an OSError, so no failure journal is written)."""


def _case_insensitive_alias(p):
    alias = p.parent / p.name.swapcase()
    return alias if alias != p and sb._ident_of(alias) is not None and sb._ident_of(alias) == sb._ident_of(p) \
        else None


class CaseInsensitiveAliasA1(unittest.TestCase):
    """In-memory / read-only: casefolded lexical checks + (st_dev, st_ino) identity checks."""

    def bad(self, workdir, root, needle, repo=None):
        with self.assertRaises(rx.ValidationError) as cm:
            sb.resolve_sandbox_paths(workdir, root, repo)
        self.assertIn(needle, str(cm.exception))

    def test_uppercased_repo_alias_refused(self):
        canon = sb.CANONICAL_REPO_ROOT
        up = canon.parent / canon.name.upper()
        self.bad(up / "sandbox" / "w", up / "sandbox", "outside the repository")
        self.bad(up / "sandbox", up, "outside the repository")
        if str(canon) == "/Users/jasjitgill/oneClick":
            self.bad("/Users/jasjitgill/ONECLICK/sandbox/w", "/Users/jasjitgill/ONECLICK/sandbox",
                     "outside the repository")
            self.bad("/Users/jasjitgill/ONECLICK/sandbox", "/Users/jasjitgill/ONECLICK", "outside the repository")

    def test_lowercase_volumes_refused(self):
        self.bad("/volumes/sandboxes/test", "/volumes/sandboxes", "/Volumes/")
        self.bad("/VOLUMES/Ext/sb/w", "/VOLUMES/Ext/sb", "/Volumes/")

    def test_lexical_casefold_catches_nonexistent_leaf(self):
        # even with zero filesystem identities available, the casefolded comparison refuses the alias
        canon = sb.CANONICAL_REPO_ROOT
        with mock.patch.object(sb, "_ident_of", lambda p: None), \
                mock.patch.object(sb, "_permitted_devices", lambda: {os.stat("/").st_dev}):
            self.bad(canon.parent / canon.name.upper() / "nope" / "w", canon.parent / canon.name.upper() / "nope",
                     "outside the repository")
            self.bad("/volumes/sandboxes/test", "/volumes/sandboxes", "/Volumes/")
            self.bad(str(Path.home()).upper() + "/w", str(Path.home()).upper(), "must not be /")

    def test_identity_check_alone_catches_alias(self):
        canon = sb.CANONICAL_REPO_ROOT
        alias = _case_insensitive_alias(canon)
        if alias is None:
            self.skipTest("filesystem is case-sensitive; identity alias not applicable")
        with mock.patch.object(sb, "_cf_parts", lambda p: tuple(Path(p).parts)):  # disable casefold
            self.bad(alias / "sandbox" / "w", alias / "sandbox", "outside the repository")
            self.bad(alias / "w", alias, "outside the repository")
            parent_alias = _case_insensitive_alias(canon.parent)
            if parent_alias is not None:  # an ancestor of the repo (via identity) is refused too
                with self.assertRaisesRegex(rx.ValidationError, "outside the repository|must not be /"):
                    sb.resolve_sandbox_paths(parent_alias / "w", parent_alias, None)
        vol = Path("/volumes")
        if sb._ident_of(vol) is not None and sb._ident_of(vol) == sb._ident_of("/Volumes"):
            with mock.patch.object(sb, "_cf_parts", lambda p: tuple(Path(p).parts)):
                self.bad("/volumes/x/w", "/volumes/x", "/Volumes/")

    def test_non_boot_volume_device_refused(self):
        with mock.patch.object(sb, "_permitted_devices", lambda: {-1}):
            self.bad("/Users/nobody/sandboxes/w", "/Users/nobody/sandboxes", "FileVault boot volume")
        self.assertIn(os.stat("/").st_dev, sb._permitted_devices())
        self.assertIn(os.stat(Path.home()).st_dev, sb._permitted_devices())


class TeardownEnvConfigCheckA3(unittest.TestCase):
    """In-memory: teardown uses the full strict env check."""

    def test_export_prefix_and_other_malformed_env(self):
        base = sb.env_file_text(POLICY)
        self.assertEqual(sb.check_env_file_text(base, POLICY), [])
        for text, needle in (
                (base.replace("SUPABASE_PROJECT_ID=", "export SUPABASE_PROJECT_ID="), "`export ` prefix refused"),
                (base + "SUPABASE_PROJECT_ID=p11-realdata-isolated\n", "duplicate keys"),
                (base + "EXTRA=1\n", "6-key allowlist"),
                (base.replace("WORKFLOW_DELIVERY_PAUSED=true", "WORKFLOW_DELIVERY_PAUSED=false"), "would ENABLE"),
                (base + "PGHOST=x\n", "libpq environment overrides present"),
                (base.replace("http://127.0.0.1:56321", "http://example.com:56321"), "SUPABASE_URL")):
            errs = sb.check_env_file_text(text, POLICY)
            self.assertTrue(any(needle in e for e in errs), (needle, errs))
        self.assertTrue(sb.check_env_file_text(b"x", POLICY))


@needs_write
class TeardownAstraFixes(unittest.TestCase):
    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.f = Fixture(self._t.name)
        self.f.prepare(approval_id=APPROVAL_ID)
        self.receipt = self.f.base / "receipt.json"

    def tearDown(self):
        self._t.cleanup()

    def recover(self, receipt=None, **kw):
        kw.setdefault("sandbox_root", self.f.root)
        kw.setdefault("now", NOW)
        return sb.recover_partial_teardown(receipt or self.receipt, self.f.repo, POLICY_BYTES, **kw)

    def assert_exact_receipt(self, rec):
        self.assertEqual(set(rec), set(POLICY["retention"]["deletion_receipt_fields"]))
        self.assertEqual(len(rec), 11)
        self.assertEqual(rec["verification"]["project_id"], "p11-realdata-isolated")
        self.assertTrue(rec["verification"]["workdir_absent"])

    def leftovers(self):
        return sorted(n for n in os.listdir(self.f.root) if n.startswith(".teardown-")) + \
            sorted(n for n in os.listdir(self.receipt.parent) if n.endswith(".tmp"))

    # ---- A3: malformed env / bad config refuse teardown
    def test_malformed_env_refuses_teardown(self):
        base = sb.env_file_text(POLICY)
        for text, needle in ((base.replace("SUPABASE_PROJECT_ID=", "export SUPABASE_PROJECT_ID="), "export"),
                             (base + "SUPABASE_ANON_KEY=abc\n", "SUPABASE_ANON_KEY"),
                             (base.replace("OUTBOUND_DELIVERY_PAUSED=true", "OUTBOUND_DELIVERY_PAUSED=TRUE"),
                              "exactly 'true'")):
            self.f.env(text)
            with self.assertRaises(rx.ValidationError) as cm:
                self.f.teardown(receipt_path=self.receipt)
            self.assertIn(needle, str(cm.exception))
            self.assertIn("does not identify", str(cm.exception))
            self.assertTrue((self.f.wd / sb.MANIFEST).exists())
            self.assertFalse(os.path.lexists(self.receipt))
        (self.f.wd / sb.ENV_FILE).write_bytes(base.encode() + b"# \xff\xfe\n")
        with self.assertRaisesRegex(rx.ValidationError, "not valid UTF-8"):
            self.f.teardown(receipt_path=self.receipt)
        self.assertTrue((self.f.wd / sb.MANIFEST).exists())

    def test_bad_config_with_matching_digest_refuses_teardown(self):
        cfg_path = self.f.wd / "supabase/config.toml"
        cfg = tomllib.loads(cfg_path.read_text())
        cfg["db"]["seed"]["enabled"] = True
        bad = sb.dumps_toml(cfg)
        cfg_path.write_text(bad)
        m = self.f.manifest()
        m["config_sha256"] = sb.hashlib.sha256(bad.encode()).hexdigest()
        self.f.write_manifest(m)
        with self.assertRaises(rx.ValidationError) as cm:
            self.f.teardown(receipt_path=self.receipt)
        self.assertIn("db.seed.enabled must be false", str(cm.exception))
        self.assertIn("check_isolated_config; teardown refused", str(cm.exception))
        self.assertTrue((self.f.wd / sb.MANIFEST).exists())
        self.assertFalse(os.path.lexists(self.receipt))

    # ---- A2: replacement-entry races
    def _swap_probe(self, make_replacement):
        moved = self.f.base / "moved-original"

        def probe():
            os.rename(self.f.wd, moved)
            make_replacement(self.f.wd)
        return moved, probe

    def test_replacement_directory_after_open_refused(self):
        def replacement(path):
            path.mkdir(mode=0o700)
            (path / "victim.txt").write_text("keep")
        moved, probe = self._swap_probe(replacement)
        with self.assertRaisesRegex(rx.ValidationError, "replacement race"):
            self.f.teardown(stop_docker=True, runner=_Runner(probe=probe), receipt_path=self.receipt)
        self.assertEqual((self.f.wd / "victim.txt").read_text(), "keep")
        self.assertTrue((moved / sb.MANIFEST).exists())
        self.assertEqual(json.loads(self.receipt.read_text())["status"], "teardown_refused_identity_mismatch")
        self.assertEqual(self.leftovers(), [])

    def test_replacement_file_after_open_refused(self):
        moved, probe = self._swap_probe(lambda path: path.write_text("not a dir"))
        with self.assertRaisesRegex(rx.ValidationError, "replacement race"):
            self.f.teardown(stop_docker=True, runner=_Runner(probe=probe), receipt_path=self.receipt)
        self.assertEqual(self.f.wd.read_text(), "not a dir")
        self.assertTrue((moved / sb.MANIFEST).exists())

    def test_quarantine_swap_after_rename_refused_and_not_recoverable(self):
        real_rename = os.rename
        moved = self.f.base / "moved-after-rename"

        def racing_rename(src, dst, *, src_dir_fd=None, dst_dir_fd=None):
            real_rename(src, dst, src_dir_fd=src_dir_fd, dst_dir_fd=dst_dir_fd)
            real_rename(self.f.root / dst, moved)
            (self.f.root / dst).mkdir(mode=0o700)
            (self.f.root / dst / "victim.txt").write_text("keep")
        with mock.patch.object(sb.os, "rename", racing_rename):
            with self.assertRaisesRegex(rx.ValidationError, "durable journal"):
                self.f.teardown(receipt_path=self.receipt)
        j = json.loads(self.receipt.read_text())
        self.assertEqual(j["status"], "teardown_failed_partial")
        self.assertEqual(j["files_removed"], 0)
        self.assertEqual((self.f.root / j["quarantine_name"] / "victim.txt").read_text(), "keep")
        self.assertTrue((moved / sb.MANIFEST).exists())
        with self.assertRaisesRegex(rx.ValidationError, "does not match the journal"):
            self.recover()
        self.assertEqual((self.f.root / j["quarantine_name"] / "victim.txt").read_text(), "keep")
        self.assertEqual(json.loads(self.receipt.read_text())["status"], "teardown_failed_partial")

    def test_child_directory_swap_refused(self):
        d = self.f.base / "tree"
        (d / "a").mkdir(parents=True)
        (d / "a" / "f.txt").write_text("a")
        (d / "b").mkdir()
        (d / "b" / "victim.txt").write_text("keep")
        real_open, swapped = os.open, []

        def racing_open(path, flags, mode=0o777, *, dir_fd=None):
            if path == "a" and dir_fd is not None and not swapped:
                swapped.append(1)
                os.rename(d / "a", d / "a-orig")
                os.rename(d / "b", d / "a")
            return real_open(path, flags, mode, dir_fd=dir_fd)
        fd = os.open(d, sb.O_DIR)
        try:
            with mock.patch.object(sb.os, "open", racing_open):
                with self.assertRaises(OSError):
                    sb._clear_dir_contents_fd(fd, [])
        finally:
            os.close(fd)
        self.assertEqual((d / "a" / "victim.txt").read_text(), "keep")
        self.assertEqual((d / "a-orig" / "f.txt").read_text(), "a")

    # ---- A9: atomic journal
    def test_atomic_journal_preserves_prior_on_write_failure(self):
        dfd = os.open(self.f.base, sb.O_DIR)
        try:
            sb._journal_reserve(dfd, "j.json", {"status": "teardown_in_progress", "n": 1})
            before = (self.f.base / "j.json").read_bytes()
            self.assertEqual(os.stat(self.f.base / "j.json").st_mode & 0o777, 0o600)
            with mock.patch.object(sb, "_write_all", side_effect=OSError("disk full")):
                with self.assertRaises(OSError):
                    sb._journal_replace(dfd, "j.json", {"status": "teardown_failed_partial", "n": 2})
            self.assertEqual((self.f.base / "j.json").read_bytes(), before)
            self.assertEqual([n for n in os.listdir(self.f.base) if n.endswith(".tmp")], [])
            with mock.patch.object(sb.os, "replace", side_effect=OSError("replace failed")):
                with self.assertRaises(OSError):
                    sb._journal_replace(dfd, "j.json", {"n": 3})
            self.assertEqual((self.f.base / "j.json").read_bytes(), before)
            self.assertEqual([n for n in os.listdir(self.f.base) if n.endswith(".tmp")], [])
            sb._journal_replace(dfd, "j.json", {"n": 4})
            self.assertEqual(json.loads((self.f.base / "j.json").read_text()), {"n": 4})
            self.assertEqual(os.stat(self.f.base / "j.json").st_mode & 0o777, 0o600)
        finally:
            os.close(dfd)

    def test_teardown_never_truncates_in_place(self):
        self.assertNotIn("ftruncate", Path(sb.__file__).read_text())
        inodes = []
        real_replace = os.replace

        def spy(src, dst, *, src_dir_fd=None, dst_dir_fd=None):
            inodes.append(os.stat(src, dir_fd=src_dir_fd).st_ino)
            return real_replace(src, dst, src_dir_fd=src_dir_fd, dst_dir_fd=dst_dir_fd)
        with mock.patch.object(os, "ftruncate", side_effect=AssertionError("ftruncate used")), \
                mock.patch.object(sb.os, "replace", spy):
            out = self.f.teardown(receipt_path=self.receipt)
        self.assertEqual(len(inodes), 2)  # quarantine intent + final receipt, each a fresh inode
        self.assertEqual(os.stat(self.receipt).st_ino, inodes[-1])
        self.assert_exact_receipt(json.loads(self.receipt.read_text()))
        self.assertEqual(out["record"]["verification"]["files_removed"], 7)
        self.assertEqual(self.leftovers(), [])

    # ---- A9: recover-teardown
    def test_recover_teardown_after_partial_failure_cli(self):
        def flaky(dfd, removed):
            os.unlink(sb.ENV_FILE, dir_fd=dfd)
            removed.append(sb.ENV_FILE)
            raise PermissionError("simulated")
        with mock.patch.object(sb, "_clear_dir_contents_fd", flaky):
            with self.assertRaisesRegex(rx.ValidationError, "recover-teardown"):
                self.f.teardown(receipt_path=self.receipt, stop_docker=True, runner=_Runner())
        j = json.loads(self.receipt.read_text())
        self.assertEqual(j["status"], "teardown_failed_partial")
        self.assertEqual((j["workdir_dev"], j["workdir_ino"]),
                         (os.stat(self.f.root / j["quarantine_name"]).st_dev,
                          os.stat(self.f.root / j["quarantine_name"]).st_ino))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = sb.main(["recover-teardown", "--receipt", str(self.receipt), "--sandbox-root", str(self.f.root),
                            "--repo-root", str(self.f.repo), "--policy", str(POLICY_PATH)])
        self.assertEqual(code, 0, out.getvalue())
        rec = json.loads(self.receipt.read_text())
        self.assert_exact_receipt(rec)
        self.assertEqual(rec["approval_id"], APPROVAL_ID)
        self.assertEqual(rec["verification"]["recovered_from_status"], "teardown_failed_partial")
        self.assertEqual(rec["verification"]["docker_stop_returncode"], 0)
        self.assertGreater(rec["verification"]["files_removed"], 1)
        self.assertIn("recover-teardown", rec["method"])
        self.assertFalse(os.path.lexists(self.f.wd))
        self.assertEqual(self.leftovers(), [])
        self.assertEqual(os.stat(self.receipt).st_mode & 0o777, 0o600)
        # A completed receipt lacks journal-only keys: refused by the B1 early return, status never inspected.
        with self.assertRaisesRegex(rx.ValidationError, "journal is missing required key"):
            self.recover()

    def test_recover_interrupted_in_progress_with_quarantine(self):
        def crash(dfd, removed):
            raise _Crash()
        with mock.patch.object(sb, "_clear_dir_contents_fd", crash):
            with self.assertRaises(_Crash):
                self.f.teardown(receipt_path=self.receipt)
        j = json.loads(self.receipt.read_text())
        self.assertEqual(j["status"], "teardown_in_progress")
        self.assertTrue(j["quarantine_name"].startswith(".teardown-sandbox-"))
        out = self.recover(deleted_by="Jordan Owner")
        self.assert_exact_receipt(out["record"])
        self.assertEqual(out["record"]["deleted_by"], "Jordan Owner")
        self.assertEqual(self.leftovers(), [])

    def test_recover_original_name_when_rename_failed(self):
        with mock.patch.object(sb.os, "rename", side_effect=OSError("rename failed")):
            with self.assertRaisesRegex(rx.ValidationError, "durable journal"):
                self.f.teardown(receipt_path=self.receipt)
        self.assertTrue((self.f.wd / sb.MANIFEST).exists())
        self.assertEqual(json.loads(self.receipt.read_text())["status"], "teardown_failed_partial")
        out = self.recover()
        self.assert_exact_receipt(out["record"])
        self.assertFalse(os.path.lexists(self.f.wd))

    def test_recover_missing_quarantine_and_reused_name_is_unresolved_important5(self):
        """Neither quarantine_name nor the workdir name holds the original inode: deletion cannot be proven,
        so NO receipt claiming workdir_absent is finalized; the journal is marked unresolved and kept."""
        with mock.patch.object(sb.os, "rename", side_effect=OSError("rename failed")):
            with self.assertRaises(rx.ValidationError):
                self.f.teardown(receipt_path=self.receipt)
        before = json.loads(self.receipt.read_text())
        self.assertFalse(os.path.lexists(self.f.root / before["quarantine_name"]))
        os.rename(self.f.wd, self.f.base / "elsewhere")  # the original inode is no longer under sandbox_root
        self.f.wd.mkdir(mode=0o700)
        (self.f.wd / "new-sandbox.txt").write_text("keep")
        with self.assertRaisesRegex(rx.ValidationError, "deletion cannot be proven"):
            self.recover()
        j = json.loads(self.receipt.read_text())
        self.assertEqual(j["status"], "teardown_unresolved_original_inode_not_found")
        self.assertIs(j["workdir_name_reused_by_other_inode"], True)
        self.assertNotIn("verification", j)
        self.assertNotIn("workdir_absent", json.dumps(j))
        self.assertEqual((self.f.wd / "new-sandbox.txt").read_text(), "keep")
        self.assertTrue((self.f.base / "elsewhere" / sb.MANIFEST).exists())
        self.assertEqual(os.stat(self.receipt).st_mode & 0o777, 0o600)
        self.assertEqual(self.leftovers(), [])
        # an unresolved journal is never recovered again
        with self.assertRaisesRegex(rx.ValidationError, "journal status must be"):
            self.recover()

    def test_recover_missing_quarantine_and_missing_name_is_unresolved_important5(self):
        with mock.patch.object(sb.os, "rename", side_effect=OSError("rename failed")):
            with self.assertRaises(rx.ValidationError):
                self.f.teardown(receipt_path=self.receipt)
        os.rename(self.f.wd, self.f.base / "elsewhere")
        with self.assertRaisesRegex(rx.ValidationError, "deletion cannot be proven"):
            self.recover()
        j = json.loads(self.receipt.read_text())
        self.assertEqual(j["status"], "teardown_unresolved_original_inode_not_found")
        self.assertIs(j["workdir_name_reused_by_other_inode"], False)

    def test_recover_quarantine_deleted_but_name_reused_reports_accurately_important5(self):
        def flaky(dfd, removed):
            raise PermissionError("simulated")
        with mock.patch.object(sb, "_clear_dir_contents_fd", flaky):
            with self.assertRaises(rx.ValidationError):
                self.f.teardown(receipt_path=self.receipt)
        self.f.wd.mkdir(mode=0o700)
        (self.f.wd / "new-sandbox.txt").write_text("keep")
        out = self.recover()
        v = out["record"]["verification"]
        self.assertIs(v["original_inode_deleted"], True)
        self.assertIs(v["workdir_absent"], False)
        self.assertIs(v["workdir_name_reused_by_other_inode"], True)
        self.assertEqual(len(out["record"]), 11)
        self.assertEqual((self.f.wd / "new-sandbox.txt").read_text(), "keep")
        self.assertEqual(self.leftovers(), [])

    def test_recover_success_sets_original_inode_deleted_important5(self):
        with mock.patch.object(sb.os, "rename", side_effect=OSError("rename failed")):
            with self.assertRaises(rx.ValidationError):
                self.f.teardown(receipt_path=self.receipt)
        v = self.recover()["record"]["verification"]
        self.assertIs(v["original_inode_deleted"], True)
        self.assertIs(v["workdir_absent"], True)
        self.assertIs(v["workdir_name_reused_by_other_inode"], False)

    def test_recover_refusals(self):
        def crash_runner():
            raise _Crash()
        with self.assertRaises(_Crash):
            self.f.teardown(receipt_path=self.receipt, stop_docker=True, runner=_Runner(probe=crash_runner))
        self.assertIsNone(json.loads(self.receipt.read_text())["quarantine_name"])
        with self.assertRaisesRegex(rx.ValidationError, "nothing was quarantined"):
            self.recover()
        self.assertTrue((self.f.wd / sb.MANIFEST).exists())
        # the crash hit DURING supabase stop, so the journal has no return code yet: make it consistent first
        j = dict(json.loads(self.receipt.read_text()), docker_stop_returncode=0)
        for over, needle in (({"status": "teardown_failed_partial", "quarantine_name": ".teardown-sandbox-xyz"},
                              "quarantine_name is malformed"),
                             ({"status": "teardown_failed_partial", "project_id": "p11-platform"}, "project_id"),
                             ({"status": "teardown_failed_partial", "uid": os.getuid() + 1}, "uid"),
                             ({"status": "teardown_failed_partial", "workdir_realpath": str(self.f.base / "x"),
                               "paths": [str(self.f.base / "x")], "exports": []}, "direct child"),
                             ({"status": "teardown_failed_partial", "sandbox_root": "/elsewhere"}, "sandbox_root")):
            os.unlink(self.receipt)
            sb._write_new(self.receipt, json.dumps(dict(j, **over)))
            with self.assertRaisesRegex(rx.ValidationError, needle):
                self.recover()
            self.assertTrue((self.f.wd / sb.MANIFEST).exists())
        os.chmod(self.receipt, 0o644)
        with self.assertRaisesRegex(rx.ValidationError, "mode 0600"):
            self.recover()
        os.chmod(self.receipt, 0o600)
        with self.assertRaisesRegex(rx.ValidationError, "outside the repository"):
            self.recover(sandbox_root=self.f.base)



# --------------------------------------------------------------------------- GPT-6.3-Astra final surgical fixes

def _case_alias_dir(p):
    """p with its leaf name upper-cased; created (0700) when the filesystem is case-sensitive."""
    alias = p.parent / p.name.upper()
    if not os.path.lexists(alias):
        alias.mkdir(mode=0o700)
    return alias


@needs_write
class ReceiptAliasBlocking(unittest.TestCase):
    """Blocking: the deletion receipt (or its directory) must never alias the workdir / quarantine."""

    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.f = Fixture(self._t.name)
        self.f.prepare(approval_id=APPROVAL_ID)
        self.receipt = self.f.base / "receipt.json"

    def tearDown(self):
        self._t.cleanup()

    def intact(self):
        self.assertTrue((self.f.wd / sb.MANIFEST).exists())
        self.assertTrue((self.f.wd / sb.ENV_FILE).exists())

    def test_teardown_refuses_case_alias_of_workdir(self):
        alias = self.f.root / "SANDBOX"  # == the workdir on case-insensitive APFS
        for receipt in (alias / "r.json", alias / "deeper" / "r.json", alias):
            with self.assertRaisesRegex(rx.ValidationError, "outside the workdir"):
                self.f.teardown(receipt_path=receipt)
            self.intact()
        self.assertFalse(os.path.lexists(self.f.wd / "r.json"))
        self.assertEqual(sorted(os.listdir(self.f.root)), ["sandbox"])

    def test_teardown_refuses_receipt_in_repo_or_volumes(self):
        with self.assertRaisesRegex(rx.ValidationError, "outside the repository"):
            self.f.teardown(receipt_path=self.f.repo / "p11-platform" / "r.json")
        with self.assertRaisesRegex(rx.ValidationError, "Volumes"):
            self.f.teardown(receipt_path=Path("/volumes/x/r.json"))
        self.intact()

    def test_inode_alias_checks_without_lexical_match(self):
        wd_id = sb._ident_of(self.f.wd)
        sub = self.f.wd / "sub"
        sub.mkdir(mode=0o700)
        # (b) an existing ancestor of receipt.parent shares (st_dev, st_ino) with the workdir
        with self.assertRaisesRegex(rx.ValidationError, "outside the workdir"):
            sb._assert_receipt_location(sub / "r.json", None, (), {wd_id}, self.f.repo)
        alias = self.f.root / "SANDBOX"
        if sb._ident_of(alias) == wd_id:  # case-insensitive filesystem: samefile alias by inode only
            with self.assertRaisesRegex(rx.ValidationError, "outside the workdir"):
                sb._assert_receipt_location(alias / "r.json", None, (), {wd_id}, self.f.repo)
        # (c) the OPENED receipt directory descriptor (or an ancestor of it) matches the target identity
        other = self.f.base / "other"
        other.mkdir()
        for fd_dir in (self.f.wd, sub):
            rdfd = os.open(fd_dir, sb.O_DIR)
            try:
                with self.assertRaisesRegex(rx.ValidationError, "outside the workdir"):
                    sb._assert_receipt_location(other / "r.json", rdfd, (), {wd_id}, self.f.repo)
            finally:
                os.close(rdfd)
        rdfd = os.open(other, sb.O_DIR)
        try:
            sb._assert_receipt_location(other / "r.json", rdfd, (self.f.wd,), {wd_id}, self.f.repo)
            self.assertEqual(sb._fd_ancestor_ids(rdfd)[0], sb._ident_of(other))
            self.assertIn(sb._ident_of(self.f.base), sb._fd_ancestor_ids(rdfd))
            self.assertEqual(sb._fd_ancestor_ids(rdfd)[-1], sb._ident_of("/"))
        finally:
            os.close(rdfd)

    def test_teardown_rechecks_receipt_dir_before_reservation(self):
        real = sb._assert_receipt_location
        calls = []

        def spy(receipt, rdfd, targets, ids, repo_root):
            calls.append(rdfd)
            if len(calls) == 3:  # the re-verification immediately before _journal_reserve
                raise rx.ValidationError(sb.RECEIPT_ALIAS_MSG)
            return real(receipt, rdfd, targets, ids, repo_root)
        with mock.patch.object(sb, "_assert_receipt_location", spy):
            with self.assertRaisesRegex(rx.ValidationError, "outside the workdir"):
                self.f.teardown(receipt_path=self.receipt)
        self.assertIsNone(calls[0])
        self.assertTrue(all(isinstance(c, int) for c in calls[1:]))
        self.assertFalse(os.path.lexists(self.receipt))
        self.intact()

    def _failed_partial_journal(self, rename_fails):
        if rename_fails:
            ctx = mock.patch.object(sb.os, "rename", side_effect=OSError("rename failed"))
        else:
            def flaky(dfd, removed):
                raise PermissionError("simulated")
            ctx = mock.patch.object(sb, "_clear_dir_contents_fd", flaky)
        with ctx:
            with self.assertRaises(rx.ValidationError):
                self.f.teardown(receipt_path=self.receipt)
        return json.loads(self.receipt.read_text())

    def _recover(self, receipt):
        return sb.recover_partial_teardown(receipt, self.f.repo, POLICY_BYTES, sandbox_root=self.f.root, now=NOW)

    def test_recover_refuses_receipt_in_case_alias_of_workdir(self):
        j = self._failed_partial_journal(rename_fails=True)
        alias = _case_alias_dir(self.f.wd)
        moved = alias / "journal.json"
        sb._write_new(moved, json.dumps(j))
        with self.assertRaisesRegex(rx.ValidationError, "outside the workdir"):
            self._recover(moved)
        self.intact()
        self.assertEqual(json.loads(moved.read_text())["status"], "teardown_failed_partial")

    def test_recover_refuses_receipt_in_case_alias_of_quarantine(self):
        j = self._failed_partial_journal(rename_fails=False)
        q = self.f.root / j["quarantine_name"]
        alias = _case_alias_dir(q)
        moved = alias / "journal.json"
        sb._write_new(moved, json.dumps(j))
        with self.assertRaisesRegex(rx.ValidationError, "outside the workdir"):
            self._recover(moved)
        self.assertTrue((q / sb.MANIFEST).exists())


@needs_write
class RecoveryJournalStrictImportant5(unittest.TestCase):
    """Important #5: contradictory / mistyped journals are refused BEFORE touching disk."""

    def setUp(self):
        self._t = tempfile.TemporaryDirectory()
        self.f = Fixture(self._t.name)
        self.f.prepare(approval_id=APPROVAL_ID)
        self.receipt = self.f.base / "receipt.json"

        def flaky(dfd, removed):
            raise PermissionError("simulated")
        with mock.patch.object(sb, "_clear_dir_contents_fd", flaky):
            with self.assertRaises(rx.ValidationError):
                self.f.teardown(receipt_path=self.receipt, stop_docker=True, runner=_Runner())
        self.j = json.loads(self.receipt.read_text())
        self.q = self.f.root / self.j["quarantine_name"]

    def tearDown(self):
        self._t.cleanup()

    def snapshot(self):
        return sorted(os.listdir(self.f.root)), sorted(os.listdir(self.q))

    def test_contradictory_and_mistyped_journals_refused(self):
        self.assertEqual((self.j["stop_docker"], self.j["docker_stop_returncode"]), (True, 0))
        before = self.snapshot()
        cases = (({"docker_stop_returncode": 7}, "contradictory journal"),
                 ({"docker_stop_returncode": True}, "contradictory journal"),
                 ({"docker_stop_returncode": None}, "contradictory journal"),
                 ({"docker_stop_returncode": "0"}, "contradictory journal"),
                 ({"stop_docker": False}, "contradictory journal"),
                 ({"stop_docker": 1}, "stop_docker must be a strict boolean"),
                 ({"stop_docker": "true"}, "stop_docker must be a strict boolean"),
                 ({"workdir_dev": True}, "workdir_dev must be a non-negative int"),
                 ({"workdir_ino": -1}, "workdir_ino must be a non-negative int"),
                 ({"files_removed": False}, "files_removed must be a non-negative int"),
                 ({"files_removed": 1.0}, "files_removed must be a non-negative int"),
                 ({"quarantine_name": 5}, "quarantine_name is malformed"),
                 ({"paths": []}, "paths must be a single-element list"),
                 ({"paths": [self.j["workdir_realpath"], "/x"]}, "paths must be a single-element list"),
                 ({"exports": "x"}, "exports must be a string list"),
                 ({"exports": ["/etc/passwd"]}, "exports must all be canonical absolute paths strictly inside"),
                 ({"approval_id": APPROVAL_ID.replace("-", "")}, "approval_id must be null or a canonical UUID"),
                 ({"approval_id": 1}, "approval_id must be null or a canonical UUID"),
                 ({"started_at": "2026-12-29T12:00:00"}, "started_at must be a timezone-aware"),
                 ({"started_at": None}, "started_at must be a timezone-aware"),
                 ({"uid": True}, "uid does not match"))
        for over, needle in cases:
            os.unlink(self.receipt)
            data = json.dumps(dict(self.j, **over))
            sb._write_new(self.receipt, data)
            with self.assertRaisesRegex(rx.ValidationError, needle, msg=over):
                sb.recover_partial_teardown(self.receipt, self.f.repo, POLICY_BYTES, sandbox_root=self.f.root,
                                            now=NOW)
            self.assertEqual(self.receipt.read_text(), data, over)  # journal untouched
            self.assertEqual(self.snapshot(), before, over)  # nothing removed
        # stop_docker=false requires a null return code, and then recovery proceeds
        os.unlink(self.receipt)
        sb._write_new(self.receipt, json.dumps(dict(self.j, stop_docker=False, docker_stop_returncode=None)))
        out = sb.recover_partial_teardown(self.receipt, self.f.repo, POLICY_BYTES, sandbox_root=self.f.root, now=NOW)
        self.assertIs(out["record"]["verification"]["original_inode_deleted"], True)
        self.assertFalse(os.path.lexists(self.q))

# --------------------------------------------------------------------------- GPT-6.3-Astra v3 sign-off fixes
# Every test below runs IN MEMORY (also under ONECLICK_DRAFT_NO_WRITE=1): all destructive / writing calls
# (rmdir, rename, fsync, _clear_dir_contents_fd, _journal_reserve, _journal_replace) are mocks, and the only
# real descriptors are read-only O_DIRECTORY opens of this test directory.

HERE = Path(__file__).resolve().parent
FAKE_SR = Path("/fake-p11-sandboxes")
FAKE_WD = FAKE_SR / "sandbox"
FAKE_Q = ".teardown-sandbox-0123456789abcdef"


def _fake_st(ident, mode=0o040700, uid=None):
    return os.stat_result((mode, ident[1], ident[0], 1, os.getuid() if uid is None else uid, 0, 0, 0, 0, 0))


def _valid_journal(ident, **over):
    j = {"status": "teardown_failed_partial", "approval_id": APPROVAL_ID, "started_at": NOW.isoformat(),
         "paths": [str(FAKE_WD)], "workdir_realpath": str(FAKE_WD), "sandbox_root": str(FAKE_SR),
         "workdir_dev": ident[0], "workdir_ino": ident[1], "uid": os.getuid(), "project_id": sb.PROJECT_ID,
         "quarantine_name": FAKE_Q, "files_removed": 0, "stop_docker": False, "docker_stop_returncode": None,
         "exports": [str(FAKE_WD / "export.csv")]}
    j.update(over)
    return j


class _InMemoryDisk:
    """Patches the sandbox module so recovery / teardown run without touching disk; records every event."""

    def __init__(self, journal=None, entries=None, reject_at=None, clear_raises=None, rename_raises=None,
                 verify_raises_at=None):
        self.journal_bytes = json.dumps(journal).encode() if journal is not None else b""
        self.entries = dict(entries or {})
        self.reject_at = reject_at
        self.clear_raises = clear_raises
        self.rename_raises = rename_raises
        self.verify_raises_at = verify_raises_at
        self.events, self.asserts, self.verifies = [], 0, 0
        self.ident = sb._ident_st(os.stat(HERE))

    def _assert(self, receipt, rdfd, targets, ids, repo_root):
        self.asserts += 1
        if self.reject_at is not None and self.asserts == self.reject_at:
            self.events.append(("reject", self.asserts))
            raise sb._ReceiptLocationError(sb.RECEIPT_ALIAS_MSG)
        self.events.append(("assert", self.asserts))

    def _replace(self, dfd, name, obj):
        self.events.append(("replace", obj.get("status", "final_receipt")))

    def _clear(self, dfd, removed):
        self.events.append(("clear",))
        if self.clear_raises:
            raise self.clear_raises

    def _rename(self, *a, **k):
        self.events.append(("rename",))
        if self.rename_raises:
            raise self.rename_raises

    def _verify(self, srfd, name, expected, what):
        self.verifies += 1
        if self.verify_raises_at is not None and self.verifies == self.verify_raises_at:
            raise sb._IdentityMismatch("simulated replacement")

    def _open_dir(self, *a, **k):
        return os.open(HERE, sb.O_DIR)

    def _real_open(self, path, flags, mode=0o777, *, dir_fd=None):
        if dir_fd is not None:  # descriptor-relative open of the (fake) workdir entry: a read-only dir fd
            self.events.append(("open_target", path))
            return self._os_open(HERE, sb.O_DIR)
        return self._os_open(path, flags, mode)

    def __enter__(self):
        self._os_open = os.open
        self.stack = contextlib.ExitStack()
        p = lambda name, new: self.stack.enter_context(mock.patch.object(sb, name, new))  # noqa: E731
        p("_assert_no_symlink_components", lambda *a, **k: None)
        p("_assert_safe_location", lambda *a, **k: None)
        p("resolve_sandbox_paths", lambda wd, sr, repo: (Path(wd), Path(sr)))
        p("_read_at", lambda dfd, name, mode, what: self.journal_bytes)
        p("_assert_receipt_location", self._assert)
        p("_journal_replace", self._replace)
        p("_journal_reserve", lambda dfd, name, obj: self.events.append(("reserve",)))
        p("_open_sandbox_root", self._open_dir)
        p("_open_dir_at", self._open_dir)
        p("_entry_lstat", lambda srfd, name: self.entries.get(name))
        p("_entry_absent", lambda srfd, name: name not in self.entries)
        p("_clear_dir_contents_fd", self._clear)
        p("_verify_entry", self._verify)
        p("_fd_check", lambda *a, **k: None)
        p("_prove_sandbox_identity", lambda wdfd, wd, policy: {"approval_id": APPROVAL_ID})
        self.rmdir = self.stack.enter_context(mock.patch.object(sb.os, "rmdir"))
        self.stack.enter_context(mock.patch.object(sb.os, "fsync"))
        self.stack.enter_context(mock.patch.object(sb.os, "rename", self._rename))
        self.stack.enter_context(mock.patch.object(sb.os.path, "realpath", lambda x: str(x)))
        self.stack.enter_context(mock.patch.object(sb.os, "open", self._real_open))
        return self

    def __exit__(self, *exc):
        return self.stack.__exit__(*exc)

    def writes(self):
        return [e for e in self.events if e[0] in ("replace", "reserve")]

    def assert_nothing_written_after_reject(self, tc):
        tc.assertIn("reject", [e[0] for e in self.events])
        k = [e[0] for e in self.events].index("reject")
        tc.assertEqual([e for e in self.events[k:] if e[0] in ("replace", "reserve", "rename", "clear")], [],
                       self.events)
        tc.assertEqual(self.rmdir.call_count, 0)


def _recover_mem(disk):
    return sb.recover_partial_teardown(HERE / "journal-never-written.json", REPO, POLICY_BYTES,
                                       sandbox_root=FAKE_SR, now=NOW)


def _teardown_mem(disk):
    receipt = HERE / "receipt-never-written.json"
    assert not os.path.lexists(receipt)
    return sb.teardown_isolated_workdir(FAKE_WD, REPO, POLICY_BYTES, receipt_path=receipt, now=NOW,
                                        sandbox_root=FAKE_SR)


class RequiredJournalKeysB1(unittest.TestCase):
    def test_required_keys_match_every_key_teardown_writes(self):
        self.assertEqual(sb.REQUIRED_JOURNAL_KEYS, frozenset(_valid_journal((1, 2))))
        self.assertEqual(len(sb.REQUIRED_JOURNAL_KEYS), 15)
        self.assertEqual(sb._journal_errors(_valid_journal((1, 2)), FAKE_SR), [])
        # explicit JSON null is a value, not a missing key
        self.assertEqual(sb._journal_errors(_valid_journal((1, 2), approval_id=None), FAKE_SR), [])

    def test_teardown_journal_carries_every_required_key(self):
        captured = {}
        with _InMemoryDisk() as disk:
            with mock.patch.object(sb, "_journal_reserve", lambda dfd, name, obj: captured.update(obj)):
                _teardown_mem(disk)
        self.assertEqual(set(captured), set(sb.REQUIRED_JOURNAL_KEYS))

    def test_each_missing_key_refused_with_zero_rmdir(self):
        for key in sorted(sb.REQUIRED_JOURNAL_KEYS):
            with _InMemoryDisk() as disk:
                j = _valid_journal(disk.ident)
                del j[key]
                errs = sb._journal_errors(j, FAKE_SR)
                self.assertEqual(len([e for e in errs if "missing required key" in e]), 1, key)
                self.assertIn(key, errs[0])
                disk.journal_bytes = json.dumps(j).encode()
                disk.entries = {FAKE_Q: _fake_st(disk.ident), FAKE_WD.name: _fake_st(disk.ident)}
                with self.assertRaisesRegex(rx.ValidationError, f"missing required key.*{key}", msg=key):
                    _recover_mem(disk)
                self.assertEqual(disk.rmdir.call_count, 0, key)
                self.assertEqual(disk.events, [], key)  # no location check, no clear, no write

    def test_missing_key_returns_immediately_without_inspecting_status(self):
        for status in ("teardown_complete", None, 7, "teardown_failed_partial"):
            j = _valid_journal((1, 2), status=status)
            del j["exports"]
            errs = sb._journal_errors(j, FAKE_SR)
            self.assertEqual(errs, ["journal is missing required key(s): exports (fail closed: nothing is removed)"],
                             status)
        j = _valid_journal((1, 2))
        del j["status"]
        del j["uid"]
        self.assertEqual(sb._journal_errors(j, FAKE_SR),
                         ["journal is missing required key(s): status, uid (fail closed: nothing is removed)"])

    def test_approval_id_docker_rc_quarantine_missing_vs_null(self):
        for key in ("approval_id", "docker_stop_returncode", "quarantine_name"):
            j = _valid_journal((1, 2))
            j.pop(key)
            self.assertTrue(any(key in e for e in sb._journal_errors(j, FAKE_SR)), key)
        self.assertEqual(sb._journal_errors(_valid_journal((1, 2), docker_stop_returncode=None), FAKE_SR), [])


class GuardedJournalWritesB2(unittest.TestCase):
    def test_receipt_location_error_is_a_validation_error(self):
        self.assertTrue(issubclass(sb._ReceiptLocationError, rx.ValidationError))

    def test_recovery_unresolved_write_guarded(self):
        with _InMemoryDisk(reject_at=2) as disk:
            disk.journal_bytes = json.dumps(_valid_journal(disk.ident)).encode()
            with self.assertRaises(sb._ReceiptLocationError):
                _recover_mem(disk)
        self.assertEqual(disk.writes(), [])
        disk.assert_nothing_written_after_reject(self)

    def test_recovery_recheck_inside_removal_propagates_without_write(self):
        with _InMemoryDisk(reject_at=2) as disk:
            disk.journal_bytes = json.dumps(_valid_journal(disk.ident)).encode()
            disk.entries = {FAKE_Q: _fake_st(disk.ident)}
            with self.assertRaises(sb._ReceiptLocationError):
                _recover_mem(disk)
        self.assertIn(("open_target", FAKE_Q), disk.events)
        self.assertEqual(disk.writes(), [])
        disk.assert_nothing_written_after_reject(self)

    def test_recovery_failure_handler_write_guarded(self):
        with _InMemoryDisk(reject_at=3, clear_raises=PermissionError("simulated")) as disk:
            disk.journal_bytes = json.dumps(_valid_journal(disk.ident)).encode()
            disk.entries = {FAKE_Q: _fake_st(disk.ident)}
            with self.assertRaises(sb._ReceiptLocationError):
                _recover_mem(disk)
        self.assertEqual(disk.writes(), [])
        disk.assert_nothing_written_after_reject(self)

    def test_recovery_final_write_guarded(self):
        with _InMemoryDisk(reject_at=3) as disk:
            disk.journal_bytes = json.dumps(_valid_journal(disk.ident)).encode()
            disk.entries = {FAKE_Q: _fake_st(disk.ident)}
            with self.assertRaises(sb._ReceiptLocationError):
                _recover_mem(disk)
        self.assertEqual(disk.writes(), [])
        self.assertIn("reject", [e[0] for e in disk.events])
        # control: with no rejection the same in-memory recovery finalizes exactly one receipt write
        with _InMemoryDisk() as disk:
            disk.journal_bytes = json.dumps(_valid_journal(disk.ident)).encode()
            disk.entries = {FAKE_Q: _fake_st(disk.ident)}
            out = _recover_mem(disk)
        self.assertEqual(disk.writes(), [("replace", "final_receipt")])
        self.assertEqual(disk.rmdir.call_count, 1)
        self.assertIs(out["record"]["verification"]["original_inode_deleted"], True)

    def test_teardown_identity_mismatch_write_guarded(self):
        # asserts: 1 pre-open, 2 post-open, 3 pre-reserve, 4 = the refused-identity journal write
        with _InMemoryDisk(reject_at=4, verify_raises_at=2) as disk:
            with self.assertRaises(sb._ReceiptLocationError):
                _teardown_mem(disk)
        self.assertEqual(disk.writes(), [("reserve",)])
        disk.assert_nothing_written_after_reject(self)

    def test_teardown_quarantine_intent_write_guarded(self):
        with _InMemoryDisk(reject_at=4) as disk:
            with self.assertRaises(sb._ReceiptLocationError):
                _teardown_mem(disk)
        self.assertEqual(disk.writes(), [("reserve",)])
        self.assertNotIn(("rename",), disk.events)
        disk.assert_nothing_written_after_reject(self)

    def test_teardown_failure_handler_write_guarded(self):
        with _InMemoryDisk(reject_at=5, rename_raises=OSError("rename failed")) as disk:
            with self.assertRaises(sb._ReceiptLocationError):
                _teardown_mem(disk)
        self.assertEqual(disk.writes(), [("reserve",), ("replace", "teardown_in_progress")])
        disk.assert_nothing_written_after_reject(self)

    def test_teardown_final_write_guarded(self):
        with _InMemoryDisk(reject_at=5) as disk:
            with self.assertRaises(sb._ReceiptLocationError):
                _teardown_mem(disk)
        self.assertEqual(disk.writes(), [("reserve",), ("replace", "teardown_in_progress")])
        self.assertEqual(disk.events[-1], ("reject", 5))


class RecoveryIdentityVsSafetyI3(unittest.TestCase):
    def _run(self, entries_fn):
        with _InMemoryDisk() as disk:
            disk.journal_bytes = json.dumps(_valid_journal(disk.ident)).encode()
            disk.entries = entries_fn(disk.ident)
            with self.assertRaises(rx.ValidationError) as cm:
                _recover_mem(disk)
        return disk, str(cm.exception)

    def test_original_inode_at_workdir_name_with_unsafe_mode_refused(self):
        for st in (lambda i: _fake_st(i, mode=0o040755), lambda i: _fake_st(i, uid=os.getuid() + 1),
                   lambda i: _fake_st(i, mode=0o100700)):
            disk, msg = self._run(lambda i: {FAKE_WD.name: st(i)})
            self.assertIn("original workdir inode is still present at", msg)
            self.assertIn("unsafe type/owner/mode; NOTHING removed; recover-teardown refused", msg)
            self.assertNotIn(sb.UNRESOLVED_STATUS, msg)
            self.assertEqual(disk.writes(), [])  # journal NOT rewritten to UNRESOLVED_STATUS
            self.assertEqual(disk.rmdir.call_count, 0)
            self.assertNotIn(("clear",), disk.events)

    def test_original_inode_at_quarantine_name_with_unsafe_mode_refused(self):
        disk, msg = self._run(lambda i: {FAKE_Q: _fake_st(i, mode=0o040755)})
        self.assertIn(f"still present at quarantine name {FAKE_Q}", msg)
        self.assertEqual(disk.writes(), [])
        self.assertEqual(disk.rmdir.call_count, 0)

    def test_other_inode_at_workdir_name_is_reused_and_unresolved(self):
        captured = []
        with _InMemoryDisk() as disk:
            disk.journal_bytes = json.dumps(_valid_journal(disk.ident)).encode()
            disk.entries = {FAKE_WD.name: _fake_st((disk.ident[0], disk.ident[1] + 1), mode=0o040755)}
            with mock.patch.object(sb, "_journal_replace", lambda dfd, name, obj: captured.append(dict(obj))):
                with self.assertRaisesRegex(rx.ValidationError, "deletion cannot be proven"):
                    _recover_mem(disk)
        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["status"], sb.UNRESOLVED_STATUS)
        self.assertIs(captured[0]["workdir_name_reused_by_other_inode"], True)
        self.assertEqual(disk.rmdir.call_count, 0)


class CanonicalExportsI4(unittest.TestCase):
    def errs(self, exports):
        return sb._journal_errors(_valid_journal((1, 2), exports=exports), FAKE_SR)

    def test_non_canonical_or_non_contained_exports_rejected(self):
        wd = str(FAKE_WD)
        for bad in ([wd + "/../outside"], [wd + "/./a"], [wd], [wd + "/"], [wd + "//a"], [wd + "/a/.."],
                    ["sandbox/a"], [wd + "x/a"], [wd + "/a\n"], [wd + "/a\x7f"], [str(FAKE_SR / "other")],
                    [wd + "/ok", wd + "/../outside"]):
            self.assertTrue(any("canonical absolute paths strictly inside" in e for e in self.errs(bad)), bad)

    def test_unicode_control_format_surrogate_exports_rejected(self):
        wd = str(FAKE_WD)
        for ch in ("\x00", "\x1f", "\x7f", "\u0085", "\u009b", "\u202e", "\u200b", "\ufeff", "\ud800"):
            self.assertFalse(sb._canonical_export_inside(wd + "/a" + ch + ".csv", wd), repr(ch))
            self.assertTrue(any("canonical absolute paths strictly inside" in e
                                for e in self.errs([wd + "/a" + ch + ".csv"])), repr(ch))
        self.assertTrue(sb._canonical_export_inside(wd + "/caf\u00e9.csv", wd))

    def test_c1_and_bidi_exports_refuse_recovery_with_zero_removals(self):
        for ch in ("\u0085", "\u009b", "\u202e"):
            with _InMemoryDisk() as disk:
                j = _valid_journal(disk.ident, exports=[str(FAKE_WD) + "/x" + ch + "csv"])
                disk.journal_bytes = json.dumps(j).encode()
                disk.entries = {FAKE_Q: _fake_st(disk.ident), FAKE_WD.name: _fake_st(disk.ident)}
                with self.assertRaisesRegex(rx.ValidationError, "canonical absolute paths", msg=repr(ch)):
                    _recover_mem(disk)
            self.assertEqual(disk.events, [], repr(ch))
            self.assertEqual(disk.rmdir.call_count, 0, repr(ch))

    def test_canonical_exports_accepted(self):
        wd = str(FAKE_WD)
        self.assertEqual(self.errs([]), [])
        self.assertEqual(self.errs([wd + "/a.csv", wd + "/sub/b.csv"]), [])

    def test_bad_exports_refuse_recovery_with_zero_rmdir(self):
        with _InMemoryDisk() as disk:
            disk.journal_bytes = json.dumps(_valid_journal(disk.ident, exports=[str(FAKE_WD) + "/../x"])).encode()
            disk.entries = {FAKE_Q: _fake_st(disk.ident)}
            with self.assertRaisesRegex(rx.ValidationError, "canonical absolute paths"):
                _recover_mem(disk)
        self.assertEqual(disk.events, [])
        self.assertEqual(disk.rmdir.call_count, 0)


if __name__ == "__main__":
    unittest.main()
