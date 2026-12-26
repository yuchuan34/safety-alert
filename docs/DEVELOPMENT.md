# 开发笔记

更完整、带版式和验证截图的版本见 [development.pdf](development.pdf)。

## 架构

```text
DSH Go 插件 (local-safety-alert)
  设置页 / 状态机 / 提醒 / 安全到达
        │  X-Token + JSON over 127.0.0.1:17890
        ▼
伴侣 APK (dev.edwin.safetycall)
  前台服务 + 精确闹钟 + TelecomManager.placeCall
```

插件负责交互和日程，伴侣 APK 负责 Android 权限、保活和真正的呼叫。

## 状态机

| 状态 | 进入条件 | 关键动作 |
|---|---|---|
| `idle` | 无计划 | 显示设置表单 |
| `armed` | 「开始守护」成功 | 写 plan、/arm 伴侣、定时刷新倒计时 |
| `due` | 到达预计时间 | 显示「安全到达」、发起通知；可晚 5 分钟 |
| `missed` | 到点 + 超时秒数 | 伴侣闹钟直拨或打开拨号盘；插件 5 秒后读 `/status` 确认并兜底 |
| 结束 | 安全到达 / 取消 | 清 plan、`/cancel` 伴侣 |

超时秒数：15 / 30 / 60 / 90 / 120 / 150。
预计时间由两个独立输入框「时」「分」组成。时间写入插件私有 storage，引擎重启后恢复；
恢复时若已过期超过 30 分钟则不再自动拨号。

## 伴侣 HTTP 接口

所有请求都需要 `X-Token`；服务只绑定 `127.0.0.1:17890`。

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/status` | 权限、闹钟权限、当前 plan（没有则 null） |
| POST | `/arm` | `{ number, mode, deadlineMs }`；写计划并挂精确闹钟 |
| POST | `/call` | `{ number, mode }`；立即拨号 / 打开拨号盘 |
| POST | `/cancel` | 清计划与闹钟 |

`mode` 为 `"call"`（普通号码，使用 Telecom）或 `"dial"`（只打开拨号盘）。
紧急号码即使传入 `call` 也会被拒绝或被强制降级为拨号盘。

## 伴侣源文件

| 文件 | 作用 |
|---|---|
| `MainActivity.java` | 权限、状态显示、令牌、SIM 选择、测试直拨 |
| `CallService.java` | 前台服务；`ServerSocket`；HTTP 路由 |
| `PlanStore.java` | SharedPreferences、令牌、AlarmManager 计划 |
| `CallExecutor.java` | 号码校验、紧急号码判断、TelecomManager.placeCall / 回退 |
| `AlarmReceiver.java` | 闹钟到点：清计划 → 拨号 → 通知 |
| `BootReceiver.java` | 重启后重挂计划 |

## 构建工具链（arm64 Ubuntu / 无 Android Studio）

```bash
sudo apt-get install -y openjdk-17-jdk-headless aapt apksigner zipalign unzip
# 取 platform-34-ext12_r01.zip 里的 android.jar
# 取 R8（包含 D8）jar，例如做 r8-8.2.47.jar
export ANDROID_JAR=/path/to/android.jar R8_JAR=/path/to/r8.jar \
       KEYSTORE=/path/to/key.keystore KEY_ALIAS=safetycall KEY_PASS='change-me'
cd companion && ./build.sh
```

本质是 `javac` → `d8` → `aapt package` → 往 APK 写入 `classes.dex` → `zipalign` → `apksigner`。
不使用 Gradle。`aapt` 是 Debian/Ubuntu 的 aapt1；D8 是纯 Java 程序，所以在 arm64 上也能用。

插件检查与安装：

```bash
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs \
  plugin --load --app 2.3.3 --lang zh
dsh plugin --profile web add "$(pwd)/plugin"
```

## 测试记录（2026-12-26）

- 插件状态机：16/16（`DSH_SAFETY_TEST=1` 只跳过真实手机桥，使用 kit test host）
- 伴侣协议 mock：10/10
- 真实伴侣服务：arm → snooze 重排 → cancel，4/4
- 输入格式：`2330`、全角冒号、15 / 90 / 150 秒，3/3
- 实机日志（Asia/Shanghai）：01:02:50 开始守护 → 01:03:00 due → 01:03:30 missed → 01:03:35 helper fired → 01:04:19 arrived

## 踩过的坑

- Android 本地 `ServerSocket` 也要 `INTERNET` 权限；缺它时前台服务能起，但端口连接被拒（ECONNREFUSED）。
- DSH 插件的 handler 不能返回 `{}`：会被判为 bad-effect，连续 5 次后插件被停用到下次启动；无副作用的 handler 应 `return undefined`。
- 从后台 `startActivity(ACTION_CALL)` 会被静默拦截；改用 `TelecomManager.placeCall`。
- 双卡机需要 `READ_PHONE_STATE`，用 `TelecomManager.getCallCapablePhoneAccounts` 列出 SIM，并在 `placeCall` 时带 `EXTRA_PHONE_ACCOUNT_HANDLE`。
- v2 视图的 `time` 是表盘选择器；要分开输入就用 `row` + 两个 `number`（时 0–23 / 分 0–59）。
- 系统安装 / 安装未知应用弹窗可能不允许自动化点击；安装步骤要留人工确认。
- 倒计时不读秒：`armed` 阶段最后 60 秒仍按 30 秒刷新，看着像卡住；改为最后一分钟每秒刷新（`armTimer` 中 `left <= 60000` 时每秒唤醒）。

## 发布前检查

- 不提交 `*.keystore` / `*.jks` / `*.apk` / `build/` / `out/` / `*.log`。
- 不在 README、issue、截图或日志里留下真实号码、令牌和签名密钥。
- 重新审计权限：`SYSTEM_ALERT_WINDOW`、`WAKE_LOCK` 当前仍被请求 / 声明，但最终通话路径不依赖它们。
- 发布 Release 时使用自己长期保存的 keystore；丢失签名只能卸载重装。
