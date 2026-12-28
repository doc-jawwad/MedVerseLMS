"""Exercise the release controller without contacting services or editing the host."""
import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock, patch

script = Path(__file__).resolve().parents[2] / "deploy/scripts/medverse-release.py"
spec = importlib.util.spec_from_file_location("rolling", script)
deploy = importlib.util.module_from_spec(spec)
with patch.dict("sys.modules", {"fcntl": Mock()}):  # CLI lock is Linux-only
    spec.loader.exec_module(deploy)
DPL = "20261228075716-6ce7dd33c32b"


class RollingRelease(unittest.TestCase):
    def test_both_asset_sets_and_tagged_clients(self):
        with patch.object(deploy, "release", side_effect=lambda s: s), \
             patch.object(deploy, "version", side_effect=lambda s: DPL if s == "green" else None), \
             patch.object(deploy, "assets", side_effect=lambda s: {s + ".js", "common.css"}):
            blue = deploy.render("blue", "green")
            self.assertIn("X-Deployment-Id " + DPL, blue)
            self.assertIn("query dpl=" + DPL, blue)
            self.assertIn("@priorFiles path /_next/static/green.js", blue)
            green = deploy.render("green", "blue")
            self.assertIn("@priorFiles path /_next/static/blue.js", green)
            self.assertIn("not header X-Deployment-Id *", green)
            self.assertNotIn("path /_next/static/*", green)
            self.assertNotIn("common.css", green)

    def test_one_bad_chunk_fails_probe(self):
        with patch.object(subprocess, "run", side_effect=subprocess.CalledProcessError(22, "curl")) as call:
            with self.assertRaises(subprocess.CalledProcessError):
                deploy.check_assets(["curl"], "https://example.invalid",
                    '<script src="/_next/static/a.js"></script><script src="/_next/static/b.js?dpl=v"></script>'
                    '<link href="/_next/static/c.css">')
            self.assertEqual(3, sum("/_next/static/" in s for s in call.call_args.args[0]))

    def test_candidate_failure_never_changes_route(self):
        with patch.object(deploy, "release", side_effect=lambda s: s), \
             patch.object(deploy, "probe"), patch.object(deploy, "warm", side_effect=RuntimeError), \
             patch.object(deploy, "atomic") as write:
            with self.assertRaises(RuntimeError):
                deploy.switch("blue", "green")
            write.assert_not_called()

    def test_failed_origin_check_restores_route_and_link(self):
        route = Mock()
        route.read_text.return_value = "blue"
        with patch.multiple(deploy, ROUTE=route, release=lambda s:s, consistent=Mock(), warm=Mock(),
                            probe=Mock(side_effect=[None, RuntimeError("failed check"), None]),
                            render=Mock(return_value="green"), atomic=Mock(), reload_proxy=Mock(), link=Mock()):
            with self.assertRaisesRegex(RuntimeError, "failed check"):
                deploy.switch("blue","green")
            deploy.atomic.assert_called_with(route, "blue")
            deploy.link.assert_called_once_with(deploy.CURRENT, "blue")
            self.assertEqual(deploy.reload_proxy.call_count, 2)

    def test_do_not_recycle_recent_or_exam_slot(self):
        route = Mock()
        route.stat.return_value.st_mtime = 100
        with patch.multiple(deploy, BASE=Path("."), ROUTE=route, release=lambda s:s, run=Mock(return_value="1"),
                            reload_proxy=Mock()), patch.object(Path, "exists", return_value=True):
            with patch.object(deploy.time, "time", return_value=102), self.assertRaisesRegex(RuntimeError, "six hours"):
                deploy.retire("green","blue")
            deploy.run.assert_not_called()
            with patch.object(deploy.time, "time", return_value=90000), self.assertRaisesRegex(RuntimeError, "attempts"):
                deploy.retire("green","blue")
            self.assertEqual(deploy.run.call_count, 1)
            deploy.reload_proxy.assert_not_called()


if __name__ == "__main__":
    unittest.main()
