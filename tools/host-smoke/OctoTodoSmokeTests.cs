using System.Text.Json.Nodes;
using Xunit;

namespace Octopus.Plugins.Jaunt.Tests;

/// <summary>Temporary smoke test: loads the real Octo Todo package from disk and renders its board in a real Jaunt engine.</summary>
public sealed class OctoTodoSmokeTests : IAsyncDisposable
{
    private readonly Harness _h = new(captureNotifications: true);

    public ValueTask DisposeAsync() => _h.DisposeAsync();

    [Fact]
    public async Task Real_octo_todo_package_renders_its_board_and_tools()
    {
        var root = Environment.GetEnvironmentVariable("OCTO_TODO_ROOT") ?? "/home/octo/workspace/git/octo-todo";
        var manifest = JsonNode.Parse(File.ReadAllText(Path.Combine(root, "plugin.json")))!.AsObject();
        var extra = "\"permissions\": " + manifest["permissions"]!.ToJsonString()
            + ", \"contributes\": " + manifest["contributes"]!.ToJsonString();
        var main = File.ReadAllText(Path.Combine(root, "main.js"));
        var core = File.ReadAllText(Path.Combine(root, "core.js"));
        var portability = File.ReadAllText(Path.Combine(root, "portability.js"));
        var tapd = File.ReadAllText(Path.Combine(root, "tapd.js"));
        var week = File.ReadAllText(Path.Combine(root, "week.js"));
        var tapdUi = File.ReadAllText(Path.Combine(root, "tapd-ui.js"));
        var skill = File.ReadAllText(Path.Combine(root, "skills/todo-planner/SKILL.md"));
        _h.Plugin("mrsealhh.todo", main, extra, ("core.js", core), ("portability.js", portability), ("tapd.js", tapd), ("week.js", week), ("tapd-ui.js", tapdUi), ("skills/todo-planner/SKILL.md", skill));

        var read = Octopus.Plugins.Manifests.PluginManifestReader.ReadPackage(
            Path.Combine(_h.BuiltinRoot, "mrsealhh.todo"), Octopus.Core.Plugins.PluginSource.Builtin, requireDirectoryName: true);
        Assert.True(read.Issues.Count == 0, string.Join("\n", read.Issues.Select(i => i.Severity + ": " + i.Path + ": " + i.Message)));

        var manager = await _h.StartAsync();
        var host = await manager.EnsureActiveAsync("mrsealhh.todo", cancellationToken: TestContext.Current.CancellationToken);
        if (host is null)
        {
            var data = _h.Paths.DataDirectoryOf("mrsealhh.todo");
            var logs = Directory.Exists(data)
                ? string.Join("\n", Directory.GetFiles(data, "*", SearchOption.AllDirectories).Select(f => f + ":\n" + File.ReadAllText(f)))
                : "(no data dir)";
            Assert.Fail("host is null; log:\n" + logs + "\nstate: " + System.Text.Json.JsonSerializer.Serialize(_h.State.Current));
        }
        Assert.Contains(("view", "mrsealhh.todo.board"), host.Providers);

        // Open the board and render: this runs the whole ui.* tree through the real serializer.
        var opened = JsonNode.Parse(await host.InvokeAsync("view.open",
            ["view", "mrsealhh.todo.board", new JsonObject { ["instanceId"] = "i1", ["size"] = new JsonObject { ["width"] = 1280, ["height"] = 900 } }],
            TimeSpan.FromSeconds(10), cancellationToken: TestContext.Current.CancellationToken))!;
        var tree = opened["tree"]!;
        Assert.Equal("Scroll", tree["t"]!.GetValue<string>());
        var json = System.Text.RegularExpressions.Regex.Unescape(tree.ToJsonString());
        Assert.True(json.Contains("今天") || json.Contains("Today"), json);
        Assert.True(json.Contains("今天还是一张白纸") || json.Contains("A blank page today"), json);

        // The panel provider must exist too (right panel).
        var panel = JsonNode.Parse(await host.InvokeAsync("view.open",
            ["panel", "mrsealhh.todo.panel", new JsonObject { ["instanceId"] = "panel:mrsealhh.todo.panel", ["visible"] = true }],
            TimeSpan.FromSeconds(10), cancellationToken: TestContext.Current.CancellationToken))!;
        var panelJson = System.Text.RegularExpressions.Regex.Unescape(panel["tree"]!.ToJsonString());
        Assert.True(panelJson.Contains("今日待办") || panelJson.Contains("Today"), panelJson);

        // Status bar notifications are not captured by this harness; the JS test covers updateStatusBar().

        // The MCP tool registered and answers in this engine.
        var tools = host.Providers.Where(p => p.Kind == "mcpTool").Select(p => p.Id).ToList();
        Assert.Contains("mrsealhh.todo.tools.add", tools);
        var added = JsonNode.Parse(await host.InvokeAsync("mcp.tool:mrsealhh.todo.tools.add",
            new JsonArray(new JsonObject { ["title"] = "写周报", ["priority"] = 1 }), TimeSpan.FromSeconds(10), cancellationToken: TestContext.Current.CancellationToken))!;
        Assert.Contains("写周报", System.Text.RegularExpressions.Regex.Unescape(added.ToJsonString()));

        var again = JsonNode.Parse(await host.InvokeAsync("view.render", ["i1"], TimeSpan.FromSeconds(10), cancellationToken: TestContext.Current.CancellationToken))!;
        Assert.Contains("写周报", System.Text.RegularExpressions.Regex.Unescape(again.ToJsonString()));

        // Persistence is covered by the Node test through ctx.globalState.
    }
}
