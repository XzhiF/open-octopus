# 鸿蒙设备支持调研（MatePad Mini 8.8" · HarmonyOS 7）

> 调研日期：2026-12-04
> 目标：让 `packages/mobile` 在 MatePad Mini（HarmonyOS 7.0）上可用
> 结论一句话：**现有 Android APK 装不上；用社区维护的 Flutter OHOS 分支移植，是当前性价比最高的路线。工具链已对齐 API 26，预计 1–3 天可跑通。**

---

## 0. 结论（先看这一节）

1. **HarmonyOS 5 起是“纯血鸿蒙”**，不再兼容 AOSP。MatePad Mini 跑 HarmonyOS 7.0（API 26），
   现有 Flutter Android APK 无法安装，必须产出 **HAP/APP** 包。
2. **推荐方案：Flutter OHOS 移植**。本仓库手机端 64 个 Dart 文件、20,602 行，
   依赖里约 90% 是纯 Dart；真正需要平台适配的只有 2 个插件
   （`shared_preferences`、`flutter_secure_storage`），且社区都已有 OHOS 实现。
3. **关键利好**：`Flutter 3.44.9+ohos-1.0.0`（2026-11-13 发布）的模板已把
   `targetSdkVersion` 升到 `26.0.0`，配套 **DevEco Studio 26.0.0 Release / SDK 26**，
   与 HarmonyOS 7 的 API 26 正好对齐。这一版就是首选基线。
4. **关键风险**：HarmonyOS 7 正式版才发布三个月（2026-09-07），社区 Flutter 生态刚完成
   API 26 适配。必须先做 **Phase 0：Hello World HAP 真机跑通**，再决定是否全面移植。
5. **你的机器现状**：JDK 21 ✔、Node 24 ✔、官方 Flutter 3.50.1 ✔；
   DevEco Studio / hdc 尚未安装；C 盘剩 34.8 GB（够用但偏紧，建议先清出 ≥50 GB 更稳）。

---

## 1. 设备与系统事实

| 项目 | 事实 |
|---|---|
| 设备 | HUAWEI MatePad Mini，8.8" 柔性 OLED，2.5K / 120 Hz |
| 系统 | HarmonyOS 7.0（用户实机），**API 26 / HarmonyOS SDK 26** |
| HarmonyOS 7 时间线 | 开发者 Beta 2026-06-12（HDC 2026）；消费者正式版 2026-09-07 |
| 应用格式 | 纯血鸿蒙只安装 **HAP**（应用打包为 **APP**）；Android APK 不兼容 |
| 应用兼容 | 应用编译最低 SDK 26.0.0；运行最低 5.0.5(17)，覆盖本机 7.0 |

> 也就是说：不是“给 APK 加个鸿蒙壳”，而是**必须重新出一套 OHOS 构建产物**。

---

## 2. 本仓库手机端现状盘点

路径：`packages/mobile`（Flutter，当前 Flutter 3.50.1 / Dart 3.14.0）

| 指标 | 值 |
|---|---|
| Dart 文件 | 64 个 |
| Dart 行数 | 20,602 行 |
| 原生能力面 | 网络（HTTPS / 局域网 HTTP 调试）、SSH（dartssh2 纯 Dart socket）、安全存储 |
| 未使用的能力 | 推送、相机、定位、蓝牙、后台常驻服务 —— 统统没有 |
| 现有平台目录 | `android/`、`ios/`，**没有 `ohos/`** |

### 依赖逐项判定

| 依赖 | 当前版本 | OHOS 可用性 | 处理方式 |
|---|---|---|---|
| `dio` | 5.11.1 | 纯 Dart | 直接用 |
| `dartssh2` | 4.2.0 | 纯 Dart（TCP socket） | 直接用，只需网络权限 |
| `flutter_riverpod` | 3.5.0 | 纯 Dart | 直接用 |
| `go_router` | 18.1.4 | 纯 Dart | 直接用（要求 Flutter ≥ 3.44） |
| `cupertino_icons` | 1.0.8 | 纯 Dart / 资源 | 直接用 |
| `shared_preferences` | 2.5.6 | 有 OHOS 适配（2.5.5） | git 依赖覆盖 |
| `flutter_secure_storage` | 11.2.0 | 有 OHOS 移植（11.2.0-ohos-1.0.0） | 增加 OHOS 包 + 少量适配代码 |
| `path_provider` | 2.1.6（传递） | 仅经 Windows 实现引入 | OHOS 不需要 |
| `material_ui` | 1.11.1（直接） | 纯 Dart，但**要求 Flutter ≥ 3.47** | 代码没用到；删除或降级 |

**重要发现**：`material_ui` 是 Flutter 3.50 把 Material 拆包后的新包，但本仓库所有页面仍然
`import 'package:flutter/material.dart'`，全仓 **0 个文件**直接 import `material_ui`。
因此 3.44 基线上把它移除即可，不需要改 UI 代码。

### 安全存储的实际用法

`lib/core/token_store.dart` 与 `lib/core/remote_key_store.dart` 只用了
`readAll / write / delete`，没有用 Android/iOS 专属选项；`main.dart` 里对初始化失败
有 try/catch 兜底（失败按“未配对”处理）。这意味着适配面很小，且首跑容错好。

---

## 3. 方案对比

| 方案 | 首跑工期 | 代码复用 | 功能完整度 | 风险 | 结论 |
|---|---|---|---|---|---|
| **Flutter OHOS 移植** | **1–3 天** | **~100% Dart** | 完整 | 中（新 OS / 社区工具链） | **推荐** |
| ArkTS 原生重写 | 3–6 周 | 0 | 完整 | 低–中 | 除非 Flutter 移植失败，否则不划算 |
| ArkWeb 套壳 web-app | 3–7 天 | 复用 Web | 缺安全存储、SSH 远程拉起 | 中 | 只能当保底体验版 |
| RNOH 重写 | 2–4 周 | 0（JS 重写） | 完整 | 中 | RNOH 已到 0.84.1，但没有重写理由 |
| PWA | 0.5 天 | 复用 Web | 无 SSH / 无系统安全存储 | 低 | 只适合“看一眼” |

**为什么推荐 Flutter**：本仓库移动端没有重原生逻辑；两个平台插件都有现成 OHOS 实现；
Flutter OHOS 1.0.0 已经是 release，模板直指 API 26。属于“改配置 + 打补丁”级别，
不是“另起一摊”。

---

## 4. 你的机器要装什么（Windows 11）

### 4.1 现状核对

| 项 | 现状 | 结论 |
|---|---|---|
| JDK | OpenJDK 21.0.7 | ✔ 满足 JDK 17+ |
| Node | v24.13.1 | ✔（DevEco 自带 Node，优先用自带） |
| Flutter | 3.50.1 stable · `C:\tools\flutter` | ✔ 继续用于 Android；**不能出 HAP** |
| DevEco Studio | 常见路径未发现 | ✘ 需安装 |
| hdc | PATH 中不存在 | ✘ 随 DevEco 安装 |
| 磁盘 | C 盘剩 34.8 GB；D 盘 0 | ⚠ 够装，但建议先清到 ≥50 GB |
| `packages/mobile/ohos` | 不存在 | 待生成 |

### 4.2 安装清单

1. **DevEco Studio 26.0.0 Release**
   - 下载：华为开发者联盟 → 工具下载 → DevEco Studio
   - 首次启动安装 **HarmonyOS SDK 26**（发布说明要求应用编译最低 SDK 26.0.0）
   - 自带 `ohpm`、`hvigor`、`hdc`、Node；无需单独装
   - 自动签名需要登录华为开发者账号（免费注册 + 实名）
2. **Flutter OHOS SDK 3.44.9+ohos-1.0.0**
   - 独立目录，例如 `C:\tools\flutter-ohos`；**不要覆盖** `C:\tools\flutter`
   ```powershell
   git clone -b 3.44.9+ohos-1.0.0 https://gitcode.com/CPF-Flutter/flutter_flutter.git C:\tools\flutter-ohos
   ```
   - 上游对应 Flutter 3.44.9 / **Dart 3.12.2**
3. **JDK**：已有 JDK 21 即可；`JAVA_HOME` 指向它。
4. **磁盘**：DevEco + SDK 26 + Flutter OHOS SDK + pub cache 大约 15–25 GB；
   不要同时装多个 HarmonyOS SDK 版本。

### 4.3 环境变量（建议只在该终端会话里设置）

```powershell
$TOOL_HOME = "C:\Program Files\Huawei\DevEco Studio"   # 以实际安装路径为准
$env:JAVA_HOME = "C:\Program Files\Microsoft\jdk-21.0.7.6-hotspot"  # 以实际路径为准
$env:TOOL_HOME = $TOOL_HOME
$env:DEVECO_SDK_HOME = "$TOOL_HOME\sdk"
$env:PUB_HOSTED_URL = "https://pub.flutter-io.cn"
$env:FLUTTER_STORAGE_BASE_URL = "https://storage.flutter-io.cn"
$env:Path = "$TOOL_HOME\tools\ohpm\bin;$TOOL_HOME\tools\hvigor\bin;$TOOL_HOME\tools\node;C:\tools\flutter-ohos\bin;$env:DEVECO_SDK_HOME\default\openharmony\toolchains;$env:JAVA_HOME\bin;$env:Path"
```

> 建议在仓库里放一个 `scripts/flutter-ohos.ps1` 包装器（只设置这些变量然后转发参数），
> 避免和官方 Flutter 3.50 的 PATH 互相打架。

### 4.4 验证

```powershell
java -version
hdc -v
ohpm -v
hvigorw -v
C:\tools\flutter-ohos\bin\flutter --version     # 应带 +ohos
C:\tools\flutter-ohos\bin\flutter doctor -v     # Flutter 与 HarmonyOS 工具链都应为 √
C:\tools\flutter-ohos\bin\flutter config --ohos-sdk "$env:DEVECO_SDK_HOME"
```

### 4.5 平板侧

1. 设置 → 关于平板电脑 → 连续点按“版本号”7 次，进入开发者模式
2. 系统和更新 → 开发者选项 → 打开 **USB 调试**
3. 数据线连接 PC，平板上允许 HDC 调试（RSA 指纹弹窗）
4. `hdc list targets` 应能看到设备
5. 读取设备 API，确认与 SDK 26 对齐：
   ```powershell
   hdc shell param get const.ohos.apiversion
   hdc shell param get const.product.software.version
   ```

---

## 5. 仓库改造清单

### 5.1 版本线选择

| 分支/标签 | 状态 | Dart | 结论 |
|---|---|---|---|
| `3.44.9+ohos-1.0.0` | **release（2026-11-13）** | 3.12.2 | **首选** |
| `3.47.9+ohos-0.0.1-canary` | canary | 3.13.7 | 不建议作为首个基线 |
| `3.50.0+ohos-0.0.1-pre` | preview | 3.14 | 插件生态未跟上，不要用 |
| 官方 `3.50.1` | stable | 3.14 | 只用于 Android |

### 5.2 `packages/mobile/pubspec.yaml`

```yaml
environment:
  sdk: ^3.12.0          # 原 ^3.14.0；3.44.9 自带 Dart 3.12.2

dependencies:
  # material_ui: 删除（代码未使用，且它要求 Flutter >= 3.47）
  shared_preferences: ^2.5.5
  flutter_secure_storage: ^11.2.0
  flutter_secure_storage_ohos:
    git:
      url: https://gitcode.com/CPF-Flutter/fluttertpc_flutter_secure_storage.git
      ref: 79fefc87cdd24da6a2e109857c6910782d192b9b   # br_v11.2.0_ohos_dev 的提交
      path: flutter_secure_storage_ohos

dependency_overrides:
  shared_preferences:
    git:
      url: https://gitcode.com/CPF-Flutter/flutter_packages.git
      ref: shared_preferences-v2.5.5-ohos-1.0.0
      path: packages/shared_preferences/shared_preferences
  shared_preferences_ohos:
    git:
      url: https://gitcode.com/CPF-Flutter/flutter_packages.git
      ref: shared_preferences-v2.5.5-ohos-1.0.0
      path: packages/shared_preferences/shared_preferences_ohos
```

> 坑：安全存储适配仓库 README 里写的 tag `11.2.0-ohos-1.0.0` 实际**没有推送**，
> 该仓库只有 `br_v11.2.0_ohos_dev` 分支。上面用 commit 固定，最稳。

### 5.3 安全存储适配（约 2–3 个小文件）

上游 `flutter_secure_storage` 与 OHOS 移植包是两个不同的 Dart 库，类名相同。
不要做运行时“全局替换”，用**入口分流**最干净：

```dart
// lib/core/secure_kv.dart
import 'package:flutter_secure_storage/flutter_secure_storage.dart' as up;
import 'package:flutter_secure_storage_ohos/flutter_secure_storage_ohos.dart' as oh;

abstract class SecureKv {
  Future<Map<String, String>> readAll();
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class UpstreamSecureKv implements SecureKv {
  static const _s = up.FlutterSecureStorage();
  @override Future<Map<String, String>> readAll() => _s.readAll();
  @override Future<void> write(String key, String value) => _s.write(key: key, value: value);
  @override Future<void> delete(String key) => _s.delete(key: key);
}

class OhosSecureKv implements SecureKv {
  static const _s = oh.FlutterSecureStorage();
  @override Future<Map<String, String>> readAll() => _s.readAll();
  @override Future<void> write(String key, String value) => _s.write(key: key, value: value);
  @override Future<void> delete(String key) => _s.delete(key: key);
}
```

- 把 `SecureTokenStore` / `SecureRemoteKeyStore` 的构造函数参数从
  `FlutterSecureStorage?` 改为 `SecureKv?`（内部只用到 3 个方法，改动很小）。
- `lib/main.dart` 提一个 `bootstrap({SecureKv? tokenKv, SecureKv? keyKv})`；
- 新增 `lib/main_ohos.dart`，调用 `bootstrap(tokenKv: const OhosSecureKv(), keyKv: const OhosSecureKv())`；
- HAP 构建时指定入口：
  ```powershell
  flutter build hap --debug --target lib/main_ohos.dart
  flutter run -d <deviceId> --target lib/main_ohos.dart
  ```

这样 Android/iOS 继续用 `main.dart`，OHOS 用 `main_ohos.dart`，
两边都能在官方 Flutter 3.50 和 OHOS 3.44 下编译（不引入 `TargetPlatform.ohos` 这种
只有 OHOS 分支才有的枚举，避免 Android 构建失败）。

### 5.4 生成 `ohos/` 工程

```powershell
cd C:\xzf\ai\open-octopus\packages\mobile
C:\tools\flutter-ohos\bin\flutter create --platforms=ohos --org com.octopus .
```

生成后检查 / 修改：

1. `ohos/AppScope/app.json5` → `bundleName` 应为 `com.octopus.octopus_mobile`
   （与 Android `applicationId`、iOS bundle id 对齐）。
2. `ohos/entry/src/main/module.json5`
   - `deviceTypes` 模板只有 `["phone"]`，**加上 `"tablet"`**：
     ```json5
     "deviceTypes": ["phone", "tablet"]
     ```
   - `requestPermissions` 模板已含 `ohos.permission.INTERNET`，保持即可。
3. `ohos/build-profile.json5`
   - 模板：`targetSdkVersion: "26.0.0"`、`compatibleSdkVersion: "5.0.5(17)"`
   - 按发布说明，`compileSdkVersion` 需为 `"26.0.0"`（若模板未写，显式补上）。
4. （仅在用局域网明文 HTTP 调试时需要）
   `ohos/entry/src/main/resources/base/profile/network_config.json`：
   ```json5
   {
     "network-security-config": {
       "base-config": {
         "cleartextTrafficPermitted": true
       }
     }
   }
   ```
   > API 18+ 支持。正式形态走 Tailscale HTTPS，不需要这项。

### 5.5 签名

1. 用 DevEco Studio 打开 `packages/mobile/ohos`
2. File → Project Structure → Signing Configs → 勾选 **Automatically generate signature**
3. 登录华为开发者账号（免费注册 + 实名）
4. 这会把签名配置写进 `build-profile.json5`

> 调试签名只适合自用/联调；长期安装或上架需要 AGC 正式证书与 Profile。
> 如果调试证书过期，重开 DevEco 重新生成即可。

### 5.6 构建、安装、运行

```powershell
cd C:\xzf\ai\open-octopus\packages\mobile
C:\tools\flutter-ohos\bin\flutter pub get
C:\tools\flutter-ohos\bin\flutter build hap --debug --target lib/main_ohos.dart --target-platform ohos-arm64

# 产物：build/ohos/hap/entry-default-signed.hap
hdc install build/ohos/hap/entry-default-signed.hap

# 或直接跑
C:\tools\flutter-ohos\bin\flutter run -d <deviceId> --target lib/main_ohos.dart
```

### 5.7 Android 回归

改完 pubspec 后，用官方 Flutter 再跑一次：

```powershell
cd packages/mobile
flutter pub get
flutter build apk --debug
```

`dependency_overrides` 里的 `shared_preferences` 是上游包 + OHOS 平台，Android 实现仍在；
`flutter_secure_storage_ohos` 在 Android 上只是未注册的 Dart 包，无副作用。

---

## 6. 分阶段计划与验收

### Phase 0 · 工具链验证（0.5–1 天，硬闸门）

- 安装 DevEco Studio 26 + SDK 26
- 克隆 Flutter OHOS 3.44.9，`flutter doctor -v` 全绿
- 新建 Hello World Demo，`flutter build hap`，`hdc install`，在 MatePad Mini 上跑起来
- **验收**：Demo 能启动、渲染首帧、无 MissingPluginException

> 如果 Phase 0 失败，先不要改业务仓库；记录 `hdc` 报错、DevEco 版本、SDK 版本，
> 再决定是等社区修复/换 3.47 canary，还是转 ArkWeb 套壳保底。

### Phase 1 · 业务移植（0.5–1 天）

- 改 pubspec、生成 `ohos/`、加 tablet / 网络配置、签名
- 安全存储入口分流（`main_ohos.dart` + `SecureKv`）
- **验收**：配对码配对成功；设备令牌重启后仍在；舱列表、会话、聊天可收发

### Phase 2 · 功能与布局打磨（0.5–1 天）

- 8.8" 平板安全区、横竖屏、键盘顶起
- SSH 远程拉起（`dartssh2`）实测
- SSE 前后台切换重连
- **验收**：验收清单全过；release HAP 可安装

### Phase 3 · 分发（可选）

- 自用：调试签名 HAP 足够
- 上架：AGC 建应用 → 正式证书/Profile → 打包 APP → 审核

---

## 7. 风险与坑（按优先级）

1. **HarmonyOS 7 太新**：社区插件实测矩阵仍写着 6.1(23)，但 Flutter 3.44.9 release
   已要求 compileSdk 26 / DevEco 26，方向一致。仍必须 Phase 0 真机验证。
2. **两个 Flutter SDK 打架**：确认 `flutter --version` 带 `+ohos` 再构建；
   建议用包装脚本隔离环境变量。
3. **Dart 版本**：原 pubspec 是 `^3.14.0`，3.44.9 是 Dart 3.12.2 → 必须降约束；
   pub 会自动把不兼容的新包降级（go_router 18.1.4 仍兼容 3.44）。
4. **material_ui**：代码未使用，但版本要求 Flutter 3.47。删除最省事。
5. **安全存储**：OHOS 移植包的 README tag 不存在，用分支/commit 固定；
   不要同时用 `TargetPlatform.ohos`，Android 官方 Flutter 不认识这个枚举。
6. **deviceTypes**：模板只有 phone；不加 tablet 可能影响平板分发/安装。
7. **明文 HTTP**：仅局域网调试需要 `network_config.json`；生产 HTTPS 不需要。
8. **Impeller/Vulkan**：若 MatePad 上黑屏/花屏，把
   `ohos/entry/src/main/resources/base/profile/buildinfo.json5` 的
   `enable_impeller` 改为 `"false"` 走 Skia，再全量重建。
9. **Windows 同盘约束**：项目与插件目录需在同一磁盘（当前都在 C:，满足）。
10. **磁盘**：C 盘 34.8 GB 偏紧；只装 SDK 26，不要装多版本。
11. **签名过期**：调试证书到期后重签；长期分发用 AGC。
12. **不要用 3.50 preview**：虽然和官方 3.50 版本号接近，但 `flutter_packages`
    只适配到 3.47，3.50 插件生态未就绪。

---

## 8. 现在还缺的确认项

- [ ] MatePad Mini 上 `const.ohos.apiversion` 是否确为 26（用户已升级 7.0，预期是）
- [ ] DevEco Studio 26.0.0 的本机安装路径与 SDK 26 组件清单
- [ ] Hello World HAP 在 HarmonyOS 7 真机上的安装/启动结果
- [ ] `flutter_secure_storage_ohos` 在 API 26 上的读写与重启持久化
- [ ] 8.8" 平板布局（当前是按手机设计的）

---

## 9. 参考来源

- Flutter OHOS 仓库（迁移后）：https://gitcode.com/CPF-Flutter/flutter_flutter
- Flutter 3.44.9+ohos-1.0.0 发布说明（DevEco 26 / compileSdk 26）：
  https://gitcode.com/CPF-Flutter/flutter_flutter/blob/3.44.9%2Bohos-1.0.0/release-notes/Flutter%203.44.9%2Bohos-1.0.0%20ReleaseNote.md
- Flutter OH 环境搭建指导：
  https://gitcode.com/CPF-Flutter/flutter_samples/blob/master/docs/ohos/getting-started/flutter-oh-env-setup.md
- Flutter OH 应用构建与运行指导：
  https://gitcode.com/CPF-Flutter/flutter_samples/blob/master/docs/ohos/app-development/flutter-oh-app-build-guide.md
- 三方库适配清单：
  https://gitcode.com/OpenHarmony-Flutter/docs/blob/main/ThirdpartyLibrarites.md
- `flutter_secure_storage` OHOS 适配：
  https://gitcode.com/CPF-Flutter/fluttertpc_flutter_secure_storage
- `shared_preferences` OHOS 适配（tag `shared_preferences-v2.5.5-ohos-1.0.0`）：
  https://gitcode.com/CPF-Flutter/flutter_packages
- OpenHarmony 明文 HTTP 配置（`cleartextTrafficPermitted`，API 18+）：
  https://gitcode.com/openharmony/docs/blob/master/en/application-dev/network/http-request.md
- HarmonyOS 7 消费者页：https://consumer.huawei.com/cn/harmonyos-7/
- HarmonyOS 7 / API 26 / SDK 26 资料（百度百科）：
  https://baike.baidu.com/item/HarmonyOS%207
- Flutter 版本与 Dart 对应（3.44.9 → Dart 3.12.2）：
  https://storage.flutter-io.cn/flutter_infra_release/releases/releases_windows.json
