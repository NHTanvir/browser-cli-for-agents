import { main } from "./cli.ts";
import { Daemon } from "./daemon.ts";
import { validName } from "./paths.ts";

if (process.argv[2] === "__daemon") {
  const name = process.argv[3] ?? "";
  if (!validName(name)) process.exit(2);
  const d = new Daemon(name);
  await d.start();
  process.on("SIGTERM", () => void d.shutdown("SIGTERM"));
  process.on("SIGINT", () => void d.shutdown("SIGINT"));
} else {
  process.exitCode = await main(process.argv.slice(2), {
    out: (t) => process.stdout.write(`${t}\n`),
    err: (t) => process.stderr.write(`${t}\n`),
    isTTY: Boolean(process.stdout.isTTY && process.stdin.isTTY),
    stdin: async () => {
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      return Buffer.concat(chunks).toString("utf8");
    },
    script: process.argv[1] ?? "bca",
  });
}
