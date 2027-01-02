# Buffer 3D Sample MCAP Generators

该目录提供可直接运行的 `.mjs` 脚本，用于生成包含智驾常见 3D 图元与多级 TF 坐标系的 `.mcap` 示例文件，方便随着 `Buffer 3D` 面板能力扩展持续补充测试样本。

## 快速生成示例文件

在仓库根目录执行：

```sh
node examples/buffer3d-samples/generate-ad-sample.mjs
```

默认输出路径：`examples/buffer3d-samples/out/ad-primitives-demo.mcap`（已加入 `.gitignore`，不会污染 Git 工作区）。

可选参数：

```sh
node examples/buffer3d-samples/generate-ad-sample.mjs --out ./custom.mcap --duration 15 --fps 10
```

## 当前包含的 Topic 与图元

| Topic | Schema | 包含内容 |
| --- | --- | --- |
| `/tf` | `foxglove.FrameTransforms` | `map -> odom -> base_link -> lidar_top` 动态 TF 树（自车沿曲线行驶） |
| `/map/lane_lines` | `foxglove.SceneUpdate` | 9 种车道线：`solid`、`dashed`、`double_solid`、`double_dashed`、`left_solid_right_dashed`、`left_dashed_right_solid`、`short_dashed`、`curb`、`fishbone` |
| `/map/road_markings` | `foxglove.SceneUpdate` | 斑马线（`crosswalk`）、斜纹导流带（`diversion`）、黄色禁停网格（`no_parking`）、可行驶区域多边形（`drivable_area`）、7 种地面导向箭头 |
| `/map/traffic_furniture` | `foxglove.SceneUpdate` | 锥桶（锥台 `cylinders`）、路灯杆（圆柱 `cylinders`） |
| `/perception/vehicles` | `foxglove.SceneUpdate` | 自车与动态交通流（带棱边描边 3D `cubes` + 箭杆/锥头 3D `arrows`） |
| `/planning/trajectory` | `foxglove.SceneUpdate` | 动态规划轨迹丝带（`lines`）+ 路径点球体（`spheres`） |
| `/perception/free_space` | `foxglove.SceneUpdate` | 自车前方动态扇形可行驶区域（`TriangleListPrimitive`） |

## 后续扩展方式

当新增更多图元（如点云、3D 文本标注、交通信号灯、占用栅格等）时，可在 `generate-ad-sample.mjs` 中直接新增对应的 `build*Entities()` 函数并注册对应 channel，或在同目录新增独立的 `generate-*.mjs` 脚本。
