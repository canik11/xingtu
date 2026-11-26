# 局部视图新交互示意图 v2：左侧外部关系转盘（节点样式）、中间本课程、右侧章节转盘，选中章节外侧展开知识点。
# 仅用于方案确认，不参与生产构建。
# 注意：本文件必须保存为 UTF-8 with BOM，否则 PowerShell 5.1 会按 GBK 解析中文注释而报错。
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataPath = Join-Path $root '..\..\private_knowledge_data\my_knowledge.json'
$outDir = Join-Path $root 'img'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$j = Get-Content $dataPath -Raw -Encoding UTF8 | ConvertFrom-Json
$course = $j.nodes | Where-Object { $_.id -eq 'linalg' }
$chapters = @()
foreach ($b in $course.note) {
  $pts = @()
  foreach ($c in $b.children) {
    $t = (([string]$c.text) -replace '\s+', ' ').Trim()
    if ($t) { $pts += $t }
  }
  $chapters += [pscustomobject]@{ name = ([string]$b.text).Trim(); points = $pts }
}
$nodeById = @{}
foreach ($n in $j.nodes) { $nodeById[$n.id] = $n }
$externals = @()
foreach ($e in $j.edges) {
  if ($e.a -eq 'linalg') { $externals += [pscustomobject]@{ id = $e.b; label = $e.label } }
  elseif ($e.b -eq 'linalg') { $externals += [pscustomobject]@{ id = $e.a; label = $e.label } }
}

$W = 1600; $H = 1000
$CX = 800; $CY = 500
$FONT_NAME = 'Microsoft YaHei'
$rnd = New-Object System.Random(20261202)

$CYAN = @(120, 214, 236)
$GOLD = @(232, 192, 120)
$WHITE = @(226, 236, 248)
$DIMCOL = @(150, 176, 204)
$CH_COLORS = @(@(196, 120, 250), @(170, 140, 252), @(140, 160, 252), @(220, 120, 236), @(160, 148, 252), @(206, 132, 244))

function Deg2Rad([double]$d) { return $d * [math]::PI / 180.0 }

function Draw-Text($g, [string]$text, [float]$x, [float]$y, [float]$size, $rgb, [float]$dim, [string]$align) {
  $fnt = New-Object System.Drawing.Font($FONT_NAME, $size, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $fmt = New-Object System.Drawing.StringFormat
  if ($align -eq 'left') { $fmt.Alignment = [System.Drawing.StringAlignment]::Near }
  elseif ($align -eq 'right') { $fmt.Alignment = [System.Drawing.StringAlignment]::Far }
  else { $fmt.Alignment = [System.Drawing.StringAlignment]::Center }
  $fmt.LineAlignment = [System.Drawing.StringAlignment]::Center
  $sh = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb([int](180 * $dim), 2, 5, 14))
  $g.DrawString($text, $fnt, $sh, [float]($x + 1), [float]($y + 1), $fmt)
  $sh.Dispose()
  $br = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb([int](255 * [math]::Min(1.0, $dim)), [int]$rgb[0], [int]$rgb[1], [int]$rgb[2]))
  $g.DrawString($text, $fnt, $br, [float]$x, [float]$y, $fmt)
  $br.Dispose(); $fmt.Dispose(); $fnt.Dispose()
}

function Draw-Node($g, [float]$sx, [float]$sy, [float]$r, $rgb, [float]$dim) {
  foreach ($layer in @(
    [pscustomobject]@{ mul = 5.4; a = 0.06 },
    [pscustomobject]@{ mul = 3.0; a = 0.11 },
    [pscustomobject]@{ mul = 1.7; a = 0.18 }
  )) {
    $rad = [math]::Max(1.0, $r * $layer.mul)
    $al = [int](255 * [math]::Min(1.0, $layer.a * $dim))
    if ($al -le 1) { continue }
    $br = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($al, [int]$rgb[0], [int]$rgb[1], [int]$rgb[2]))
    $g.FillEllipse($br, [float]($sx - $rad), [float]($sy - $rad), [float]($rad * 2), [float]($rad * 2))
    $br.Dispose()
  }
  $core = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb([int](255 * [math]::Min(1.0, 0.94 * $dim)), 246, 251, 255))
  $g.FillEllipse($core, [float]($sx - $r * 0.55), [float]($sy - $r * 0.55), [float]($r * 1.1), [float]($r * 1.1))
  $core.Dispose()
}

function Draw-DashCurve($g, [float]$x0, [float]$y0, [float]$cx, [float]$cy, [float]$x1, [float]$y1, $rgb, [float]$alpha, [float]$width, [float[]]$dash) {
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb([int](255 * $alpha), [int]$rgb[0], [int]$rgb[1], [int]$rgb[2]), [float]$width)
  $pen.DashPattern = $dash
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddBezier([float]$x0, [float]$y0, [float]$cx, [float]$cy, [float]$cx, [float]$cy, [float]$x1, [float]$y1)
  $g.DrawPath($pen, $path)
  $path.Dispose(); $pen.Dispose()
}

function Draw-SolidCurve($g, [float]$x0, [float]$y0, [float]$cx, [float]$cy, [float]$x1, [float]$y1, $rgb, [float]$alpha, [float]$width) {
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb([int](255 * $alpha), [int]$rgb[0], [int]$rgb[1], [int]$rgb[2]), [float]$width)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddBezier([float]$x0, [float]$y0, [float]$cx, [float]$cy, [float]$cx, [float]$cy, [float]$x1, [float]$y1)
  $g.DrawPath($pen, $path)
  $path.Dispose(); $pen.Dispose()
}

function New-Scene {
  $bmp = New-Object System.Drawing.Bitmap($W, $H)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAlias
  $g.Clear([System.Drawing.Color]::FromArgb(4, 6, 13))

  $rect = New-Object System.Drawing.Rectangle(0, 0, $W, $H)
  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush($rect, [System.Drawing.Color]::FromArgb(6, 9, 18), [System.Drawing.Color]::FromArgb(3, 4, 9), 90.0)
  $g.FillRectangle($bg, $rect)
  $bg.Dispose()

  for ($k = 0; $k -lt 460; $k++) {
    $sx = $rnd.NextDouble() * $W
    $sy = $rnd.NextDouble() * $H
    $sr = 0.4 + $rnd.NextDouble() * 1.1
    $sa = [int](30 + $rnd.NextDouble() * 90)
    $br = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($sa, 200, 220, 255))
    $g.FillEllipse($br, [float]($sx - $sr), [float]($sy - $sr), [float]($sr * 2), [float]($sr * 2))
    $br.Dispose()
  }

  Draw-Text $g '局部视图 · 左侧外部关系转盘 / 中间本课程 / 右侧章节转盘（选中章节向外展开知识点）' 44 34 15 @(190, 214, 236) 0.9 'left'

  $leftR = 330.0
  $rightR = 330.0
  $leafR = 492.0

  # 左右转盘轨道与刻度
  foreach ($arc in @(
    [pscustomobject]@{ start = 141.0; sweep = 78.0 },
    [pscustomobject]@{ start = -39.0; sweep = 78.0 }
  )) {
    $ap = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(30, 120, 200, 220), 1.2)
    $g.DrawArc($ap, [float]($CX - $leftR), [float]($CY - $leftR), [float]($leftR * 2), [float]($leftR * 2), [float]$arc.start, [float]$arc.sweep)
    $ap.Dispose()
    $ap2 = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(14, 120, 200, 220), 1.0)
    $g.DrawArc($ap2, [float]($CX - $leftR - 26), [float]($CY - $leftR - 26), [float](($leftR + 26) * 2), [float](($leftR + 26) * 2), [float]$arc.start, [float]$arc.sweep)
    $ap2.Dispose()
    for ($k = 0; $k -le 12; $k++) {
      $taDeg = $arc.start + $k * ($arc.sweep / 12.0)
      $taRad = Deg2Rad $taDeg
      $tx1 = $CX + [math]::Cos($taRad) * ($leftR - 5)
      $ty1 = $CY + [math]::Sin($taRad) * ($leftR - 5)
      $tx2 = $CX + [math]::Cos($taRad) * ($leftR + 5)
      $ty2 = $CY + [math]::Sin($taRad) * ($leftR + 5)
      $tp = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(22, 120, 200, 220), 1.0)
      $g.DrawLine($tp, [float]$tx1, [float]$ty1, [float]$tx2, [float]$ty2)
      $tp.Dispose()
    }
  }

  # 左侧外部关系节点（发光节点，不是卡片）
  $n = $externals.Count
  $selIdx = 3
  for ($i = 0; $i -lt $n; $i++) {
    $aDeg = 180 + ($i - ($n - 1) / 2.0) * 13.5
    $aRad = Deg2Rad $aDeg
    $nx = $CX + [math]::Cos($aRad) * $leftR
    $ny = $CY + [math]::Sin($aRad) * $leftR
    $isSel = ($i -eq $selIdx)
    $fade = 1.0 - [math]::Min(0.55, [math]::Abs($aDeg - 180) / 78.0)
    $dim = 0.45 + 0.55 * $fade
    $nr = if ($isSel) { 7.5 } else { 4.6 }
    Draw-Node $g $nx $ny $nr $(if ($isSel) { $GOLD } else { $CYAN }) $dim
    if ($isSel) {
      $ring = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(200, 232, 192, 120), 1.2)
      $g.DrawEllipse($ring, [float]($nx - 16), [float]($ny - 16), 32, 32)
      $ring.Dispose()
    }
    $tx = $nx
    $ty = $ny + 22
    Draw-Text $g $nodeById[$externals[$i].id].name $tx $ty 11.5 $(if ($isSel) { $GOLD } else { $WHITE }) $dim 'center'
    Draw-Text $g ("关系 · " + $externals[$i].label) $tx ($ty + 16) 9.2 $(if ($isSel) { $GOLD } else { $DIMCOL }) (0.72 * $dim) 'center'

    $la = if ($isSel) { 0.5 } else { 0.22 }
    $lw = if ($isSel) { 1.3 } else { 0.9 }
    $dash = if ($isSel) { @(7.0, 5.0) } else { @(4.0, 5.0) }
    Draw-DashCurve $g $nx $ny (($nx + $CX) / 2) (($ny + $CY) / 2 + 12) $CX $CY $CYAN $la $lw $dash
  }

  # 中心课程
  $halo = 130
  $rad = New-Object System.Drawing.Drawing2D.GraphicsPath
  $rad.AddEllipse([float]($CX - $halo), [float]($CY - $halo), $halo * 2, $halo * 2)
  $hb = New-Object System.Drawing.Drawing2D.PathGradientBrush($rad)
  $hb.CenterPoint = New-Object System.Drawing.PointF([float]$CX, [float]$CY)
  $hb.CenterColor = [System.Drawing.Color]::FromArgb(55, 150, 210, 240)
  $hb.SurroundColors = [System.Drawing.Color[]]@([System.Drawing.Color]::FromArgb(0, 120, 180, 220))
  $g.FillPath($hb, $rad)
  $hb.Dispose(); $rad.Dispose()
  Draw-Node $g $CX $CY 11 @(196, 232, 252) 1.0
  Draw-Text $g '线性代数' $CX ($CY + 46) 20 $WHITE 1.0 'center'
  Draw-Text $g '本课程' $CX ($CY + 68) 10.5 $DIMCOL 0.8 'center'

  # 右侧章节节点（转盘）
  $chSel = 2
  $m = $chapters.Count
  for ($ci = 0; $ci -lt $m; $ci++) {
    $aDeg = ($ci - ($m - 1) / 2.0) * 16.0
    $aRad = Deg2Rad $aDeg
    $nx = $CX + [math]::Cos($aRad) * $rightR
    $ny = $CY + [math]::Sin($aRad) * $rightR
    $rgb = $CH_COLORS[$ci % $CH_COLORS.Count]
    $isSel = ($ci -eq $chSel)
    $fade = 1.0 - [math]::Min(0.6, [math]::Abs($aDeg) / 40.0)
    $dim = 0.42 + 0.58 * $fade
    $nr = if ($isSel) { 7.0 } else { 4.6 }
    Draw-Node $g $nx $ny $nr $rgb $dim
    if ($isSel) {
      $ring = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(190, [int]$rgb[0], [int]$rgb[1], [int]$rgb[2]), 1.2)
      $g.DrawEllipse($ring, [float]($nx - 15), [float]($ny - 15), 30, 30)
      $ring.Dispose()
    }
    $tx = $nx + 14
    $ty = $ny - 8
    Draw-Text $g $chapters[$ci].name $tx $ty 11.5 $rgb $dim 'left'
    Draw-Text $g ([string]$chapters[$ci].points.Count + ' 个知识点') $tx ($ty + 15) 9.2 $DIMCOL (0.62 * $dim) 'left'

    Draw-SolidCurve $g $nx $ny (($nx + $CX) / 2) (($ny + $CY) / 2 + 10) $CX $CY $rgb 0.16 0.9
  }

  # 选中章节外侧展开知识点
  $ch = $chapters[$chSel]
  $rgbSel = $CH_COLORS[$chSel % $CH_COLORS.Count]
  $chAng = ($chSel - ($m - 1) / 2.0) * 16.0
  $chRad = Deg2Rad $chAng
  $chx = $CX + [math]::Cos($chRad) * $rightR
  $chy = $CY + [math]::Sin($chRad) * $rightR
  $cnt = $ch.points.Count
  for ($k = 0; $k -lt $cnt; $k++) {
    $off = ($k - ($cnt - 1) / 2.0) * 6.4
    $pRad = Deg2Rad ($chAng + $off)
    $px = $CX + [math]::Cos($pRad) * $leafR
    $py = $CY + [math]::Sin($pRad) * $leafR
    $dim = 0.85 - [math]::Min(0.4, [math]::Abs($off) / 26.0)
    Draw-Node $g $px $py 2.8 @(196, 236, 255) $dim
    $tx = $CX + [math]::Cos($pRad) * ($leafR + 20)
    $tyy = $CY + [math]::Sin($pRad) * ($leafR + 20)
    $label = [string]$ch.points[$k]
    if ($label.Length -gt 14) { $label = $label.Substring(0, 13) + '…' }
    Draw-Text $g $label $tx $tyy 10.2 @(198, 214, 232) $dim 'left'
    Draw-SolidCurve $g $chx $chy (($chx + $px) / 2) (($chy + $py) / 2 + 8) $px $py $rgbSel 0.2 0.8
  }

  # 底部提示条
  $barW = 720; $barH = 34
  $bx = ($W - $barW) / 2; $by = $H - 64
  $bp2 = New-Object System.Drawing.Drawing2D.GraphicsPath
  $bp2.AddArc([float]$bx, [float]$by, 34, 34, 180, 90)
  $bp2.AddArc([float]($bx + $barW - 34), [float]$by, 34, 34, 270, 90)
  $bp2.AddArc([float]($bx + $barW - 34), [float]($by + $barH - 34), 34, 34, 0, 90)
  $bp2.AddArc([float]$bx, [float]($by + $barH - 34), 34, 34, 90, 90)
  $bp2.CloseFigure()
  $bb = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(150, 8, 12, 22))
  $g.FillPath($bb, $bp2)
  $bb.Dispose()
  $bpen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(60, 120, 180, 210), 1.0)
  $g.DrawPath($bpen, $bp2)
  $bpen.Dispose(); $bp2.Dispose()
  Draw-Text $g '左侧外部关系转盘滚轮切换课程  ·  右侧章节转盘滚轮切换  ·  选中章节向外展开知识点' ($W / 2) ($by + $barH / 2) 10.5 @(170, 196, 220) 0.9 'center'

  # 暗角
  $vp = New-Object System.Drawing.Drawing2D.GraphicsPath
  $vp.AddEllipse([float](-1500), [float](-1100), 4600, 3200)
  $vbr = New-Object System.Drawing.Drawing2D.PathGradientBrush($vp)
  $vbr.CenterColor = [System.Drawing.Color]::FromArgb(0, 0, 0, 0)
  $vbr.SurroundColors = [System.Drawing.Color[]]@([System.Drawing.Color]::FromArgb(170, 2, 3, 10))
  $g.FillPath($vbr, $vp)
  $vbr.Dispose(); $vp.Dispose()

  return $bmp
}

$b = New-Scene
$out = Join-Path $outDir 'focus-turnwheel2.png'
$b.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$b.Dispose()
Write-Host ("saved " + $out)
