# 图标素材来源

均取自蚂蚁数字科技官网 <https://antdigital.com/>（2026-12-20 下载）。商标归蚂蚁集团所有，
这里只作为对应供应商在 Magpie 里的识别图标使用。

| 文件 | 是什么 | 怎么来的 |
|---|---|---|
| `antdigital-favicon.png` | 数字科技的三角节点标，64×64 透明底 | 官网页头声明的 favicon（`https://gw.alipayobjects.com/zos/bmw-prod/d7490aea-bbd4-4031-97c4-497ee4d19be3.ico`，64×64 的 ICO），转成 PNG |
| `antdigital-header-logo.png` | 官网页头完整品牌标「蚂蚁集团 ANT GROUP｜数字科技」，612×104 | 页面导航脚本里的亮色版 logo（`https://gw.alipayobjects.com/mdn/rms_824a36/afts/img/A*5qS8RqhHYZsAAAAAAAAAAAAAARQnAQ`） |
| `antgroup-mark.png` | 蚂蚁集团的蚂蚁头标，128×128 | 从上一张的第 0–81 列、第 0–103 行裁出，居中放进正方形 |
| `compare.png` | 上面两个方形图标在亮 / 暗底色、20–48 像素下的渲染对比（放大 6 倍） | 一次性脚本画的，仅供挑选 |

横版品牌标放进正方形图标位会缩成一条细线，所以只用两个方形图。换图标：
`node scripts/set-icon.mjs research/icon/<文件>.png`。
