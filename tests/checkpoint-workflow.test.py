import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import zipfile

from checkpoint import ARTIFACT, FILENAME, WORKFLOW, restore


OLD_SHA = "a" * 40
NEW_SHA = "b" * 40


def run(run_id, sha):
    return {
        "id": run_id, "run_number": run_id, "head_sha": sha, "workflow_id": 7, "path": WORKFLOW,
        "head_branch": "main", "event": "schedule", "repository": {"id": 5}, "head_repository": {"id": 5},
        "status": "completed", "conclusion": "failure",
    }


class CheckpointTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.destination = Path(directory.name) / FILENAME
        self.data = b'{"format":1,"mode":"collector","boards":[]}'
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, "w") as zipped:
            zipped.writestr(FILENAME, self.data)
        self.archive = archive.getvalue()
        self.artifact = {
            "id": 3, "name": ARTIFACT + "-1", "expired": False, "size_in_bytes": len(self.archive),
            "digest": "sha256:" + hashlib.sha256(self.archive).hexdigest(),
            "workflow_run": {
                "id": 10, "repository_id": 5, "head_repository_id": 5, "head_branch": "main", "head_sha": OLD_SHA,
            },
        }
        self.previous = run(10, OLD_SHA)
        self.current = run(11, NEW_SHA)
        self.runs = [self.previous, self.current, run(12, NEW_SHA)]
        self.assets = [self.artifact]
        self.ancestor = True

    def restore(self):
        def api(path):
            if path == "runs/11":
                return json.dumps(self.current).encode()
            if path.startswith("workflows/7/runs?"):
                return json.dumps({"workflow_runs": self.runs}).encode()
            if path == "runs/10/artifacts?per_page=100":
                return json.dumps({"artifacts": self.assets}).encode()
            if path == "artifacts/3/zip":
                return self.archive
            self.fail("Unexpected API request: " + path)
        return restore(api, lambda old, new: self.ancestor and (old, new) == (OLD_SHA, NEW_SHA),
                       self.destination, 11, 5, NEW_SHA)

    def test_restores_partial_run_to_fresh_runner_and_preserves_existing_file(self):
        self.assertEqual(self.restore(), (10, OLD_SHA, 3))
        self.assertEqual(self.destination.read_bytes(), self.data)
        with self.assertRaises(FileExistsError):
            self.restore()
        self.assertEqual(self.destination.read_bytes(), self.data)

    def test_missing_or_expired_artifact_starts_empty(self):
        self.artifact["expired"] = True
        self.assertIsNone(self.restore())
        self.assets = []
        self.assertIsNone(self.restore())
        self.assertFalse(self.destination.exists())

    def test_ignores_fork_wrong_workflow_and_nonancestor(self):
        self.previous["head_repository"]["id"] = 99
        self.assertIsNone(self.restore())
        self.previous["head_repository"]["id"] = 5
        self.previous["path"] = ".github/workflows/untrusted.yml"
        self.assertIsNone(self.restore())
        self.previous["path"] = WORKFLOW
        self.ancestor = False
        self.assertIsNone(self.restore())
        self.assertFalse(self.destination.exists())

    def test_wrong_provenance_and_corruption_stop_before_writing(self):
        self.artifact["workflow_run"]["head_sha"] = NEW_SHA
        with self.assertRaisesRegex(ValueError, "provenance"):
            self.restore()
        self.artifact["workflow_run"]["head_sha"] = OLD_SHA
        self.archive += b"corrupt"
        with self.assertRaisesRegex(ValueError, "digest"):
            self.restore()
        self.assertFalse(self.destination.exists())


if __name__ == "__main__":
    unittest.main()
