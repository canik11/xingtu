# Extract evenly spaced frames from an mp4 using WinRT MediaComposition.
# Usage: powershell -NoProfile -STA -ExecutionPolicy Bypass -File extract-frames.ps1 -Video <path> -OutDir <dir> -Count 8
param(
  [Parameter(Mandatory=$true)][string]$Video,
  [Parameter(Mandatory=$true)][string]$OutDir,
  [int]$Count = 8,
  [int]$Width = 960,
  [int]$Height = 540
)

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.IsGenericType -and
  $_.GetParameters()[0].ParameterType.GetGenericTypeDefinition().Name -eq 'IAsyncOperation`1'
})[0]

function Await($op, [Type]$resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait()
  return $task.Result
}

$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Editing.MediaClip, Windows.Media.Editing, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Video)) ([Windows.Storage.StorageFile])
Write-Host ("opened: " + $file.Path)

$clip = Await ([Windows.Media.Editing.MediaClip]::CreateFromFileAsync($file)) ([Windows.Media.Editing.MediaClip])
$comp = [Windows.Media.Editing.MediaComposition]::new()

# PS 5.1 exposes the Clips property as a bare __ComObject; cast it to IList to add the clip.
$added = $false
try {
  $clipsIList = [System.Collections.Generic.IList[Windows.Media.Editing.MediaClip]]$comp.Clips
  $clipsIList.Add($clip)
  $added = $true
} catch {
  Write-Host ("IList cast failed: " + $_.Exception.Message)
}
if (-not $added) {
  try {
    $clipsVector = [Windows.Foundation.Collections.IVector[Windows.Media.Editing.MediaClip]]$comp.Clips
    $clipsVector.Append($clip)
    $added = $true
  } catch {
    Write-Host ("IVector cast failed: " + $_.Exception.Message)
  }
}
if (-not $added) { throw "cannot add clip to composition" }

$dur = $clip.OriginalDuration.TotalSeconds
Write-Host ("duration: " + $dur + "s")

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

for ($i = 0; $i -lt $Count; $i++) {
  $at = [TimeSpan]::FromSeconds($dur * ($i + 0.5) / $Count)
  $thumb = Await ($clip.GetThumbnailAsync($at, $Width, $Height, [Windows.Media.Editing.VideoFramePrecision]::NearestFrame)) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
  $inStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($thumb)
  $out = Join-Path $OutDir ("frame-{0:D2}.png" -f $i)
  $outStream = [System.IO.File]::Create($out)
  $inStream.CopyTo($outStream)
  $outStream.Close()
  $inStream.Close()
  $thumb.Dispose()
  Write-Host ("saved " + $out)
}
