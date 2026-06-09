#!/usr/bin/env node
import { CommanderError } from 'commander';
import { makeProgram } from './cli.js';

makeProgram()
  .parseAsync()
  .catch((err: unknown) => {
    if (err instanceof CommanderError && err.exitCode === 0) return; // --help / --version clean exit
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
