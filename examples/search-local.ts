import { resolve } from "node:path";
import { createRuriEmbedder, type SearchMode } from "eumenes-curiosity/search";
import { eventIndex } from "./search.js";

export async function localRuri(directory: string) {
  const path = resolve(directory);
  const config = await Bun.file(resolve(path, "config.json")).json();
  return createRuriEmbedder({
    space: path,
    dimension: config.hidden_size,
    async encode(texts) {
      const task = Bun.spawn(
        ["uv", "run", "--script", resolve(import.meta.dir, "ruri.py"), path],
        {
          stdin: new Blob([JSON.stringify(texts)]),
          stdout: "pipe",
          stderr: "inherit",
          env: {
            HOME: process.env.HOME,
            PATH: process.env.PATH,
            UV_OFFLINE: process.env.UV_OFFLINE,
            HF_HUB_OFFLINE: "1",
          },
        },
      );
      const data = await new Response(task.stdout).text();
      if ((await task.exited) !== 0) throw new Error("ruri_failed");
      return JSON.parse(data);
    },
  });
}

if (import.meta.main) {
  const [mode, text, path] = Bun.argv.slice(2);
  if (
    !mode ||
    !["fulltext", "embedding", "hybrid", "all"].includes(mode) ||
    !text ||
    (mode !== "fulltext" && !path)
  )
    throw new Error(
      "bun examples/search-local.ts <fulltext|embedding|hybrid|all> <text> [Ruri directory]",
    );
  const index = eventIndex();
  const embed = mode === "fulltext" ? undefined : await localRuri(path!);
  for (const method of mode === "all" ? ["fulltext", "embedding", "hybrid"] : [mode]) {
    const result = await index.search({ text, mode: method as SearchMode }, embed);
    console.log(JSON.stringify(result));
  }
}
