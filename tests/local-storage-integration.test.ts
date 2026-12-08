import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import extension from "../index.ts";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { runChildAgent } from "../src/models.ts";
import { resolveProjectPaths } from "../src/paths.ts";
import { mainMemoryPrompt } from "../src/prompts.ts";
import { createTempDirectory } from "./helpers.ts";

async function harness(t: TestContext, projectMemoryDirectory: string | null = null) {
	const root = await createTempDirectory(t, "pi-storage-integration-");
	const agent = join(root, "agent");
	const cwd = join(root, "project");
	const sessions = join(root, "sessions");
	await Promise.all([mkdir(join(agent, "project-memory"), { recursive: true }), mkdir(cwd), mkdir(sessions)]);
	const old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	t.after(() => {
		if (old === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = old;
	});
	const config = structuredClone(DEFAULT_CONFIG);
	config.useProjectMemory = true;
	config.projectMemoryDirectory = projectMemoryDirectory;
	config.extraction.idleFlushSeconds = 0;
	config.dream.enabled = true;
	config.extraction.maxTurns = 4;
	config.dream.maxTurns = 4;
	const configFile = join(agent, "project-memory", "config.json");
	await writeFile(configFile, JSON.stringify(config));
	const faux = createFauxCore({ models: [{ id: "runtime-model", reasoning: false }] });
	const notices: string[] = [];
	const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
	const commands = new Map<string, { handler: (args: string, ctx: ExtensionContext) => unknown }>();
	const messages = [{ role: "user", content: "Remember my durable testing preference", timestamp: 1 }];
	const ctx = {
		cwd,
		mode: "rpc",
		hasUI: true,
		model: faux.getModel(),
		modelRegistry: { streamSimple: faux.streamSimple },
		isIdle: () => true,
		isProjectTrusted: () => true,
		getSystemPrompt: () => mainMemoryPrompt(join(cwd, projectMemoryDirectory ?? join(".pi", "memory"))),
		ui: { notify: (text: string) => notices.push(text) },
		sessionManager: {
			getBranch: () => [],
			getSessionId: () => "actual-session-id",
			getSessionDir: () => sessions,
			getSessionFile: () => undefined,
			usesDefaultSessionDir: () => true,
			buildSessionProjection: () => ({ messages, entries: [{ sourceEntry: { id: "turn-1" }, messages }] }),
		},
	} as unknown as ExtensionContext;
	const api = {
		on: handlers.set.bind(handlers),
		registerCommand: commands.set.bind(commands),
		registerMessageRenderer() {},
		registerEntryRenderer() {},
		getActiveTools: () => [],
		getSettings: () => ({}),
		appendEntry() {},
		sendMessage() {},
	} as unknown as ExtensionAPI;
	const emit = (name: string, event: unknown = {}) => handlers.get(name)!(event, ctx);
	extension(api);
	await emit("session_start");
	const paths = await resolveProjectPaths(cwd, null, true, projectMemoryDirectory);
	const command = (args: string) => commands.get("memory")!.handler(args, ctx);
	const reload = async () => {
		handlers.clear();
		commands.clear();
		const reloaded = await import(new URL("../index.ts?reload", import.meta.url).href);
		reloaded.default(api);
		await emit("session_start", { reason: "reload" });
	};
	return { root, paths, config, configFile, ctx, faux, notices, emit, command, reload };
}

test("directory configuration remains pinned through disable/re-enable and runtime reload", async (t) => {
	const h = await harness(t);
	const next = {
		...h.config,
		useProjectMemory: false,
		autoMemoryDirectory: join(h.root, "other"),
		projectMemoryDirectory: ".em",
		enabled: false,
	};
	await writeFile(h.configFile, JSON.stringify(next));
	await h.command("reload-config");
	await writeFile(h.configFile, JSON.stringify({ ...next, enabled: true }));
	await h.command("reload-config");
	assert.match(h.notices.at(-1) ?? "", /changes apply after the next session start/);
	const assertPromptDirectory = async (path: string) => {
		const event = { messageType: "custom", systemPromptOptions: { sections: {} as Record<string, string> } };
		await h.emit("before_agent_start", event);
		assert.ok(event.systemPromptOptions.sections.auto_memory?.includes(`\`${path}\``));
	};
	await assertPromptDirectory(h.paths.memoryDir);
	await h.reload();
	await assertPromptDirectory(h.paths.memoryDir);
	await h.emit("session_start", { reason: "new" });
	await assertPromptDirectory(next.autoMemoryDirectory);
});

test("project-local mode retains native writes, touchedPaths, parent file access and plain prompt", async (t) => {
	const h = await harness(t, ".memory");
	const memoryDir = join(h.ctx.cwd, ".memory");
	h.faux.setResponses([
		fauxAssistantMessage(fauxToolCall("write", { path: join(h.paths.memoryDir, "direct.md"), content: "direct\n" })),
		fauxAssistantMessage("done"),
	]);
	const systemPrompt = mainMemoryPrompt(h.paths.memoryDir);
	const result = await runChildAgent({
		role: "extractor",
		prompt: `Use ${h.paths.memoryDir}`,
		systemPrompt,
		sourceMessages: [],
		parentContext: {
			model: h.ctx.model!,
			sessionId: "old-parent",
			messages: [{ role: "system", content: systemPrompt, timestamp: 1 }],
		},
		paths: h.paths,
		config: h.config,
		ctx: h.ctx,
		isCurrentGeneration: () => true,
	});
	assert.deepEqual(result.touchedPaths, ["direct.md"]);
	assert.equal(await readFile(join(memoryDir, "direct.md"), "utf8"), "direct\n");
	for (const toolName of ["read", "write", "edit"]) {
		assert.equal(
			await h.emit("tool_call", { toolName, input: { path: join(h.paths.memoryDir, "direct.md") } }),
			undefined,
		);
	}
	const event = { messageType: "custom", systemPromptOptions: { sections: {} as Record<string, string> } };
	await h.emit("before_agent_start", event);
	assert.ok(event.systemPromptOptions.sections.auto_memory!.includes(`\`${memoryDir}\``));
	assert.match(event.systemPromptOptions.sections.auto_memory!, /write to it directly/);
	assert.doesNotMatch(event.systemPromptOptions.sections.auto_memory!, /read-only to this agent/);
});
