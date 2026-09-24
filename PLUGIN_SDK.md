# TSUNAMI 插件 SDK

插件是一个本地目录，至少包含 `plugin.json` 和入口模块。示例：

```json
{
  "id": "fixture-report",
  "name": "Fixture Report",
  "version": "1.0.0",
  "entry": "index.mjs",
  "description": "Generate a local report"
}
```

```js
export async function run(context) {
  return { title: "Report", input: context.input };
}
```

`PluginManager.installLocal(directory)` 复制插件到用户数据目录并保存 manifest；`invoke(id, context)` 执行入口，可传 `cwd`、`input` 和 `signal`；`toggle(id, enabled)` 控制启停；`uninstall(id)` 删除已安装副本。Host 的 `installPlugin`、`listPlugins`、`invokePlugin`、`togglePlugin`、`uninstallPlugin` IPC 方法提供相同流程。

入口支持 `.mjs` 与 `.cjs`。返回值应为可序列化数据。插件的权限字段目前记录于 manifest，但尚未形成完整统一的细粒度权限执行闭环；插件也没有 OS 沙箱。只安装信任来源的代码。测试 fixture 见 `tests/scheduler-plugin.test.ts`。
