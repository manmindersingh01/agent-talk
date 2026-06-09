#!/usr/bin/env node
import { makeProgram } from './cli.js';

makeProgram()
  .parseAsync()
  .catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
