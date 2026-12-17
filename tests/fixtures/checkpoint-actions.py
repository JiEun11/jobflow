"""Restore only artifacts from the dedicated synthetic GitHub Actions workflow."""

import json
import os
from pathlib import Path

from checkpoint import github_api, git_is_ancestor, restore


def main():
    destination = Path(os.environ["JOBFLOW_GREENHOUSE_PROGRESS_FILE"])
    destination.parent.mkdir(parents=True, exist_ok=True)
    source = restore(
        github_api, git_is_ancestor, destination, int(os.environ["GITHUB_RUN_ID"]),
        int(os.environ["GITHUB_REPOSITORY_ID"]), os.environ["CHECKPOINT_TEST_HEAD_SHA"],
        workflow=".github/workflows/checkpoint-validation.yml",
        branch="feat/phase5-checkpoint-workflow",
        artifact_prefix="synthetic-greenhouse-checkpoint",
        events=("push", "pull_request"),
    )
    if not source:
        raise SystemExit("No verified synthetic producer artifact is available.")
    run_id, sha, artifact_id = source
    producer = json.loads(github_api(f"runs/{run_id}"))
    assert producer["event"] == "push" and producer["conclusion"] == "failure"
    print(f"Verified synthetic producer run {run_id}, SHA {sha}, artifact {artifact_id}.")
    print("Verified repository, branch, workflow, commit ancestry, and SHA-256 digest.")
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print(f"producer={run_id}", file=output)
        print(f"attempt={producer['run_attempt']}", file=output)


if __name__ == "__main__":
    main()
