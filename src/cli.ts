import { Command } from 'commander';
import { run as defaultRun } from './conductor.js';
import type { RunOptions, RunOutcome } from './conductor.js';
import { ClaudeAdapter } from './adapters/claude.js';
import { CodexAdapter } from './adapters/codex.js';

export type RunFn = (opts: RunOptions) => Promise<RunOutcome>;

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
    .action(async (instruction: string, options: { repo: string }) => {
      const outcome = await runImpl({
        repoDir: options.repo,
        instruction: { text: instruction },
        primary: new ClaudeAdapter(),
        adversary: new CodexAdapter(),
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
