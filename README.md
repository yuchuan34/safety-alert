# 安全警报 · Safety Alert

给 **DSH Go** 用的一个原生小插件，加一个 **Android 伴侣执行端**：设好预计回家时间，到点弹出「安全到达」；超过选定的秒数还没点，就让手机自动拨打预先选定的紧急联系人。

> ⚠️ 这不是医疗 / 急救设备，**不能自动拨打 110 / 120**。它只是个人提醒与辅助联络，请不要当作唯一的紧急方案。安装前请先读「[安全边界与免责声明](#安全边界与免责声明)」。

![架构图](docs/architecture.png)

更完整的开发记录、构建方法和踩坑说明见 [开发方法 PDF](docs/development.pdf) 和 [开发笔记](docs/DEVELOPMENT.md)。

## 功能

- 日期 + 时 / 分分开输入；超时档位 15 / 30 / 60 / 90 / 120 / 150 秒。
- 到点弹出「安全到达」；超时可选择「拨打紧急联系人」或「报警（110）」。
- 超时后伴侣 APK 通过 `TelecomManager.placeCall` 自动直拨普通号码；110 / 120 受系统限制，只打开拨号盘。
- 双卡 SIM 选择；「晚 5 分钟」推迟；点「安全到达」即取消伴侣计划。
- 伴侣用精确闹钟 + 前台服务保活；开机后 `BootReceiver` 重新挂闹钟。
- DSH 插件负责界面、状态、到点提醒、失败回退；状态存本地，引擎重启可恢复。
- 所有通信只在 `127.0.0.1:17890`，带 `X-Token`；没有云端。

## 项目结构

```text
plugin/                 DSH Go 原生插件（local-safety-alert）
  package.json          dshGo 清单：胶囊 / 面板 / composer dock / hooks
  cordis.patch.yml
  lib/index.js          设置页、状态机、提醒、配对与回退
  lib/helper.mjs        调用伴侣 APK 的本机 HTTP 客户端
  lib/phone.mjs         DSH Go 手机桥：通知 / 拨号盘回退
companion/              Android 伴侣 APK（dev.edwin.safetycall）
  AndroidManifest.xml
  src/                  授权页、前台服务、闹钟、Telecom直拨
  res/                  应用名与图标
  build.sh              arm64 / 无 Android Studio 的构建脚本
docs/                   架构图、开发方法 PDF、开发笔记
```

## 环境要求

- **DSH Go**：支持原生插件 v1.5 的 `composer.docks` 与 `hooks`；在 App 2.3.3、DSH 0.3.0-rc.2 上测试。插件声明 `minApp: 2.3.0`。
- **Android**：8.0+（minSdk 26）；在 Android 16、双卡 Xiaomi 手机上实机验证；其他厂商的省电策略需要自行测试。
- **构建**：JDK 17+、`aapt`、`apksigner`、`zipalign`、Python 3；或自行改用 Android Studio / Gradle。

## 安装

### 1. 构建并安装伴侣 APK

仓库**不包含**已签名的 APK 和 keystore。请按[自己构建](#自己构建)生成自己的 APK，或使用项目 Release（如果提供了）。

安装后在「安全直拨」里按顺序操作：

1. 授予 **拨号** 与 **电话状态** 权限；授予通知权限。
2. 允许 **精确闹钟**、**忽略电池优化**、**小米自启动 / 省电**；悬浮窗 / 后台弹出当前版本仍会请求，但最终通话路径不依赖它（可自行实测后决定是否开启）。
3. 打开 App 即可自动启动守护服务（通知栏显示「安全直拨运行中」）。
4. 在「拨号 SIM」里选择用于呼叫的卡；点「复制配对令牌」。
5. 可点「测试自动直拨」用安全号码测试（例如 10010）；会用你选的 SIM 直接呼出。

### 2. 安装 DSH Go 插件

```bash
# 从仓库根目录执行
cp -r plugin ~/.dsh/dsh-go/plugins/local-safety-alert
dsh plugin --profile web add ~/.dsh/dsh-go/plugins/local-safety-alert
```

`package.json` 的改动会自动热重载；**`lib/` 里的代码改了需要重启 DSH 引擎**。

### 3. 配对与使用

1. 打开 DSH Go 对话，点输入框上方的「安全警报」胶囊。
2. 填日期、时、分、超时秒数、紧急联系人号码；把伴侣 App 里的令牌粘贴进「伴侣令牌（可不填）」。
3. 点「测试伴侣连接」，再点「开始守护」。
4. 到点会弹出「安全到达」。没点超过设定秒数后，由伴侣按已选 SIM 直拨；110 / 120 只打开拨号盘。

## 自己构建

### 伴侣 APK（命令行、无 Android Studio）

Ubuntu 24.04 上测试过的依赖：

```bash
sudo apt-get install -y openjdk-17-jdk-headless aapt apksigner zipalign unzip
```

需要的文件（版本可自行替换）：

- Android 平台 jar：`platform-34-ext12_r01.zip`（内含 `android.jar`）
  - <https://dl.google.com/android/repository/platform-34-ext12_r01.zip>
- R8 / D8（纯 Java，可在 arm64 上运行）：`r8-8.2.47.jar`
  - <https://maven.aliyun.com/repository/google/com/android/tools/r8/8.2.47/r8-8.2.47.jar>

```bash
export ANDROID_JAR="/path/to/android-34-ext12/android.jar"
export R8_JAR="/path/to/r8-8.2.47.jar"
export KEYSTORE="/path/to/safetycall.keystore"     # 自己保管，不要提交
export KEY_ALIAS="safetycall"
export KEY_PASS="change-me"

# 首次生成签名密钥（不要提交进仓库）
keytool -genkeypair -keystore "$KEYSTORE" -alias "$KEY_ALIAS" \
  -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Safety Call"

cd companion
./build.sh
# 输出：companion/out/safetycall-0.1.4.apk
```

`build.sh` 使用 `javac --release 11` → `d8`（`--min-api 26`）→ `aapt package` → 把 `classes.dex` 放进 APK → `zipalign` → `apksigner`（v2/v3）。APK 约 25 KB。没有使用 Gradle；换平台或改用 Android Studio 时，记得同步清单里的权限与 `foregroundServiceType`。

### 插件开发检查

```bash
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs \
  plugin --load --app 2.3.3 --lang zh
dsh plugin --profile web add "$(pwd)/plugin"
```

## 测试

在测试机上实际跑过的内容：

| 层级 | 结果 |
|---|---|
| 插件状态机（kit test host） | 16 passed |
| 伴侣接口 mock（/arm /cancel /status /call） | 10 passed |
| 真实伴侣服务协议（arm、推迟重排、cancel） | 4 passed |
| 实机全链路（开始守护 → due → missed → 伴侣触发 → 安全到达） | 用户现场确认通过 |

日志、方法与失败模式记录在 [docs/development.pdf](docs/development.pdf)。

## 安全边界与免责声明

- **110 / 120 只打开系统拨号盘**，需要人按拨出。普通第三方应用没有系统拨号器身份；这是系统限制。
- 不是医疗、急救或生命支持设备，**不对自动拨号的结果承担责任**。不要把它当作唯一的紧急联络方案。
- 强制停止伴侣 App、撤销权限、厂商省电策略、SIM 无信号、对方未接等情况都可能让联络失败；请按需保持前台通知与电池白名单，并定期测试。
- 后端没有云端呼叫。手机没电 / 关机 / 无网络时无法工作。云端呼叫是另一条需要费用与合规评估的路线。
- 本地接口没有 TLS；安全依赖绑定 `127.0.0.1` 与随机 `X-Token`。令牌泄露等于本机被授权，请重置令牌。

## 隐私

不采集通讯录、通话记录、位置；不上传号码或令牌；号码与计划只在本机 SharedPreferences 和 DSH 插件 storage 里。`X-Token` 仅用于本机两个组件之间鉴权。

## 许可证

MIT，见 [LICENSE](LICENSE)。

## English summary

Safety Alert is a small DSH Go native plugin plus an Android companion app. You set a home-arrival time; at that time the plugin shows a "Safe arrival" button. If it is not pressed within the chosen grace period, the companion app calls a pre-configured emergency contact using Android's `TelecomManager.placeCall` (with an explicit SIM choice on dual-SIM phones). Emergency numbers such as 110/120 can only open the dialer and require a human to press call. This is a personal reminder/assistance tool, **not** a certified life-safety device. All communication is local (`127.0.0.1:17890`) with an `X-Token`; there is no cloud component.
