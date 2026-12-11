# Windows code signing (Azure Artifact Signing)

Windows NSIS installers can be Authenticode-signed in CI with [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/trusted-signing/overview) (formerly Trusted Signing) via electron-builder 26’s `win.azureSignOptions`.

Signing is **off by default**. Local builds, fork builds, and current unsigned releases keep working until the repository variable `WINDOWS_SIGNING_ENABLED` is set to `true`.

> After the first signed release ships, update root `README.md` line 27 (which currently says Windows builds are unsigned).

## GitHub repository variables

Set these under **Settings → Secrets and variables → Actions → Variables** (not secrets — they are non-sensitive identifiers):

| Variable | Purpose |
| --- | --- |
| `WINDOWS_SIGNING_ENABLED` | Set to `true` to sign and verify Windows installers in the Desktop Release workflow. Any other value leaves signing off. |
| `AZURE_CLIENT_ID` | Entra app registration (application) client ID used for GitHub OIDC. |
| `AZURE_TENANT_ID` | Entra tenant ID. |
| `AZURE_SUBSCRIPTION_ID` | Optional. Azure subscription ID for `azure/login`. If unset, login uses `allow-no-subscriptions: true` (tenant-scoped Artifact Signing only). |
| `AZURE_ARTIFACT_SIGNING_PUBLISHER_NAME` | Certificate Common Name (CN). Must match the signed publisher string Windows shows. |
| `AZURE_ARTIFACT_SIGNING_ENDPOINT` | Regional Artifact Signing endpoint, e.g. `https://eus.codesigning.azure.net`. |
| `AZURE_ARTIFACT_SIGNING_ACCOUNT_NAME` | Artifact Signing / Trusted Signing **account** name (not the app registration name). |
| `AZURE_ARTIFACT_SIGNING_CERTIFICATE_PROFILE_NAME` | Certificate profile name inside that account. |

No client secret is required for the OIDC path.

## Entra ID OIDC federated credential

1. Create an **App registration** in Microsoft Entra ID (or reuse one).
2. Under **Certificates & secrets → Federated credentials**, add a credential for GitHub Actions:
   - **Issuer:** `https://token.actions.githubusercontent.com`
   - **Audience:** `api://AzureADTokenExchange`
   - **Subject** (Azure does not allow tag wildcards). Recommended:
     1. Create a GitHub Actions Environment named `windows-code-signing` (no required reviewers needed).
     2. Add `environment: windows-code-signing` to the `release-windows` job in `.github/workflows/desktop-release.yml`.
     3. Use federated subject `repo:bholmesdev/hubble.md:environment:windows-code-signing`.
     - Alternatives without an Environment: one credential for `repo:bholmesdev/hubble.md:ref:refs/heads/main` (dry-runs from `main`) plus one per release tag `repo:bholmesdev/hubble.md:ref:refs/tags/desktop-vX.Y.Z`.
3. Grant that app the **Artifact Signing Certificate Profile Signer** role on the certificate profile (or the Artifact Signing account).
4. Copy the app’s **Application (client) ID** and the directory **Tenant ID** into `AZURE_CLIENT_ID` / `AZURE_TENANT_ID`.

## How electron-builder 26 authenticates

electron-builder `26.16.1` signs with PowerShell `Invoke-TrustedSigning` (TrustedSigning module). That path uses Azure.Identity **DefaultAzureCredential**.

On `windows-latest` this workflow:

1. Runs `azure/login` with GitHub OIDC (`permissions: id-token: write`).
2. Leaves an Azure CLI session the runner can use.
3. Sets `AZURE_CLIENT_ID` and `AZURE_TENANT_ID` for the build step.

**Auth mode that works:** `AzureCliCredential` inside DefaultAzureCredential, after `azure/login`. That is the supported OIDC mode for this repo — do **not** rely on a short-lived `AZURE_FEDERATED_TOKEN_FILE` alone; Electron Windows builds often outlast the ~5–10 minute OIDC token lifetime.

`AZURE_CLIENT_SECRET` is intentionally unused. Prefer federated credentials over long-lived secrets.

## Enable signing

1. Finish Azure Artifact Signing account + certificate profile + identity validation.
2. Set all variables in the table above (except leave `WINDOWS_SIGNING_ENABLED` unset/false at first).
3. Run the dry-run below and confirm signed artifacts.
4. Set `WINDOWS_SIGNING_ENABLED` to `true`.
5. Cut a normal `desktop-v*` release (or re-run the workflow on a tag).

When enabled, the Windows job fails the release **before** uploading assets if signing or Authenticode verification fails.

## Dry-run (no GitHub Release publish)

From the **Actions → Desktop Release → Run workflow** UI:

1. Check **windows_signing_dry_run**.
2. Run the workflow from `main` (or a branch that includes this workflow).
3. With `WINDOWS_SIGNING_ENABLED=true` and Azure vars set, the job builds, signs, and verifies both `x64` and `arm64` installers, then uploads the `.exe` files as workflow artifacts (`windows-signed-x64`, `windows-signed-arm64`).
4. It does **not** create or mutate a GitHub Release.

Local verification (on Windows, after a signed CI artifact download):

```powershell
$env:AZURE_ARTIFACT_SIGNING_PUBLISHER_NAME = "<CN from certificate>"
./scripts/verify-windows-signatures.ps1 -ReleaseDir path\to\folder\with\exe
```

## Rotation / renewal

| What rotated | What to update |
| --- | --- |
| Entra app registration | Update `AZURE_CLIENT_ID` (and federated credential if the app is replaced). |
| Federated credential | Edit the credential’s subject/issuer in Entra; no GitHub secret change. |
| Artifact Signing account or certificate profile | Update `AZURE_ARTIFACT_SIGNING_ACCOUNT_NAME` / `AZURE_ARTIFACT_SIGNING_CERTIFICATE_PROFILE_NAME` / `AZURE_ARTIFACT_SIGNING_ENDPOINT`. |
| Publisher / identity validation CN | Update `AZURE_ARTIFACT_SIGNING_PUBLISHER_NAME` to the new CN; re-run dry-run before the next release. |
| Disable signing quickly | Set `WINDOWS_SIGNING_ENABLED` to anything other than `true` (or delete it). Unsigned uploads resume. |

Artifact Signing certificates are short-lived; timestamping uses `http://timestamp.acs.microsoft.com` (electron-builder default). Keep that endpoint reachable from CI.
