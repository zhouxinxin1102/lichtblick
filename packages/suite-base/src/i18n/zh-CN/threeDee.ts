// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

export const threeDee = {
  selectLayerPanel: "选择面板",
  noLayerPanel: "请打开 3D 或图像面板以查看语义图层。",
  noSemanticLayers: "此面板暂无可用的语义图层。",
  semanticLayers: "语义图层",
  derivedTopic: "派生话题",
  sourceTopic: "源话题",
  status: "状态",

  returnToOrigin: "回到原点",
  returnToOriginTooltip: "回到原点（{{frame}}）",
  originFrame: "回到原点的目标坐标系",
  originFrameHelp: "点击工具栏按钮时居中的目标坐标系。",
  switchCamera: "切换到 {{dimension}}D 相机 ",
  cancelMeasuring: "取消测量",
  measureDistance: "测量距离",
  clickToCancel: "点击取消",
  clickToPublish: "点击发布",

  // Common
  color: "颜色",
  colorMode: "颜色模式",
  frame: "坐标系",
  lineWidth: "线宽",
  position: "位置",
  reset: "重置",
  rotation: "旋转",
  scale: "缩放",
  gradient: "渐变",
  type: "类型",
  topic: "话题",

  // Frame
  age: "时间间隔",
  axisScale: "坐标轴比例",
  displayFrame: "显示坐标系",
  displayFrameHelp: "相机所在的坐标系。相机位置和朝向相对于此坐标系的原点。",
  editable: "可编辑",
  enablePreloading: "启用预加载",
  enablePreloadingTooltip: "启用预加载可能影响性能。",
  maxPreloadMessages: "预加载消息上限",
  maxPreloadMessagesTooltip:
    "启用预加载时内存中保留的坐标变换消息数量上限。数值越大，历史越长，但内存占用也越高。",
  clearPreloadBuffer: "清空预加载缓存",
  transformPreloadAlert: "检测到坐标变换话题",
  transformPreloadAlertTip:
    "建议启用预加载（3D/图像面板 → 坐标变换 → 设置），以准确显示坐标变换话题。注意：这可能影响性能。",
  fixed: "固定",
  followMode: "跟随模式",
  followModeHelp: "设置播放时相机是否跟随显示坐标系。",
  frameNotFound: "未找到坐标系 {{frameId}}",
  hideAll: "全部隐藏",
  historySize: "历史记录大小",
  labels: "标签",
  labelSize: "标签大小",
  lineColor: "线条颜色",
  noCoordinateFramesFound: "未找到坐标系",
  parent: "父级",
  pose: "位姿",
  rotationOffset: "旋转偏移",
  settings: "设置",
  showAll: "全部显示",
  transforms: "坐标变换",
  translation: "平移",
  translationOffset: "平移偏移",

  // Scene
  background: "背景",
  debugPicking: "拾取调试",
  ignoreColladaUpAxis: "忽略 COLLADA <up_axis>",
  ignoreColladaUpAxisHelp: "忽略 COLLADA 文件中的 <up_axis> 标签，与 rviz 的行为保持一致",
  labelScale: "标签比例",
  labelScaleHelp: "应用于所有标签的缩放系数",
  meshUpAxis: "网格向上轴",
  meshUpAxisHelp: "加载缺少朝向信息的网格（STL 和 OBJ）时使用的向上方向",
  renderStats: "渲染统计",
  scene: "场景",
  takeEffectAfterReboot: "此设置需要重启后生效",
  YUp: "Y 轴向上",
  ZUp: "Z 轴向上",

  // Lighting
  mainLightMode: "主光源",
  mainLightModeHelp:
    "固定模式使用世界坐标系中的平行光。相机灯模式将光源附着于相机，使场景始终从观察方向照亮（类似 RViz）。",
  mainLightFixed: "固定（场景）",
  mainLightHeadlight: "相机灯（相机）",
  directionalLightIntensity: "平行光强度",
  hemisphereLightIntensity: "半球光强度",

  // Camera
  distance: "距离",
  far: "远裁剪面",
  fovy: "垂直视场角",
  near: "近裁剪面",
  perspective: "透视",
  phi: "Phi",
  planarProjectionFactor: "平面投影系数",
  syncCamera: "同步相机",
  syncCameraHelp: "与同样启用此设置的其他面板同步相机。",
  target: "目标",
  theta: "Theta",
  view: "视图",

  // Topics
  topics: "话题",

  // Custom layers
  addGrid: "添加网格",
  addURDF: "添加 URDF",
  customLayers: "自定义图层",
  delete: "删除",
  divisions: "分格数",
  grid: "网格",
  size: "大小",

  // Image annotations
  imageAnnotations: "图像标注",
  resetView: "重置视图",

  // Images
  cameraInfo: "相机信息",

  // Occupancy Grids
  colorModeCustom: "自定义",
  colorModeRaw: "原始",
  colorModeRvizCostmap: "代价地图",
  colorModeRvizMap: "地图",
  frameLock: "锁定坐标系",
  invalidColor: "无效值颜色",
  maxColor: "最大值颜色",
  minColor: "最小值颜色",
  unknownColor: "未知值颜色",

  // Point Extension Utils
  decayTime: "衰减时间",
  decayTimeDefaultZeroSeconds: "0 秒",
  pointShape: "点形状",
  pointShapeCircle: "圆形",
  pointShapeSquare: "方形",
  pointSize: "点大小",

  // Color Mode
  colorBy: "着色依据",
  colorModeBgraPacked: "BGRA（打包）",
  colorModeBgrPacked: "BGR（打包）",
  colorModeColorMap: "色彩映射",
  colorModeFlat: "单色",
  colorModeRgbaSeparateFields: "RGBA（独立字段）",
  ColorFieldComputedDistance: "距离（自动）",
  flatColor: "单色",
  opacity: "不透明度",
  valueMax: "数值上限",
  valueMin: "数值下限",

  // Markers
  selectionVariable: "选择变量",
  selectionVariableHelp: "选中标记时，将此全局变量设为标记 ID",
  showOutline: "显示轮廓",

  // Poses
  covariance: "协方差",
  covarianceColor: "协方差颜色",
  poseDisplayTypeArrow: "箭头",
  poseDisplayTypeAxis: "坐标轴",
  poseDisplayTypeLine: "线条",

  // Publish
  publish: "发布",
  publishTopicHelp: "发布消息的话题",
  publishTypeHelp: "点击场景时发布的消息类型",
  publishTypePoint: "点（geometry_msgs/Point）",
  publishTypePose: "位姿（geometry_msgs/PoseStamped）",
  publishTypePoseEstimate: "位姿估计（geometry_msgs/PoseWithCovarianceStamped）",
  thetaDeviation: "Theta 标准差",
  thetaDeviationHelp: "发布位姿估计时使用的 Theta 标准差",
  xDeviation: "X 标准差",
  xDeviationHelp: "发布位姿估计时使用的 X 标准差",
  yDeviation: "Y 标准差",
  yDeviationHelp: "发布位姿估计时使用的 Y 标准差",

  // HUD Items and empty states
  noImageTopicsAvailable: "暂无可用的图像话题。",
  imageTopicDNE: "图像话题不存在。",
  calibrationTopicDNE: "标定话题不存在。",
  imageAndCalibrationDNE: "图像和标定话题不存在。",
  waitingForCalibrationAndImages: "正在等待消息…",
  waitingForCalibration: "正在等待标定消息…",
  waitingForImages: "正在等待图像消息…",
  waitingForSyncAnnotations: "正在等待同步标注…",
};
