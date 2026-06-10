#!/usr/bin/env node
import { CommanderError } from 'commander';
import { makeProgram } from './cli.js';

makeProgram()
  .parseAsync()
  .catch((err: unknown) => {
    if (err instanceof CommanderError) {
      // commander already wrote its own output (help text or usage error) — don't re-print
      process.exitCode = err.exitCode;
      return;
    }
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
