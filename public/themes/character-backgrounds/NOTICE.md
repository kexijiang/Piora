# Character theme artwork / 角色主题素材署名

This collection includes original illustrations and unofficial fan interpretations.
The applicable source and attribution notes are listed by collection below.
The application's MIT code license does not grant rights to the characters depicted in the fan interpretations.

The `motion/` atlases are derived from the corresponding bundled paintings.
Their alpha channels trace the animated parts. Their color channels reconstruct
the small areas revealed when a part moves. Each atlas shares its source
painting's attribution and terms as listed below. The animation uses the
painted poses and the AI character traits in lmy414's sheets.

Clean plates in `scripts/character-motion-plates/` contain painted details
normally hidden by the moving parts. The built-in image generator was given
a crop of the original with the part masked, and asked to preserve framing,
color, lighting and line work while continuing the drawing behind the mask.
For example, removing Claude's raised forearm reveals her copper hair and
neckline, removing GPT's crystal-bearing hand reveals the wing membrane, and
removing Kimi's flute reveals the star-patterned cape and blouse. These edits
are registered to the original artwork. Only exposed pixels appear in use.
Plate names match the wallpaper; a suffix such as `-2` selects its second
moving part. Run `python scripts/prepare-character-motion.py` to bake the
atlases from the registered plates, outlines and original paintings.

## 出画 / Chuhua (6 images)

- 泪落成鲸 / A Whale from One Tear — `chuhua-whale.webp`
- 凤醒珠帘 / The Phoenix Awakes — `chuhua-phoenix.webp`
- 一剑停雪 / A Blade Stills the Snow — `chuhua-sword.webp`
- 指间日蚀 / Eclipse at Her Fingertips — `chuhua-eclipse.webp`
- 纸燕末班车 / Last Train of Paper Swallows — `chuhua-train.webp`
- 春山出画 / Spring Beyond the Fan — `chuhua-spring.webp`

These six original illustrations of fictional adult characters were generated
from text with Codex built-in ImageGen on 2026-12-27. No third-party artwork
or photographs were supplied to the generator. Scene descriptions and the
original PNG and encoded WebP hashes are recorded in `provenance.json`.
The light, weather and prop effects are drawn at runtime over the stills.

## AI characters (17 images)

- Original character designs: **ZipZipPipe（胖次狐）**, https://space.bilibili.com/4168597
- Supplemental character sheets: **lmy414**, https://github.com/lmy414/ai-chan-sheets
- Reference repository used to generate the original wallpapers, with individual commits and paths in `provenance.json`: https://github.com/JohnJAS/ai-chan-sheets
- Reference sheet license: **CC BY-NC-SA 4.0**, https://creativecommons.org/licenses/by-nc-sa/4.0/
- These generated adaptations are provided under **CC BY-NC-SA 4.0** for the new adaptation contribution, subject to the retained rights in the original character designs. Attribution, noncommercial use and share-alike conditions apply. No endorsement or trademark license is asserted.
- Changes: a new scene and pose for each wallpaper, with the character sheet used for identity and costume reference; generated with Codex built-in image_gen on 2026-10-30, then encoded as WebP. Exact reference commit, file, URL and generation prompt are recorded in `provenance.json`.
- The upstream license explicitly excludes its `参考原图/` directory; those original illustrations were not copied into this asset directory. The repository's supplemental-sheet license does not provide a separate license to the original character designs.

### Claude 系列动态改编

`claude-live/claude-paper/` 使用内置 image_gen 参考 `claude-paper.webp` 绘制的无人书房、透明角色分层、手势和脸部图集。烘焙脚本按测量坐标裁切和对齐素材，保留原场景中人物遮挡范围之外的像素。手臂的四组原画共用肩、肘、腕和指端网格，手势图集的 alpha 通道保存到原画轮廓的有符号距离。原始 PNG 的哈希、参考图和烘焙入口见 `provenance.json`。动态素材沿用 **CC BY-NC-SA 4.0**，保留 **ZipZipPipe（胖次狐）** 的原始角色设计署名及 **lmy414** 的补充设定署名。

`claude-live/claude-lamp/` 和 `claude-live/claude-autumn/` 分别以 `claude-lamp.webp` 和 `claude-autumn.webp` 为唯一人物和场景参考。两套舞台、透明角色分层、手势、表情、眨眼和口型由内置 image_gen 分别绘制，随后按各自原图校正。琥珀夜读的台灯光与金尘和秋日手记的落叶由运行时绘制。两套派生资产同样沿用 **CC BY-NC-SA 4.0**，保留 **ZipZipPipe（胖次狐）** 与 **lmy414** 的署名。各套的原始 PNG、标定文件和运行时资产哈希见 `provenance.json`。

### Claude 雨窗手稿

`claude-rainlight.webp` 是以文字提示通过内置 ImageGen 创作的完整画面，参考 Claude 公开资料中的暖白和陶土色搭配。人物、服装和雨窗工作室均为本次原创设计。桌面动态来自原画中的尤加利枝叶，人物双手保持在画册上。该图为非官方主题，生成记录和哈希见 `provenance.json`。

## Kitty humanizations (3 images)

`kitty-ribbon.webp`, `kitty-strawberry.webp`, `kitty-moon.webp` are generated, unofficial Hello Kitty humanizations, not part of ai-chan-sheets. Hello Kitty is a Sanrio character. No rights to the underlying character or trademark, or brand endorsement, are granted by Piora's MIT license or by the AI sheet license.

## Red-scarf Doubao meme adaptation (1 image, 2026-10-31)

`seed-scarf.webp` is an unofficial wallpaper adaptation of the short-haired, red-scarf, drooling Doubao meme explicitly selected by the user. The reference was found at https://pbs.twimg.com/media/HNwGyrabgAA6FjD.jpg via an image-search result associated with https://x.com/holegots . This discovery account is not asserted to be the original artist. The original artist and source-image license have not been verified. Character, trademark and source-image rights remain with their respective owners; neither the code's MIT license nor the ai-chan-sheets CC license grants those rights. Generated with the built-in image_gen tool, then encoded as WebP; the source hash and exact prompt are recorded separately in `provenance.json`.

红围巾发呆版使用用户确认的网络梗图作为形象参考，保留短发、红围巾、白上衣和呆萌表情，扩展为左侧留白的横向壁纸。它不是紫发 Seed 娘设定的变体，也不是官方发布的主题。来源账号不等同于原作者；原图作者和授权未核实，相关权利单独保留。

## 原有角色系列说明

AI 角色原始形象作者为 ZipZipPipe，参考补全设定作者为 lmy414；本组参考该设定重新生成场景原画。17 张 AI 角色改编图的新改编部分按 CC BY-NC-SA 4.0 保留署名、非商业及相同方式共享条件，原始角色权利仍归原权利人。3 张 Kitty 拟人图单独保留角色权利说明。全部素材与程序代码的 MIT 许可分开记录。
