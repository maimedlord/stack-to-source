# Contributing to Stack to Source

Bug reports, questions and suggestions are welcome without signing anything. Use a small example with invented data. Leave private code, paths, access tokens and customer information out of issues, screenshots and pull requests.

For code, tests, documentation, graphics and other material intended for the project, read the [Contributor License Agreement](CLA.md) before submitting work. **You keep ownership. Alex Haas can include your work in paid and closed-source products and services without paying royalties or asking again.** Signing gives contributors no extra commercial rights to Stack to Source or its forks. The [public license](LICENSE) remains version 1.1.

## Open a pull request

1. Fork the project, create a branch from current `main`, make a focused change and describe how you tested it. See the [development instructions](README.md#development).
2. Use a commit email linked to your GitHub account. A GitHub-provided no-reply address works. Credit every author, including [co-authors](https://docs.github.com/en/pull-requests/committing-changes-to-your-project/creating-and-editing-commits/creating-a-commit-with-multiple-authors). Have each contributor participate in the pull request.
3. Identify third-party and generated material, sources, permissions and restrictions. Only submit work you are authorized to contribute. If someone else owns rights, follow the [organization process](#employers-clients-and-other-rights-holders) before submission.
4. Select one rights declaration in the pull request description. If your client omitted the template, copy these two lines and put an `x` in the applicable box.

   - [ ] Each contributor owns their work.
   - [ ] An employer, client or other rights holder is involved.

## Sign once per agreement

Open **Stack to Source CLA** in the checks on your pull request. The first check may be red until these steps are complete.

1. Read the linked agreement at the exact revision shown. If you agree, copy the entire signature line from the check into a **new top-level pull request comment** from your own GitHub account. Post it on its own, without quotes or code fences. Each person signs individually. Editing a comment, checking a box or adding a Git sign-off does not sign this agreement.
2. Open the latest check after it runs again. It generates your public receipt. Use its link to add the file to the pull request branch, or copy the displayed path and contents. You can also generate the same file from the repository root with Node.js using the link from **Copy link** on your signature comment.

   ```sh
   node .github/cla/receipt.mjs 'https://github.com/maimedlord/stack-to-source/pull/NUMBER#issuecomment-ID'
   ```

3. Review the receipt, commit it on the branch and push. The pull request author can add co-authors' generated receipts. Keep the original comments intact. The check validates each new receipt against its comment and reruns on new commits. If it needs another run, post `/cla-check` in a new comment.

The receipt records your public GitHub login and numeric ID, statement, UTC timestamp, pull request, comment link, version and SHA-256 digest of the exact agreement. It becomes a long-term part of Git history under `.github/cla/records/` on merge. Only sign if you accept this public record. Keep a copy. Do not include your legal name, email, employer documents or private details in the signature comment or receipt.

Once your receipt is in `main`, later pull requests use it automatically for the same agreement. Keep your branch up to date. If a new version needs your signature, the check will ask. If an earlier request closed without merging your receipt, sign on the new request. Do not edit or remove previous records.

## Employers, clients and other rights holders

If someone else has rights, get the rights holder's permission **before sharing the work**. Have an authorized representative complete the [organization form](.github/cla/organization.md) and send it privately to [Alex Haas](mailto:mralexhaas@gmail.com). If a pull request number is needed first, open a draft without the affected material and coordinate privately. An employer's permission and each individual's own signature cover different rights. Both are required where applicable.

Select the organization option on every affected pull request. Any participant can flag a missed disclosure by commenting `/cla-organization`. Alex checks the signed scope and confirms coverage for the exact revision after the receipts are in place. New commits require a fresh confirmation. Notify Alex if your ownership or employment situation changes.

[License 1.1, section 3](LICENSE) restricts paid work on Stack to Source itself. Neither the CLA nor the organization form grants permission for that work. Obtain separate written permission from the relevant rights holders before starting any such assignment.

## If a check stays blocked

- **Unlinked author** — Check your GitHub email settings and co-author trailers. Preserve real attribution. A bot cannot sign for a human.
- **Missing receipt** — Check that the receipt is on the pull request branch and matches the latest check exactly. If a signature was edited, post a fresh one and use its receipt.
- **Organization review** — Keep private paperwork out of GitHub. Wait for Alex to review it after your last push.
- **Missing or incomplete check** — Update your branch from `main` and post `/cla-check`. If a first-time fork requires approval, ask the maintainer to review it.

Please route work offered by email or in an issue through the same process before inclusion. See the [maintainer checklist](.github/cla/README.md) for review and record retention.
