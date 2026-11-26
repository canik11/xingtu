# 局部视图「世界树」示意图（发光版 v3）：本课程 = 树干，外部课程关系 = 盘根，章节/知识点 = 发光枝与叶雾。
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
  $chapters += [pscustomobject]@{ name = $b.text; points = $pts }
}
$nodeById = @{}
foreach ($n in $j.nodes) { $nodeById[$n.id] = $n }
$externals = @()
foreach ($e in $j.edges) {
  if ($e.a -eq 'linalg') { $externals += [pscustomobject]@{ id = $e.b; label = $e.label } }
  elseif ($e.b -eq 'linalg') { $externals += [pscustomobject]@{ id = $e.a; label = $e.label } }
}

$W = 1600; $H = 1000; $CX = 800; $CY = 500
$camD = 2600.0; $f = 2600.0
$RX = 14.0; $RY = -7.0
$FONT_NAME = 'Microsoft YaHei'
$rnd = New-Object System.Random(20261128)

function Deg2Rad([double]$d) { return $d * [math]::PI / 180.0 }

function Project-Point([double]$x, [double]$y, [double]$z) {
  $cosY = [math]::Cos((Deg2Rad $RY)); $sinY = [math]::Sin((Deg2Rad $RY))
  $cxr = [math]::Cos((Deg2Rad $RX)); $sxr = [math]::Sin((Deg2Rad $RX))
  $x1 = $x * $cosY + $z * $sinY
  $z1 = -$x * $sinY + $z * $cosY
  $y1 = $y * $cxr - $z1 * $sxr
  $z2 = $y * $sxr + $z1 * $cxr
  $depth = $camD - $z2
  $scale = $f / $depth
  return [pscustomobject]@{ sx = $CX + $x1 * $scale; sy = $CY - $y1 * $scale; depth = $depth; scale = $scale }
}

function Get-Fade([double]$depth) {
  $t = ($depth - ($camD - 330.0)) / 660.0
  if ($t -lt 0) { $t = 0.0 }
  if ($t -gt 1) { $t = 1.0 }
  return 1.12 - 0.6 * $t
}

$script:lines = @()
$script:nodes = @()
$script:labels = @()

function Add-Polyline {
  param([object[]]$pts, $rgb, [double]$alpha, [double]$width)
  if ($pts.Count -lt 2) { return }
  $scr = New-Object System.Collections.ArrayList
  $sum = 0.0
  foreach ($p in $pts) {
    $pr = Project-Point ([double]$p[0]) ([double]$p[1]) ([double]$p[2])
    [void]$scr.Add([pscustomobject]@{ x = $pr.sx; y = $pr.sy })
    $sum += $pr.depth
  }
  $script:lines += [pscustomobject]@{ pts = $scr.ToArray(); rgb = $rgb; alpha = $alpha; width = $width; depth = ($sum / $pts.Count) }
}

function Add-Node {
  param([double]$x, [double]$y, [double]$z, [double]$r, $rgb, [double]$dim)
  $pr = Project-Point $x $y $z
  $fade = Get-Fade $pr.depth
  $script:nodes += [pscustomobject]@{
    sx = $pr.sx; sy = $pr.sy; r = ($r * [math]::Sqrt($pr.scale)); rgb = $rgb;
    dim = ([math]::Min(1.0, $dim * $fade)); depth = $pr.depth
  }
}

function Add-Label {
  param([string]$text, [double]$x, [double]$y, [double]$z, [double]$size, $rgb, [double]$dy, [double]$dim)
  $pr = Project-Point $x $y $z
  $fade = Get-Fade $pr.depth
  $script:labels += [pscustomobject]@{
    text = $text; sx = $pr.sx; sy = $pr.sy + $dy; size = $size; rgb = $rgb;
    dim = ([math]::Min(1.0, $dim * $fade)); depth = $pr.depth
  }
}

function Draw-Node {
  param($g, [double]$sx, [double]$sy, [double]$r, $rgb, [double]$dim)
  if ($r -lt 0.2) { return }
  foreach ($layer in @(
    [pscustomobject]@{ mul = 5.0; a = 0.05 },
    [pscustomobject]@{ mul = 2.8; a = 0.09 },
    [pscustomobject]@{ mul = 1.6; a = 0.15 },
    [pscustomobject]@{ mul = 1.05; a = 0.28 }
  )) {
    $rad = [math]::Max(1.0, $r * $layer.mul)
    $al = [int](255 * [math]::Min(1.0, $layer.a * $dim))
    if ($al -le 1) { continue }
    $br = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($al, [int]$rgb[0], [int]$rgb[1], [int]$rgb[2]))
    $g.FillEllipse($br, [float]($sx - $rad), [float]($sy - $rad), [float]($rad * 2), [float]($rad * 2))
    $br.Dispose()
  }
  $core = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb([int](255 * [math]::Min(1.0, 0.92 * $dim)), 246, 251, 255))
  $g.FillEllipse($core, [float]($sx - $r * 0.5), [float]($sy - $r * 0.5), [float]$r, [float]$r)
  $core.Dispose()
}

function Draw-Label {
  param($g, [string]$text, [double]$sx, [double]$sy, [double]$size, $rgb, [double]$dim)
  $fnt = New-Object System.Drawing.Font($FONT_NAME, $size, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
  $fmt = New-Object System.Drawing.StringFormat
  $fmt.Alignment = [System.Drawing.StringAlignment]::Center
  $sh = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb([int](255 * [math]::Min(1.0, 0.6 * $dim)), 2, 5, 14))
  $g.DrawString($text, $fnt, $sh, [float]($sx + 1), [float]($sy + 1), $fmt)
  $sh.Dispose()
  $br = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb([int](255 * [math]::Min(1.0, 0.88 * $dim)), [int]$rgb[0], [int]$rgb[1], [int]$rgb[2]))
  $g.DrawString($text, $fnt, $br, [float]$sx, [float]$sy, $fmt)
  $br.Dispose(); $fmt.Dispose(); $fnt.Dispose()
}

function Bezier-Pts {
  param([double]$x0, [double]$y0, [double]$z0, [double]$cx, [double]$cy, [double]$cz, [double]$x1, [double]$y1, [double]$z1, [int]$steps)
  $out = @()
  for ($k = 0; $k -le $steps; $k++) {
    $t = $k / [double]$steps
    $u = 1 - $t
    $out += ,@(($u * $u * $x0 + 2 * $u * $t * $cx + $t * $t * $x1), ($u * $u * $y0 + 2 * $u * $t * $cy + $t * $t * $y1), ($u * $u * $z0 + 2 * $u * $t * $cz + $t * $t * $z1))
  }
  return $out
}

function Add-LeafMist {
  param([double]$cx, [double]$cy, [double]$cz, [int]$count, [double]$spread, [double]$baseDim)
  for ($k = 0; $k -lt $count; $k++) {
    $ox = ($rnd.NextDouble() - 0.5) * $spread * 2
    $oy = ($rnd.NextDouble() - 0.5) * $spread * 2
    $oz = ($rnd.NextDouble() - 0.5) * 16
    $col = @(188, 238, 255)
    if (($rnd.NextDouble() -lt 0.10)) { $col = @(255, 172, 224) }
    $rr = 1.6 + $rnd.NextDouble() * 1.8
    $dim = $baseDim * (0.45 + $rnd.NextDouble() * 0.55)
    Add-Node ($cx + $ox) ($cy + $oy) ($cz + $oz) $rr $col $dim
  }
}

function Build-WorldTree {
  $n = $chapters.Count
  $trunkRgb = @(150, 215, 245)
  $branchRgb = @(126, 204, 244)
  $rootRgb = @(86, 196, 182)
  $leafRgb = @(196, 244, 255)
  $forkY = 92.0
  $baseY = -200.0

  # 树干：发光但不过曝的弯曲光柱
  $trunkPts = @()
  for ($k = 0; $k -le 22; $k++) {
    $t = $k / 22.0
    $yy = $baseY + ($forkY - $baseY) * $t
    $xx = [math]::Sin($t * [math]::PI * 1.5) * 7.0 + [math]::Sin($t * [math]::PI * 2.9) * 2.6
    $trunkPts += ,@($xx, $yy, 0)
  }
  Add-Polyline $trunkPts $trunkRgb 40 2.8
  Add-Polyline $trunkPts $trunkRgb 12 6.0
  Add-Polyline $trunkPts $trunkRgb 7 16.0

  # 树冠外缘散粒：让轮廓蓬松
  for ($k = 0; $k -lt 150; $k++) {
    $a = $rnd.NextDouble() * 2 * [math]::PI
    $rr = 110.0 + [math]::Sqrt($rnd.NextDouble()) * 210.0
    $px = [math]::Cos($a) * $rr
    $py = $forkY + 110.0 + [math]::Sin($a) * $rr * 0.78
    if ($py -lt $forkY + 10) { continue }
    Add-Node $px $py 0 (1.2 + $rnd.NextDouble() * 1.4) $leafRgb (0.3 + $rnd.NextDouble() * 0.3)
  }

  # 主枝：章节，贝塞尔上拱，末端渐细
  for ($i = 0; $i -lt $n; $i++) {
    $cnt = $chapters[$i].points.Count
    $ang = Deg2Rad (18 + $i * 29)
    $L = 240 + 14 * [math]::Min($cnt, 7)
    $ex = [math]::Cos($ang) * $L
    $ey = [math]::Sin($ang) * $L
    $cx1 = $ex * 0.5 - [math]::Sin($ang) * $L * 0.10
    $cy1 = $ey * 0.5 + [math]::Cos($ang) * $L * 0.10

    $branch = Bezier-Pts 0 $forkY 0 $cx1 $cy1 0 $ex $ey 0 16
    Add-Polyline $branch $branchRgb 36 1.5
    Add-Polyline $branch $branchRgb 12 4.5

    # 枝上的发光叶雾（按知识点数量分布，稀疏但覆盖整段枝）
    $mistCount = [math]::Max(3, [math]::Min(7, $cnt))
    for ($m = 0; $m -lt $mistCount; $m++) {
      $mt = 0.34 + 0.62 * (($m + 0.5) / $mistCount)
      $mu = 1 - $mt
      $mx = $mu * $mu * 0 + 2 * $mu * $mt * $cx1 + $mt * $mt * $ex
      $my = $forkY + 2 * $mu * $mt * $cy1 + $mt * $mt * $ey
      Add-LeafMist $mx $my 0 9 36.0 0.9
    }

    # 章节点
    $nt = 0.55
    $nu = 1 - $nt
    $cxp = 2 * $nu * $nt * $cx1 + $nt * $nt * $ex
    $cyp = $forkY + 2 * $nu * $nt * $cy1 + $nt * $nt * $ey
    Add-Node $cxp $cyp 0 5.5 @(176, 230, 255) 1.0
    Add-Label $chapters[$i].name ($ex * 1.10) ($forkY + $ey * 1.10) 0 10.8 @(150, 214, 252) 0 0.92

    # 子枝：每章两条，枝梢再挂几粒叶
    for ($s = 0; $s -lt 2; $s++) {
      $sa = $ang + (($s * 2 - 1) * 22 * [math]::PI / 180.0)
      $sx0 = 2 * 0.5 * 0.5 * $cx1 + 0.25 * $ex
      $sy0 = $forkY + 2 * 0.5 * 0.5 * $cy1 + 0.25 * $ey
      $sl = $L * 0.44
      $sex = [math]::Cos($sa) * $sl
      $sey = [math]::Sin($sa) * $sl
      $scx = $sex * 0.5 - [math]::Sin($sa) * $sl * 0.14
      $scy = $sey * 0.5 + [math]::Cos($sa) * $sl * 0.14
      $sub = Bezier-Pts $sx0 $sy0 0 ($sx0 + $scx) ($sy0 + $scy) 0 ($sx0 + $sex) ($sy0 + $sey) 0 10
      Add-Polyline $sub $branchRgb 22 0.9
      for ($j = 0; $j -lt 3; $j++) {
        $t2 = 0.4 + 0.26 * $j
        $u2 = 1 - $t2
        $lx = $u2 * $u2 * $sx0 + 2 * $u2 * $t2 * ($sx0 + $scx) + $t2 * $t2 * ($sx0 + $sex)
        $ly = $u2 * $u2 * $sy0 + 2 * $u2 * $t2 * ($sy0 + $scy) + $t2 * $t2 * ($sy0 + $sey)
        Add-LeafMist $lx $ly 0 4 26.0 0.9
      }
    }
  }

  # 盘根：外部课程关系，从树干底部盘曲铺开
  for ($i = 0; $i -lt $externals.Count; $i++) {
    $e = $externals[$i]
    $ang = Deg2Rad (198 + $i * 144.0 / [math]::Max(1, ($externals.Count - 1)))
    $rr = 265 + ($i % 2) * 26
    $ex = [math]::Cos($ang) * $rr
    $ey = $baseY + [math]::Sin($ang) * $rr + 8
    $ctlX = $ex * 1.3
    $ctlY = $baseY + 26.0
    $rootPts = Bezier-Pts 0 $baseY 0 $ctlX $ctlY 0 $ex $ey 0 16
    Add-Polyline $rootPts $rootRgb 36 1.3
    Add-Polyline $rootPts $rootRgb 12 4.0
    Add-Node $ex $ey 0 2.3 @(112, 214, 196) 0.9
    Add-Label $nodeById[$e.id].name $ex $ey 0 10.0 @(128, 194, 176) 15 0.70
  }

  # 根部短盘根：贴地铺开的两条短根，增加"盘根"感
  for ($r = 0; $r -lt 2; $r++) {
    $dir = 1.0
    if ($r -eq 1) { $dir = -1.0 }
    $pts2 = @()
    for ($k = 0; $k -le 12; $k++) {
      $t = $k / 12.0
      $px = $dir * (20 + 150 * $t)
      $py = $baseY + 6 - [math]::Sin($t * [math]::PI) * 22 - $t * 10
      $pts2 += ,@($px, $py, 0)
    }
    Add-Polyline $pts2 $rootRgb 28 1.0
  }

  # 本课程节点在树干中段
  Add-Node 0 -46 0 8.5 @(210, 240, 255) 1.0
  Add-Label $course.name 96 -46 0 17.5 @(224, 243, 255) 0 1.0
}

function Render {
  $bmp = New-Object System.Drawing.Bitmap($W, $H)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

  $bg = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Rectangle(0, 0, $W, $H)),
    [System.Drawing.Color]::FromArgb(255, 3, 6, 16),
    [System.Drawing.Color]::FromArgb(255, 8, 15, 36),
    [System.Drawing.Drawing2D.LinearGradientMode]::Vertical)
  $g.FillRectangle($bg, 0, 0, $W, $H)
  $bg.Dispose()

  $rndBg = New-Object System.Random(20261129)
  for ($i = 0; $i -lt 620; $i++) {
    $x = $rndBg.NextDouble() * $W
    $y = $rndBg.NextDouble() * $H
    $rad = 0.35 + $rndBg.NextDouble() * 1.45
    $a = 10 + [int]($rndBg.NextDouble() * 84)
    $br = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb($a, 200, 224, 255))
    $g.FillEllipse($br, [float]$x, [float]$y, [float]$rad, [float]$rad)
    $br.Dispose()
  }

  $script:lines = @(); $script:nodes = @(); $script:labels = @()
  Build-WorldTree

  foreach ($l in ($script:lines | Sort-Object depth -Descending)) {
    if ([double]::IsNaN($l.depth)) { continue }
    $al = [int](255 * [math]::Min(1.0, $l.alpha * (Get-Fade $l.depth)))
    if ($al -le 1 -or $l.pts.Count -lt 2) { continue }
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb($al, [int]$l.rgb[0], [int]$l.rgb[1], [int]$l.rgb[2]), [float]$l.width)
    for ($k = 1; $k -lt $l.pts.Count; $k++) {
      $g.DrawLine($pen, [float]$l.pts[$k - 1].x, [float]$l.pts[$k - 1].y, [float]$l.pts[$k].x, [float]$l.pts[$k].y)
    }
    $pen.Dispose()
  }

  foreach ($nd in ($script:nodes | Sort-Object depth -Descending)) {
    Draw-Node $g $nd.sx $nd.sy $nd.r $nd.rgb $nd.dim
  }

  foreach ($lb in $script:labels) {
    Draw-Label $g $lb.text $lb.sx $lb.sy $lb.size $lb.rgb $lb.dim
  }

  $fnt = New-Object System.Drawing.Font($FONT_NAME, 15, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
  $tbr = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(210, 150, 200, 255))
  $g.DrawString('世界树 · 本课程为树干，外部关系为盘根，知识点为发光叶雾', $fnt, $tbr, 36, 30)
  $tbr.Dispose(); $fnt.Dispose()

  $vp = New-Object System.Drawing.Drawing2D.GraphicsPath
  $vp.AddEllipse([float]($CX - 1250), [float]($CY - 900), 2500, 1800)
  $vbr = New-Object System.Drawing.Drawing2D.PathGradientBrush($vp)
  $vbr.CenterColor = [System.Drawing.Color]::FromArgb(0, 0, 0, 0)
  $vbr.SurroundColors = [System.Drawing.Color[]]@([System.Drawing.Color]::FromArgb(175, 2, 4, 12))
  $g.FillPath($vbr, $vp)
  $vbr.Dispose(); $vp.Dispose()

  $path = Join-Path $outDir 'worldtree.png'
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Get-Item $path | Select-Object Name, Length
}

Render
