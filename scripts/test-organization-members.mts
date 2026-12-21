import { runIntegrationCLI } from "./integration-cli.mts";
import {
  memberCommand,
  verifyMigrationSources,
} from "../tests/integration/member-contract.ts";

async function main() {
  const command = memberCommand(process.argv.slice(2));
  await runIntegrationCLI({
    directory: "member-integration",
    script: "scripts/test-organization-members.mts",
    mode: command.mode,
    supportsAbort: true,
    check: async () => {
      await verifyMigrationSources();
      const suite = await import("../tests/integration/members.ts");
      if (typeof suite.runMemberIntegration !== "function")
        throw new Error("invalid-suite");
    },
    execute: async (credentials, signal) =>
      (await import("../tests/integration/members.ts")).runMemberIntegration(
        credentials,
        command.phase,
        signal,
      ),
  });
}
main().catch(() => {
  process.stderr.write(
    "Integração 0003 interrompida. Confira modo, confirmação do cluster, fontes, canal privado e relatório sanitizado; nenhum detalhe sensível foi registrado.\n",
  );
  process.exitCode = 1;
});
