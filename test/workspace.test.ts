import { access, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { diff, prepareWorkspace, snapshot } from "../src/workspace.ts";

it("records new and removed files and disposes the workspace even on failure", async () => {
  let cwd = "";
  async function interrupted() {
    await using workspace = await prepareWorkspace("fixtures/document-list", "Private trial");
    cwd = workspace.cwd;
    await mkdir(join(cwd, "nested"));
    await writeFile(join(cwd, "nested", "empty.txt"), "");
    const after = await snapshot(cwd);
    const path = join("nested", "empty.txt");
    expect(diff(workspace.initial, after)).toEqual([{ path, before: null, after: "" }]);
    expect(diff(after, workspace.initial)).toEqual([{ path, before: "", after: null }]);
    throw new Error("Interrupted");
  }

  await expect(interrupted()).rejects.toThrow("Interrupted");
  await expect(access(cwd)).rejects.toMatchObject({ code: "ENOENT" });
});

it("refuses to follow symlinks when capturing fixture contents", async () => {
  await using workspace = await prepareWorkspace("fixtures/document-list", "");
  await symlink(workspace.agentDir, join(workspace.cwd, "outside"));
  await expect(snapshot(workspace.cwd)).rejects.toThrow("Unsupported fixture entry");
});
