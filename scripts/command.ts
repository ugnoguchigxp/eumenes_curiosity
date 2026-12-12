// Release and consumer checks deliberately inherit no application credentials.
export function runCommand(cmd: string[], cwd: string, extra: Record<string, string> = {}) {
  const child = Bun.spawnSync(cmd, {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      NO_COLOR: "1",
      ...extra,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = child.stdout.toString(),
    stderr = child.stderr.toString();
  if (child.exitCode !== 0)
    throw new Error(cmd.join(" ") + " failed\n" + stderr + "\n" + stdout);
  return stdout;
}
