#requires -Version 7.2
[CmdletBinding(DefaultParameterSetName = 'GitHub')]
param(
    [Parameter(ParameterSetName = 'GitHub')]
    [ValidatePattern('^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$')]
    [string] $Repository = $env:GITHUB_REPOSITORY,

    [Parameter(Mandatory, ParameterSetName = 'Static')]
    [ValidatePattern('^https?://[^?#\s]+$')]
    [string] $BaseUrl
)

$ErrorActionPreference = 'Stop'
$project = Join-Path $PSScriptRoot 'plugin/Jellyfin.Plugin.BetterSubtitleSync.csproj'
$output = Join-Path $PSScriptRoot 'dist/catalog'
$version = ([xml](Get-Content -Raw $project)).Project.PropertyGroup.VersionPrefix
$tag = "v$version"
if ($PSCmdlet.ParameterSetName -eq 'GitHub') {
    if (!$Repository) { throw 'Specify -Repository owner/repo or -BaseUrl https://host/path' }
    $BaseUrl = "https://github.com/$Repository/releases/download/$tag"
    $manifestUrl = "https://github.com/$Repository/releases/latest/download/manifest.json"
    $owner = $Repository.Split('/')[0]
} else {
    $BaseUrl = $BaseUrl.TrimEnd('/')
    $manifestUrl = "$BaseUrl/manifest.json"
    $owner = 'Better Subtitle Sync'
}

dotnet build $project -c Release --nologo
if ($LASTEXITCODE) { throw 'Plugin build failed.' }
New-Item -ItemType Directory -Path $output -Force | Out-Null
$date = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')

# Jellyfin filters by minimum ABI and then picks the highest compatible
# version. The last version component distinguishes runtimes within a release.
$versions = foreach ($framework in 'net10.0', 'net9.0') {
    $json = dotnet msbuild $project "-property:TargetFramework=$framework" -property:Configuration=Release -getProperty:TargetPath,Version,JellyfinVersion,PluginId
    if ($LASTEXITCODE) { throw "Cannot read project metadata for $framework." }
    $info = ($json | ConvertFrom-Json).Properties
    $assembly = [Reflection.AssemblyName]::GetAssemblyName($info.TargetPath)
    if ($assembly.Version.ToString() -ne $info.Version) { throw "Mismatched assembly version for $framework." }
    $file = "BetterSubtitleSync-$($info.Version).zip"
    $path = Join-Path $output $file
    Compress-Archive -LiteralPath $info.TargetPath -DestinationPath $path -Force
    [ordered]@{
        version = $info.Version
        targetAbi = "$($info.JellyfinVersion).0"
        sourceUrl = "$BaseUrl/$file"
        checksum = (Get-FileHash -LiteralPath $path -Algorithm MD5).Hash
        timestamp = $date
        changelog = 'Adds line-based subtitle synchronization to Jellyfin Web.'
    }
}

Copy-Item -LiteralPath "$PSScriptRoot/demo/preview.jpg" -Destination "$output/preview.jpg" -Force
$package = [ordered]@{
    guid = $info.PluginId
    name = 'Better Subtitle Sync'
    owner = $owner
    category = 'Subtitles'
    overview = 'Sync subtitles by selecting the line you just heard.'
    description = 'Select a line of dialogue in Jellyfin Web to align subtitles with the current frame. The offset applies to the current playback session.'
    imageUrl = "$BaseUrl/preview.jpg"
    versions = $versions
}
ConvertTo-Json -InputObject @($package) -Depth 5 | Set-Content "$output/manifest.json" -Encoding utf8NoBOM
Write-Host "Catalog URL after publishing $manifestUrl"
if ($env:GITHUB_OUTPUT) {
    "tag=$tag", "manifest=$manifestUrl" | Add-Content $env:GITHUB_OUTPUT
}
