import { createServer, createConnection, type Socket } from "node:net";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { mkdir, chmod, writeFile, lstat, realpath } from "node:fs/promises";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, extname } from "node:path";
import {
  requireTestCredentials,
  type TestCredentials,
} from "../tests/integration/member-contract.ts";

// No dotenv loader, environment URLs, shell invocation, migration runner or remote target.
const root = fileURLToPath(new URL("../", import.meta.url));

function registerIntegrationHooks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) {
        return nextResolve(
          pathToFileURL(resolve(root, "src", specifier.slice(2)) + ".ts").href,
          context,
        );
      }
      if (
        specifier.startsWith(".") &&
        context.parentURL?.startsWith(
          pathToFileURL(resolve(root, "src") + "/").href,
        ) &&
        !extname(specifier)
      ) {
        return nextResolve(
          new URL(specifier + ".ts", context.parentURL).href,
          context,
        );
      }
      return nextResolve(specifier, context);
    },
  });
}

export async function readTestPassword(
  role: "routepay_app" | "routepay_migrator",
) {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("tty-required");
  const muted = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const prompt = createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
    historySize: 0,
  });
  process.stdout.write(
    `Senha EXCLUSIVA de testes para ${role} em 127.0.0.1:5433 (oculta): `,
  );
  try {
    const value = await prompt.question("");
    if (!value || value.length > 1024) throw new Error("invalid-input");
    return value;
  } finally {
    prompt.close();
    process.stdout.write("\n");
  }
}

export async function runIntegrationCLI(options: {
  directory: "org-integration" | "member-integration";
  script: string;
  mode: "--listen" | "--provide-credentials" | "--self-check";
  check(): Promise<void>;
  execute(
    credentials: TestCredentials,
    signal: AbortSignal,
  ): Promise<{ runId: string; conclusion: string }>;
  supportsAbort?: boolean;
}) {
  registerIntegrationHooks();
  if (options.mode === "--self-check") {
    await options.check();
    process.stdout.write(
      "Módulos carregados offline; nenhuma credencial, socket ou conexão PostgreSQL utilizada.\n",
    );
    return;
  }
  const directory = resolve(root, "test-results", options.directory);
  const socketPath = resolve(directory, "credentials.sock");
  const interrupted = new AbortController();
  async function provide() {
    const parent = await lstat(directory);
    const socket = await lstat(socketPath);
    if (
      !(await realpath(directory)).startsWith((await realpath(root)) + "/") ||
      !parent.isDirectory() ||
      parent.isSymbolicLink() ||
      (parent.mode & 0o077) !== 0 ||
      !socket.isSocket() ||
      socket.isSymbolicLink() ||
      (socket.mode & 0o077) !== 0 ||
      parent.uid !== process.getuid?.() ||
      socket.uid !== process.getuid?.()
    )
      throw new Error("unsafe-channel");
    const app = await readTestPassword("routepay_app");
    const migrator = await readTestPassword("routepay_migrator");
    const socketClient = createConnection(socketPath);
    await new Promise<void>((resolvePromise, reject) => {
      socketClient.once("connect", resolvePromise);
      socketClient.once("error", reject);
    });
    socketClient.end(JSON.stringify({ app, migrator }));
    await new Promise<void>((resolvePromise, reject) => {
      socketClient.once("close", () => resolvePromise());
      socketClient.once("error", reject);
    });
    process.stdout.write(
      "Credenciais enviadas apenas ao executor local em memória. Nenhum valor foi registrado.\n",
    );
  }

  async function listen() {
    const resultsDirectory = resolve(root, "test-results");
    await mkdir(resultsDirectory, { mode: 0o700 }).catch((error: unknown) => {
      if (!(
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "EEXIST"
      ))
        throw error;
    });
    const results = await lstat(resultsDirectory);
    if (
      !results.isDirectory() ||
      results.isSymbolicLink() ||
      results.uid !== process.getuid?.() ||
      (await realpath(resultsDirectory)) !==
        resolve(await realpath(root), "test-results")
    )
      throw new Error("unsafe-directory");
    await mkdir(directory, { mode: 0o700 }).catch((error: unknown) => {
      if (!(
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "EEXIST"
      ))
        throw error;
    });
    const info = await lstat(directory);
    if (
      !(await realpath(directory)).startsWith((await realpath(root)) + "/") ||
      !info.isDirectory() ||
      info.isSymbolicLink() ||
      info.uid !== process.getuid?.()
    )
      throw new Error("unsafe-directory");
    await chmod(directory, 0o700);
    const received = Promise.withResolvers<{ app: string; migrator: string }>();
    void received.promise.catch(() => {});
    let consumed = false;
    const sockets = new Set<Socket>();
    const server = createServer((client) => {
      sockets.add(client);
      client.once("close", () => sockets.delete(client));
      if (consumed) {
        client.destroy();
        return;
      }
      consumed = true;
      const chunks: Buffer[] = [];
      client.once("close", () => {
        for (const chunk of chunks) chunk.fill(0);
        received.reject(new Error("channel-closed")); // A settled promise is unchanged.
      });
      let size = 0;
      client.setTimeout(30000, () => {
        client.destroy();
        received.reject(new Error("channel-timeout"));
      });
      client.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > 16384) {
          client.destroy();
          received.reject(new Error("oversize"));
          return;
        }
        chunks.push(chunk);
      });
      client.on("error", () => received.reject(new Error("channel-error")));
      client.on("end", () => {
        try {
          const value: unknown = JSON.parse(
            Buffer.concat(chunks).toString("utf8"),
          );
          received.resolve(requireTestCredentials(value));
        } catch {
          received.reject(new Error("invalid-payload"));
        } finally {
          for (const chunk of chunks) chunk.fill(0);
          client.end();
        }
      });
    });
    server.on("error", () => received.reject(new Error("channel-error")));
    const onInterrupt = () => {
      interrupted.abort();
      received.reject(new Error("interrupted"));
      for (const socket of sockets) socket.destroy();
      if (server.listening) server.close();
      process.exitCode = 130;
    };
    process.once("SIGINT", onInterrupt);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolvePromise, reject) => {
        server.once("error", reject);
        server.listen(socketPath, resolvePromise);
      });
      await chmod(socketPath, 0o600);
      process.stdout.write(
        "Aguardando credenciais exclusivas do cluster 18/routepay_test por canal Unix local privado.\n",
      );
      process.stdout.write(
        `Em outro terminal WSL, neste repositório: node --experimental-transform-types --conditions=react-server ${options.script} --provide-credentials\n`,
      );
      deadline = setTimeout(
        () => received.reject(new Error("credentials-timeout")),
        15 * 60 * 1000,
      );
      const credentials = await received.promise;
      server.close();
      clearTimeout(deadline);
      if (!options.supportsAbort) process.removeListener("SIGINT", onInterrupt);
      const report = await options
        .execute(credentials, interrupted.signal)
        .finally(() => {
          credentials.app = "";
          credentials.migrator = "";
        });
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(report.runId))
        throw new Error("invalid-report");
      const reportPath = resolve(directory, `report-${report.runId}.json`);
      await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
      process.stdout.write(`Relatório sanitizado: ${reportPath}\n`);
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      process.exitCode = report.conclusion === "APROVADA" ? 0 : 1;
    } finally {
      process.removeListener("SIGINT", onInterrupt);
      for (const socket of sockets) socket.destroy();
      clearTimeout(deadline);
      if (server.listening) server.close();
    }
  }

  if (options.mode === "--provide-credentials") return provide();
  return listen();
}
