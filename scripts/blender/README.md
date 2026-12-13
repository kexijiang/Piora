# 桌面开屏 · 凝光

## 当前影片

`desktop/build/startup/polaris-rover.blend` 是「凝光」的可编辑工程，保留了品牌加载器使用的文件名。工程包含五层独立的 π、字标轮廓、折射材质、灯光和运镜。打开时停在海报帧 116，无需外部字体或贴图。

| 帧（从 1 开始） | 画面 |
| --- | --- |
| 1–38 | 镜头离开玻璃倒角，依次显露五层切面。 |
| 39–144 | 叠合成 π，字标展开。第 73 帧对应最早的正常淡出起点。 |
| 145–182 | 玻璃和金属再次分开，反光扫过侧面。 |
| 183–240 | 切面合拢，两侧光带退出画面。 |

使用 Blender 5.2.1 LTS 和支持 libx264 的 FFmpeg。从仓库根目录运行，只有 CPU 时将 `--device OPTIX` 改为 `--device CPU`。只做工程检查时在 Blender 命令末尾加 `--check-only`。试渲时可加 `--frames 24 116 166` 选取三个镜头，完整渲染 240 帧后再编码。

```powershell
$run = ".verification/lucent-$(Get-Date -Format yyyyMMdd-HHmmss)"
blender -b desktop/build/startup/polaris-rover.blend -t 5 --python-exit-code 1 --python scripts/blender/render_lucent.py -- --out $run --device OPTIX
node scripts/encode-startup-video.mjs ffmpeg $run "$run/encoded"
node scripts/preview-startup.mjs 31043 "$run/encoded"
```

脚本检查第 55 至 240 帧的标志、字距和裁切范围。微距、分层和其余镜头的最高采样数分别为 52、40 和 32，降噪使用法线和反照率。编码器输出 1080p、30 fps、8 秒静音 H.264，保留 BT.709 色彩标记，从成片解码第 116 帧作为海报。

预览通过后将 `$run/encoded` 内的 MP4、JPG、Blender 工程及 `manifest.json` 一起复制到 `desktop/build/startup`。运行 `npm run preview:startup` 会刷新开发品牌缓存，浏览器预览可查看完整 8 秒。

## 旧版场景 · 星门

以 Blender 5.2.1 LTS、Cycles 和内置 NumPy 生成。场景使用 `desktop/build/piora-icon.svg` 中的三段三次贝塞尔曲线构造 π 的挤出体、金属倒角和发光嵌条。PIORA 字标是手绘轮廓，无外部字体依赖。星空、云层、城市灯光与行星均由脚本生成。生成的工程停在第 118 帧。

| 帧（从 1 开始） | 画面 |
| --- | --- |
| 1–26 | 穿过四层加速环，螺旋光束向核心收拢。 |
| 27–54 | 光环向外扩散，立体 π 转至正面，字标展开。 |
| 55–138 | 机位绕行，金属反射扫过标志。第 73 帧对应最快的正常淡出起点。 |
| 139–176 | 星门开启，镜头与字标同步穿过机械环。 |
| 177–240 | 追踪外侧行星，日出照亮地平线。 |

从仓库根目录执行下列命令。预演可把 `--scale` 改为 50 并用 `--frames 1,28,55,73,118,165,240` 选帧。无 NVIDIA GPU 时用 `--device CPU`。渲染脚本会清空当前 Blender 场景，请用下方后台命令新开进程。

```powershell
$run = ".verification/first-light-$(Get-Date -Format yyyyMMdd-HHmmss)"
blender -b --factory-startup -t 6 --python-exit-code 1 --python scripts/blender/star_gate/film.py -- --out $run --frames 1-240 --scale 100 --samples 18 --device OPTIX --save
blender -b "$run/piora_polaris_2076.blend" --python-exit-code 1 --python scripts/blender/verify_first_light.py -- "$run/blender-validation.json"
node scripts/encode-startup-video.mjs ffmpeg $run "$run/encoded"
node scripts/preview-startup.mjs 31043 "$run/encoded"
```

验证脚本检查打包进工程的资源、镜头穿越和第 55 帧起的标志取景。编码时保留品牌加载器使用的文件名，按 8 秒双遍分配码率，在 12 MB 限制内优先保留高速穿越镜头的细节。编码命令末尾可传入独立暂存目录。静态海报从最终 MP4 解码，避免与播放器的色彩转换不一致。

## 旧版场景 · 冰脊

以下脚本仅用于重建旧版冰原探测车。试验旧片时请为编码器指定独立输出目录，避免覆盖当前影片。

北极星方向的冰岩世界。PX-06 的前轮掀起冰壳，六轮越过斜向冰脊，车顶探头在刹停时抬起。最后一镜将近墩、远墩和峡谷横梁对齐成 π。全片为 1920 × 1080、30 fps、240 帧的静音 H.264。

| Blender 帧（从 1 开始） | 镜头 |
| --- | --- |
| 1–42 | 轮齿下的冰晶泛白，裂纹先于冰壳翻起。冰壳有上下两个面、粗糙断口和薄边。 |
| 43–135 | 从车头一侧低位跟拍。第 118 帧是铭牌海报。 |
| 136–219 | 车体刹停回弹，探头上仰，摄影机沿弧线升高。 |
| 220–240 | 透视对齐，锁定 21 帧。 |

## 编辑与预演

使用 Blender 5.2.1 LTS。轮组、悬架、探头和摄影机均使用普通关键帧。`PIORA_Relic` 集合中的三个独立网格保持静止，生成脚本和图标 SVG 均嵌入工程。

```powershell
blender -b -t 6 --python-exit-code 1 --python scripts/blender/piora_intro.py -- --mode FRAME --quality PREVIEW --format PNG_SEQUENCE --out .verification/ice-ridge
blender -b -t 6 --python-exit-code 1 --python scripts/blender/piora_intro.py -- --mode ANIMATION --quality PREVIEW --format MP4 --out .verification/ice-ridge
```

预演使用 480 × 270 和完整 8 秒的路线、地形和机位。脚本在每次运行时新建一个 `run_…` 目录。开场看接触斑和轮缘上的赭色检修标记，跟拍看地面的相对运动和车身滞后，升镜看各构件在远山前的相对位移。

## 生成正式资产

```powershell
blender -b -t 6 --python-exit-code 1 --python scripts/blender/piora_intro.py -- --mode ANIMATION --quality FINAL --format PNG_SEQUENCE --out .verification/ice-ridge
$run = (Get-ChildItem .verification/ice-ridge -Directory -Filter 'run_*' | Sort-Object Name -Descending | Select-Object -First 1).FullName
blender -b "$run/piora_polaris_2076.blend" --python-exit-code 1 --python scripts/blender/verify_intro.py
node scripts/encode-startup-video.mjs ffmpeg $run "$run/encoded"
```

正式成片使用 Cycles。生成器优先选择可用的 GPU。编码器检查 PNG 序列，写入 BT.709、yuv420p、fast-start MP4，从该 MP4 解码第 118 帧作为 JPG 海报，并记录 MP4、JPG、压缩 `.blend` 的字节数和 SHA-256。可以在编码命令末尾指定暂存目录。

轮胎颗粒、金属加工纹和陶瓷涂层使用物体坐标，随轮组和车身移动。冰面沿风向铺开磨砂霜层，冰壳的透光面与磨粗的断口分别着色。遗迹的紫青冰脉在背光侧露出，暖光集中在横梁左端。

## 复核

```powershell
python scripts/blender/test_numerics.py
node --test lib/desktop-startup-visual.test.mjs lib/desktop-startup-loading.test.mjs lib/startup-media-assets.test.mjs
npm run preview:startup
```

本地预览默认使用当前品牌的开屏资源。若要查看旧片，请传入对应的暂存目录，例如 `node scripts/preview-startup.mjs 31043 "$run/encoded"`。

`verify_intro.py` 在保存的场景中对六轮逐帧检查，读取轮齿网格与地面三角形的间距，并用轮心位移核对转角。它还检查铭牌和序列号的间隔、跟拍取景、停车位置、结尾机位和遗迹网格相对 SVG 的投影误差。最终视觉验收使用编码后的视频。
