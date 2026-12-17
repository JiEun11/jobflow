"""Restore only artifacts from the dedicated synthetic GitHub Actions workflow."""

import json
import os
from pathlib import Path
from time import monotonic, sleep

from checkpoint import github_api, git_is_ancestor, restore


def main():
    destination = Path(os.environ["JOBFLOW_GREENHOUSE_PROGRESS_FILE"])
    destination.parent.mkdir(parents=True, exist_ok=True)
    head_sha = os.environ["CHECKPOINT_TEST_HEAD_SHA"]
    # A push can trigger both workflows. Allow the producer to finish, while
    # requiring an artifact from the exact commit this PR run is validating.
    deadline = monotonic() + 90
    while True:
        source = restore(
            github_api, lambda old, new: old == head_sha and git_is_ancestor(old, new),
            destination, int(os.environ["GITHUB_RUN_ID"]), int(os.environ["GITHUB_REPOSITORY_ID"]), head_sha,
            workflow=".github/workflows/checkpoint-validation.yml",
            branch="feat/phase5-checkpoint-workflow",
            artifact_prefix="synthetic-greenhouse-checkpoint",
            events=("push", "pull_request"),
        )
        if source:
            break
        if monotonic() >= deadline:
            raise SystemExit("No verified synthetic producer artifact for this commit.")
        sleep(5)

    run_id, sha, artifact_id = source
    producer = json.loads(github_api(f"runs/{run_id}"))
    if producer["event"] != "push" or producer["conclusion"] != "success":
        raise SystemExit("Synthetic producer did not verify the expected partial result and uploads.")
    print(f"Verified synthetic producer run {run_id}, SHA {sha}, artifact {artifact_id}.")
    print("Verified repository, branch, workflow, commit ancestry, and SHA-256 digest.")
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        print(f"producer={run_id}", file=output)
        print(f"attempt={producer['run_attempt']}", file=output)


if __name__ == "__main__":
    main()
