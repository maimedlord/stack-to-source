# Reviewing contributions

Use [the contributor guide](../../CONTRIBUTING.md) for signing. The public [License 1.1](../../LICENSE) and the [CLA](../../CLA.md) grant different permissions. Keep the exact text and history of both.

## Before merge

1. Check the diff and provenance. Confirm the pull request author, commit authors, co-authors and anyone whose work was copied into the change are identified. Pay particular attention to squashed patches, code supplied by email, generated material, dependencies and license compatibility. GitHub can link accounts to commit metadata. It cannot prove authorship, employment status or capacity to license someone else's work.
2. For every outside contributor, confirm **Stack to Source CLA** passes on the current head. Check the details belong to this pull request. Only the project creator's numeric account ID is exempt from signing personally. A green result does not replace review of rights, new workflows or code.
3. If another rights holder is involved, use `/cla-organization` in a top-level comment. Require the organization declaration and obtain the [signed authorization](organization.md) privately. Confirm the representative's identity and authority, each contributor, exclusions, project, agreement version and exact scope. Account for all rights holders. Resolve any separate permission for paid work on the app.
4. After the last push and only when satisfied, Alex can post the exact `/cla-confirm-organization` line shown in the check. It includes the full head SHA and agreement digest. A new head needs new confirmation even if an existing signed form still covers it. File the signed form, the agreement text, correspondence, PR number, commit SHA and the confirmation permalink together in restricted storage with a backup. Never commit the form.
5. Review any changes to the checker, workflow, agreement and protection settings separately. Do not merge work with uncertain rights. Request clarification, obtain the missing grant or omit the material.

## Records and recovery

A receipt lives at `.github/cla/records/<agreement SHA-256>/<numeric GitHub ID>.json` in the merged tree. The check compares it with the authenticated, unedited signature on that PR. Old receipts must remain byte-for-byte intact. A renamed account retains the same numeric ID. No signature is stored in an expiring workflow artifact.

Preserve Git history and back up the repository. To verify a historical agreement, find the commit that added a receipt and compare the SHA-256 digest of its **first parent's** `CLA.md` with the receipt. If a branch was rebased, use the trusted base revision linked in that PR's check. A text change, even whitespace, changes the digest. Increment the version when changing terms. Archive private forms separately. Consult qualified counsel about retention, disputes, licensing changes and individual cases.

## GitHub configuration

The public repository requires a pull request against `main`, an up-to-date branch and a passing **Stack to Source CLA** check from GitHub Actions. There is no self-review requirement for a solo maintainer. Keep force pushes and deletion blocked. Do not enable a bypass for routine work.

A [pull request notification](../workflows/contribution.yml) runs with no repository permissions. [The verifier](../workflows/cla.yml) resolves the current PR through GitHub and reads the checker from the protected base SHA. It never checks out or runs the proposed code. The inspection job can only read contents and pull requests. A separate reporting job can only publish checks. Neither job can change files or post comments. There is no personal access token, external signing app or private paperwork in the workflow.

To recheck an open request, post `/cla-check` or use **Actions → Contributor agreements → Run workflow** on `main` with the PR number. Look for the check on the latest **head SHA**, not just the processing job. Fix unlinked authors, incomplete results and stale branches before retrying. If you move the repository or change the project owner, review the pinned repository and account IDs, agreement, signing links and rules.

Run `npm test` to exercise the checker with simulated evidence. Never create live signatures for test users.
