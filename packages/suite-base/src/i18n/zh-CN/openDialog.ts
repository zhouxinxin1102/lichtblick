// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

export const openDialog = {
  newConnection: "打开新连接",
  back: "返回",
  cancel: "取消",
  open: "打开",
  remoteFile: "远程文件",
  remoteDescription: "从远程地址打开已录制的 .bag 或 .mcap 文件。",
  remoteUrl: "远程文件 URL",
  websocketUrl: "WebSocket URL",
  foxgloveDescription:
    "通过 Foxglove WebSocket 协议连接 ROS 1、ROS 2 或自定义系统。使用 ROS 系统时，请先安装 foxglove_bridge ROS 包。",
  rosbridgeDescription: "通过 Rosbridge WebSocket 协议连接 ROS 1 或 ROS 2 系统。",
  invalidUrl: "请输入有效的 URL",
  invalidProtocol: "无效的协议：{{protocol}}",
  largeFileWarning: "通过 HTTP 加载大文件可能较慢",
  missingFilename: "URL 必须以文件名和扩展名结尾",
  supportedExtensions: "仅支持 {{extensions}} 文件。",
  sameFileType: "所有数据源必须使用相同的文件类型",

  canBeShared: "与团队成员共享数据文件、可视化布局和自定义扩展",
  collaborateTitle: "使用 {{brandName}} 数据平台加速开发",
  convenientWebInterface: "通过便捷的 Web 界面快速标记、搜索和检索数据",
  createAFreeAccount: "创建免费账号",
  dontShowThisAgain: "启动时不再显示",
  exploreSampleData: "查看示例数据",
  viewDocumentation: "查看文档",
  learnMore: "了解更多",
  needHelp: "需要帮助？",
  needHelpDescription: "查看文档，或阅读 Foxglove 博客中的教程。",
  newToLichtblick: "初次使用 {{brandName}}？",
  newToLichtblickDescription: "从查看示例数据或阅读文档开始。",
  openAGitHubIssue: "提交 GitHub Issue",
  openConnection: "打开连接",
  openConnectionDescription: "连接到在线机器人或服务器。",
  openDataSource: "打开数据源",
  openLocalFiles: "打开本地文件…",
  openLocalFileDescription: "直接可视化本地文件系统中的数据。",
  openUrl: "上传并共享数据",
  openUrlDescription: "使用 Foxglove 数据平台与团队共享数据。",
  recentDataSources: "最近使用的数据源",
  secureStorageOfData: "安全存储 PB 级 ROS 数据或自定义数据",
  seeTutorials: "查看教程",
  shareLayouts: "共享布局",
  signIn: "登录",
  startCollaborating: "与 Foxglove 组织成员开始协作",
  version: "v{{version}}",
  startCollaboratingDescription: "充分利用 Foxglove 账号，深入分析数据，或与团队成员共享工具。",
  uploadToDataPlatform: "上传到数据平台",
};
