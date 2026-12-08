# 真实 Jaunt 引擎冒烟测试（可选）

`node --test` 用的是 Node + mock 宿主；这个测试把同一份 `plugin.json` / `main.js` / `core.js`
放进 Octopus 自己的插件运行时（Jaunt 引擎）里跑一遍：渲染面板、打开右侧面板、调用 MCP 工具、再渲染。

```bash
# 1. 复制到 Octopus 的插件运行时测试工程
cp OctoTodoSmokeTests.cs /home/octo/workspace/git/Octopus/tests/Octopus.Plugins.Jaunt.Tests/

# 2. 跑（首次会编译，约 1-3 分钟）
cd /home/octo/workspace/git/Octopus
export PATH="$HOME/.dotnet:$PATH"
dotnet test tests/Octopus.Plugins.Jaunt.Tests/Octopus.Plugins.Jaunt.Tests.csproj \
  --filter "FullyQualifiedName~OctoTodoSmokeTests"

# 3. 跑完删掉，保持 Octopus 仓库干净
rm tests/Octopus.Plugins.Jaunt.Tests/OctoTodoSmokeTests.cs
```

插件源码目录默认是 `/home/octo/workspace/git/octo-todo`，可用 `OCTO_TODO_ROOT` 覆盖。
这个文件不参与 `.octoplugin` 打包。
