# Verifies Authenticode signatures on Windows release binaries.
# Exits non-zero if any installer (or unpacked app exe, when present) is missing,
# invalid, or signed by an unexpected publisher.
#
# Usage:
#   ./scripts/verify-windows-signatures.ps1 -ReleaseDir apps/desktop/release -PublisherName "Contoso Ltd"
#   $env:AZURE_ARTIFACT_SIGNING_PUBLISHER_NAME = "Contoso Ltd"
#   ./scripts/verify-windows-signatures.ps1 -ReleaseDir apps/desktop/release

[CmdletBinding()]
param(
	[Parameter(Mandatory = $true)]
	[string]$ReleaseDir,

	[Parameter(Mandatory = $false)]
	[string]$PublisherName = $env:AZURE_ARTIFACT_SIGNING_PUBLISHER_NAME
)

$ErrorActionPreference = "Stop"

function Get-CommonName([string]$Value) {
	if ([string]::IsNullOrWhiteSpace($Value)) {
		return $Value
	}
	if ($Value -match 'CN\s*=\s*([^,]+)') {
		return $Matches[1].Trim()
	}
	return $Value.Trim()
}

if ([string]::IsNullOrWhiteSpace($PublisherName)) {
	throw "PublisherName is required (pass -PublisherName or set AZURE_ARTIFACT_SIGNING_PUBLISHER_NAME)."
}

$expectedPublisher = Get-CommonName $PublisherName
$resolvedReleaseDir = Resolve-Path -LiteralPath $ReleaseDir
$installers = @(Get-ChildItem -LiteralPath $resolvedReleaseDir -Filter "hubble_*.exe" -File)

if ($installers.Count -eq 0) {
	throw "No hubble_*.exe installers found under $resolvedReleaseDir"
}

# electron-builder unpacks the signed app under win-unpacked / win-arm64-unpacked.
$unpackedExes = @(Get-ChildItem -LiteralPath $resolvedReleaseDir -Recurse -Filter "Hubble.exe" -File |
		Where-Object { $_.DirectoryName -match '[\\/]win(?:-arm64)?-unpacked$' })

$targets = @($installers + $unpackedExes)
$failures = @()

foreach ($file in $targets) {
	$signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
	$status = $signature.Status.ToString()
	$subject = $signature.SignerCertificate.Subject
	$actualPublisher = Get-CommonName $subject

	if ($status -ne "Valid") {
		$failures += "$($file.FullName): status is '$status' (expected Valid)"
		continue
	}

	if ($actualPublisher -ne $expectedPublisher) {
		$failures += "$($file.FullName): publisher '$actualPublisher' does not match expected '$expectedPublisher' (subject: $subject)"
		continue
	}

	Write-Host "OK: $($file.Name) — Valid, $actualPublisher"
}

if ($failures.Count -gt 0) {
	Write-Error ("Signature verification failed:`n" + ($failures -join "`n"))
	exit 1
}

Write-Host "Verified $($targets.Count) Authenticode signature(s) for publisher '$expectedPublisher'."
