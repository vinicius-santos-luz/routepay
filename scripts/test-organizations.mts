import { runIntegrationCLI } from "./integration-cli.mts";

const mode = process.argv[2];
if (
  !["--listen", "--provide-credentials", "--self-check"].includes(mode ?? "")
) {
  process.stdout.write(
    "Use --listen, --provide-credentials ou --self-check. Alvo único: 127.0.0.1:5433/routepay_dev (18/routepay_test).\n",
  );
} else {
  runIntegrationCLI({
    directory: "org-integration",
    script: "scripts/test-organizations.mts",
    mode: mode as "--listen" | "--provide-credentials" | "--self-check",
    check: async () => {
      const suite = await import("../tests/integration/organizations.ts");
      if (typeof suite.runOrganizationIntegration !== "function")
        throw new Error("invalid-suite");
    },
    execute: async (credentials) =>
      (
        await import("../tests/integration/organizations.ts")
      ).runOrganizationIntegration(credentials),
  }).catch(() => {
    process.stderr.write(
      "Executor interrompido por falha de configuração, canal protegido ou carregamento. Nenhum segredo foi registrado.\n",
    );
    process.exitCode = 1;
  });
}
