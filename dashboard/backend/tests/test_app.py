import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from app import RunManager, create_app

FIXTURE = Path(__file__).parent / "fake_worker.py"
REQUEST = {"repos": ["C:\\code\\test"], "ticket": {"kind": "text", "text": "Test change"}, "provider": "copilot"}


def wait_for(client, run_id, status):
    for _ in range(100):
        record = client.get(f"/api/runs/{run_id}").json()
        if record["status"] == status:
            return record
        time.sleep(0.02)
    raise AssertionError(f"Run did not reach {status}: {record}")


class DashboardApiTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="softwarefactory-api-")
        self.data = Path(self.temporary.name)
        self.manager = RunManager(self.data, [sys.executable, str(FIXTURE)])

    def tearDown(self):
        self.temporary.cleanup()

    def test_separate_approval_ids_and_persistent_history(self):
        with TestClient(create_app(self.manager)) as client:
            submitted = client.post("/api/runs", json=REQUEST)
            self.assertEqual(submitted.status_code, 202)
            run_id = submitted.json()["id"]
            first = wait_for(client, run_id, "awaiting_approval")
            self.assertNotIn("context", first["state"])
            decision = {"approvalId": first["approval"]["id"], "approved": True}
            self.assertEqual(client.post(f"/api/runs/{run_id}/approval", json=decision).status_code, 200)
            second = wait_for(client, run_id, "awaiting_approval")
            self.assertEqual(second["approval"]["kind"], "publish_approval")
            self.assertNotEqual(first["approval"]["id"], second["approval"]["id"])
            self.assertEqual(client.post(f"/api/runs/{run_id}/approval", json=decision).status_code, 409)
            self.assertEqual(client.post(f"/api/runs/{run_id}/approval", json={"approvalId": second["approval"]["id"], "approved": False}).status_code, 200)
            finished = wait_for(client, run_id, "ready_for_review")
            self.assertEqual([item["approved"] for item in finished["decisions"]], [True, False])
        reloaded = RunManager(self.data)
        reloaded.load()
        self.assertEqual(reloaded.runs[run_id]["status"], "ready_for_review")
        self.assertEqual(len(reloaded.runs[run_id]["decisions"]), 2)

    def test_rejecting_implementation_stops_the_worker(self):
        with TestClient(create_app(self.manager)) as client:
            run_id = client.post("/api/runs", json=REQUEST).json()["id"]
            paused = wait_for(client, run_id, "awaiting_approval")
            client.post(f"/api/runs/{run_id}/approval", json={"approvalId": paused["approval"]["id"], "approved": False})
            self.assertEqual(wait_for(client, run_id, "rejected")["stage"], "finished")

    def test_restart_never_replays_an_unfinished_run(self):
        run_id = str(uuid4())
        record = {"id": run_id, "status": "awaiting_approval", "approval": {"id": str(uuid4())}}
        (self.data / f"{run_id}.json").write_text(json.dumps(record))
        self.manager.load()
        self.assertEqual(self.manager.runs[run_id]["status"], "interrupted")
        self.assertIsNone(self.manager.runs[run_id]["approval"])
        self.assertEqual(self.manager.processes, {})

    def test_untrusted_origins_and_non_boolean_decisions_are_rejected(self):
        with TestClient(create_app(self.manager)) as client:
            self.assertEqual(client.post("/api/runs", json=REQUEST, headers={"Origin": "https://evil.example"}).status_code, 403)
            self.assertEqual(client.get("/api/runs", headers={"Host": "evil.example"}).status_code, 400)
            self.assertEqual(client.post("/api/runs", content="x").status_code, 415)
            self.assertEqual(client.post(f"/api/runs/{uuid4()}/approval", json={"approvalId": str(uuid4()), "approved": "false"}).status_code, 422)
            with patch.dict(os.environ, {"ANTHROPIC_API_KEY": ""}):
                self.assertEqual(client.post("/api/runs", json={**REQUEST, "provider": "claude"}).status_code, 422)

    def test_worker_launch_failure_is_visible(self):
        manager = RunManager(self.data, [str(self.data / "missing-executable")])
        with TestClient(create_app(manager)) as client:
            run_id = client.post("/api/runs", json=REQUEST).json()["id"]
            failed = wait_for(client, run_id, "failed")
            self.assertTrue(failed["error"])

    def test_actual_typescript_worker_reports_resolution_errors_without_calling_a_model(self):
        manager = RunManager(self.data)
        with TestClient(create_app(manager)) as client:
            request = {**REQUEST, "repos": [str(self.data / "missing-repository")]}
            run_id = client.post("/api/runs", json=request).json()["id"]
            for _ in range(300):
                record = client.get(f"/api/runs/{run_id}").json()
                if record["status"] == "failed":
                    break
                time.sleep(0.05)
            self.assertEqual(record["status"], "failed", record)
            self.assertTrue(record["error"])


if __name__ == "__main__":
    unittest.main()
