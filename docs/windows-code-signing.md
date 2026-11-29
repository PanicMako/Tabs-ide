# Windows code signing with SignPath Foundation

This replaces the old Azure Artifact Signing guide. Azure Artifact Signing's individual and
organization eligibility rules do not fit this maintainer's location. SignPath Foundation is the
current option being evaluated; the application has not been submitted or accepted, and no release
is signed through SignPath today.

## Current antivirus investigation

The known affected files are Tabs 2.2.1 and 2.8.1, both reported as
`Trojan:Win/GenericY!JA`. Tabs 2.2.0 is the known-good comparison. The Windows installer changes
introduced for 2.2.1 make the repacking and payload trimming the leading area to investigate. The
PowerShell process closer, `-ExecutionPolicy Bypass`, temporary mapped drive, and `TMP`/`TEMP`
changes were already present in 2.2.0, so those changes alone do not explain the first reported
detection. This is not yet a vendor-confirmed false positive.

The [Microsoft Security Intelligence submission portal](https://www.microsoft.com/en-us/wdsi/filesubmission)
accepts files up to 50 MB. The current Windows installer is about 859 MB, so it cannot be submitted
there as-is. [McAfee's developer allowlisting form](https://www.mcafee.com/en-us/consumer-support/dispute-detection-allowlisting.html)
accepts files under 500 MB, so it also cannot take the full installer. Do not substitute an
extracted component for the installer without recording that it is only a partial investigation.

## SignPath eligibility assessment

Tabs is actively maintained, already released, and the repository declares MIT licensing. The
repository also contains modified upstream code from T3 Code and Code-OSS. SignPath's published
terms say that a project must use an OSI-approved license, contain no proprietary code, and sign
only its own binaries. They allow unsigned upstream open-source binaries inside a signed package.

The [upstream-fork exception in SignPath's terms](https://signpath.org/terms) for signing modified
upstream binaries has additional requirements:
the upstream publishes signed builds, the project visibly uses GitHub's fork feature, release
branches are based on normally signed upstream branches, and upstream changes receive code review.
The Tabs README describes the project as derived from T3 Code, but the public
[GitHub repository page](https://github.com/PanicMako/Tabs-ide) does not show a `Forked from`
relationship. Treat signing the embedded T3 Code or Code-OSS executables as unapproved unless
SignPath confirms the exception applies. Ask whether the Tabs-authored NSIS installer can be signed
as the project's own package while its bundled upstream executables remain unsigned.

Before applying, audit the exact Windows payload for proprietary components. `LICENSING.md`
already notes that some reference trees, fonts, extensions, or assets may have separate or
proprietary terms, so do not claim that every bundled component is OSI-licensed until that audit is
complete. SignPath's published eligibility conditions do not list a country-of-residence
restriction; that does not guarantee acceptance, and the application is reviewed by SignPath.

Every project team member must use MFA for both GitHub and SignPath. The project must define
authors, reviewers, and approvers. Every release signing request needs manual approval in SignPath.

## Application details to prepare

Use these details in the application form at <https://signpath.org/apply.html>:

| Field | Prepared answer |
| --- | --- |
| Project | Tabs IDE |
| Source repository | <https://github.com/PanicMako/Tabs-ide> |
| Project website | <https://buildwithtabs.com/> |
| License | MIT; upstream notices and component licenses are retained |
| Status | Actively maintained and already released; current release is v2.10.0 |
| Description | Open-source Electron desktop workspace built on T3 Code and Code-OSS, with an integrated editor, terminals, browser, Git, and agent tools. |
| Requested certificate use | Sign the Tabs Windows NSIS installer package only, pending SignPath's approval of the artifact scope. |
| Upstream components | T3 Code and Code-OSS are MIT-licensed upstream projects. Their modified executable files will not be submitted for signing unless SignPath confirms the upstream exception applies. |
| Antivirus report | McAfee quarantined multiple Windows installer versions with the generic label `Trojan:Win/GenericY!JA`; vendor analysis is still pending. |

Before submitting, confirm the packaged-code license audit, MFA for all maintainers, named people
for each role, and the public code-signing policy below. The policy page must identify the team
roles and members and link to Tabs' actual privacy policy. Do not claim that signing is active until
SignPath accepts the project and signs a release.

### Website policy draft

Publish a section titled **Code signing policy** on the Tabs homepage and Windows download/release
pages when the application is ready. Keep the exact required sentence:

> Free code signing provided by SignPath.io, certificate by SignPath Foundation

The section also needs to identify committers/reviewers and approvers, and link to the current
privacy policy. The role names below are a draft; confirm the membership and MFA before publishing:

- Committers and reviewers: `@PanicMako` (confirm this is complete)
- Approver: `@PanicMako` (confirm the project permits this single-maintainer arrangement)
- Privacy policy: link the current Tabs privacy page; do not use a no-transmission statement because
  packaged builds can send opt-in or installation metadata.

## GitHub Actions integration draft

SignPath's GitHub connector requires the unsigned installer to be uploaded as a GitHub Actions
artifact before requesting signing. For an open-source subscription, every job leading up to the
request must use GitHub-hosted agents. The current release workflow already uses GitHub-hosted
Ubuntu and Windows runners. Create the SignPath organization, project, signing policy, artifact
configuration, GitHub trusted build system, and API token first; then set the values below as
repository variables and a secret.

The following is the signing-request step to integrate in the `release` job after downloading and
validating build artifacts, and before final Windows update-metadata verification/publication:

```yaml
- name: Upload unsigned Windows installer for SignPath
  id: upload-windows-installer
  uses: actions/upload-artifact@v7
  with:
    name: tabs-windows-installer-${{ needs.preflight.outputs.version }}
    path: release-assets/Tabs-${{ needs.preflight.outputs.version }}-x64.exe
    archive: false

- name: Request Windows installer signature
  id: sign-windows-installer
  uses: signpath/github-action-submit-signing-request@v3
  with:
    api-token: ${{ secrets.SIGNPATH_API_TOKEN }}
    organization-id: ${{ vars.SIGNPATH_ORGANIZATION_ID }}
    project-slug: ${{ vars.SIGNPATH_PROJECT_SLUG }}
    signing-policy-slug: ${{ vars.SIGNPATH_SIGNING_POLICY_SLUG }}
    artifact-configuration-slug: ${{ vars.SIGNPATH_ARTIFACT_CONFIGURATION_SLUG }}
    github-artifact-id: ${{ steps.upload-windows-installer.outputs.artifact-id }}
    skip-decompress: true
    wait-for-completion: true
    output-artifact-directory: signed-windows
```

The action waits while the release approver reviews the request and downloads the signed artifact
after approval. The workflow still needs an explicit, tested step to place that returned installer
in `release-assets`. Signing changes the installer bytes, so regenerate and verify `latest.yml`,
the Windows `.blockmap`, and any beta manifest before publishing. Keep the existing release
verification after signing. Do not enable the production signing path until SignPath confirms the
artifact configuration and the resulting updater metadata passes the release checks.

### Values needed after acceptance

| GitHub setting | Value |
| --- | --- |
| Secret `SIGNPATH_API_TOKEN` | API token for a SignPath user allowed to submit signing requests |
| Variable `SIGNPATH_ORGANIZATION_ID` | SignPath organization ID |
| Variable `SIGNPATH_PROJECT_SLUG` | SignPath project slug |
| Variable `SIGNPATH_SIGNING_POLICY_SLUG` | Signing policy slug with manual approval required |
| Variable `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` | Artifact configuration limited to the Tabs Windows installer package |

SignPath's current GitHub action documentation is at
<https://docs.signpath.io/trusted-build-systems/github>. Its GitHub connector checks that the
artifact was built by GitHub Actions and uploaded to the workflow, and that OSS workflows leading
to the request ran on GitHub-hosted agents. The SignPath GitHub App is required if audit-log based
policy evaluation is enabled.

## Release verification after signing is active

For a signed Windows installer, verify:

1. The SignPath signing request was manually approved and completed for the intended commit and
   version.
2. The downloaded installer is the signed artifact from that request, not the unsigned build
   artifact.
3. `Get-AuthenticodeSignature .\Tabs-<version>-x64.exe` reports `Status: Valid` and the expected
   SignPath Foundation publisher.
4. `latest.yml`, `.blockmap`, beta metadata, and the published release assets match the signed
   installer.
5. McAfee and Microsoft Defender results are tracked separately. A valid signature establishes
   publisher/build provenance; it does not by itself prove that an antivirus detection is a false
   positive or guarantee that every antivirus vendor will allow the file.
