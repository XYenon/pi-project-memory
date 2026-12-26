import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import test from "node:test";
import { createChildTools } from "../src/child-tools.ts";
import { prepareRestrictedBash } from "../src/restricted-bash.ts";
import { createToolWorkspace, skipBlockOnWindows } from "./helpers.ts";

test("memory deletion parses escaped spaces, quoted concatenations, and literal special characters", async (t) => {
	const env = await createToolWorkspace(t, "pi-memory-rm-arguments-");
	const memoryDir = env.memoryDir.replaceAll("\\", "/");
	const bash = createChildTools({
		...env,
		mode: "extractor",
		cwd: env.projectRoot,
		isCurrentGeneration: () => true,
		touchedPaths: new Set(),
	}).find((tool) => tool.name === "bash")!;
	for (const [filename, command] of [
		["old fact.md", `rm ${memoryDir}/old\\ fact.md`],
		["mixed quote.md", `rm '${memoryDir}'/'mixed '"quote".md`],
		['double "quote".md', `rm "${memoryDir}/double \\"quote\\".md"`],
		["literal $value.md", `rm '${memoryDir}/literal $value.md'`],
		["command name.md", `r""m '${memoryDir}/command name.md'`],
		["linecontinued.md", `rm ${memoryDir}/line\\\ncontinued.md`],
	] as const) {
		if (filename.includes('"') && skipBlockOnWindows(t, "Windows filenames cannot contain double quotes")) continue;
		const path = join(env.memoryDir, filename);
		await writeFile(path, "remove this file\n");
		const prepared = await prepareRestrictedBash(command, { cwd: env.projectRoot, memoryDir: env.memoryDir });
		assert.deepEqual(prepared, { kind: "delete", paths: [path], force: false });
		const result = await bash.execute("delete", { command });
		assert.notEqual(result.isError, true, JSON.stringify(result));
		await assert.rejects(access(path), { code: "ENOENT" });
	}
});

test("memory deletion still requires one static command without assignments or redirects", async (t) => {
	const env = await createToolWorkspace(t, "pi-memory-rm-static-");
	const path = join(env.memoryDir, "keep.md");
	await writeFile(path, "keep this file\n");
	for (const command of [
		`rm '${path}' && echo extra`,
		`rm '${path}'; echo extra`,
		`rm '${path}' | cat`,
		`rm '${path}' &`,
		`rm '${path}' > /dev/null`,
		`LANG=C rm '${path}'`,
		`value=1; rm '${path}'`,
		`rm "${env.memoryDir}/$NAME.md"`,
		`rm "${env.memoryDir}/$(printf keep).md"`,
		`rm ${env.memoryDir}/*.md`,
		`rm -r '${path}'`,
		`rm '${join(env.projectRoot, "outside.md")}'`,
	])
		await assert.rejects(prepareRestrictedBash(command, { cwd: env.projectRoot, memoryDir: env.memoryDir }), command);
	await access(path);
});

test("rm checks globs only below the memory root", async (t) => {
	const { root } = await createToolWorkspace(t, "pi-rm-");
	const memoryDir = join(root, "[app]", "memory");
	const policy = { cwd: root, memoryDir };
	const path = join(memoryDir, "note.md");
	assert.deepEqual(await prepareRestrictedBash(`rm '${path}'`, policy), {
		kind: "delete",
		paths: [path],
		force: false,
	});
	await assert.rejects(prepareRestrictedBash(`rm '${join(memoryDir, "[ab].md")}'`, policy), /non-glob/);
});

test("rm normalizes every accepted Windows operand form before containment", async () => {
	const memoryDir = "C:\\pi-rm-fixture\\memory";
	const cwd = "C:\\pi-rm-fixture\\project";
	const expected = `${memoryDir}\\topic.md`;
	for (const operand of [
		expected,
		"C:/pi-rm-fixture/memory/topic.md",
		"/c/pi-rm-fixture/memory/topic.md",
		"/cygdrive/c/pi-rm-fixture/memory/topic.md",
		"/mnt/c/pi-rm-fixture/memory/topic.md",
		"\\\\?\\C:\\pi-rm-fixture\\memory\\topic.md",
	]) {
		const prepared = await prepareRestrictedBash(`rm '${operand}'`, { cwd, memoryDir }, "win32");
		assert.deepEqual(prepared, { kind: "delete", paths: [expected], force: false }, operand);
	}
	assert.deepEqual(
		await prepareRestrictedBash("rm C:/pi-rm-fixture/memory/topic\\ name.md", { cwd, memoryDir }, "win32"),
		{ kind: "delete", paths: [`${memoryDir}\\topic name.md`], force: false },
	);
	const homeMemory = win32.join(homedir(), "pi-rm-home", "memory");
	const homePrepared = await prepareRestrictedBash(
		`rm '~/pi-rm-home/memory/topic.md'`,
		{
			cwd,
			memoryDir: homeMemory,
		},
		"win32",
	);
	assert.deepEqual(homePrepared, { kind: "delete", paths: [win32.join(homeMemory, "topic.md")], force: false });
	for (const operand of [
		"topic.md",
		"./topic.md",
		"../memory/topic.md",
		"C:pi-rm-fixture\\memory\\topic.md",
		"/other-root/topic.md",
	]) {
		await assert.rejects(
			prepareRestrictedBash(`rm '${operand}'`, { cwd, memoryDir }, "win32"),
			/absolute|contained|escapes|drive-relative/i,
			operand,
		);
	}
	await assert.rejects(prepareRestrictedBash(`rm '${memoryDir}\\topic.txt'`, { cwd, memoryDir }, "win32"), /\.md/);
	await assert.rejects(
		prepareRestrictedBash(`rm 'C:\\pi-rm-fixture\\outside.md'`, { cwd, memoryDir }, "win32"),
		/escapes/,
	);
});

test("rm accepts uppercase .MD only on Windows", async (t) => {
	const env = await createToolWorkspace(t, "pi-memory-rm-case-");
	const path = join(env.memoryDir, "FOO.MD");
	await writeFile(path, "uppercase topic\n");
	const command = `rm '${path}'`;
	if (process.platform !== "win32") {
		await assert.rejects(
			prepareRestrictedBash(command, { cwd: env.projectRoot, memoryDir: env.memoryDir }),
			/lowercase \.md/,
		);
		await access(path);
		return;
	}
	const bash = createChildTools({
		...env,
		mode: "extractor",
		cwd: env.projectRoot,
		isCurrentGeneration: () => true,
		touchedPaths: new Set(),
	}).find((tool) => tool.name === "bash")!;
	const result = await bash.execute("delete", { command });
	assert.notEqual(result.isError, true, JSON.stringify(result));
	await assert.rejects(access(path), { code: "ENOENT" });
});
