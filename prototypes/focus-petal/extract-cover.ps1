# Save the shell thumbnail (usually a representative video frame) of an mp4 to png.
# Usage: powershell -NoProfile -STA -ExecutionPolicy Bypass -File extract-cover.ps1 -Video <path> -OutFile <png>
param(
  [Parameter(Mandatory=$true)][string]$Video,
  [Parameter(Mandatory=$true)][string]$OutFile,
  [int]$Width = 960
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
$null = [Windows.Storage.FileProperties.StorageItemThumbnail, Windows.Storage, ContentType = WindowsRuntime]

$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Video)) ([Windows.Storage.StorageFile])
Write-Host ("opened: " + $file.Path)

$thumb = Await ($file.GetThumbnailAsync([Windows.Storage.FileProperties.ThumbnailMode]::VideosView, $Width, [Windows.Storage.FileProperties.ThumbnailOptions]::UseCurrentScale)) ([Windows.Storage.FileProperties.StorageItemThumbnail])
Write-Host ("thumb: " + $thumb.Type + " " + $thumb.Width + "x" + $thumb.Height)

$inStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($thumb)
$outStream = [System.IO.File]::Create($OutFile)
$inStream.CopyTo($outStream)
$outStream.Close()
$inStream.Close()
$thumb.Dispose()
Write-Host ("saved " + $OutFile)
