import { Command, Option } from 'commander';
import { run as defaultRun } from './conductor.js';
import type { RunOptions, RunOutcome } from './conductor.js';
import { ClaudeAdapter } from './adapters/claude.js';
import { CodexAdapter } from './adapters/codex.js';
import type { AgentAdapter } from './types.js';

export type RunFn = (opts: RunOptions) => Promise<RunOutcome>;

/** The selectable agents. Keys are the CLI-facing names. */
const AGENTS: Record<string, () => AgentAdapter> = {
  claude: () => new ClaudeAdapter(),
  codex: () => new CodexAdapter(),
};

export function makeProgram(runImpl: RunFn = defaultRun): Command {
  const program = new Command();
  program
    .name('tribunal')
    .description('Local cross-vendor adversarial verification gate')
    .exitOverride(); // throw instead of process.exit, so tests can drive it

  program
    .command('run')
    .description('Implement an instruction with the primary agent, then verify it with a different-vendor adversary')
    .argument('<instruction>', 'the task to implement and verify')
    .option('--repo <dir>', 'target repo directory', process.cwd())
    .addOption(new Option('--primary <agent>', 'agent that implements the task').choices(Object.keys(AGENTS)).default('claude'))
    .addOption(new Option('--adversary <agent>', 'agent that verifies the diff').choices(Object.keys(AGENTS)).default('codex'))
    .action(async (instruction: string, options: { repo: string; primary: string; adversary: string }) => {
      if (options.primary === options.adversary) {
        // Spec §12 preview: same vendor on both sides = zero independence. The full
        // model-family diversity guard (resolved provider/model lineage) is a later sub-plan.
        console.warn('⚠️  primary and adversary are the same vendor — independence is zero; this gate is weak');
      }
      const outcome = await runImpl({
        repoDir: options.repo,
        instruction: { text: instruction },
        primary: AGENTS[options.primary](),
        adversary: AGENTS[options.adversary](),
      });
      if (outcome.verdict.status === 'PASS') {
        console.log('✅ VERIFIED — ready to review');
      } else {
        const o = outcome.verdict.objection;
        console.log(`⚠️  OBJECTION [${o.class}]: ${o.evidence}`);
      }
    });

  return program;
}
