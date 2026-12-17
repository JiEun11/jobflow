"""Restore a checkpoint from a completed run of this repository's Collector."""

import hashlib
import io
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path


WORKFLOW = ".github/workflows/collector.yml"
ARTIFACT = "jobflow-greenhouse-checkpoint"
FILENAME = "greenhouse-progress.json"
MAX_BYTES = 2 * 1024 * 1024


def restore(api, is_ancestor, destination, run_id, repository_id, sha, *,
            workflow=WORKFLOW, branch="main", artifact_prefix=ARTIFACT,
            events=("schedule", "workflow_dispatch")):
    current = json.loads(api(f"runs/{run_id}"))
    if (current["id"] != run_id or current["path"] != workflow
            or current["head_sha"] != sha or not trusted_run(current, repository_id, branch, events)):
        raise ValueError("Current run is outside the Collector trust boundary.")

    workflow_id = int(current["workflow_id"])
    pages = api(f"workflows/{workflow_id}/runs?branch={branch}&status=completed&per_page=100")
    runs = sorted(json.loads(pages)["workflow_runs"], key=lambda run: run["run_number"], reverse=True)
    for run in runs:
        if (run["id"] == run_id or run["run_number"] >= current["run_number"]
                or run["workflow_id"] != workflow_id or run["path"] != workflow
                or run["status"] != "completed" or run["conclusion"] not in ("success", "failure")
                or not trusted_run(run, repository_id, branch, events) or not is_ancestor(run["head_sha"], sha)):
            continue

        producer_id = int(run["id"])
        assets = json.loads(api(f"runs/{producer_id}/artifacts?per_page=100"))["artifacts"]
        candidates = [
            artifact for artifact in assets
            if artifact["expired"] is False
            and re.fullmatch(re.escape(artifact_prefix) + r"-[1-9][0-9]*", artifact["name"])
        ]
        if not candidates:
            continue
        artifact = max(candidates, key=lambda item: int(item["name"].rsplit("-", 1)[1]))
        expected = {
            "id": producer_id, "repository_id": repository_id, "head_repository_id": repository_id,
            "head_branch": branch, "head_sha": run["head_sha"],
        }
        source = artifact["workflow_run"]
        if any(source.get(key) != value for key, value in expected.items()):
            raise ValueError("Checkpoint artifact provenance does not match the producer run.")
        if not 0 < artifact["size_in_bytes"] <= MAX_BYTES:
            raise ValueError("Invalid checkpoint archive size.")

        artifact_id = int(artifact["id"])
        archive = api(f"artifacts/{artifact_id}/zip")
        if (len(archive) > MAX_BYTES
                or artifact["digest"] != "sha256:" + hashlib.sha256(archive).hexdigest()):
            raise ValueError("Checkpoint archive digest or size is invalid.")
        with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
            files = zipped.infolist()
            if len(files) != 1 or files[0].filename != FILENAME or files[0].file_size > MAX_BYTES:
                raise ValueError("Unexpected checkpoint archive contents.")
            data = zipped.read(files[0])
        # The Collector checks the full checkpoint schema before connecting to the DB.
        with destination.open("xb") as output:
            output.write(data)
        return producer_id, run["head_sha"], artifact_id

    return None


def trusted_run(run, repository_id, branch, events):
    return (run["head_branch"] == branch and run["event"] in events
            and run["repository"]["id"] == repository_id
            and (run["head_repository"] or {}).get("id") == repository_id
            and re.fullmatch(r"[0-9a-f]{40}", run["head_sha"]) is not None)


def github_api(path):
    repo = os.environ["GITHUB_REPOSITORY"]
    return subprocess.run(
        ["gh", "api", "--method", "GET", f"repos/{repo}/actions/{path}"],
        check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30,
    ).stdout


def git_is_ancestor(old_sha, new_sha):
    status = subprocess.run(
        ["git", "merge-base", "--is-ancestor", old_sha, new_sha],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ).returncode
    if status not in (0, 1):
        raise ValueError("Cannot verify Collector commit ancestry.")
    return status == 0


def main():
    destination = Path(os.environ["JOBFLOW_GREENHOUSE_PROGRESS_FILE"])
    destination.parent.mkdir(mode=0o700, exist_ok=True)
    restored = restore(github_api, git_is_ancestor, destination, int(os.environ["GITHUB_RUN_ID"]),
                       int(os.environ["GITHUB_REPOSITORY_ID"]), os.environ["GITHUB_SHA"])
    if restored:
        run_id, sha, artifact_id = restored
        print(f"Checkpoint restored from run {run_id}, SHA {sha}, artifact {artifact_id}.")
    else:
        print("No retained checkpoint from a trusted earlier Collector run. Starting with empty progress.")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Checkpoint restore failed. See the Collector run and verify its artifact and Actions access.")
